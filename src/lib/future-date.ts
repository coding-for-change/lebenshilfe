import { UserError } from "./action-result";
import { isFutureIsoDate, isValidIsoDate } from "./dates";
import { INVALID_DATE_ERROR } from "./iso-date";

// A Schulbegleiter records work once it has happened, so a work entry can
// only be made for a day that has begun. Krankmeldungen (own or a child's)
// are announced ahead; their callers simply do not call the guard.
export const FUTURE_DATE_ERROR =
  "Für einen Tag in der Zukunft können Sie nur Krankmeldungen eintragen.";

export function assertNotFutureDate(isoDate: string): void {
  // The future check compares the text with today's date, which is right only
  // for a real date: "2026-11-32" sorts before "2026-12-01" but is read as
  // 2 December. The callers' schemas refuse such a date already; the guard
  // refuses it too rather than call it "not in the future".
  if (!isValidIsoDate(isoDate)) throw new UserError(INVALID_DATE_ERROR);
  if (isFutureIsoDate(isoDate)) throw new UserError(FUTURE_DATE_ERROR);
}
