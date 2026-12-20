import { UserError } from "./action-result";

// A month is locked for the Schulbegleiter's own changes once they have
// handed it over to the teacher ("an die Lehrkraft übergeben"), that is, once
// a monthly report exists for it. Every way a Schulbegleiter adds or withdraws
// an own entry refuses it with this message: a work, indirect, sick or pool
// entry (timesheet), a Vertretung, and an indirect service sent to the
// admin's queue (vertretung-requests).
export const MONTH_LOCKED_ERROR =
  "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.";

/**
 * Refuses with MONTH_LOCKED_ERROR when `handedOver`, the monthly report the
 * caller found for the month, exists.
 */
export function assertMonthNotLocked(handedOver: unknown): void {
  if (handedOver) throw new UserError(MONTH_LOCKED_ERROR);
}
