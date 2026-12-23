import { ChildrenFacade } from "@/features/children/facade";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { TimesheetFacade } from "@/features/timesheet/facade";
import { UserError } from "@/lib/action-result";

/**
 * Data for the admin's read-only Stundenplan of one Schulbegleiter: the
 * children they work with (planned time lives with the children) and their
 * own entries. Crosses school-assistants, children and timesheet.
 * `from` is a Monday (UTC midnight); the range covers seven days.
 */
export async function getSchoolAssistantWeek(profileId: string, from: Date) {
  const profile = await SchoolAssistantsFacade.getById(profileId);
  if (!profile) throw new UserError("Schulbegleiter nicht gefunden.");
  const to = new Date(from.getTime() + 6 * 24 * 60 * 60 * 1000);
  // No account yet (invitation pending) → nothing recorded.
  const events = profile.userId
    ? await TimesheetFacade.getEventsInRange(
        profile.userId,
        from,
        new Date(to.getTime() + 24 * 60 * 60 * 1000),
      )
    : [];
  // Work and indirect services for a child they are not planned with that week shows too.
  const workedWith = events.flatMap((e) =>
    (e.type === "WORK" || e.type === "INDIRECT") && e.childId
      ? [e.childId]
      : [],
  );
  const plan = await ChildrenFacade.getChildrenPlanForSchoolAssistant(
    profileId,
    from,
    to,
    [...new Set(workedWith)],
  );
  return { profile, ...plan, events };
}
