"use client";

import { useState } from "react";
import { match } from "ts-pattern";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useBlockDrag } from "./use-block-drag";
import { type CalendarEvent } from "./week-utils";

type Props = {
  ev: CalendarEvent;
  col: number;
  cols: number;
  onDelete: () => void;
  onMove: (newStartHour: number, newEndHour: number) => void | Promise<void>;
};

export function EventBlock({ ev, col, cols, onDelete, onMove }: Props) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const { top, height, dragging, startDrag } = useBlockDrag(ev, onMove, () =>
    setPopoverOpen(true),
  );

  const draggable = ev.layer !== "absence" && ev.layer !== "event";

  // Breathing room: an inset on every side so the surrounding grid is still
  // clickable for drag-to-create even when columns are densely packed.
  const SIDE_INSET = 4; // px on left + right
  const TOP_INSET = 3; // px on top + bottom

  // Per-column positioning. Cluster width is divided into `cols` slots; this
  // event occupies slot `col`.
  const slotWidthPct = 100 / cols;
  const leftPct = col * slotWidthPct;
  const style: React.CSSProperties = {
    top: top + TOP_INSET,
    height: Math.max(12, height - 2 * TOP_INSET),
    left: `calc(${leftPct}% + ${SIDE_INSET}px)`,
    width: `calc(${slotWidthPct}% - ${2 * SIDE_INSET}px)`,
  };

  let layerClasses = "";
  if (ev.layer === "schedule") {
    layerClasses =
      "z-0 bg-sky-500/15 border border-sky-500/40 text-sky-900 dark:text-sky-200";
  } else if (ev.layer === "assignment") {
    layerClasses =
      "z-10 bg-primary/15 border border-primary/40 text-foreground";
  } else if (ev.layer === "event") {
    layerClasses = match(ev.eventKind)
      .with(
        "indirect",
        () =>
          "z-30 bg-amber-500/20 border border-amber-500/60 text-amber-900 dark:text-amber-200",
      )
      .otherwise(
        () =>
          "z-30 bg-emerald-500/20 border border-emerald-500/60 text-emerald-900 dark:text-emerald-200",
      );
  } else {
    // Absence: full-width backdrop, override the column slot.
    style.left = `${SIDE_INSET}px`;
    style.width = `calc(100% - ${2 * SIDE_INSET}px)`;
    layerClasses =
      "z-20 bg-red-500/15 border border-red-500/40 text-red-900 dark:text-red-200";
  }
  if (dragging) {
    layerClasses += " ring-2 ring-primary cursor-grabbing";
  }

  // Drag-to-move on event blocks (useBlockDrag). A click without a drag
  // opens the delete popover.
  function handlePointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return;
    // Stop the calendar grid from starting a drag-to-create on the same press.
    e.stopPropagation();

    // Termine (Schulbegleiter-Events) sind read-only — kein Popover, kein Drag.
    if (ev.layer === "event") return;

    if (!draggable) {
      // Click on absence: open popover; don't drag.
      setPopoverOpen(true);
      return;
    }

    startDrag(e);
  }

  return (
    <Popover
      open={popoverOpen}
      onOpenChange={setPopoverOpen}
    >
      <PopoverAnchor asChild>
        <button
          type="button"
          className={cn(
            "absolute flex flex-col gap-0.5 overflow-hidden rounded px-1.5 py-1 text-left text-[11px] leading-tight hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            draggable && "cursor-grab",
            layerClasses,
          )}
          style={style}
          onPointerDown={handlePointerDown}
        >
          <span className="font-medium">{ev.label}</span>
          {ev.sublabel ? (
            <span className="truncate text-[10px] opacity-80">
              {ev.sublabel}
            </span>
          ) : null}
        </button>
      </PopoverAnchor>
      <PopoverContent
        className="w-56 p-2"
        align="start"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerDownOutside={(e) => e.stopPropagation()}
      >
        <div
          className="flex flex-col gap-2 text-sm"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div>
            <div className="font-medium">{ev.label}</div>
            {ev.sublabel ? (
              <div className="text-xs text-muted-foreground">{ev.sublabel}</div>
            ) : null}
          </div>
          {ev.layer !== "event" && (
            <Button
              variant="destructive"
              size="sm"
              onClick={(e) => {
                e.preventDefault();
                onDelete();
              }}
            >
              <Trash2 />
              Löschen
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
