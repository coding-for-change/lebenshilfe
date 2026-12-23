"use client";

import { CheckCircle2, Clock3 } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { minutesInBerlin } from "@/lib/dates";
import {
  deviations,
  formatMinutes,
  spanMinutes,
  toMin,
  type DayTint,
  type Fill,
  type FillKind,
  type Span,
} from "@/lib/calendar-fill";
import {
  END_HOUR,
  HOUR_HEIGHT,
  START_HOUR,
  type PositionedEvent,
} from "./week-utils";
import { FIT_PART, useHideClipped } from "./fit-content";

// The building blocks shared by the admin calendars of a child
// (features/children) and of a Schulbegleiter (features/school-assistants):
// the look of a Stundenplan block's fill, the legend, entry lists, the boxes
// of entries outside the Stundenplan, the day number and the "now" line.
// Each feature puts its own boxes together from them.

// ---------------------------------------------------------------------------
// Look

export const FILL_CLASSES: Record<FillKind, string> = {
  planEntry: "bg-sky-600/70",
  planAssigned:
    "bg-[repeating-linear-gradient(135deg,rgb(2_132_199/0.45)_0_6px,rgb(255_255_255/0.9)_6px_12px)]",
  planMissing:
    "bg-[repeating-linear-gradient(135deg,rgb(239_68_68/0.5)_0_6px,rgb(255_255_255/0.9)_6px_12px)]",
  planUnassigned: "bg-sky-500/15",
  entryOnly: "bg-red-500/25",
  greyedOut: "bg-gray-400/40",
};

/** Frame of a Stundenplan block / an entry-only box. */
export const PLAN_FRAME = "border border-sky-600/70";
export const GREYED_OUT_FRAME = "border border-gray-400/70";
export const ENTRY_ONLY_FRAME = "border border-red-500/60";
export const VERTRETUNG_MARK = "border-l-4 border-l-orange-500";

/** Day column tints: holidays green, sick red, Vertretung orange. */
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
  ...rest
}: {
  minus: number;
  over: number;
} & Partial<typeof FIT_PART>) {
  if (minus === 0 && over === 0) return null;
  return (
    <span
      {...rest}
      className="flex flex-wrap gap-0.5"
    >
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

/**
 * The red "!" of a box with something off (child calendar): the details
 * are in its popover. In a narrow box it stays when the time has to go.
 */
export function DeviationAlert({
  className,
  ...fit
}: { className?: string } & Partial<typeof FIT_PART>) {
  return (
    <span
      {...fit}
      role="img"
      aria-label="Abweichung"
      title="Abweichung – Details beim Anklicken"
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-full bg-red-600 text-[10px] font-bold leading-none text-white",
        className,
      )}
    >
      !
    </span>
  );
}

/**
 * The red line of a box's details for time recorded outside the
 * Stundenplan: "Nicht geplant: 12:00–13:00 Uhr (1:00 h)". Planned time
 * without an entry is named per Schulbegleiter instead ("Ohne Eintrag von
 * …", child calendar).
 */
export function FillDeviationLines({ fills }: { fills: Fill[] }) {
  const unplanned = fills
    .filter((f) => f.kind === "entryOnly")
    .map((f) => ({ start: f.start, end: f.end }));
  if (unplanned.length === 0) return null;
  return (
    <div className="text-xs font-medium text-red-600 dark:text-red-400">
      Nicht geplant:{" "}
      <span className="tabular-nums">
        {unplanned.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr (
        {formatDuration(unplanned)})
      </span>
    </div>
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
  /** An indirect service (child calendar): labelled, its note is the reason. */
  indirect?: boolean;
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
              {e.indirect ? "Indirekte Leistung" : "Eintrag"} {e.start}–{e.end}
            </span>
            <span className="ml-auto">
              <EntryConfirmation signed={e.signed} />
            </span>
          </div>
          {e.note ? (
            <p className="mt-0.5 rounded bg-muted px-2 py-1 whitespace-pre-wrap">
              <span className="font-medium">
                {e.indirect ? "Grund: " : "Begründung: "}
              </span>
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
// Boxes

/** Recorded time outside the Stundenplan: transparent red, read-only. */
export function EntryOnlyBox({
  ev,
  start,
  end,
  entries,
  label,
  alertOnly = false,
}: {
  ev: PositionedEvent;
  start: string;
  end: string;
  entries: EntryLike[];
  /** Person (child calendar) or child (Schulbegleiter calendar). */
  label: string;
  /** A red "!" instead of the "+1:00" chip (child calendar). */
  alertOnly?: boolean;
}) {
  const allIndirect =
    entries.length > 0 && entries.every((e) => e.indirect === true);
  const kind = allIndirect ? "Indirekte Leistung" : "Ohne Stundenplan";
  const boxRef = useHideClipped<HTMLButtonElement>();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          ref={boxRef}
          type="button"
          aria-label={`${kind} ${start}–${end}, ${label}`}
          className={cn(
            "absolute z-10 flex flex-col overflow-hidden rounded text-left text-[11px] leading-tight hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            FILL_CLASSES.entryOnly,
            ENTRY_ONLY_FRAME,
          )}
          style={slotStyle(ev)}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="flex flex-col gap-0.5 px-1.5 py-1">
            <span className="flex items-center justify-between gap-1">
              <span
                {...FIT_PART}
                className="min-w-0 overflow-hidden font-semibold whitespace-nowrap tabular-nums"
              >
                {start}–{end}
              </span>
              {alertOnly ? (
                <DeviationAlert
                  {...FIT_PART}
                  className="ml-auto"
                />
              ) : null}
            </span>
            {alertOnly ? null : (
              <DeviationChips
                {...FIT_PART}
                minus={0}
                over={toMin(end) - toMin(start)}
              />
            )}
            <span
              {...FIT_PART}
              className="font-medium whitespace-nowrap"
            >
              {label}
            </span>
            <span
              {...FIT_PART}
              className="text-[10px] whitespace-nowrap"
            >
              {kind}
            </span>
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
            {allIndirect
              ? "Indirekte Leistung außerhalb des Stundenplans"
              : "Eintrag ohne Stundenplan (Überstunden)"}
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
export function DayNumber({
  isoDate,
  today,
}: {
  isoDate: string;
  today: boolean;
}) {
  return (
    <span
      className={cn(
        "grid size-7 place-items-center rounded-full text-sm font-medium tabular-nums",
        today && "bg-primary font-semibold text-primary-foreground shadow-sm",
      )}
      aria-current={today ? "date" : undefined}
    >
      {isoDate.slice(8, 10)}
    </span>
  );
}

/**
 * Current-time line across today's column. It is also the point from which
 * open Stundenplan time counts as Minusstunden.
 */
export function NowLine() {
  const hours = minutesInBerlin() / 60;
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
