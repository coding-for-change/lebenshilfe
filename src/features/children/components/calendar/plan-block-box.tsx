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
import { minutesOf, toMin, type Fill } from "@/lib/calendar-fill";
import {
  END_HOUR,
  HOUR_HEIGHT,
  START_HOUR,
  snapHours,
  type PositionedEvent,
} from "@/components/calendar/week-utils";
import {
  DeviationChips,
  DeviationLines,
  EntryList,
  FillLayer,
  PLAN_FRAME,
  VERTRETUNG_MARK,
  slotStyle,
  type EntryLike,
} from "@/components/calendar/plan-boxes";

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
          aria-label={`Stundenplan ${start}–${end}, ${coverersLabel ?? "keine Zuweisung"}`}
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
