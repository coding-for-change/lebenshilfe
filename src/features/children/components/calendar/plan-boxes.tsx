"use client";

import { useRef, useState } from "react";
import { CheckCircle2, Clock3, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  deviations,
  formatMinutes,
  minutesOf,
  spanMinutes,
  toMin,
  type Fill,
  type FillKind,
  type Span,
} from "@/lib/calendar-fill";
import {
  END_HOUR,
  HOUR_HEIGHT,
  START_HOUR,
  snapHours,
  type PositionedEvent,
} from "./week-utils";
import type { DayTint } from "../../child-day";

// ---------------------------------------------------------------------------
// Look (shared with the Schulbegleiter calendar)

export const FILL_CLASSES: Record<FillKind, string> = {
  planEntry: "bg-sky-600/70",
  planAssigned:
    "bg-[repeating-linear-gradient(135deg,rgb(2_132_199/0.45)_0_6px,rgb(255_255_255/0.9)_6px_12px)]",
  planMissing:
    "bg-[repeating-linear-gradient(135deg,rgb(239_68_68/0.5)_0_6px,rgb(255_255_255/0.9)_6px_12px)]",
  planUnassigned: "bg-sky-500/15",
  entryOnly: "bg-red-500/25",
};

/** Frame of a Stundenplan block / an entry-only box. */
export const PLAN_FRAME = "border border-sky-600/70";
export const ENTRY_ONLY_FRAME = "border border-red-500/60";
export const VERTRETUNG_MARK = "border-l-4 border-l-orange-500";

/** Day column tints: holidays green, child sick red, Vertretung orange. */
export const TINT_HEADER: Record<NonNullable<DayTint>, string> = {
  holiday: "bg-emerald-600/20",
  sick: "bg-red-500/15",
  vertretung: "bg-orange-500/20",
};
export const TINT_COLUMN: Record<NonNullable<DayTint>, string> = {
  holiday: "bg-emerald-600/[0.08]",
  sick: "bg-red-500/[0.07]",
  vertretung: "bg-orange-500/[0.08]",
};

export type LegendItem = { label: string; swatch: string };

/** Legend in three groups: the plan, deviations (red), the day. */
export const LEGEND_GROUPS: { title: string; items: LegendItem[] }[] = [
  {
    title: "Plan",
    items: [
      { label: "erfasst", swatch: FILL_CLASSES.planEntry },
      { label: "offen", swatch: cn(FILL_CLASSES.planAssigned, PLAN_FRAME) },
      {
        label: "ohne Zuweisung",
        swatch: cn(FILL_CLASSES.planUnassigned, PLAN_FRAME),
      },
    ],
  },
  {
    title: "Abweichung",
    items: [
      { label: "Minusstunden", swatch: FILL_CLASSES.planMissing },
      {
        label: "Überstunden",
        swatch: cn(FILL_CLASSES.entryOnly, ENTRY_ONLY_FRAME),
      },
    ],
  },
  {
    title: "Tag",
    items: [
      { label: "Ferien", swatch: "bg-emerald-600/40" },
      { label: "Kind krank", swatch: "bg-red-500/40" },
      { label: "Vertretung", swatch: "bg-orange-500/60" },
    ],
  },
];

export function CalendarLegend({
  groups = LEGEND_GROUPS,
}: {
  groups?: { title: string; items: LegendItem[] }[];
}) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {groups.map((g) => (
        <div
          key={g.title}
          className="flex flex-wrap items-center gap-x-2.5 gap-y-1"
        >
          <span className="font-medium text-foreground">{g.title}:</span>
          {g.items.map((i) => (
            <span
              key={i.label}
              className="flex items-center gap-1"
            >
              <span className={cn("size-2.5 shrink-0 rounded-sm", i.swatch)} />
              {i.label}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/** "−1:00" / "+0:30" chips of a box (red = deviation). */
export function DeviationChips({
  minus,
  over,
}: {
  minus: number;
  over: number;
}) {
  if (minus === 0 && over === 0) return null;
  return (
    <span className="flex flex-wrap gap-0.5">
      {minus > 0 ? (
        <span className="rounded bg-red-600 px-1 text-[10px] font-semibold text-white tabular-nums">
          −{formatMinutes(minus)}
        </span>
      ) : null}
      {over > 0 ? (
        <span className="rounded bg-red-600 px-1 text-[10px] font-semibold text-white tabular-nums">
          +{formatMinutes(over)}
        </span>
      ) : null}
    </span>
  );
}

/** Totals of a day / week: "5:00 geplant · 4:00 erfasst · −1:00 · +0:30". */
export function TotalsLine({
  planned,
  recorded,
  minus,
  over,
  compact = false,
}: {
  planned: number;
  recorded: number;
  minus: number;
  over: number;
  compact?: boolean;
}) {
  return (
    <span
      className={cn(
        "flex flex-wrap items-center gap-x-1.5 tabular-nums",
        compact ? "justify-center text-[10px]" : "text-xs",
      )}
    >
      {compact ? null : (
        <>
          <span>Geplant {formatMinutes(planned)} h</span>
          <span>· Erfasst {formatMinutes(recorded)} h</span>
        </>
      )}
      {minus > 0 ? (
        <span className="font-semibold text-red-600 dark:text-red-400">
          {compact ? "" : "· "}−{formatMinutes(minus)}
        </span>
      ) : null}
      {over > 0 ? (
        <span className="font-semibold text-red-600 dark:text-red-400">
          {compact ? "" : "· "}+{formatMinutes(over)}
        </span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Pieces

/** Background bands of a box spanning start–end, one per fill. */
export function FillLayer({
  start,
  end,
  fills,
}: {
  start: string;
  end: string;
  fills: Fill[];
}) {
  const s0 = toMin(start);
  const length = toMin(end) - s0;
  if (length <= 0) return null;
  return (
    <>
      {fills.map((f) => (
        <span
          key={f.start}
          aria-hidden
          className={cn("absolute inset-x-0", FILL_CLASSES[f.kind])}
          style={{
            top: `${((toMin(f.start) - s0) / length) * 100}%`,
            height: `${((toMin(f.end) - toMin(f.start)) / length) * 100}%`,
          }}
        />
      ))}
    </>
  );
}

export type EntryLike = Span & {
  id: string;
  userName?: string;
  signed: boolean;
  note: string | null;
};

export function EntryConfirmation({ signed }: { signed: boolean }) {
  return signed ? (
    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
      <CheckCircle2 className="size-3.5" />
      Bestätigt
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
      <Clock3 className="size-3.5" />
      Bestätigung durch SB ausstehend
    </span>
  );
}

/** Entries with confirmation and Begründung (popover and mobile list). */
export function EntryList({ entries }: { entries: EntryLike[] }) {
  if (entries.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1.5">
      {entries.map((e) => (
        <li
          key={e.id}
          className="text-xs"
        >
          <div className="flex flex-wrap items-center gap-x-1.5">
            {e.userName ? (
              <span className="font-medium">{e.userName}</span>
            ) : null}
            <span className="tabular-nums">
              Eintrag {e.start}–{e.end}
            </span>
            <span className="ml-auto">
              <EntryConfirmation signed={e.signed} />
            </span>
          </div>
          {e.note ? (
            <p className="mt-0.5 rounded bg-muted px-2 py-1 whitespace-pre-wrap">
              <span className="font-medium">Begründung: </span>
              {e.note}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function formatDuration(spans: Span[]) {
  const m = spanMinutes(spans);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")} h`;
}

/** "Minusstunden: 10:00–11:00 Uhr (1:00 h)" / "Überstunden: …". */
export function DeviationLines({
  planned,
  entries,
}: {
  planned: Span[];
  entries: Span[];
}) {
  const { minus, over } = deviations(planned, entries);
  const line = (label: string, list: Span[]) => (
    <div className="text-xs font-medium text-red-600 dark:text-red-400">
      {label}:{" "}
      <span className="tabular-nums">
        {list.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr (
        {formatDuration(list)})
      </span>
    </div>
  );
  if (minus.length === 0 && over.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5">
      {minus.length > 0 ? line("Minusstunden", minus) : null}
      {over.length > 0 ? line("Überstunden", over) : null}
    </div>
  );
}

export function slotStyle(
  ev: PositionedEvent,
  dragOffset: number | null = null,
): React.CSSProperties {
  const top = (ev.startHour - START_HOUR) * HOUR_HEIGHT;
  const height = Math.max(20, (ev.endHour - ev.startHour) * HOUR_HEIGHT);
  const width = 100 / ev.cols;
  return {
    top: top + (dragOffset ?? 0) * HOUR_HEIGHT + 3,
    height: Math.max(12, height - 6),
    left: `calc(${ev.col * width}% + 4px)`,
    width: `calc(${width}% - 8px)`,
  };
}

// ---------------------------------------------------------------------------
// Child calendar boxes

/**
 * A Stundenplan block of the child calendar: filled by Zuweisung and entries.
 * Drag moves the block on this date only; click shows details and lets the
 * block be removed for this date.
 */
export function PlanBlockBox({
  ev,
  start,
  end,
  blockStart,
  blockEnd,
  fills,
  coverersLabel,
  vertretung,
  entries,
  onMove,
  onDelete,
}: {
  ev: PositionedEvent;
  /** Box range (may include joined Überstunden). */
  start: string;
  end: string;
  /** The Stundenplan block itself (what drag moves / the popover shows). */
  blockStart: string;
  blockEnd: string;
  fills: Fill[];
  /** "Anna" / "Vertretung: Ben" / null = keine Zuweisung. */
  coverersLabel: string | null;
  vertretung: boolean;
  entries: (EntryLike & { userName: string })[];
  onMove: (newStartHour: number, newEndHour: number) => void | Promise<void>;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const justDragged = useRef(false);

  // Opens on click (after the browser moved focus to this button), never on
  // pointerdown — otherwise that focus change would close the popover again.
  function handleClick() {
    if (justDragged.current) {
      justDragged.current = false;
      return;
    }
    setOpen(true);
  }

  function handlePointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return;
    e.stopPropagation(); // no drag-to-create in the column underneath
    justDragged.current = false;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    let dragged = false;
    let lastOffset = 0;
    const minOffset = START_HOUR - ev.startHour;
    const maxOffset = END_HOUR - ev.endHour;
    const onMoveEv = (mv: PointerEvent) => {
      const dy = mv.clientY - startY;
      if (Math.abs(dy) > 4) dragged = true;
      lastOffset = Math.max(
        minOffset,
        Math.min(maxOffset, snapHours(dy / HOUR_HEIGHT)),
      );
      setDragOffset(lastOffset);
    };
    const onUpEv = () => {
      target.releasePointerCapture(e.pointerId);
      target.removeEventListener("pointermove", onMoveEv);
      target.removeEventListener("pointerup", onUpEv);
      target.removeEventListener("pointercancel", onUpEv);
      setDragOffset(null);
      justDragged.current = dragged;
      if (dragged && lastOffset !== 0) {
        // Moves the Stundenplan block, not the joined Überstunden.
        void onMove(
          toMin(blockStart) / 60 + lastOffset,
          toMin(blockEnd) / 60 + lastOffset,
        );
      }
    };
    target.addEventListener("pointermove", onMoveEv);
    target.addEventListener("pointerup", onUpEv);
    target.addEventListener("pointercancel", onUpEv);
  }

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverAnchor asChild>
        <button
          type="button"
          className={cn(
            "absolute z-10 cursor-grab overflow-hidden rounded bg-background text-left text-[11px] leading-tight hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            PLAN_FRAME,
            vertretung && VERTRETUNG_MARK,
            dragOffset !== null && "cursor-grabbing ring-2 ring-primary",
          )}
          style={slotStyle(ev, dragOffset)}
          onPointerDown={handlePointerDown}
          onClick={handleClick}
        >
          <FillLayer
            start={start}
            end={end}
            fills={fills}
          />
          <span className="relative flex flex-col items-start gap-0.5 px-1.5 py-1">
            <span className="rounded bg-background/85 px-1 font-semibold tabular-nums">
              {start}–{end}
            </span>
            <DeviationChips
              minus={minutesOf(fills, "planMissing")}
              over={minutesOf(fills, "entryOnly")}
            />
            <span className="inline-block max-w-full self-start truncate rounded bg-background/85 px-1 font-medium">
              {coverersLabel ?? "Keine Zuweisung"}
            </span>
          </span>
        </button>
      </PopoverAnchor>
      <PopoverContent
        className="w-72 p-3"
        align="start"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerDownOutside={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col gap-2 text-sm">
          <div>
            <div className="text-xs text-muted-foreground">Stundenplan</div>
            <div className="font-medium tabular-nums">
              {blockStart}–{blockEnd}
            </div>
            <div className="mt-1 text-xs">
              <span className="text-muted-foreground">Zuweisung: </span>
              {coverersLabel ?? "keine"}
            </div>
          </div>
          <DeviationLines
            planned={[{ start: blockStart, end: blockEnd }]}
            entries={entries}
          />
          {entries.length > 0 ? (
            <div className="border-t pt-2">
              <EntryList entries={entries} />
            </div>
          ) : null}
          <Button
            variant="destructive"
            size="sm"
            onClick={(e) => {
              e.preventDefault();
              setOpen(false);
              onDelete();
            }}
          >
            <Trash2 />
            Block an diesem Tag entfernen
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Recorded time outside the Stundenplan: transparent red, read-only. */
export function EntryOnlyBox({
  ev,
  start,
  end,
  entries,
  label,
}: {
  ev: PositionedEvent;
  start: string;
  end: string;
  entries: EntryLike[];
  /** Person (child calendar) or child (Schulbegleiter calendar). */
  label: string;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "absolute z-10 overflow-hidden rounded text-left text-[11px] leading-tight hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            FILL_CLASSES.entryOnly,
            ENTRY_ONLY_FRAME,
          )}
          style={slotStyle(ev)}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="flex flex-col gap-0.5 px-1.5 py-1">
            <span className="font-semibold tabular-nums">
              {start}–{end}
            </span>
            <DeviationChips
              minus={0}
              over={toMin(end) - toMin(start)}
            />
            <span className="truncate font-medium">{label}</span>
            <span className="text-[10px]">Ohne Stundenplan</span>
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-72 p-3"
        align="start"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col gap-2 text-sm">
          <div className="text-xs font-medium text-red-600 dark:text-red-400">
            Eintrag ohne Stundenplan (Überstunden)
          </div>
          <EntryList entries={entries} />
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Today

/** Day number in the header; today gets a filled circle. */
export function DayNumber({ date, today }: { date: Date; today: boolean }) {
  return (
    <span
      className={cn(
        "grid size-7 place-items-center rounded-full text-sm font-medium tabular-nums",
        today && "bg-primary font-semibold text-primary-foreground shadow-sm",
      )}
      aria-current={today ? "date" : undefined}
    >
      {date.getDate().toString().padStart(2, "0")}
    </span>
  );
}

/**
 * Current-time line across today's column. It is also the point from which
 * open Stundenplan time counts as Minusstunden.
 */
export function NowLine() {
  const now = new Date();
  const hours = now.getHours() + now.getMinutes() / 60;
  if (hours < START_HOUR || hours > END_HOUR) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 z-20 flex items-center"
      style={{ top: (hours - START_HOUR) * HOUR_HEIGHT }}
    >
      <span className="-ml-1 size-2 rounded-full bg-primary" />
      <span className="h-0.5 flex-1 bg-primary" />
    </div>
  );
}
