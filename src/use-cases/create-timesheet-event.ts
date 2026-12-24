/**
 * Use case: Create a timesheet event (Eintrag).
 *
 * Checks the entry's children across features, then creates it:
 *  - WORK: ChildrenFacade.assertChildrenAccessForUser, the user may log work
 *    for the requested children on the given date (a Zuweisung on that
 *    weekday, or a Vertretung that day).
 *  - INDIRECT: the child must be one the user sees that day
 *    (childrenSeenOnDay: a Zuweisung on any weekday, or a Vertretung planned
 *    for them that day that they see). These are the children whose typed
 *    name is saved at once too (createIndirectEventByName); indirect service
 *    for any other child goes by name to the admins (decided 2026-12-24).
 *  Both refuse a child that isn't the user's, and an id that is no child's,
 *  with the same message, before anything is uploaded or saved.
 * Then TimesheetFacade.createEvent performs the actual event creation.
 *
 * The cross-feature validation lives here rather than inside either facade
 * because per AGENTS.md, facades must stay within their own domain. Only
 * use cases (and actions/pages) may coordinate across feature boundaries.
 */

import { ChildrenFacade } from "@/features/children/facade";
import { CHILD_NOT_ASSIGNED } from "@/features/children/schemas";
import { TimesheetFacade } from "@/features/timesheet/facade";
import type { CreateEventInput } from "@/features/timesheet/schemas";
import { UserError } from "@/lib/action-result";
import { parseValidIsoDate } from "@/lib/iso-date";
import type { AuditActor } from "@/lib/audit";
import { childrenSeenOnDay } from "./get-assigned-children";

// The actor is the Schulbegleiter writing their own entry. `options` are
// set by server code only, never by the browser (TimesheetFacade.createEvent).
export async function createTimesheetEvent(
  actor: AuditActor,
  input: CreateEventInput,
  options: { sharedName?: boolean } = {},
) {
  const { userId } = actor;
  // Validate cross-feature access before creating anything. The date has
  // not been through the facade's schema yet, so it is checked here: an
  // impossible date would roll over into another day. An entry without a
  // child is left to the facade's schema.
  const childIds = Array.isArray(input.childIds) ? input.childIds : [];
  if (input.type === "WORK" && childIds.length > 0) {
    const date = parseValidIsoDate(input.date);
    await ChildrenFacade.assertChildrenAccessForUser(userId, childIds, date);
  }

  if (input.type === "INDIRECT" && childIds.length > 0) {
    const date = parseValidIsoDate(input.date);
    const seen = new Set(
      (await childrenSeenOnDay(userId, date)).map((child) => child.id),
    );
    if (!childIds.every((id) => seen.has(id))) {
      throw new UserError(CHILD_NOT_ASSIGNED);
    }
  }

  return TimesheetFacade.createEvent(actor, input, options);
}
