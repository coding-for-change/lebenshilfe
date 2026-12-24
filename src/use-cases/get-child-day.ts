/**
 * Use case: one date of a child's plan for the admin's Schulbegleiter
 * calendar (its tap-to-place: who is assigned when, to replace or stand in
 * for). Crosses children (the plan) and timesheet (the Schulbegleiter's own
 * sick reports, of the people who cover the child that date only), like
 * get-child-week-entries for one date.
 */

import "server-only";

import { ChildrenFacade } from "@/features/children/facade";
import type { SerializedChildDay } from "@/features/children/serialize";
import { TimesheetFacade } from "@/features/timesheet/facade";

export async function getChildDay(
  childId: string,
  date: string,
): Promise<SerializedChildDay> {
  const plan = await ChildrenFacade.getChildDayPlan(childId, date);
  const day = new Date(`${date}T00:00:00.000Z`);
  const covererUserIds = await ChildrenFacade.listCovererUserIds(
    childId,
    day,
    day,
  );
  const sick = await TimesheetFacade.listSickDays(covererUserIds, day, day);
  return { ...plan, sickUserIds: [...new Set(sick.map((s) => s.userId))] };
}
