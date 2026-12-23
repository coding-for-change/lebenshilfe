"use client";

import { useId, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Span } from "@/lib/calendar-fill";

/** A time as the server takes it; both null = the whole time. */
export type TimeWindowValue =
  | { startTime: null; endTime: null }
  | { startTime: string; endTime: string };

/**
 * The state of a "whole time, or from–to" choice. `initial` null = whole;
 * `suggested` fills in the times when the admin turns the whole time off.
 */
export function useTimeWindow(
  initial: Span | null,
  suggested: Span = { start: "08:00", end: "12:00" },
) {
  const [whole, setWhole] = useState(initial === null);
  const [start, setStart] = useState((initial ?? suggested).start);
  const [end, setEnd] = useState((initial ?? suggested).end);
  const value: TimeWindowValue = whole
    ? { startTime: null, endTime: null }
    : { startTime: start, endTime: end };
  /** Starts over, for example when another person is chosen. */
  function reset(next: Span | null, nextSuggested: Span = suggested) {
    setWhole(next === null);
    setStart((next ?? nextSuggested).start);
    setEnd((next ?? nextSuggested).end);
  }
  return { whole, setWhole, start, setStart, end, setEnd, value, reset };
}

export function TimeWindowFields({
  label,
  time,
}: {
  /** The checkbox for the whole time, for example "Ganzer Tag". */
  label: string;
  time: ReturnType<typeof useTimeWindow>;
}) {
  const ids = useId();
  return (
    <>
      <label className="flex cursor-pointer items-center gap-2">
        <Checkbox
          checked={time.whole}
          onCheckedChange={(v) => time.setWhole(v === true)}
        />
        <span className="text-xs">{label}</span>
      </label>
      {time.whole ? null : (
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              ["start", "Von", time.start, time.setStart],
              ["end", "Bis", time.end, time.setEnd],
            ] as const
          ).map(([key, text, value, onChange]) => (
            <div
              key={key}
              className="flex flex-col gap-1"
            >
              <Label
                htmlFor={`${ids}-${key}`}
                className="text-xs"
              >
                {text}
              </Label>
              <Input
                id={`${ids}-${key}`}
                type="time"
                step={900}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className="h-8"
              />
            </div>
          ))}
        </div>
      )}
    </>
  );
}
