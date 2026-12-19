import { currentMonthInBerlin } from "@/lib/dates";
import type { HistoryQuery } from "./schemas";

// Resolves which period the history tab should show. An explicit query wins;
// otherwise default to the most recent month that has data, falling back to
// the current Berlin month when the child has none.
export function resolveHistoryPeriod(
  query: HistoryQuery | undefined,
  bounds: { earliest: Date; latest: Date } | null,
): HistoryQuery {
  if (query) return query;
  const { year, month } = bounds
    ? {
        year: bounds.latest.getUTCFullYear(),
        month: bounds.latest.getUTCMonth() + 1,
      }
    : currentMonthInBerlin();
  return { year, month, order: "desc" };
}

// Half-open [from, to) UTC range for a single month, or the whole year when
// `month` is null ("Alle"). Date.UTC normalises month 12 → next January.
export function historyRange(period: HistoryQuery): { from: Date; to: Date } {
  const { year, month } = period;
  if (month === null) {
    return {
      from: new Date(Date.UTC(year, 0, 1)),
      to: new Date(Date.UTC(year + 1, 0, 1)),
    };
  }
  return {
    from: new Date(Date.UTC(year, month - 1, 1)),
    to: new Date(Date.UTC(year, month, 1)),
  };
}

// The month of a `@db.Date`, or null without one. Such a date holds the
// calendar day at UTC midnight, so its UTC month is the month in Berlin.
export function monthOf(
  date: Date | undefined,
): { year: number; month: number } | null {
  return date
    ? { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 }
    : null;
}
