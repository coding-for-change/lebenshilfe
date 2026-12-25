"use client";

import { useRef, useState } from "react";
import { GripVertical, Undo2 } from "lucide-react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  formatMinutes,
  toMin,
  type Fill,
  type Span,
} from "@/lib/calendar-fill";
import {
  timeToHours,
  type PositionedEvent,
} from "@/components/calendar/week-utils";
import {
  clampToRange,
  useHourRange,
} from "@/components/calendar/visible-hours";
import {
  BLOCK_TEXT,
  ENTRY_ONLY_FRAME,
  FillLayer,
  Notes,
  GHOST_FRAME,
  badgeWords,
  slotStyle,
  type BadgeKind,
  type EntryLike,
} from "@/components/calendar/plan-boxes";
import { BlockPanel, cardKey } from "./block-panel";
import { FIT_PART, useHideClipped } from "@/components/calendar/fit-content";
import { useBlockDrag } from "./use-block-drag";
import { BlockSectionButton, type DayContext } from "./block-sections";
import type { BlockPerson, BlockSection, ScheduleGhost } from "../../child-day";

/**
 * What a block's label names (decided by the developer 2026-12-24: one
 * mark per meaning): Minusstunden, also someone's time without an entry of
 * their own that another's entry fills (see BlockSection.unrecorded),
 * Überstunden, time without Zuweisung, a sick Schulbegleiter nobody stands
 * in for.
 */
export function blockBadges(box: Marked): BadgeKind[] {
  const kinds: BadgeKind[] = [];
  if (
    box.fills.some((f) => f.kind === "planMissing") ||
    box.sections.some((s) => s.unrecorded)
  ) {
    kinds.push("minus");
  }
  if (box.fills.some((f) => f.kind === "entryOnly")) kinds.push("plus");
  if (box.unassigned.length > 0) kinds.push("unassigned");
  if (box.sickOpen.length > 0) kinds.push("sbSick");
  if (box.sections.some((s) => s.sickEntryOf)) kinds.push("sickEntry");
  return kinds;
}

type Marked = {
  fills: Fill[];
  sections: BlockSection[];
  unassigned: Span[];
  sickOpen: Span[];
};

/** What a block's label adds for its marks: ", Minusstunden, ohne Zuweisung". */
export const blockMarkWords = (box: Marked) => badgeWords(blockBadges(box));

/** "Stundenplan 08:00–12:00, Minusstunden, ohne Zuweisung". */
export const blockLabel = (span: Span, box: Marked) =>
  `Stundenplan ${span.start}–${span.end}${blockMarkWords(box)}`;

/**
 * A Stundenplan block of the child calendar: one section per Zuweisung,
 * Vertretung or time without Zuweisung (decided 2026-12-24; see
 * BlockSectionButton), each with its own rail and marks. A click anywhere on it opens one panel, the
 * block's (BlockPanel, decided by the developer 2026-12-24); the section
 * clicked only decides which person's card is open. The handle ⋮⋮ in its
 * corner moves the block on this date only: by dragging, or with Enter,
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
  dayChanged,
  onResetDay,
  entries,
  context,
  onMove,
  onEditSchedule,
  onDelete,
  onOpenPanel,
  selected = false,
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
  /** The date has its own Stundenplan (changed for this day only). */
  dayChanged: boolean;
  /** Back to the weekly Stundenplan for this date. */
  onResetDay: () => void;
  entries: (EntryLike & { userId?: string; userName: string })[];
  /** What the sections' forms need. */
  context: DayContext;
  onMove: (newStartHour: number, newEndHour: number) => void | Promise<void>;
  /** The block's times in a form ("Stundenplan bearbeiten"). */
  onEditSchedule: () => void;
  onDelete: () => void;
  /**
   * The panel opens in the details column (DetailsColumn) instead of at the
   * block, with the card to open first. While placing, the card still opens
   * at the section tapped.
   */
  onOpenPanel?: (focus: string | null) => void;
  /** Its panel is open in the details column. */
  selected?: boolean;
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
  const label = blockLabel(
    { start, end },
    { fills, sections, unassigned, sickOpen },
  );

  function openPanel(section: BlockSection | null) {
    const focus = section ? cardKey(section) : null;
    if (onOpenPanel && !placingHere) {
      onOpenPanel(focus);
      return;
    }
    setPanel({
      focus,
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
            "group/block absolute z-10 rounded bg-background",
            (dragOffset !== null || selected) && "ring-2 ring-primary",
          )}
          style={slotStyle(ev, range, dragOffset)}
          onPointerDown={(e) => e.stopPropagation()}
          // Where no section is (Überstunden joined to the block): the panel
          // with every card collapsed.
          onClick={() => {
            if (!placingHere) openPanel(null);
          }}
        >
          {/* Behind the sections, and before them for the keyboard: the
              whole block, with every card collapsed. */}
          <button
            type="button"
            className="absolute inset-0 rounded focus-visible:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            disabled={placingHere}
            aria-label={label}
            title={label}
            onClick={(e) => {
              e.stopPropagation();
              openPanel(null);
            }}
          />
          {fills
            .filter((f) => f.kind === "entryOnly")
            .map((f) => (
              <OverPart
                key={f.start}
                fill={f}
                boxStart={start}
                boxEnd={end}
              />
            ))}
          {sections.map((section) => (
            <BlockSectionButton
              key={section.key}
              section={section}
              boxStart={start}
              boxEnd={end}
              fills={fills}
              context={context}
              onPick={openPanel}
            />
          ))}
          <button
            type="button"
            // Named after what Enter does: the times, where the block also
            // moves from the keyboard (WCAG 2.1.1) and without dragging
            // (2.5.7).
            aria-label={`Block ${blockStart}–${blockEnd}: Zeiten ändern (Ziehen verschiebt)`}
            title="Ziehen zum Verschieben, Enter für die Zeiten"
            // While placing, only the sections can be tapped.
            disabled={placingHere}
            // Shown while the pointer is on the block or the focus on the
            // handle; always on a touch screen, which has no pointer.
            className={cn(
              "absolute top-0.5 right-0.5 z-20 grid h-5 w-4 cursor-grab place-items-center rounded-sm bg-background/90 text-muted-foreground opacity-0 group-hover/block:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:hidden pointer-coarse:opacity-100",
              dragOffset !== null && "cursor-grabbing opacity-100",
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
              className="size-3.5"
            />
          </button>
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

/** Überstunden joined to a block: pale amber, with a wide rail. */
function OverPart({
  fill,
  boxStart,
  boxEnd,
}: {
  fill: Fill;
  boxStart: string;
  boxEnd: string;
}) {
  const s0 = toMin(boxStart);
  const length = toMin(boxEnd) - s0;
  const minutes = toMin(fill.end) - toMin(fill.start);
  return (
    <div
      className={cn(
        BLOCK_TEXT,
        "pointer-events-none inset-x-0 py-0.5 pl-[18px]",
        ENTRY_ONLY_FRAME,
      )}
      style={{
        top: `${((toMin(fill.start) - s0) / length) * 100}%`,
        height: `${(minutes / length) * 100}%`,
      }}
    >
      <FillLayer
        start={fill.start}
        end={fill.end}
        fills={[fill]}
      />
      {minutes >= 25 ? (
        <Notes
          notes={[
            { kind: "plus", text: `${formatMinutes(minutes)} Überstunden` },
          ]}
        />
      ) : null}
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
        className="pointer-events-auto absolute inset-x-0 flex items-start gap-0.5 overflow-hidden px-1 text-[10px] text-cal-plan hover:bg-cal-plan-soft"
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
