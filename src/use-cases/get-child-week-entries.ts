/**
 * Use case: a child's week in the admin calendar — the work and indirect
 * entries for the child and the days its Schulbegleiter reported sick.
 * Crosses children (who covers the child, its entries) and timesheet (the
 * Schulbegleiter's own sick reports). `from` is a Monday (UTC midnight); the range covers seven days.
 */

import { ChildrenFacade } from "@/features/children/facade";
import { TimesheetFacade } from "@/features/timesheet/facade";

export async function getChildWeekEntries(childId: string, from: Date) {
  const to = new Date(from.getTime() + 6 * 24 * 60 * 60 * 1000);
  const [entries, covererUserIds] = await Promise.all([
    ChildrenFacade.listCalendarEntriesForChildInRange(childId, from, to),
    ChildrenFacade.listCovererUserIds(childId, from, to),
  ]);
  const sick = await TimesheetFacade.listSickDays(covererUserIds, from, to);
  return { entries, sick };
}
