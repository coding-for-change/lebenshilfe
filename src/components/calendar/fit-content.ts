"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * Marks a piece of a calendar box (its time, the "!", a name) that is left
 * out when the box is too narrow or too short to show all of it. Its text
 * should not wrap (`whitespace-nowrap`), so too little width shows as
 * overflow rather than as more lines.
 */
export const FIT_PART = { "data-fit": "" } as const;

/**
 * Hides every FIT_PART of the box that would not fit in it whole, so a
 * small box shows no cut-off text. Checks again on every render and when the
 * box changes size (a narrower window, more boxes side by side).
 */
export function useHideClipped<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (ref.current) hideClipped(ref.current);
  });
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const observer = new ResizeObserver(() => hideClipped(box));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return ref;
}

/**
 * Shows the box's parts again, then, in document order, hides each one that
 * reaches past the box's inner right or bottom edge, or whose text is wider
 * than the part itself (a part stretched to the box's width keeps inside it
 * while its text runs over). Parts after a hidden one move up or left and
 * get their own chance to fit.
 */
export function hideClipped(box: HTMLElement) {
  const parts = Array.from(box.querySelectorAll<HTMLElement>("[data-fit]"));
  for (const part of parts) part.style.display = "";
  const rect = box.getBoundingClientRect();
  const right = rect.left + box.clientLeft + box.clientWidth;
  const bottom = rect.top + box.clientTop + box.clientHeight;
  for (const part of parts) {
    const r = part.getBoundingClientRect();
    if (
      r.right > right + 0.5 ||
      r.bottom > bottom + 0.5 ||
      part.scrollWidth > part.clientWidth
    ) {
      part.style.display = "none";
    }
  }
}
