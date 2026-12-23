/**
 * Use case: Create a timesheet event (Eintrag).
 *
 * Coordinates two feature facades:
 *  1. ChildrenFacade — validates child access/existence (children domain):
 *     - assertChildrenAccessForUser: the user may log WORK for the requested
 *       children on the given date (regular assignment OR Vertretung).
 *     - assertChildExists: the child referenced by an INDIRECT entry exists.
 *  2. TimesheetFacade.createEvent — performs the actual event creation.
 *
 * The cross-feature validation lives here rather than inside either facade
 * because per AGENTS.md, facades must stay within their own domain. Only
 * use cases (and actions/pages) may coordinate across feature boundaries.
 */

import { ChildrenFacade } from "@/features/children/facade";
import { TimesheetFacade } from "@/features/timesheet/facade";
import type { CreateEventInput } from "@/features/timesheet/schemas";
import { parseValidIsoDate } from "@/lib/iso-date";
import type { AuditActor } from "@/lib/audit";

// The actor is the Schulbegleiter writing their own entry. `options` are
// set by server code only, never by the browser (TimesheetFacade.createEvent).
export async function createTimesheetEvent(
  actor: AuditActor,
  input: CreateEventInput,
  options: { sharedName?: boolean } = {},
) {
  const { userId } = actor;
  // Validate cross-feature access for WORK events before creating anything.
  // The date has not been through the facade's schema yet, so it is checked
  // here: an impossible date would roll over into another day.
  if (
    input.type === "WORK" &&
    Array.isArray(input.childIds) &&
    input.childIds.length > 0
  ) {
    const date = parseValidIsoDate(input.date);
    await ChildrenFacade.assertChildrenAccessForUser(
      userId,
      input.childIds,
      date,
    );
  }

  // INDIRECT entries reference a single child that must exist.
  if (input.type === "INDIRECT") {
    const childId = input.childIds[0];
    if (childId) await ChildrenFacade.assertChildExists(childId);
  }

  return TimesheetFacade.createEvent(actor, input, options);
}
