// The Schulbegleiter's planned week, by date (#516). Since Stundenplan
// blocks have validity periods and exceptions of one day, the server works
// out the plan of each date in the start page's range and sends it as it
// is: no weekday rule on the device. Dates are read in UTC (they are stored
// as UTC midnight).

import type { IsoDate } from "@/lib/dates";

/**
 * One of the Schulbegleiter's own Stundenplan blocks on one date: a block
 * they cover in the regular plan that day (not a Vertretung, which comes in
 * `substituteOn`). Times are that day's, exceptions included.
 */
export type PlannedBlock = {
  /** Unique per block and date. */
  id: string;
  blockId: string;
  childId: string;
  date: IsoDate;
  startTime: string;
  endTime: string;
};

/**
 * The children a Schulbegleiter covers in the regular plan, by date
 * (YYYY-MM-DD). A day a Vertretung replaces them still counts: they may
 * still book for the child that day, as with a Zuweisung before #516.
 */
export type AssignmentsByDate = Record<string, string[]>;

export function childIdsForDate(
  assignments: AssignmentsByDate,
  date: Date,
): string[] {
  // A half-typed date in the form is no day.
  if (Number.isNaN(date.getTime())) return [];
  // The UTC day, whatever the time of day (dates are UTC midnight).
  return assignments[date.toISOString().slice(0, 10)] ?? [];
}

export function weekStartsSundayToWeekStartsMondayDayKeyTranslation(
  day: number,
) {
  return (day + 6) % 7;
}
