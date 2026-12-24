"use client";

import { useRef, useState } from "react";
import { GripVertical, Undo2 } from "lucide-react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { toMin, type Fill, type Span } from "@/lib/calendar-fill";
import {
  timeToHours,
  type PositionedEvent,
} from "@/components/calendar/week-utils";
import {
  clampToRange,
  useHourRange,
} from "@/components/calendar/visible-hours";
import {
  DeviationAlert,
  FillLayer,
  GHOST_FRAME,
  PLAN_FRAME,
  VERTRETUNG_MARK,
  badgeWords,
  slotStyle,
  type BadgeKind,
  type EntryLike,
} from "@/components/calendar/plan-boxes";
import { BlockPanel, cardKey } from "./block-panel";
import { FIT_PART, useHideClipped } from "@/components/calendar/fit-content";
import { useBlockDrag } from "./use-block-drag";
import {
  BlockSectionButton,
  sectionBadges,
  type DayContext,
} from "./block-sections";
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
 * its marks in the corner. A click anywhere on it opens one panel, the
 * block's (BlockPanel, decided by the developer 2026-12-24); the section
 * clicked only decides which person's card is open. The handle ⋮⋮ in its
 * header moves the block on this date only: by dragging, or with Enter,
 * which opens its times.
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
  onEditSchedule,
  onDelete,
}: {
  ev: PositionedEvent;
  /** Box range (may include joined Überstunden). */
  start: string;
  end: string;
  /** The Stundenplan block itself (what drag moves / the panel shows). */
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
  entries: (EntryLike & { userId?: string; userName: string })[];
  /** What the sections' forms need. */
  context: DayContext;
  onMove: (newStartHour: number, newEndHour: number) => void | Promise<void>;
  /** The block's times in a form ("Stundenplan bearbeiten"). */
  onEditSchedule: () => void;
  onDelete: () => void;
}) {
  // The panel, with the card opened first (see cardKey); while placing, the
  // section tapped.
  const [panel, setPanel] = useState<{
    focus: string | null;
    section: BlockSection | null;
  } | null>(null);
  const justDragged = useRef(false);
  const range = useHourRange();
  const placingHere = context.placing?.date === context.isoDate;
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
  const label = blockLabel(
    { start, end },
    { fills, unassigned, sickOpen, alert },
  );

  function openPanel(section: BlockSection | null) {
    setPanel({
      focus: section ? cardKey(section) : null,
      section: placingHere ? section : null,
    });
  }

  // Grabbing the handle moves the block; a click on it (or Enter) opens its
  // times instead – unless it was the end of a drag.
  function handleGripPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return;
    e.stopPropagation(); // no drag-to-create in the column underneath
    if (!e.isPrimary) return; // a second finger or a palm during a drag
    justDragged.current = false;
    startDrag(e);
  }

  return (
    <Popover
      open={panel !== null}
      onOpenChange={(open) => {
        if (!open) setPanel(null);
      }}
    >
      <PopoverAnchor asChild>
        <div
          data-plan-block=""
          className={cn(
            "absolute z-10 overflow-hidden rounded bg-background text-[11px] leading-tight",
            PLAN_FRAME,
            vertretung && VERTRETUNG_MARK,
            dragOffset !== null && "ring-2 ring-primary",
          )}
          style={slotStyle(ev, range, dragOffset)}
          onPointerDown={(e) => e.stopPropagation()}
          // Where no section is (Überstunden joined to the block): the panel
          // with every card collapsed.
          onClick={() => {
            if (!placingHere) openPanel(null);
          }}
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
              onPick={openPanel}
            />
          ))}
          <div
            className="absolute top-0 left-0 z-20 flex items-center"
            style={{
              height: HEADER,
              width:
                topMarks.marks > 0
                  ? `calc(${100 / topMarks.lanes}% - ${topMarks.marks * MARK_WIDTH + 2}px)`
                  : "100%",
            }}
          >
            <button
              type="button"
              // Named after what Enter does: the times, where the block also
              // moves from the keyboard (WCAG 2.1.1) and without dragging
              // (2.5.7).
              aria-label={`Block ${blockStart}–${blockEnd}: Zeiten ändern (Ziehen verschiebt)`}
              title="Ziehen zum Verschieben, Enter für die Zeiten"
              // While placing, only the sections can be tapped.
              disabled={placingHere}
              className={cn(
                "flex h-full shrink-0 cursor-grab items-center rounded-sm text-muted-foreground hover:bg-sky-950/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                dragOffset !== null && "cursor-grabbing",
              )}
              onPointerDown={handleGripPointerDown}
              onClick={(e) => {
                e.stopPropagation();
                if (justDragged.current) {
                  justDragged.current = false;
                  return;
                }
                onEditSchedule();
              }}
            >
              <GripVertical
                aria-hidden
                className="size-3"
              />
            </button>
            <button
              ref={headerRef}
              type="button"
              className="flex h-full min-w-0 flex-1 items-center justify-between gap-1 pr-1 text-left text-[10px] hover:bg-sky-950/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              disabled={placingHere}
              aria-label={label}
              title={label}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                openPanel(null);
              }}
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
          </div>
        </div>
      </PopoverAnchor>
      <PopoverContent
        className="max-h-[80dvh] w-80 overflow-y-auto p-3"
        align="start"
        side="right"
        collisionPadding={12}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerDownOutside={(e) => e.stopPropagation()}
      >
        {panel ? (
          <BlockPanel
            // A click on another section opens its card.
            key={`${panel.focus}|${panel.section?.key ?? ""}`}
            box={{
              block: { start: blockStart, end: blockEnd },
              fills,
              sections,
              people,
              unassigned,
              sickOpen,
              entries,
            }}
            dayChanged={dayChanged}
            onResetDay={onResetDay}
            onEditSchedule={onEditSchedule}
            onDelete={onDelete}
            context={context}
            focus={panel.focus}
            placing={panel.section}
            onClose={() => setPanel(null)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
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
  const range = useHourRange();
  const s0 = toMin(ghost.start);
  const length = toMin(ghost.end) - s0;
  const first = ghost.missing[0];
  const label = `Wochenstundenplan ${ghost.start}–${ghost.end}: an diesem Tag ${ghost.missing.map((m) => `${m.start}–${m.end}`).join(", ")} nicht im Stundenplan – wieder hinzufügen`;
  return (
    <div
      ref={ref}
      className={cn("pointer-events-none absolute z-0 rounded", GHOST_FRAME)}
      style={slotStyle(
        {
          ...ghostEvent,
          startHour: clampToRange(timeToHours(ghost.start), range),
          endHour: clampToRange(timeToHours(ghost.end), range),
        },
        range,
      )}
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
