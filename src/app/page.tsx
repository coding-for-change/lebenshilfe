import { getSession } from "@/lib/auth-guards";
import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/roles";
import { SchoolAssistantApp, loadedRange } from "@/features/timesheet";
import { TimesheetFacade } from "@/features/timesheet/facade";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { serializeChild } from "@/features/children";
import { ChildrenFacade } from "@/features/children/facade";
import { getOwnRecordedDays } from "@/use-cases/get-own-recorded-days";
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
    limitedDays,
    assignedChildIdsByDate,
    ...ownDays
  } = await getOwnRecordedDays(user.id, rangeStart, rangeEnd);
  // Someone who is not in the child's regular team sees only what their days
  // with it need: the Stundenplan of the dates they are assigned on (as
  // substitute none, only the time of the Vertretung).
  const assignedChildIds = [
    ...new Set(Object.values(assignedChildIdsByDate).flat()),
  ];
  const [
    awaitingConfirmation,
    schedules,
    lockedMonthKeys,
    profile,
    allChildren,
    poolSchoolHolidays,
  ] = await Promise.all([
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
    ChildrenFacade.list(),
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
      {...ownDays}
      awaitingConfirmation={awaitingConfirmation}
      schedules={schedules.filter(
        (b) =>
          !limitedDays.has(b.childId) ||
          assignedChildIdsByDate[b.date]?.includes(b.childId),
      )}
      lockedMonthKeys={lockedMonthKeys}
      assignedChildIdsByDate={assignedChildIdsByDate}
      childSchoolHolidays={childSchoolHolidays}
    />
  );
}
