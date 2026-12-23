/**
 * Use case: The Schulbegleiter's own entries in a range, as their start page
 * shows them (day, week and month views, the hand-over dialog).
 *
 * Coordinates two feature facades:
 *  1. TimesheetFacade.getEventsInRange — the Schulbegleiter's entries.
 *  2. VertretungRequestsFacade.listUncheckedMatchesForUser — their requests
 *     whose typed name was matched to a child on submission and that an
 *     admin has not checked yet.
 *
 * The entries made from such a request are left out until the admin's
 * check: until then the Schulbegleiter sees the request as open, with the
 * name and times they typed, exactly like one whose name matched no child
 * (decided 2026-12-23). The hand-over of their month waits for the request,
 * so it never signs a total without those entries.
 */

import { TimesheetFacade } from "@/features/timesheet/facade";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";

export async function listOwnEntriesInRange(
  userId: string,
  start: Date,
  endExclusive: Date,
) {
  const [events, unchecked] = await Promise.all([
    TimesheetFacade.getEventsInRange(userId, start, endExclusive),
    VertretungRequestsFacade.listUncheckedMatchesForUser(userId),
  ]);
  const hidden = new Set(unchecked.map((r) => r.id));
  return events.filter((e) => !(e.requestId && hidden.has(e.requestId)));
}
