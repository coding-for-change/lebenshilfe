/**
 * Use case: What a Schulbegleiter's app shows of their own days in a range:
 * their entries and sick days, the Vertretungen they take over, their open
 * requests, and the sick days of their children. The start page loads the
 * months around today with it, and the day and week views an older or later
 * week, so both show the same.
 *
 * Coordinates three feature facades:
 *  1. ChildrenFacade.getAssignedChildrenForUser and
 *     listAbsencesForChildrenInRange — children, Vertretungen, absences.
 *  2. TimesheetFacade and 3. VertretungRequestsFacade — the entries (see
 *     listOwnEntriesInRange) and the open requests.
 *
 * Everything is the caller's own. Of a child outside their regular team they
 * get only the days they are with it, and absences without the reason.
 */

import { ChildrenFacade } from "@/features/children/facade";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { formatIsoDateUtc } from "@/lib/utils";
import { listOwnEntriesInRange } from "./list-own-entries";

export async function getOwnRecordedDays(
  userId: string,
  start: Date,
  endExclusive: Date,
) {
  const {
    children,
    vertretungen,
    reported,
    limitedDays,
    assignedChildIdsByDate,
  } = await ChildrenFacade.getAssignedChildrenForUser(
    userId,
    start,
    endExclusive,
  );
  const [events, absences, vertretungRequests, indirectRequests] =
    await Promise.all([
      listOwnEntriesInRange(userId, start, endExclusive),
      ChildrenFacade.listAbsencesForChildrenInRange(
        children.map((c) => c.id),
        start,
        endExclusive,
      ),
      VertretungRequestsFacade.listForUser(userId, start, endExclusive),
      VertretungRequestsFacade.listIndirectForUser(userId, start, endExclusive),
    ]);

  return {
    children,
    limitedDays,
    assignedChildIdsByDate,
    events,
    childAbsences: absences
      .map((a) => ({ ...a, date: formatIsoDateUtc(a.date) }))
      .filter((a) => limitedDays.get(a.childId)?.has(a.date) ?? true)
      .map((a) => ({
        id: a.id,
        childId: a.childId,
        date: a.date,
        // The reason stays with the regular team; anyone else only needs to
        // know the child is absent that day.
        note: limitedDays.has(a.childId) ? null : a.note,
        createdByUserId: a.createdByUserId,
      })),
    substituteOn: [
      // One per block of its time; without a known time the day still shows.
      ...vertretungen.flatMap((v) =>
        (v.spans.length > 0 ? v.spans : [{ start: null, end: null }]).map(
          ({ start: from, end: to }) => ({
            ...vertretungDay(v),
            id: from ? `${v.id}:${from}` : v.id,
            startTime: from,
            endTime: to,
            sbRequestId: null,
          }),
        ),
      ),
      // Reported by the user themselves: the entry is the Vertretung, and
      // its request undoes it.
      ...reported.flatMap((v) =>
        v.startTime && v.endTime
          ? [
              {
                ...vertretungDay(v),
                startTime: v.startTime,
                endTime: v.endTime,
                sbRequestId: v.requestId,
              },
            ]
          : [],
      ),
    ],
    pendingVertretungRequests: vertretungRequests.map((r) => ({
      id: r.id,
      date: formatIsoDateUtc(r.date),
      childNameText: r.childNameText,
      startTime: r.startTime,
      endTime: r.endTime,
      status: r.status as "PENDING" | "RESOLVED",
    })),
    pendingIndirectRequests: indirectRequests.map((r) => ({
      id: r.id,
      date: formatIsoDateUtc(r.date),
      childNameText: r.childNameText,
      startTime: r.startTime,
      endTime: r.endTime,
      note: r.note,
    })),
  };
}

/** What the time recording shows of a Vertretung, without its times. */
function vertretungDay(v: {
  id: string;
  date: Date;
  childId: string;
  child: {
    firstName: string;
    lastName: string;
    vorviertelstunde: boolean;
    nachviertelstunde: boolean;
  };
}) {
  return {
    id: v.id,
    date: formatIsoDateUtc(v.date),
    childId: v.childId,
    childName: `${v.child.firstName} ${v.child.lastName}`,
    vorviertelstunde: v.child.vorviertelstunde,
    nachviertelstunde: v.child.nachviertelstunde,
  };
}
