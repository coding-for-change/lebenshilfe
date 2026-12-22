import { MONTHS_LONG, parseIsoDate } from "./dates";

// No direct work on a day the child has no school (#424, decided
// 2026-12-21): a public or school holiday of the holiday plan of the child's
// school (`School.holidayPlan`). Both are entries of that plan; a public
// holiday is an entry of one day. A school without a plan has no such days:
// the app knows no holidays of its own, and the admin is warned instead.
// Pool work follows the plan of the pool's school the same way (decided
// 2026-12-21). Indirect service and sick days stay allowed on such a day.
//
// The refusal and what the entry forms show are built here, so the form and
// the server say the same. The server's query is in entry-holiday.ts.

/** A holiday of a plan: both ends included, as `YYYY-MM-DD`. */
export type SchoolHoliday = {
  name: string | null;
  startDate: string;
  endDate: string;
};

/**
 * The holiday that covers `isoDate`, of the given holidays of one school (a
 * child's, or a pool's), or null. When several cover it (a public holiday inside the
 * holidays), the one that starts last, and of those the one that ends first:
 * so the 3rd of October in the autumn holidays is named as the public holiday
 * it is. The server picks the same (findHolidayOfChild, findHolidayOfPool).
 */
export function holidayOn<T extends SchoolHoliday>(
  holidays: readonly T[],
  isoDate: string,
): T | null {
  let found: T | null = null;
  for (const h of holidays) {
    if (h.startDate > isoDate || h.endDate < isoDate) continue;
    if (
      !found ||
      h.startDate > found.startDate ||
      (h.startDate === found.startDate && h.endDate < found.endDate)
    ) {
      found = h;
    }
  }
  return found;
}

/** "schulfrei (Herbstferien)", or "schulfrei" for a holiday without a name. */
export function schoolOffLabel(name: string | null): string {
  return name ? `schulfrei (${name})` : "schulfrei";
}

/**
 * Why direct work on `isoDate` is refused, naming the day and the holiday:
 * "Am 3. Oktober ist schulfrei (Tag der Deutschen Einheit)." The same words
 * for the Schulbegleiter and for an admin.
 */
export function holidayRefusal(isoDate: string, name: string | null): string {
  const date = parseIsoDate(isoDate);
  return `Am ${date.getUTCDate()}. ${MONTHS_LONG[date.getUTCMonth()]} ist ${schoolOffLabel(name)}.`;
}
