/**
 * Use case: who is reported sick on a date, for "Wer springt ein?" (decided
 * by the developer 2026-12-24: offered last, disabled, "an diesem Tag krank
 * gemeldet"). Crosses timesheet (the sick reports) and school-assistants
 * (their profiles). Gives profile ids only: never a reason or a note, and the
 * same list to every admin.
 */

import "server-only";

import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { TimesheetFacade } from "@/features/timesheet/facade";

export async function listSickSchoolAssistants(
  date: string,
): Promise<string[]> {
  const userIds = await TimesheetFacade.listSickUserIdsOn(
    new Date(`${date}T00:00:00.000Z`),
  );
  return SchoolAssistantsFacade.listProfileIdsOfUsers(userIds);
}
