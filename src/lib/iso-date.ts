import { UserError } from "./action-result";
import { isValidIsoDate, parseIsoDate } from "./dates";

// A calendar date sent by the client as "YYYY-MM-DD". Checking only the shape
// is not enough: the date is turned into a Date afterwards, and an impossible
// one rolls over into a real day. On 1 December, "2026-11-32" would be stored
// as 2 December (a future day) and "2026-11-99" as Sunday 7 February 2027.
// Every date from the client goes through isoDateSchema (iso-date-schema.ts)
// or parseValidIsoDate, so the day stored is always the day sent.
//
// No Zod here, so the entry form in the browser can use the message without
// it; the Zod schema is in iso-date-schema.ts.

export const INVALID_DATE_ERROR = "Ungültiges Datum.";

/**
 * A "YYYY-MM-DD" date from the client as UTC midnight of that day, for dates
 * that do not come through a schema (a Server Action's own argument).
 * Anything but a real calendar date is refused with "Ungültiges Datum.".
 */
export function parseValidIsoDate(s: string): Date {
  if (!isValidIsoDate(s)) throw new UserError(INVALID_DATE_ERROR);
  return parseIsoDate(s);
}
