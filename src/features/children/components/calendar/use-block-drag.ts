"use client";

import { useState } from "react";
import {
  END_HOUR,
  HOUR_HEIGHT,
  START_HOUR,
  clampHours,
  snapHours,
  type HourSpan,
} from "./week-utils";

/**
 * Where a block of the desktop week grid is drawn, and its drag-to-move. Used
 * by EventBlock and ScheduleEinsatzBlock alike.
 *
 * - `span` holds the block's own hours. The grid shows START_HOUR–END_HOUR
 *   and draws a block that reaches outside cut at the edge, but a move shifts
 *   the block's own hours, so it keeps its length.
 * - A press that moves more than 4px before the release is a drag. It snaps
 *   to quarter hours and stops where the drawn block would leave the grid. On
 *   release, `onMove` gets the moved hours; a drag back to where it started
 *   saves nothing.
 * - A press without a drag is a click: `onClick`.
 * - A drag the browser cancels (`pointercancel`, or the pointer capture lost
 *   before the release) is neither: the block goes back and nothing is saved.
 * - Only a primary pointer (the mouse, the first finger on the screen) starts
 *   a drag, and the drag follows only that pointer. A second finger or a palm
 *   on the block during a drag neither moves nor saves it.
 */
export function useBlockDrag(
  span: HourSpan,
  onMove: (newStartHour: number, newEndHour: number) => void | Promise<void>,
  onClick: () => void,
) {
  // Offset in hours while a drag is in progress, null otherwise.
  const [dragOffset, setDragOffset] = useState<number | null>(null);

  const shownStart = clampHours(span.startHour);
  const shownEnd = clampHours(span.endHour);

  function startDrag(e: React.PointerEvent<HTMLElement>) {
    if (!e.isPrimary) return;
    const target = e.currentTarget;
    const { pointerId } = e;
    target.setPointerCapture(pointerId);
    const startY = e.clientY;
    let dragged = false;
    let offset = 0;
    const minOffset = START_HOUR - shownStart;
    const maxOffset = END_HOUR - shownEnd;

    // Every listener ignores the events of other pointers.
    const onPointerMove = (mv: PointerEvent) => {
      if (mv.pointerId !== pointerId) return;
      const dy = mv.clientY - startY;
      if (Math.abs(dy) > 4) dragged = true;
      const raw = snapHours(dy / HOUR_HEIGHT);
      offset = Math.max(minOffset, Math.min(maxOffset, raw));
      setDragOffset(offset);
    };
    const end = () => {
      // On a drop this runs inside the pointerup handler, and the listeners
      // must be gone when that handler returns: right after it, the browser
      // releases the capture itself and sends lostpointercapture (W3C Pointer
      // Events, "Implicit release of pointer capture"), which must not cancel
      // the drop. releasePointerCapture() below sends no event itself.
      target.removeEventListener("pointermove", onPointerMove);
      target.removeEventListener("pointerup", onPointerUp);
      target.removeEventListener("pointercancel", onCancel);
      target.removeEventListener("lostpointercapture", onCancel);
      if (target.hasPointerCapture(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
      setDragOffset(null);
    };
    function onCancel(ev: PointerEvent) {
      if (ev.pointerId === pointerId) end();
    }
    function onPointerUp(up: PointerEvent) {
      if (up.pointerId !== pointerId) return;
      end();
      if (dragged && offset !== 0) {
        void onMove(span.startHour + offset, span.endHour + offset);
      } else if (!dragged) {
        onClick();
      }
    }
    target.addEventListener("pointermove", onPointerMove);
    target.addEventListener("pointerup", onPointerUp);
    target.addEventListener("pointercancel", onCancel);
    target.addEventListener("lostpointercapture", onCancel);
  }

  return {
    /** Px from the top of the grid, following a drag in progress. */
    top: (shownStart - START_HOUR + (dragOffset ?? 0)) * HOUR_HEIGHT,
    /** Px; at least 20, also for a block that lies wholly outside the grid. */
    height: Math.max(20, (shownEnd - shownStart) * HOUR_HEIGHT),
    dragging: dragOffset !== null,
    startDrag,
  };
}
