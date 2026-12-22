"use client";

import { useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { toMin, type Fill, type Span } from "@/lib/calendar-fill";
import {
  END_HOUR,
  HOUR_HEIGHT,
  START_HOUR,
  snapHours,
  type PositionedEvent,
} from "@/components/calendar/week-utils";
import {
  DeviationAlert,
  EntryList,
  FillDeviationLines,
  FillLayer,
  PLAN_FRAME,
  VERTRETUNG_MARK,
  slotStyle,
  type EntryLike,
} from "@/components/calendar/plan-boxes";
import { FIT_PART, useHideClipped } from "@/components/calendar/fit-content";
import type { BlockPerson } from "../../child-day";

/**
 * A Stundenplan block of the child calendar: filled by Zuweisung and entries,
 * with a red "!" when something is off (see PlanBox.alert). Who is there is
 * named in the day head, so the block shows only its time; click shows who
 * covers when, what is off, the entries, and lets the block be removed for
 * this date. Drag moves the block on this date only.
 */
export function PlanBlockBox({
  ev,
  start,
  end,
  blockStart,
  blockEnd,
  fills,
  people,
  unassigned,
  alert,
  dayChanged,
  onResetDay,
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
  /** Everyone with time in the block (see BlockPerson). */
  people: BlockPerson[];
  /** Time without Zuweisung (see PlanBox.unassigned). */
  unassigned: Span[];
  /** Something off (see PlanBox.alert): shows the red "!". */
  alert: boolean;
  /** The date has its own Stundenplan (changed for this day only). */
  dayChanged: boolean;
  /** Back to the weekly Stundenplan for this date. */
  onResetDay: () => void;
  vertretung: boolean;
  entries: (EntryLike & { userName: string })[];
  onMove: (newStartHour: number, newEndHour: number) => void | Promise<void>;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const justDragged = useRef(false);
  const boxRef = useHideClipped<HTMLButtonElement>();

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
          ref={boxRef}
          type="button"
          className={cn(
            "absolute z-10 flex cursor-grab flex-col overflow-hidden rounded bg-background text-left text-[11px] leading-tight hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            PLAN_FRAME,
            vertretung && VERTRETUNG_MARK,
            dragOffset !== null && "cursor-grabbing ring-2 ring-primary",
          )}
          style={slotStyle(ev, dragOffset)}
          aria-label={`Stundenplan ${start}–${end}${alert ? ", Abweichung" : ""}`}
          onPointerDown={handlePointerDown}
          onClick={handleClick}
        >
          <FillLayer
            start={start}
            end={end}
            fills={fills}
          />
          <span className="relative flex items-start justify-between gap-1 px-1.5 py-1">
            <span
              {...FIT_PART}
              className="min-w-0 overflow-hidden rounded bg-background/85 px-1 font-semibold whitespace-nowrap tabular-nums"
            >
              {start}–{end}
            </span>
            {alert ? (
              <DeviationAlert
                {...FIT_PART}
                className="ml-auto"
              />
            ) : null}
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
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium tabular-nums">
                {blockStart}–{blockEnd}
              </span>
              {dayChanged ? (
                <button
                  type="button"
                  className="text-xs font-medium text-sky-900 underline-offset-2 hover:underline dark:text-sky-200"
                  title="Der Stundenplan wurde nur für diesen Tag geändert – wieder den Wochenstundenplan verwenden"
                  onClick={() => {
                    setOpen(false);
                    onResetDay();
                  }}
                >
                  Zurücksetzen
                </button>
              ) : null}
            </div>
          </div>
          <BlockPeople people={people} />
          <FillDeviationLines fills={fills} />
          <PersonMissingLines people={people} />
          <UnassignedLine spans={unassigned} />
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
          className="text-xs font-medium text-red-600 dark:text-red-400"
        >
          Ohne Eintrag von {p.name}:{" "}
          <span className="tabular-nums">
            {p.missing.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr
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
    <div className="text-xs font-medium text-red-600 dark:text-red-400">
      Ohne Zuweisung:{" "}
      <span className="tabular-nums">
        {spans.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr
      </span>
    </div>
  );
}
