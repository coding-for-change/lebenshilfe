"use client";

import {
  ArrowLeftRight,
  Bed,
  CheckCircle2,
  Clock3,
  Thermometer,
  TreePalm,
  type LucideIcon,
} from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { minutesInBerlin } from "@/lib/dates";
import type { PartlyOutside } from "@/lib/assignments";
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
//
// Colours and marks (decided 2026-12-24, always on): blue is the plan;
// Überstunden violet with "+", Minusstunden violet hatched with "−"; a sick
// child pink, a sick Schulbegleiter warm grey (stone); holidays green,
// Vertretungen orange. Each day kind has an icon too, and time without
// Zuweisung a "!", so nothing rests on colour alone.

// ---------------------------------------------------------------------------
// Look

export const FILL_CLASSES: Record<FillKind, string> = {
  planEntry: "bg-sky-600/70",
  planAssigned:
    "bg-[repeating-linear-gradient(135deg,rgb(2_132_199/0.45)_0_6px,rgb(255_255_255/0.9)_6px_12px)]",
  planMissing:
    "bg-[repeating-linear-gradient(135deg,rgb(124_58_237/0.7)_0_6px,rgb(255_255_255/0.9)_6px_12px)]",
  planUnassigned: "bg-sky-500/15",
  entryOnly: "bg-violet-500/35",
  greyedOut: "bg-stone-400/50",
};

/** The mark of a deviation's fill: "+" Überstunden, "−" Minusstunden. */
export const FILL_MARKS: Partial<Record<FillKind, string>> = {
  planMissing: "−",
  entryOnly: "+",
};

/** Frame of a Stundenplan block / an entry-only box. */
export const PLAN_FRAME = "border border-sky-600/70";
export const GREYED_OUT_FRAME = "border border-stone-500/85";
export const ENTRY_ONLY_FRAME = "border border-violet-600/70";
export const VERTRETUNG_MARK = "border-l-4 border-l-orange-500";
/** A ghost: the weekly plan where the day differs (dashed, faint). */
export const GHOST_FRAME =
  "border border-dashed border-sky-700/60 bg-background/40";

/** Day column tints: holidays green, a sick child pink, Vertretung orange. */
export const TINT_HEADER: Record<NonNullable<DayTint>, string> = {
  holiday: "bg-emerald-600/20",
  sick: "bg-pink-500/20",
  sbSick: "bg-stone-400/30",
  vertretung: "bg-orange-500/20",
};
export const TINT_COLUMN: Record<NonNullable<DayTint>, string> = {
  holiday: "bg-emerald-600/[0.08]",
  sick: "bg-pink-500/[0.08]",
  sbSick: "bg-stone-400/[0.12]",
  vertretung: "bg-orange-500/[0.08]",
};

/** The chips of a day head, one look per kind, the same in both calendars. */
export const DAY_CHIPS = {
  holiday: {
    icon: TreePalm,
    label: "Ferien",
    className:
      "bg-emerald-700/15 text-emerald-950 dark:text-emerald-100 border-emerald-700/30",
  },
  childSick: {
    icon: Thermometer,
    label: "Kind krank",
    className:
      "bg-pink-500/20 text-pink-950 dark:text-pink-100 border-pink-600/40",
  },
  sbSick: {
    icon: Bed,
    label: "Schulbegleiter krank",
    className:
      "bg-stone-400/30 text-stone-900 dark:text-stone-100 border-stone-500/50",
  },
  vertretung: {
    icon: ArrowLeftRight,
    label: "Vertretung",
    className:
      "bg-orange-500/15 text-orange-950 dark:text-orange-100 border-orange-500/40",
  },
} satisfies Record<
  string,
  { icon: LucideIcon; label: string; className: string }
>;

export type DayChipKind = keyof typeof DAY_CHIPS;

/**
 * A chip of a day head: its icon and a short text (`text`, e.g. a child's
 * name); the full wording goes to the tooltip and screen readers (`title`).
 */
export function DayChip({
  kind,
  text,
  title,
  className,
}: {
  kind: DayChipKind;
  text?: string;
  title: string;
  className?: string;
}) {
  const { icon: Icon, label, className: look } = DAY_CHIPS[kind];
  return (
    <span
      title={title}
      className={cn(
        "flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-tight",
        look,
        className,
      )}
    >
      <Icon
        aria-hidden
        className="size-3 shrink-0"
      />
      <span className="sr-only">{title}</span>
      <span
        aria-hidden
        className="min-w-0 truncate"
      >
        {text ?? label}
      </span>
    </span>
  );
}

export type LegendItem = {
  label: string;
  swatch: string;
  /** "+", "−" or "!" inside the swatch. */
  mark?: string;
  /** The icon of a day kind, next to its swatch. */
  icon?: LucideIcon;
};

/** Legend in three groups: the plan, deviations (violet), the day. */
export const LEGEND_GROUPS: { title: string; items: LegendItem[] }[] = [
  {
    title: "Plan",
    items: [
      { label: "erfasst", swatch: FILL_CLASSES.planEntry },
      { label: "offen", swatch: cn(FILL_CLASSES.planAssigned, PLAN_FRAME) },
      {
        label: "ohne Zuweisung",
        swatch: cn(FILL_CLASSES.planUnassigned, PLAN_FRAME),
        mark: "!",
      },
    ],
  },
  {
    title: "Abweichung",
    items: [
      { label: "Minusstunden", swatch: FILL_CLASSES.planMissing, mark: "−" },
      {
        label: "Überstunden",
        swatch: cn(FILL_CLASSES.entryOnly, ENTRY_ONLY_FRAME),
        mark: "+",
      },
    ],
  },
  {
    title: "Tag",
    items: [
      {
        label: "Ferien",
        swatch: DAY_CHIPS.holiday.className,
        icon: DAY_CHIPS.holiday.icon,
      },
      {
        label: "Kind krank",
        swatch: DAY_CHIPS.childSick.className,
        icon: DAY_CHIPS.childSick.icon,
      },
      {
        label: "Schulbegleiter krank",
        swatch: cn(FILL_CLASSES.greyedOut, GREYED_OUT_FRAME),
        icon: DAY_CHIPS.sbSick.icon,
      },
      {
        label: "Vertretung",
        swatch: DAY_CHIPS.vertretung.className,
        icon: DAY_CHIPS.vertretung.icon,
      },
    ],
  },
];

/** The same legend in both calendars. */
export function CalendarLegend() {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {LEGEND_GROUPS.map((g) => (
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
              <span
                aria-hidden
                className={cn(
                  "grid size-3.5 shrink-0 place-items-center rounded-sm border text-[10px] font-bold leading-none text-foreground",
                  i.swatch,
                )}
              >
                {i.icon ? <i.icon className="size-2.5" /> : i.mark}
              </span>
              {i.label}
            </span>
          ))}
        </div>
      ))}
    </div>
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
 * The outlined "!" in the plan's frame, the legend's mark of time without
 * Zuweisung; also on a Zuweisung partly outside the Stundenplan. Its words
 * are in the label of what it marks.
 */
export function OutlinedMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-3.5 shrink-0 place-items-center rounded-sm border bg-background text-[9px] leading-none font-bold text-foreground",
        PLAN_FRAME,
        className,
      )}
    >
      !
    </span>
  );
}

/** What labels and tooltips add for a Zuweisung partly outside the plan. */
export const PARTLY_OUTSIDE = "teilweise außerhalb des Stundenplans";

/**
 * The details of a Zuweisung partly outside the Stundenplan (shortened
 * later), one line per window: "Teilweise außerhalb des Stundenplans:
 * Zuweisung 08:00–13:00 Uhr – nicht geplant: 12:00–13:00 Uhr".
 */
export function PartlyOutsideLines({ list }: { list: PartlyOutside[] }) {
  if (list.length === 0) return null;
  const times = (spans: Span[]) =>
    spans.map((s) => `${s.start}–${s.end}`).join(", ");
  return (
    <div className="flex flex-col gap-0.5">
      {list.map((p) => (
        <p
          key={`${p.window.start}-${p.window.end}`}
          className="flex items-start gap-1 text-xs"
        >
          <OutlinedMark className="mt-px" />
          <span>
            <span className="font-medium">
              Teilweise außerhalb des Stundenplans:
            </span>{" "}
            <span className="tabular-nums">
              Zuweisung {times([p.window])} Uhr – nicht geplant:{" "}
              {times(p.outside)} Uhr
            </span>
          </span>
        </p>
      ))}
    </div>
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
    <div className="text-xs font-medium text-violet-700 dark:text-violet-300">
      Nicht geplant (+):{" "}
      <span className="tabular-nums">
        {unplanned.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr (
        {formatDuration(unplanned)})
      </span>
    </div>
  );
}

/** Totals of a week: "5:00 geplant · 4:00 erfasst · −1:00 · +0:30". */
export function TotalsLine({
  planned,
  recorded,
  minus,
  over,
}: {
  planned: number;
  recorded: number;
  minus: number;
  over: number;
}) {
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-xs tabular-nums">
      <span>Geplant {formatMinutes(planned)} h</span>
      <span>· Erfasst {formatMinutes(recorded)} h</span>
      {minus > 0 ? (
        <span className="font-semibold text-violet-700 dark:text-violet-300">
          · −{formatMinutes(minus)}
        </span>
      ) : null}
      {over > 0 ? (
        <span className="font-semibold text-violet-700 dark:text-violet-300">
          · +{formatMinutes(over)}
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
          className={cn(
            "absolute inset-x-0 overflow-hidden",
            FILL_CLASSES[f.kind],
          )}
          style={{
            top: `${((toMin(f.start) - s0) / length) * 100}%`,
            height: `${((toMin(f.end) - toMin(f.start)) / length) * 100}%`,
          }}
        >
          {FILL_MARKS[f.kind] ? (
            <span className="absolute right-0.5 bottom-0 text-[11px] leading-none font-bold text-violet-950 dark:text-violet-100">
              {FILL_MARKS[f.kind]}
            </span>
          ) : null}
        </span>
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

/**
 * Whether the entry carries the Schulbegleiter's signature (decided by the
 * developer 2026-12-24: say what it is, not "Bestätigt").
 */
export function EntryConfirmation({ signed }: { signed: boolean }) {
  return signed ? (
    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
      <CheckCircle2 className="size-3.5" />
      Unterschrieben
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
      <Clock3 className="size-3.5" />
      Unterschrift ausstehend
    </span>
  );
}

/**
 * Entries with their signature and Begründung (popover and mobile list). With
 * `onDelete`, each has a "Löschen" button (the admin's soft delete: it can
 * be restored in the child's history).
 */
export function EntryList({
  entries,
  onDelete,
}: {
  entries: EntryLike[];
  onDelete?: (entry: EntryLike) => void;
}) {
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
            {onDelete ? (
              <button
                type="button"
                className="rounded px-1 font-medium text-destructive underline-offset-2 hover:underline"
                aria-label={`Eintrag ${e.start}–${e.end}${e.userName ? ` von ${e.userName}` : ""} löschen`}
                onClick={() => onDelete(e)}
              >
                Löschen
              </button>
            ) : null}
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
    <div className="text-xs font-medium text-violet-700 dark:text-violet-300">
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
      {minus.length > 0 ? line("Minusstunden (−)", minus) : null}
      {over.length > 0 ? line("Überstunden (+)", over) : null}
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
  alert = false,
  onDelete,
}: {
  ev: PositionedEvent;
  start: string;
  end: string;
  entries: EntryLike[];
  /** Person (child calendar) or child (Schulbegleiter calendar). */
  label: string;
  /** With the red "!" (child calendar). */
  alert?: boolean;
  /** Each entry gets "Löschen" (see EntryList). */
  onDelete?: (entry: EntryLike) => void;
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
              <span
                aria-hidden
                className="font-bold text-violet-950 dark:text-violet-100"
              >
                +
              </span>
              {alert ? (
                <DeviationAlert
                  {...FIT_PART}
                  className="ml-auto"
                />
              ) : null}
            </span>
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
          <div className="text-xs font-medium text-violet-700 dark:text-violet-300">
            {allIndirect
              ? "Indirekte Leistung außerhalb des Stundenplans"
              : "Eintrag ohne Stundenplan (Überstunden, +)"}
          </div>
          <EntryList
            entries={entries}
            onDelete={onDelete}
          />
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
