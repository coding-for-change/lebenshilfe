// The start page loads the Schulbegleiter's entries, and what goes with them
// (requests, Vertretungen, the children's absences), for the months around
// today's Berlin date: from the first day of the month six months back up to
// the end of the month after next. The month view shows only those, so the
// hand-over dialog can count a month's entries only inside that range (#524).
// An older month is not offered for the hand-over (TabMonat), and the server
// names that reason when it refuses one (TimesheetFacade.submitMonthlyReport).

/**
 * How many months before today's the start page loads. The refusals for an
 * older month say "sechs" (handover-as-shown.ts).
 */
export const MONTHS_LOADED_BACK = 6;

/** How many months after today's the start page loads, today's not counted. */
const MONTHS_LOADED_AHEAD = 1;

/**
 * The days the start page loads, for `today`, today's Berlin date at UTC
 * midnight: from `start` up to `endExclusive`.
 */
export function loadedRange(today: Date): { start: Date; endExclusive: Date } {
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  return {
    start: new Date(Date.UTC(year, month - MONTHS_LOADED_BACK, 1)),
    endExclusive: new Date(Date.UTC(year, month + MONTHS_LOADED_AHEAD + 1, 1)),
  };
}

/**
 * Whether the month (1–12) begins before `start`, the first day the page
 * loaded: then the page holds none of its entries.
 */
export function isMonthBeforeLoaded(year: number, month: number, start: Date) {
  return Date.UTC(year, month - 1, 1) < start.getTime();
}
