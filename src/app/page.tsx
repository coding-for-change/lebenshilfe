import { getSession } from "@/lib/auth-guards";
import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/roles";
import { SchoolAssistantApp, loadedRange } from "@/features/timesheet";
import { TimesheetFacade } from "@/features/timesheet/facade";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { serializeChild } from "@/features/children";
import { ChildrenFacade } from "@/features/children/facade";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { listOwnEntriesInRange } from "@/use-cases/list-own-entries";
import { addDays, todayBerlinUtcMidnight, type IsoDate } from "@/lib/dates";

export default async function LandingPage() {
  const session = await getSession();

  if (!session) {
    redirect("/login");
  }

  const { user } = session;

  if (isAdmin(user.role)) {
    redirect("/admin");
  }

  // The months around today's Berlin date, the "today" the time recording
  // opens on.
  const today = todayBerlinUtcMidnight();
  const { start: rangeStart, endExclusive: rangeEnd } = loadedRange(today);

  const {
    children: assignedChildren,
    vertretungen: vertretungenAsSubstitute,
    reported: reportedVertretungen,
    limitedDays,
    assignedChildIdsByDate,
  } = await ChildrenFacade.getAssignedChildrenForUser(
    user.id,
    rangeStart,
    rangeEnd,
  );
  const childIds = assignedChildren.map((c) => c.id);
  // Someone who is not in the child's regular team sees only what their days
  // with it need: the Stundenplan of the dates they are assigned on (as
  // substitute none, only the time of the Vertretung), and absences without
  // the reason on their days.
  const assignedChildIds = [
    ...new Set(Object.values(assignedChildIdsByDate).flat()),
  ];
  const isOwnDay = (childId: string, isoDate: string) =>
    limitedDays.get(childId)?.has(isoDate) ?? true;

  const [
    events,
    awaitingConfirmation,
    schedules,
    lockedMonthKeys,
    profile,
    childAbsences,
    allChildren,
    pendingVertretungRequests,
    pendingIndirectRequests,
    poolSchoolHolidays,
  ] = await Promise.all([
    listOwnEntriesInRange(user.id, rangeStart, rangeEnd),
    // Not cut to the range above: an admin can restore or correct an entry of
    // any month, and it is billed only once the Schulbegleiter confirms it.
    TimesheetFacade.listEntriesAwaitingConfirmation(user.id),
    // The Stundenplan of every date in the range (weekly plan version in
    // effect, or a day changed by the Verwaltung). rangeEnd is exclusive.
    ChildrenFacade.getDatedSchedule(
      assignedChildIds,
      rangeStart,
      new Date(rangeEnd.getTime() - 24 * 60 * 60 * 1000),
    ),
    TimesheetFacade.listLockedMonthKeys(user.id),
    SchoolAssistantsFacade.getByEmail(user.email),
    ChildrenFacade.listAbsencesForChildrenInRange(
      childIds,
      rangeStart,
      rangeEnd,
    ),
    ChildrenFacade.list(),
    VertretungRequestsFacade.listForUser(user.id, rangeStart, rangeEnd),
    VertretungRequestsFacade.listIndirectForUser(user.id, rangeStart, rangeEnd),
    TimesheetFacade.listPoolSchoolHolidays(user.id),
  ]);

  // Resolve each assigned child's school holiday-plan ranges so the day view can
  // show "Heute sind Schulferien" when their school is closed.
  const holidaysByChildId = new Map<
    string,
    { name: string | null; startDate: IsoDate; endDate: IsoDate }[]
  >();
  for (const raw of allChildren) {
    const c = serializeChild(raw);
    if (c.school && c.school.holidays.length > 0) {
      holidaysByChildId.set(c.id, c.school.holidays);
    }
  }
  const childSchoolHolidays = assignedChildren.flatMap((c) => {
    const ownDays = limitedDays.get(c.id);
    return (holidaysByChildId.get(c.id) ?? [])
      .filter(
        (h) =>
          !ownDays ||
          [...ownDays].some((d) => d >= h.startDate && d <= h.endDate),
      )
      .map((h) => ({
        childId: c.id,
        name: h.name,
        startDate: h.startDate,
        endDate: h.endDate,
      }));
  });

  const visibleAbsences = childAbsences
    .map((a) => ({ ...a, isoDate: a.date.toISOString().slice(0, 10) }))
    .filter((a) => isOwnDay(a.childId, a.isoDate));

  return (
    <SchoolAssistantApp
      today={today.toISOString().slice(0, 10)}
      loadedFrom={rangeStart.toISOString().slice(0, 10)}
      loadedUntil={addDays(rangeEnd, -1).toISOString().slice(0, 10)}
      currentUser={{
        id: user.id,
        name: profile?.name ?? "",
        email: user.email,
      }}
      inPool={!!profile?.poolId}
      poolSchoolHolidays={poolSchoolHolidays}
      assignedChildren={assignedChildren}
      events={events}
      awaitingConfirmation={awaitingConfirmation}
      schedules={schedules.filter(
        (b) =>
          !limitedDays.has(b.childId) ||
          assignedChildIdsByDate[b.date]?.includes(b.childId),
      )}
      lockedMonthKeys={lockedMonthKeys}
      childAbsences={visibleAbsences.map((a) => ({
        id: a.id,
        childId: a.childId,
        date: a.isoDate,
        // The reason stays with the regular team; anyone else only needs to
        // know the child is absent that day.
        note: limitedDays.has(a.childId) ? null : a.note,
        createdByUserId: a.createdByUserId,
      }))}
      assignedChildIdsByDate={assignedChildIdsByDate}
      childSchoolHolidays={childSchoolHolidays}
      substituteOn={[
        // One per block of its time; without a known time the day still shows.
        ...vertretungenAsSubstitute.flatMap((v) =>
          (v.spans.length > 0 ? v.spans : [{ start: null, end: null }]).map(
            ({ start, end }) => ({
              ...vertretungDay(v),
              id: start ? `${v.id}:${start}` : v.id,
              startTime: start,
              endTime: end,
              sbRequestId: null,
            }),
          ),
        ),
        // Reported by the user themselves: the entry is the Vertretung, and
        // its request undoes it.
        ...reportedVertretungen.flatMap((v) =>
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
      ]}
      pendingVertretungRequests={pendingVertretungRequests.map((r) => ({
        id: r.id,
        date: r.date.toISOString().slice(0, 10),
        childNameText: r.childNameText,
        startTime: r.startTime,
        endTime: r.endTime,
        status: r.status as "PENDING" | "RESOLVED",
      }))}
      pendingIndirectRequests={pendingIndirectRequests.map((r) => ({
        id: r.id,
        date: r.date.toISOString().slice(0, 10),
        childNameText: r.childNameText,
        startTime: r.startTime,
        endTime: r.endTime,
        note: r.note,
      }))}
    />
  );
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
    date: v.date.toISOString().slice(0, 10),
    childId: v.childId,
    childName: `${v.child.firstName} ${v.child.lastName}`,
    vorviertelstunde: v.child.vorviertelstunde,
    nachviertelstunde: v.child.nachviertelstunde,
  };
}
