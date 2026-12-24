/**
 * Use case: Get the full list of children assigned to a Schulbegleiter.
 *
 * Coordinates three feature facades:
 *  1. TimesheetFacade.listAssignedChildren — children via recurring weekday
 *     assignments (pure timesheet domain).
 *  2. ChildrenFacade.listVertretungenForUserAsSubstitute — children the user
 *     covers as substitute within the given date window.
 *  3. VertretungRequestsFacade.listUncheckedMatchesForUser — the Vertretungen
 *     among those that an admin has still to check, which the user doesn't
 *     see yet (visibleVertretungen).
 *
 * The merge lives here because TimesheetFacade cannot call ChildrenFacade
 * (facades are single-domain) and the page should not contain merge logic.
 *
 * Children the user only covers as substitute come back in
 * `substituteOnlyDays` with the dates of their Vertretungen. For those
 * children the Schulbegleiter gets nothing beyond what the Vertretung itself
 * needs: no Stundenplan, and absences or holidays only on those dates.
 *
 * NOTE: The time window for Vertretung children is a known limitation; a
 * Vertretung outside [substituteFrom, substituteTo] will not appear in the
 * returned list. This is tracked separately for improvement.
 */

import { ChildrenFacade } from "@/features/children/facade";
import { TimesheetFacade } from "@/features/timesheet/facade";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { addDays } from "@/lib/dates";

type AssignedChild = {
  id: string;
  firstName: string;
  lastName: string;
  vorviertelstunde: boolean;
  nachviertelstunde: boolean;
};

/**
 * The Vertretung blocks the Schulbegleiter sees. The blocks that matching a
 * Vertretung's typed name on submission created are left out until an admin
 * has checked the match: until then the Schulbegleiter sees the request as
 * open, like one whose name matched no child (decided 2026-12-23).
 */
async function visibleVertretungen(userId: string, from: Date, to: Date) {
  const [vertretungen, unchecked] = await Promise.all([
    ChildrenFacade.listVertretungenForUserAsSubstitute(userId, from, to),
    VertretungRequestsFacade.listUncheckedMatchesForUser(userId),
  ]);
  const hidden = new Set(
    unchecked
      .filter((r) => r.kind === "VERTRETUNG" && r.matchedChildId)
      .map((r) => `${r.matchedChildId}|${r.date.getTime()}`),
  );
  return vertretungen.filter(
    (v) => !hidden.has(`${v.childId}|${v.date.getTime()}`),
  );
}

export async function getAssignedChildrenForUser(
  userId: string,
  substituteFrom: Date,
  substituteTo: Date,
) {
  const [regular, vertretungen] = await Promise.all([
    TimesheetFacade.listAssignedChildren(userId),
    visibleVertretungen(userId, substituteFrom, substituteTo),
  ]);

  const seen = new Set(regular.map((c) => c.id));
  const children: AssignedChild[] = regular.map((c) => ({
    id: c.id,
    firstName: c.firstName,
    lastName: c.lastName,
    vorviertelstunde: c.vorviertelstunde,
    nachviertelstunde: c.nachviertelstunde,
  }));

  // childId → ISO dates (YYYY-MM-DD) of the Vertretungen, for children the
  // user has no regular assignment with.
  const substituteOnlyDays = new Map<string, Set<string>>();
  for (const v of vertretungen) {
    if (seen.has(v.childId) && !substituteOnlyDays.has(v.childId)) continue;
    if (!seen.has(v.childId)) {
      seen.add(v.childId);
      children.push({
        id: v.child.id,
        firstName: v.child.firstName,
        lastName: v.child.lastName,
        vorviertelstunde: v.child.vorviertelstunde,
        nachviertelstunde: v.child.nachviertelstunde,
      });
    }
    const days = substituteOnlyDays.get(v.childId) ?? new Set<string>();
    days.add(v.date.toISOString().slice(0, 10));
    substituteOnlyDays.set(v.childId, days);
  }

  return { children, vertretungen, substituteOnlyDays };
}

/**
 * The children a Schulbegleiter sees on a day (UTC midnight): those they
 * support with a Zuweisung, on any weekday, and those with a Vertretung
 * planned for them that day that they see (visibleVertretungen). Indirect
 * service for one of them is saved at once, by the child's id
 * (createTimesheetEvent), or by name once the Schulbegleiter has confirmed
 * the child (createIndirectEventByName); for any other child it goes by name
 * to the admins (decided 2026-12-24). The Vertretung route works out the
 * same set on its own (ownChildrenNamed in the vertretung-requests facade).
 */
export async function childrenSeenOnDay(userId: string, day: Date) {
  const { children } = await getAssignedChildrenForUser(
    userId,
    day,
    addDays(day, 1),
  );
  return children;
}
