"use client";

import { useId, useRef, useState } from "react";
import { Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { toMin, type Fill, type Span } from "@/lib/calendar-fill";
import {
  clampHours,
  timeToHours,
  type PositionedEvent,
} from "@/components/calendar/week-utils";
import {
  Badge,
  DeviationAlert,
  EntryList,
  FillDeviationLines,
  FillLayer,
  GHOST_FRAME,
  PLAN_FRAME,
  VERTRETUNG_MARK,
  badgeWords,
  slotStyle,
  type BadgeKind,
  type EntryLike,
} from "@/components/calendar/plan-boxes";
import { FIT_PART, useHideClipped } from "@/components/calendar/fit-content";
import { useBlockDrag } from "./use-block-drag";
import {
  BlockSectionButton,
  sectionBadges,
  type DayContext,
} from "./block-sections";
import { useDeleteEntry } from "./use-delete-entry";
import type { BlockPerson, BlockSection, ScheduleGhost } from "../../child-day";

/** Height of the block's time on top of its frame, in px. */
const HEADER = 15;

/** Width of a mark with its gap, in px (see Badge). */
const MARK_WIDTH = 18;

/**
 * What a block's label names (decided by the developer 2026-12-24: one
 * mark per meaning): Minusstunden, Überstunden, time without Zuweisung, a
 * sick Schulbegleiter nobody stands in for.
 */
export function blockBadges(box: {
  fills: Fill[];
  unassigned: Span[];
  sickOpen: Span[];
}): BadgeKind[] {
  const kinds: BadgeKind[] = [];
  if (box.fills.some((f) => f.kind === "planMissing")) kinds.push("minus");
  if (box.fills.some((f) => f.kind === "entryOnly")) kinds.push("plus");
  if (box.unassigned.length > 0) kinds.push("unassigned");
  if (box.sickOpen.length > 0) kinds.push("sbSick");
  return kinds;
}

type Marked = {
  fills: Fill[];
  unassigned: Span[];
  sickOpen: Span[];
  alert: boolean;
};

/** What a block's label adds for its marks: ", Minusstunden, ohne Zuweisung". */
export const blockMarkWords = (box: Marked) =>
  `${badgeWords(blockBadges(box))}${box.alert ? ", Ohne eigenen Eintrag" : ""}`;

/** "Stundenplan 08:00–12:00, Minusstunden, ohne Zuweisung". */
export const blockLabel = (span: Span, box: Marked) =>
  `Stundenplan ${span.start}–${span.end}${blockMarkWords(box)}`;

/**
 * A Stundenplan block of the child calendar: the frame, filled by Zuweisung
 * and entries, with one section per Zuweisung, Vertretung or time without
 * Zuweisung inside (decided 2026-12-24; see BlockSectionButton), each with
 * its marks in the corner. Its time on top (with the red "!" only for what
 * no mark covers, see PlanBox.alert) opens the Stundenplan's details: the
 * deviations, the entries, back to the weekly Stundenplan, and removing the
 * block for this date. Dragging the time moves the block on this date only.
 */
export function PlanBlockBox({
  ev,
  start,
  end,
  blockStart,
  blockEnd,
  fills,
  sections,
  people,
  unassigned,
  sickOpen,
  alert,
  dayChanged,
  onResetDay,
  vertretung,
  entries,
  context,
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
  /** Who is there when (see BlockSection). */
  sections: BlockSection[];
  /** Everyone with time in the block (see BlockPerson). */
  people: BlockPerson[];
  /** Time without Zuweisung (see PlanBox.unassigned). */
  unassigned: Span[];
  /** Time of a sick Schulbegleiter nobody stands in for. */
  sickOpen: Span[];
  /** Someone without an entry of their own (see PlanBox.alert): the red
   *  "!". */
  alert: boolean;
  /** The date has its own Stundenplan (changed for this day only). */
  dayChanged: boolean;
  /** Back to the weekly Stundenplan for this date. */
  onResetDay: () => void;
  vertretung: boolean;
  entries: (EntryLike & { userName: string })[];
  /** What the sections' forms need. */
  context: DayContext;
  onMove: (newStartHour: number, newEndHour: number) => void | Promise<void>;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const resetHintId = useId();
  const justDragged = useRef(false);
  // The box, which may be longer than the block (joined Überstunden), stays
  // inside the grid; what moves is the Stundenplan block.
  const boxStartHour = timeToHours(start);
  const { dragOffset, startDrag } = useBlockDrag(
    { startHour: boxStartHour, endHour: timeToHours(end) },
    (newStartHour) => {
      const offset = newStartHour - boxStartHour;
      return onMove(
        timeToHours(blockStart) + offset,
        timeToHours(blockEnd) + offset,
      );
    },
    (dragged) => {
      justDragged.current = dragged;
    },
  );
  const headerRef = useHideClipped<HTMLButtonElement>();
  const { deleteEntry, dialog: entryDialog } = useDeleteEntry(
    context.onChanged,
  );
  // The time on top stays clear of the marks in the top-right corner of
  // what starts with the box: Überstunden joined before the block, or the
  // block's leftmost section.
  const topMarks = fills.some(
    (f) => f.kind === "entryOnly" && f.start === start,
  )
    ? { marks: 1, lanes: 1 }
    : (() => {
        const first = sections.find((s) => s.start === start && s.lane === 0);
        return first
          ? { marks: sectionBadges(first, fills).length, lanes: first.lanes }
          : { marks: 0, lanes: 1 };
      })();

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
    if (!e.isPrimary) return; // a second finger or a palm during a drag
    justDragged.current = false;
    startDrag(e);
  }

  return (
    <div
      className={cn(
        "absolute z-10 overflow-hidden rounded bg-background text-[11px] leading-tight",
        PLAN_FRAME,
        vertretung && VERTRETUNG_MARK,
        dragOffset !== null && "ring-2 ring-primary",
      )}
      style={slotStyle(ev, dragOffset)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <FillLayer
        start={start}
        end={end}
        fills={fills}
        overBadge
      />
      {sections.map((section) => (
        <BlockSectionButton
          key={section.key}
          section={section}
          boxStart={start}
          boxEnd={end}
          headerSpace={HEADER}
          fills={fills}
          context={context}
        />
      ))}
      <Popover
        open={open}
        onOpenChange={setOpen}
      >
        <PopoverAnchor asChild>
          <button
            ref={headerRef}
            type="button"
            className={cn(
              "absolute top-0 left-0 z-20 flex cursor-grab items-center justify-between gap-1 px-1 text-left text-[10px] hover:bg-sky-950/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              dragOffset !== null && "cursor-grabbing",
            )}
            style={{
              height: HEADER,
              width:
                topMarks.marks > 0
                  ? `calc(${100 / topMarks.lanes}% - ${topMarks.marks * MARK_WIDTH + 2}px)`
                  : "100%",
            }}
            // While placing, only the sections can be tapped.
            disabled={context.placing?.date === context.isoDate}
            aria-label={blockLabel(
              { start, end },
              {
                fills,
                unassigned,
                sickOpen,
                alert,
              },
            )}
            title="Stundenplan – Details beim Anklicken, Verschieben durch Ziehen"
            onPointerDown={handlePointerDown}
            onClick={handleClick}
          >
            <span
              {...FIT_PART}
              className="min-w-0 overflow-hidden rounded bg-background/85 px-0.5 font-semibold whitespace-nowrap tabular-nums"
            >
              {start}–{end}
            </span>
            {alert ? (
              <DeviationAlert
                {...FIT_PART}
                className="ml-auto"
              />
            ) : null}
          </button>
        </PopoverAnchor>
        <PopoverContent
          className="w-72 p-3"
          align="start"
          onPointerDown={(e) => e.stopPropagation()}
          onPointerDownOutside={(e) => e.stopPropagation()}
        >
          {entryDialog}
          <div className="flex flex-col gap-2 text-sm">
            <div>
              <div className="text-xs text-muted-foreground">Stundenplan</div>
              <div className="font-medium tabular-nums">
                {blockStart}–{blockEnd}
              </div>
              {dayChanged ? (
                <p className="text-[11px] text-muted-foreground">
                  Nur für diesen Tag geändert.
                </p>
              ) : null}
            </div>
            <BlockPeople people={people} />
            <FillDeviationLines fills={fills} />
            <PersonMissingLines people={people} />
            <UnassignedLine spans={unassigned} />
            <SickOpenLine spans={sickOpen} />
            {entries.length > 0 ? (
              <div className="border-t pt-2">
                <EntryList
                  entries={entries}
                  onDelete={deleteEntry}
                />
              </div>
            ) : null}
            {dayChanged ? (
              <div className="flex flex-col gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  aria-describedby={resetHintId}
                  onClick={() => {
                    setOpen(false);
                    onResetDay();
                  }}
                >
                  <Undo2 />
                  Wieder den Wochenstundenplan verwenden
                </Button>
                <p
                  id={resetHintId}
                  className="text-[11px] text-muted-foreground"
                >
                  Setzt den ganzen Tag zurück: Alle Änderungen am Stundenplan
                  dieses Tages gehen verloren.
                </p>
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
    </div>
  );
}

/**
 * A block of the weekly Stundenplan that the date's own Stundenplan leaves
 * out, entirely or in part: drawn faint and dashed behind the day's blocks,
 * with "Wieder hinzufügen" where it is missing, which adds back only that
 * time (`addBackScheduleTime`). Replaces "Zurücksetzen" (decided
 * 2026-12-24).
 */
export function ScheduleGhostBox({
  ghost,
  onRestore,
}: {
  ghost: ScheduleGhost;
  onRestore: () => void;
}) {
  const ref = useHideClipped<HTMLDivElement>();
  const s0 = toMin(ghost.start);
  const length = toMin(ghost.end) - s0;
  const first = ghost.missing[0];
  const label = `Wochenstundenplan ${ghost.start}–${ghost.end}: an diesem Tag ${ghost.missing.map((m) => `${m.start}–${m.end}`).join(", ")} nicht im Stundenplan – wieder hinzufügen`;
  return (
    <div
      ref={ref}
      className={cn("pointer-events-none absolute z-0 rounded", GHOST_FRAME)}
      style={slotStyle({
        ...ghostEvent,
        startHour: clampHours(timeToHours(ghost.start)),
        endHour: clampHours(timeToHours(ghost.end)),
      })}
    >
      <button
        type="button"
        aria-label={label}
        title={label}
        className="pointer-events-auto absolute inset-x-0 flex items-start gap-0.5 overflow-hidden px-1 text-[10px] text-sky-900 hover:bg-sky-500/10 dark:text-sky-200"
        style={{
          top: `${((toMin(first.start) - s0) / length) * 100}%`,
          height: `${((toMin(first.end) - toMin(first.start)) / length) * 100}%`,
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onRestore}
      >
        <Undo2
          aria-hidden
          className="mt-0.5 size-3 shrink-0"
        />
        <span
          {...FIT_PART}
          // Two lines in a narrow column rather than none.
          className="min-w-0 break-words"
        >
          Wieder hinzufügen
        </span>
      </button>
    </div>
  );
}

const ghostEvent: PositionedEvent = {
  id: "ghost",
  layer: "schedule",
  weekday: 0,
  startHour: 0,
  endHour: 0,
  label: "",
  col: 0,
  cols: 1,
};

/** "Schulbegleiter krank, ohne Vertretung: 08:00–10:00 Uhr". */
export function SickOpenLine({ spans }: { spans: Span[] }) {
  if (spans.length === 0) return null;
  return (
    <div className="flex items-start gap-1 text-xs font-medium text-stone-800 dark:text-stone-200">
      <Badge kind="sbSick" />
      <span>
        Schulbegleiter krank, ohne Vertretung:{" "}
        <span className="tabular-nums">
          {spans.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr
        </span>
      </span>
    </div>
  );
}

/** Who has time in the block: name, times, and why they are not there. */
function BlockPeople({ people }: { people: BlockPerson[] }) {
  if (people.length === 0) {
    return <div className="text-xs text-muted-foreground">Keine Zuweisung</div>;
  }
  return (
    <ul className="flex flex-col gap-0.5 text-xs">
      {people.map((p) => (
        <li
          key={`${p.vertretung}|${p.name}`}
          className="flex flex-wrap items-baseline gap-x-1.5"
        >
          <span
            className={cn(
              "font-medium",
              p.vertretung && "text-amber-700 dark:text-amber-300",
              p.out && "text-muted-foreground line-through",
            )}
          >
            {p.name}
          </span>
          <span className="tabular-nums text-muted-foreground">
            {p.spans.map((s) => `${s.start}–${s.end}`).join(", ")}
          </span>
          {p.vertretung ? (
            <span className="text-muted-foreground">Vertretung</span>
          ) : null}
          {p.out ? (
            <span className="text-muted-foreground">{p.out}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * "Ohne Eintrag von Anna: 08:00–10:00 Uhr" for each Schulbegleiter whose
 * time is over without an entry of their own, also when someone else's
 * entry fills the block.
 */
export function PersonMissingLines({ people }: { people: BlockPerson[] }) {
  const missing = people.filter((p) => p.missing.length > 0);
  if (missing.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5">
      {missing.map((p) => (
        <div
          key={`${p.vertretung}|${p.name}`}
          className="flex items-start gap-1 text-xs font-medium text-violet-700 dark:text-violet-300"
        >
          <Badge kind="minus" />
          <span>
            Ohne Eintrag von {p.name}:{" "}
            <span className="tabular-nums">
              {p.missing.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr
            </span>
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * "Ohne Zuweisung: 10:00–12:00 Uhr" for the block's time nobody is
 * assigned to (and no entry fills), past or still to come.
 */
export function UnassignedLine({ spans }: { spans: Span[] }) {
  if (spans.length === 0) return null;
  return (
    <div className="flex items-start gap-1 text-xs font-medium text-sky-800 dark:text-sky-200">
      <Badge kind="unassigned" />
      <span>
        Ohne Zuweisung:{" "}
        <span className="tabular-nums">
          {spans.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr
        </span>
      </span>
    </div>
  );
}
