"use client";

import { useState } from "react";
import { HOUR_HEIGHT, snapHours } from "@/components/calendar/week-utils";
import {
  clampToRange,
  useHourRange,
} from "@/components/calendar/visible-hours";

/**
 * Where a block of the desktop week grid is drawn, and its drag-to-move. Used
 * by PlanBlockBox.
 *
 * - `span` holds the block's own hours. The grid shows the week's hours
 *   (useHourRange), which reach every block, but a move shifts the block's
 *   own hours, so it keeps its length.
 * - A press that moves more than 4px before the release is a drag. It snaps
 *   to quarter hours and stops where the block would leave the grid: to
 *   move it into the night or the evening, open "Früher" or "Später" first. On
 *   release, `onMove` gets the moved hours; a drag back to where it started
 *   saves nothing.
 * - `onRelease` says at the release whether it was a drag, so the block can
 *   tell the click the browser sends next from one that opens it.
 * - A drag the browser cancels (`pointercancel`, or the pointer capture lost
 *   before the release) is neither: the block goes back and nothing is saved.
 * - Only a primary pointer (the mouse, the first finger on the screen) starts
 *   a drag, and the drag follows only that pointer. A second finger or a palm
 *   on the block during a drag neither moves nor saves it.
 */
export function useBlockDrag(
  span: { startHour: number; endHour: number },
  onMove: (newStartHour: number, newEndHour: number) => void | Promise<void>,
  onRelease: (dragged: boolean) => void,
) {
  // Offset in hours while a drag is in progress, null otherwise.
  const [dragOffset, setDragOffset] = useState<number | null>(null);

  const range = useHourRange();
  const shownStart = clampToRange(span.startHour, range);
  const shownEnd = clampToRange(span.endHour, range);

  function startDrag(e: React.PointerEvent<HTMLElement>) {
    if (!e.isPrimary) return;
    const target = e.currentTarget;
    const { pointerId } = e;
    target.setPointerCapture(pointerId);
    const startY = e.clientY;
    let dragged = false;
    let offset = 0;
    const minOffset = range.start - shownStart;
    const maxOffset = range.end - shownEnd;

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
      onRelease(dragged);
      if (dragged && offset !== 0) {
        void onMove(span.startHour + offset, span.endHour + offset);
      }
    }
    target.addEventListener("pointermove", onPointerMove);
    target.addEventListener("pointerup", onPointerUp);
    target.addEventListener("pointercancel", onCancel);
    target.addEventListener("lostpointercapture", onCancel);
  }

  return {
    /** Hours the block is dragged by (slotStyle); null while no drag runs. */
    dragOffset,
    startDrag,
  };
}
