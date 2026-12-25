"use client";

import {
  ArrowLeftRight,
  Bed,
  CheckCircle2,
  Clock3,
  RotateCcw,
  Thermometer,
  TreePalm,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { minutesInBerlin } from "@/lib/dates";
import {
  formatMinutes,
  spanMinutes,
  toMin,
  type DayTint,
  type Fill,
  type FillKind,
  type Span,
  unionSpans,
} from "@/lib/calendar-fill";
import { HOUR_HEIGHT, type PositionedEvent } from "./week-utils";
import { hourTop, useHourRange, type HourRange } from "./visible-hours";
import { FIT_NAME, FIT_PART, useHideClipped } from "./fit-content";

// The building blocks shared by the admin calendars of a child
// (features/children) and of a Schulbegleiter (features/school-assistants):
// the look of a Stundenplan block's fill, the legend, entry lists, the boxes
// of entries outside the Stundenplan, the day number and the "now" line.
// Each feature puts its own boxes together from them.
//
// Colours and marks (reworked 2026-12-25; the colours are in globals.css):
// a block is pale with dark text, and the rail on its left edge says what
// happened: outlined = planned, filled = recorded, hatched = no entry, wide =
// Überstunden, light grey = Schulbegleiter sick. Slate is the plan, amber
// what to check, sky a Vertretung, rose a sick child, stone a sick
// Schulbegleiter, green the holidays. Words or a mark (see BADGES) say the
// same, so nothing rests on colour alone; one mark per meaning.

// ---------------------------------------------------------------------------
// Look

export const FILL_CLASSES: Record<FillKind, string> = {
  planEntry: "bg-cal-plan",
  planAssigned: "border-2 border-cal-plan bg-background",
  planMissing:
    "border border-cal-check bg-[repeating-linear-gradient(135deg,var(--color-cal-check)_0_3px,white_3px_6px)]",
  planUnassigned: "border border-dashed border-cal-check bg-background",
  entryOnly: "bg-cal-check",
  // Light, so that it is not taken for the dark slate of recorded time.
  greyedOut: "border border-stone-500 bg-stone-300",
};

/** Frame of a Stundenplan block / an entry-only box. */
export const PLAN_FRAME = "border border-cal-plan/25 bg-cal-plan-soft";
export const GREYED_OUT_FRAME = "border border-stone-300 bg-stone-100";
export const ENTRY_ONLY_FRAME = "border border-cal-check/30 bg-cal-check-soft";
/** Time nobody is assigned to: a gap in the plan. */
export const OPEN_FRAME = "border border-dashed border-cal-check bg-background";
/** A ghost: the weekly plan where the day differs (dashed, faint). */
export const GHOST_FRAME =
  "border border-dashed border-cal-plan/50 bg-background/40";

/** Day column tints: holidays green, a sick child rose, Vertretung sky. */
export const TINT_HEADER: Record<NonNullable<DayTint>, string> = {
  holiday: "bg-emerald-600/10",
  sick: "bg-rose-500/10",
  sbSick: "bg-stone-400/20",
  vertretung: "bg-cal-standin/10",
};
export const TINT_COLUMN: Record<NonNullable<DayTint>, string> = {
  holiday: "bg-emerald-600/[0.06]",
  sick: "bg-rose-500/[0.06]",
  sbSick: "bg-stone-400/[0.12]",
  vertretung: "bg-transparent",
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
      "bg-rose-500/10 text-rose-900 dark:text-rose-100 border-rose-500/30",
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
    className: "bg-cal-standin/10 text-cal-standin border-cal-standin/30",
  },
} satisfies Record<
  string,
  { icon: LucideIcon; label: string; className: string }
>;

export type DayChipKind = keyof typeof DAY_CHIPS;

type BadgeLook = {
  label: string;
  className: string;
  glyph?: string;
  icon?: LucideIcon;
};

/**
 * The marks in calendar blocks and the legend (decided by the developer
 * 2026-12-24): a solid circle with a white glyph, never red, each colour at
 * least 4.5:1 against white (in brackets). One mark per meaning.
 */
export const BADGES = {
  /** amber (5.0:1) */
  minus: { label: "Minusstunden", glyph: "−", className: "bg-cal-check" },
  plus: { label: "Überstunden", glyph: "+", className: "bg-cal-check" },
  unassigned: {
    label: "ohne Zuweisung",
    glyph: "!",
    className: "bg-cal-check",
  },
  /** slate-600 (7.6:1) */
  ghost: {
    label: "normalerweise eingeteilt",
    icon: RotateCcw,
    className: "bg-cal-plan",
  },
  /** sky-700 (5.9:1) */
  vertretung: {
    label: "Vertretung",
    icon: ArrowLeftRight,
    className: "bg-cal-standin",
  },
  /** stone-600 (7.6:1) */
  sbSick: {
    label: "Schulbegleiter krank",
    icon: Bed,
    className: "bg-stone-600",
  },
  /** amber (5.0:1); decided 2026-12-25 */
  sickEntry: {
    label: "Eintrag trotz Krankmeldung",
    icon: TriangleAlert,
    className: "bg-cal-check",
  },
} satisfies Record<string, BadgeLook>;

export type BadgeKind = keyof typeof BADGES;

/** The size of every mark, in the blocks and in the legend (16 px). */
export const BADGE_SIZE = "size-4";

/**
 * A mark (see BADGES). Inside a labelled button it is only seen: the
 * button's label names it, its tooltip (`title`) too. With `labelled` it is
 * an image with a name of its own.
 */
export function Badge({
  kind,
  title,
  labelled = false,
  className,
}: {
  kind: BadgeKind;
  /** The tooltip; the mark's meaning by default. */
  title?: string;
  /** Named for screen readers (role img), when no label around names it. */
  labelled?: boolean;
  className?: string;
}) {
  const badge: BadgeLook = BADGES[kind];
  const Icon = badge.icon;
  return (
    <span
      {...(labelled
        ? { role: "img", "aria-label": title ?? badge.label }
        : { "aria-hidden": true })}
      title={title ?? badge.label}
      data-badge={kind}
      className={cn(
        "grid shrink-0 place-items-center rounded-full text-[11px] leading-none font-bold text-white",
        BADGE_SIZE,
        badge.className,
        className,
      )}
    >
      {Icon ? (
        <Icon
          aria-hidden
          className="size-2.5"
          strokeWidth={2.75}
        />
      ) : (
        badge.glyph
      )}
    </span>
  );
}

/** The colour of a mark's words in a block (see Notes). */
const NOTE_TEXT: Record<BadgeKind, string> = {
  minus: "text-cal-check-text",
  plus: "text-cal-check-text",
  unassigned: "text-cal-check-text",
  ghost: "text-muted-foreground",
  vertretung: "text-cal-standin",
  sbSick: "text-stone-600",
  sickEntry: "text-cal-check-text",
};

export type Note = { kind: BadgeKind; text: string };

/**
 * A block's marks in words, one per line ("− 0:45 ohne Eintrag"), where it
 * has room for them (`fitsNotes`); otherwise it shows the marks (Badges).
 * With `whole` a text that would be cut short is left out, and its sign
 * stands alone (blocks side by side: "− 2:25" or "−", never "− 2:…").
 */
export function Notes({
  notes,
  whole = false,
}: {
  notes: Note[];
  whole?: boolean;
}) {
  return notes.map((n) => {
    const { glyph, icon: Icon }: BadgeLook = BADGES[n.kind];
    return (
      <span
        key={n.kind}
        data-note={n.kind}
        className={cn(
          "flex min-w-0 items-center gap-1 text-xs leading-4 font-medium",
          NOTE_TEXT[n.kind],
        )}
      >
        {Icon ? (
          <Icon
            aria-hidden
            className="size-3 shrink-0"
          />
        ) : (
          <span aria-hidden>{glyph}</span>
        )}
        <span
          {...(whole ? FIT_PART : {})}
          className="min-w-0 truncate"
        >
          {n.text}
        </span>
      </span>
    );
  });
}

/** Whether a block this long has room for its name, time and `lines` notes. */
export const fitsNotes = (span: Span, lines: number, head = 40) =>
  ((toMin(span.end) - toMin(span.start)) / 60) * HOUR_HEIGHT >=
  head + 8 + lines * 16;

/** Marks side by side, e.g. in a section's top-right corner. */
export function Badges({
  kinds,
  titles,
  className,
}: {
  kinds: BadgeKind[];
  /** A tooltip per kind, where it says more than the meaning. */
  titles?: Partial<Record<BadgeKind, string>>;
  className?: string;
}) {
  if (kinds.length === 0) return null;
  return (
    <span className={cn("flex shrink-0 items-center gap-0.5", className)}>
      {kinds.map((k) => (
        <Badge
          key={k}
          kind={k}
          title={titles?.[k]}
        />
      ))}
    </span>
  );
}

/** What a label adds for marks: ", Minusstunden, Vertretung". */
export const badgeWords = (kinds: BadgeKind[]) =>
  kinds.map((k) => `, ${BADGES[k].label}`).join("");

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

/**
 * A name with its times in a chip of a day head: the name is cut short where
 * it is too long, the times go to a second line rather than out of sight.
 */
export function ChipText({
  name,
  times,
  className,
}: {
  name: string;
  times?: string | null;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn("flex min-w-0 flex-1 flex-wrap gap-x-1", className)}
    >
      <span className="max-w-full min-w-0 truncate">{name}</span>
      {times ? (
        <span className="whitespace-nowrap tabular-nums">{times}</span>
      ) : null}
    </span>
  );
}

/**
 * An item of the legend: a small copy of what the calendar draws, built from
 * the same constants (decided by the developer 2026-12-24: never a colour of
 * its own).
 */
export type LegendItem = {
  label: string;
  /** The fill and frame of a block it explains. */
  swatch?: string;
  /** The mark it explains (see BADGES). */
  badge?: BadgeKind;
  /** The chip of a day head it explains (see DAY_CHIPS); it names itself. */
  chip?: DayChipKind;
};

/** Legend in three groups: the plan, deviations (amber), the day. */
export const LEGEND_GROUPS: { title: string; items: LegendItem[] }[] = [
  {
    title: "Plan",
    items: [
      { label: "erfasst", swatch: FILL_CLASSES.planEntry },
      { label: "geplant", swatch: FILL_CLASSES.planAssigned },
      {
        label: "ohne Zuweisung",
        swatch: FILL_CLASSES.planUnassigned,
        badge: "unassigned",
      },
    ],
  },
  {
    title: "Abweichung",
    items: [
      {
        label: "Minusstunden",
        swatch: FILL_CLASSES.planMissing,
        badge: "minus",
      },
      {
        label: "Überstunden",
        swatch: cn("w-3", FILL_CLASSES.entryOnly),
        badge: "plus",
      },
      { label: "Eintrag trotz Krankmeldung", badge: "sickEntry" },
    ],
  },
  {
    title: "Tag",
    items: [
      // Seen as the chip in the day head (and the column's tint).
      { label: "Ferien", chip: "holiday" },
      { label: "Kind krank", chip: "childSick" },
      // Seen on the blocks: grey, with the bed.
      {
        label: "Schulbegleiter krank",
        swatch: FILL_CLASSES.greyedOut,
        badge: "sbSick",
      },
      { label: "Vertretung", badge: "vertretung" },
    ],
  },
];

/**
 * The same legend in both calendars (decided by the developer 2026-12-24:
 * larger, labels in the text colour), each group on its own line. An item
 * never breaks from its mark.
 * Only the child's calendar shows time "ohne Zuweisung" and marks an entry
 * recorded while sick: a Schulbegleiter's leaves both out (`childMarks`).
 */
export function CalendarLegend({
  childMarks = true,
}: {
  childMarks?: boolean;
}) {
  return (
    <div className="flex flex-col gap-y-2 text-sm text-foreground">
      {LEGEND_GROUPS.map((g) => (
        <div
          key={g.title}
          className="flex flex-wrap items-center gap-x-4 gap-y-1.5"
        >
          <span className="font-semibold">{g.title}:</span>
          {g.items
            .filter(
              (i) =>
                childMarks ||
                (i.badge !== "unassigned" && i.badge !== "sickEntry"),
            )
            .map((i) => (
              <span
                key={i.label}
                data-legend-item=""
                className="flex items-center gap-1.5 whitespace-nowrap"
              >
                {i.swatch ? (
                  <span
                    aria-hidden
                    data-legend-swatch=""
                    className={cn("h-5 w-2 shrink-0 rounded-[2px]", i.swatch)}
                  />
                ) : null}
                {i.badge ? <Badge kind={i.badge} /> : null}
                {i.chip ? (
                  <DayChip
                    kind={i.chip}
                    title={i.label}
                    className="w-auto text-xs"
                  />
                ) : (
                  i.label
                )}
              </span>
            ))}
        </div>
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
    <div className="text-xs font-medium text-cal-check-text">
      Nicht geplant (+):{" "}
      <span className="tabular-nums">
        {unplanned.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr (
        {formatDuration(unplanned)})
      </span>
    </div>
  );
}

/** Totals of a week: "Geplant 5:00 h · Erfasst 4:00 h · Ohne Eintrag 1:00 h". */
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
        <span className="font-semibold text-cal-check-text">
          · Ohne Eintrag {formatMinutes(minus)} h
        </span>
      ) : null}
      {over > 0 ? (
        <span className="font-semibold text-cal-check-text">
          · Überstunden {formatMinutes(over)} h
        </span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Pieces

/**
 * The rail of a box spanning start–end, one piece per fill: 8 px on its left
 * edge, 12 px for time recorded outside the Stundenplan.
 */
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
            "absolute left-0 rounded-[2px]",
            f.kind === "entryOnly" ? "w-3" : "w-2",
            FILL_CLASSES[f.kind],
          )}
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
  /** A Vertretung they reported themselves (child calendar). */
  reported?: boolean;
  /** Recorded while reported sick (child calendar). */
  whileSick?: true;
};

/**
 * What is special about a time's entries, in words: who reported a
 * Vertretung themselves, and, to check, who recorded although reported sick
 * (decided by the developer 2026-12-25).
 */
export function EntryRemarks({ entries }: { entries: EntryLike[] }) {
  return (
    <>
      {entries
        .filter((e) => e.reported)
        .map((e) => (
          <div
            key={`reported:${e.id}`}
            className="flex items-start gap-1 text-xs font-medium text-cal-standin"
          >
            <Badge kind="vertretung" />
            <span>
              Vertretung selbst gemeldet: {e.userName},{" "}
              <span className="tabular-nums">
                {e.start}–{e.end} Uhr
              </span>
            </span>
          </div>
        ))}
      {entries
        .filter((e) => e.whileSick)
        .map((e) => (
          <div
            key={`sick:${e.id}`}
            className="flex items-start gap-1 text-xs font-medium text-cal-check-text"
          >
            <Badge kind="sickEntry" />
            <span>
              {e.userName} ist krank gemeldet, hat aber einen Eintrag{" "}
              <span className="tabular-nums">
                {e.start}–{e.end} Uhr
              </span>
            </span>
          </div>
        ))}
    </>
  );
}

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
    <span className="inline-flex items-center gap-1 text-cal-check-text">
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
          <div className="flex items-start gap-x-1.5">
            {/* Whose and when may take two lines; the rest stays together. */}
            <span className="flex min-w-0 flex-1 flex-wrap gap-x-1.5">
              {e.userName ? (
                <span className="font-medium">{e.userName}</span>
              ) : null}
              <span className="tabular-nums">
                {e.indirect ? "Indirekte Leistung" : "Eintrag"} {e.start}–
                {e.end}
              </span>
            </span>
            <span className="shrink-0">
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
export function DeviationLines({ fills }: { fills: Fill[] }) {
  // From the rail's own parts, so the words and the rail always agree.
  const of = (kind: FillKind) =>
    unionSpans(fills.filter((f) => f.kind === kind));
  const minus = of("planMissing");
  const over = of("entryOnly");
  const line = (label: string, list: Span[]) => (
    <div className="text-xs font-medium text-cal-check-text">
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

/** Where an event sits in a day column that shows `range` (useHourRange). */
export function slotStyle(
  ev: PositionedEvent,
  range: HourRange,
  dragOffset: number | null = null,
): React.CSSProperties {
  const top = hourTop(ev.startHour, range);
  const height = Math.max(20, (ev.endHour - ev.startHour) * HOUR_HEIGHT);
  const width = 100 / ev.cols;
  return {
    top: top + (dragOffset ?? 0) * HOUR_HEIGHT + 1,
    height: Math.max(12, height - 2),
    left: `calc(${ev.col * width}% + 3px)`,
    width: `calc(${width}% - 6px)`,
  };
}

/** A block of the week grid: its place, and its text beside the rail. */
export const BLOCK_TEXT =
  "absolute flex flex-col overflow-hidden rounded py-1 pr-1 pl-[15px] text-left text-xs leading-[18px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

// ---------------------------------------------------------------------------
// Boxes

/** Recorded time outside the Stundenplan: pale amber, read-only. */
export function EntryOnlyBox({
  ev,
  start,
  end,
  entries,
  label,
  onDelete,
  children,
}: {
  ev: PositionedEvent;
  start: string;
  end: string;
  entries: EntryLike[];
  /** Person (child calendar) or child (Schulbegleiter calendar). */
  label: string;
  /** Each entry gets "Löschen" (see EntryList). */
  onDelete?: (entry: EntryLike) => void;
  /** Below the entries in the details, such as a link. */
  children?: React.ReactNode;
}) {
  const allIndirect =
    entries.length > 0 && entries.every((e) => e.indirect === true);
  const kind = allIndirect ? "Indirekte Leistung" : "Ohne Stundenplan";
  const boxRef = useHideClipped<HTMLButtonElement>();
  const range = useHourRange();
  // Room for a second line beside the name.
  const long = fitsNotes({ start, end }, 1, 18);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          ref={boxRef}
          type="button"
          aria-label={`${kind} ${start}–${end}, ${label}, Überstunden`}
          className={cn(
            BLOCK_TEXT,
            "z-10 hover:brightness-[0.98]",
            // One line, close to the edges, with room for the mark.
            !long && "py-0 pr-6",
            ENTRY_ONLY_FRAME,
          )}
          style={slotStyle(ev, range)}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <FillLayer
            start={start}
            end={end}
            fills={[{ start, end, kind: "entryOnly" }]}
          />
          <span
            {...FIT_NAME}
            className={cn(
              "shrink-0 truncate text-[13px] font-semibold",
              long ? "leading-[18px]" : "leading-4",
            )}
          >
            {label}
          </span>
          {/* A short box says what it is before its time, which its place in
              the grid shows as well. */}
          <span
            className={cn(
              "flex min-w-0 shrink-0 flex-col",
              !fitsNotes({ start, end }, 1) && "flex-col-reverse",
            )}
          >
            <span
              {...FIT_PART}
              className="whitespace-nowrap tabular-nums"
            >
              {start}–{end}
            </span>
            {long ? <Notes notes={[{ kind: "plus", text: kind }]} /> : null}
          </span>
          {long ? null : (
            <Badge
              kind="plus"
              className="absolute top-0 right-1"
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-80 p-3"
        align="start"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col gap-2 text-sm">
          <div>
            <div className="font-medium">{label}</div>
            <div className="text-xs text-muted-foreground">
              {allIndirect
                ? "Indirekte Leistung außerhalb des Stundenplans"
                : "Eintrag ohne Stundenplan"}
            </div>
          </div>
          <DeviationLines fills={[{ start, end, kind: "entryOnly" }]} />
          <EntryRemarks entries={entries} />
          <EntryList
            entries={entries}
            onDelete={onDelete}
          />
          {children}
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
      {Number(isoDate.slice(8, 10))}
    </span>
  );
}

/**
 * Current-time line across today's column. It is also the point from which
 * open Stundenplan time counts as Minusstunden.
 */
export function NowLine() {
  const range = useHourRange();
  const hours = minutesInBerlin() / 60;
  if (hours < range.start || hours > range.end) return null;
  return (
    <div
      aria-hidden
      data-now-line=""
      className="pointer-events-none absolute inset-x-0 z-20 flex items-center"
      style={{ top: hourTop(hours, range) }}
    >
      <span className="-ml-1 size-2 rounded-full bg-primary" />
      <span className="h-0.5 flex-1 bg-primary" />
    </div>
  );
}
