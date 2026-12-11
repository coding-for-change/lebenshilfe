import { UserError } from "./action-result";
import { isFutureIsoDate } from "./dates";

// A Schulbegleiter records work once it has happened, so a work entry can
// only be made for a day that has begun. Krankmeldungen (own or a child's)
// are announced ahead; their callers simply do not call the guard.
export const FUTURE_DATE_ERROR =
  "Für einen Tag in der Zukunft kannst du nur Krankmeldungen eintragen.";

export function assertNotFutureDate(isoDate: string): void {
  if (isFutureIsoDate(isoDate)) throw new UserError(FUTURE_DATE_ERROR);
}
