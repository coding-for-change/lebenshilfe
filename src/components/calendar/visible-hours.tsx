"use client";

import { createContext, useContext } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useBrowserPref } from "@/lib/browser-prefs";
import { cn } from "@/lib/utils";
import { HOUR_HEIGHT, timeToHours } from "./week-utils";

// Which hours the desktop week grids (child and Schulbegleiter) show
// (decided by the developer 2026-12-24):
// - 06:00–17:00 by default.
// - A week widens by itself to anything drawn outside, rounded to the full
//   hour, so nothing is ever hidden; the next week starts from the default
//   again.
// - "Früher" opens 00:00–06:00 and "Später" 17:00–24:00. This browser
//   remembers both for the signed-in user (useBrowserPref), and "Heute" and
//   the week arrows keep them.
// The phones' day views are lists without a time axis: they show everything.

export const DEFAULT_START_HOUR = 6;
export const DEFAULT_END_HOUR = 17;

/** Whole hours, `end` exclusive: 6–17 shows the rows 06:00 to 16:00. */
export type HourRange = { start: number; end: number };

/** Whether "Früher" and "Später" are open. */
export type HourExpanders = { earlier: boolean; later: boolean };

const CLOSED: HourExpanders = { earlier: false, later: false };

function parseExpanders(stored: unknown): HourExpanders | null {
  if (typeof stored !== "object" || stored === null) return null;
  const { earlier, later } = stored as Record<string, unknown>;
  return { earlier: earlier === true, later: later === true };
}

/** "Früher" and "Später", as this browser remembers them for the user. */
export function useHourExpanders() {
  return useBrowserPref("calendar-hours", CLOSED, parseExpanders);
}

/**
 * The hours a week shows: the default, or 00:00 and 24:00 where open, widened
 * to every span ("HH:MM") drawn in it.
 */
export function visibleHourRange(
  spans: { start: string; end: string }[],
  open: HourExpanders,
): HourRange {
  let start = open.earlier ? 0 : DEFAULT_START_HOUR;
  let end = open.later ? 24 : DEFAULT_END_HOUR;
  for (const s of spans) {
    start = Math.min(start, Math.floor(timeToHours(s.start)));
    end = Math.max(end, Math.ceil(timeToHours(s.end)));
  }
  return { start: Math.max(0, start), end: Math.min(24, end) };
}

/** The hour rows of a range: 6–17 gives 6, 7, …, 16. */
export function hoursOf(range: HourRange): number[] {
  return Array.from(
    { length: range.end - range.start },
    (_, i) => range.start + i,
  );
}

/** Keeps a time (in hours) inside the range. */
export function clampToRange(h: number, range: HourRange): number {
  return Math.max(range.start, Math.min(range.end, h));
}

/** The pixel offset of a time (in hours) from the top of the grid. */
export function hourTop(h: number, range: HourRange): number {
  return (h - range.start) * HOUR_HEIGHT;
}

const HourRangeContext = createContext<HourRange>({
  start: DEFAULT_START_HOUR,
  end: DEFAULT_END_HOUR,
});

/** The grid's hours, for the blocks, the "now" line and dragging. */
export const HourRangeProvider = HourRangeContext.Provider;

export function useHourRange(): HourRange {
  return useContext(HourRangeContext);
}

const pad = (h: number) => `${String(h).padStart(2, "0")}:00`;

/**
 * "Früher" above the grid's hours, or "Später" below them: opens the rest of
 * the night or the evening, or hides it again ("ausblenden"). Shows nothing
 * where the week already reaches 00:00 or 24:00 by itself.
 */
export function HourExpander({
  edge,
  range,
  open,
  onChange,
}: {
  edge: "earlier" | "later";
  range: HourRange;
  open: HourExpanders;
  onChange: (next: HourExpanders) => void;
}) {
  const isOpen = open[edge];
  const earlier = edge === "earlier";
  if (!isOpen && (earlier ? range.start === 0 : range.end === 24)) return null;
  const hidden = earlier
    ? `${pad(0)}–${pad(range.start)}`
    : `${pad(range.end)}–24:00`;
  const word = earlier ? "Früher" : "Später";
  const label = isOpen ? `${word} ausblenden` : `${word} (${hidden})`;
  // The arrow points where the grid grows, or back.
  const Icon = earlier === isOpen ? ChevronDown : ChevronUp;
  return (
    <div className={cn("bg-muted/40", earlier ? "border-b" : "border-t")}>
      <button
        type="button"
        aria-expanded={isOpen}
        className="flex w-full items-center gap-1 px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => onChange({ ...open, [edge]: !isOpen })}
      >
        <Icon
          aria-hidden
          className="size-3.5 shrink-0"
        />
        {label}
      </button>
    </div>
  );
}
