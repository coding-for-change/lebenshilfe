"use client";

import { cn } from "@/lib/utils";
import { DayNumber, FILL_CLASSES, TINT_HEADER } from "./plan-boxes";
import type { DayTint } from "@/lib/calendar-fill";
import { DAY_SHORT_DE } from "./week-utils";

/** How a day stands, in the calendar's own words and rails. */
export type DayMark = "check" | "over" | "planned" | "recorded";

const MARKS: Record<DayMark, { label: string; className: string }> = {
  check: { label: "etwas zu prüfen", className: FILL_CLASSES.planMissing },
  over: { label: "nur Überstunden", className: FILL_CLASSES.entryOnly },
  planned: { label: "geplant", className: FILL_CLASSES.planAssigned },
  recorded: { label: "erfasst", className: FILL_CLASSES.planEntry },
};

/** A day off: its tint says it, the words go to the tooltip. */
const DAY_OFF: Partial<Record<DayTint, string>> = {
  holiday: "Ferien",
  sick: "Kind krank",
  sbSick: "Schulbegleiter krank",
};

export type StripDay = {
  isoDate: string;
  mark: DayMark | null;
  tint: DayTint | null;
};

/**
 * The phone's week in both admin calendars and the Schulbegleiter's day view: a button per day, Mo … So, with
 * one rail under the date that says how the day stands, drawn like the rails
 * of the blocks.
 */
export function DayStrip({
  days,
  selected,
  today,
  inert = false,
  sickLabel = DAY_OFF.sbSick,
  onSelect,
}: {
  days: StripDay[];
  /** Index of the open day. */
  selected: number;
  today: string;
  inert?: boolean;
  /** What a sick day of the Schulbegleiter is called to themselves. */
  sickLabel?: string;
  onSelect: (weekday: number) => void;
}) {
  return (
    <div
      inert={inert}
      className={cn("grid grid-cols-7 gap-1", inert && "opacity-40")}
    >
      {days.map((day, weekday) => {
        const isSelected = weekday === selected;
        const off =
          day.tint === "sbSick"
            ? sickLabel
            : day.tint
              ? DAY_OFF[day.tint]
              : undefined;
        const words = [off, day.mark ? MARKS[day.mark].label : undefined]
          .filter(Boolean)
          .join(", ");
        return (
          <button
            key={day.isoDate}
            type="button"
            onClick={() => onSelect(weekday)}
            aria-pressed={isSelected}
            title={words || undefined}
            className={cn(
              "flex min-h-[3.25rem] flex-col items-center gap-1 rounded-lg border py-1.5 text-xs transition-colors",
              isSelected
                ? "border-primary bg-primary/10"
                : "border-transparent hover:bg-accent",
              off && day.tint && TINT_HEADER[day.tint],
            )}
          >
            <span className="text-muted-foreground">
              {DAY_SHORT_DE[weekday]}
            </span>
            <DayNumber
              isoDate={day.isoDate}
              today={day.isoDate === today}
            />
            <span
              aria-hidden
              className={cn(
                "h-1.5 w-6 rounded-[2px]",
                day.mark && MARKS[day.mark].className,
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
