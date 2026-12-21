"use server";

import { serverAction } from "@/lib/server-action";

import { revalidatePath } from "next/cache";
import { requireAdmin, requireAuth } from "@/lib/auth-guards";
import { auditActor } from "@/lib/audit";
import { downloadObject } from "@/lib/storage";
import { ChildrenFacade } from "./facade";
import type {
  AbsenceInput,
  AssignmentChangeInput,
  AssignmentInput,
  CreateChildInput,
  DayScheduleInput,
  WeeklyPlanInput,
  UpdateChildInput,
  UpdateVertretungInput,
  VertretungInput,
  WorkEventInput,
  UpdateWorkEventInput,
  HistoryQuery,
  ExpectedRestoreWithdrawals,
} from "./schemas";
import { HistoryQuerySchema } from "./schemas";
import { resolveHistoryPeriod, historyRange, monthOf } from "./history-period";
import { UserError } from "@/lib/action-result";
import { isoDateInBerlin, todayIsoBerlin } from "@/lib/dates";
import { parseValidIsoDate } from "@/lib/iso-date";
import type { SerializedChildWeekEntries } from "./serialize";
import { getChildWeekEntries } from "@/use-cases/get-child-week-entries";
import { formatIsoDateUtc } from "@/lib/utils";

const ROUTE = "/admin/children";

export const createChildAction = serverAction(
  async (input: CreateChildInput) => {
    await requireAdmin();
    const created = await ChildrenFacade.create(input);
    revalidatePath(ROUTE);

    return {
      success: true as const,
      child: { id: created.id },
    };
  },
);

export const updateChildAction = serverAction(
  async (id: string, input: UpdateChildInput) => {
    await requireAdmin();
    await ChildrenFacade.update(id, input);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

export const deleteChildAction = serverAction(async (id: string) => {
  await requireAdmin();
  await ChildrenFacade.delete(id);
  revalidatePath(ROUTE);
  return { success: true as const };
});

export const createAssignmentAction = serverAction(
  async (input: AssignmentInput) => {
    await requireAdmin();
    const created = await ChildrenFacade.createAssignment(input);
    revalidatePath(ROUTE);
    return { success: true as const, assignment: created };
  },
);

export const updateAssignmentAction = serverAction(
  async (id: string, input: Partial<AssignmentInput>) => {
    await requireAdmin();
    await ChildrenFacade.updateAssignment(id, input);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

export const deleteAssignmentAction = serverAction(async (id: string) => {
  await requireAdmin();
  await ChildrenFacade.deleteAssignment(id);
  revalidatePath(ROUTE);
  return { success: true as const };
});

// Stundenplan. The weekly plan is edited as a whole ("gültig ab"); the
// calendar only changes single dates. The SB app ("/") shows the Stundenplan
// too, so both routes are revalidated.
function revalidateSchedule() {
  revalidatePath(ROUTE);
  revalidatePath("/");
}

/**
 * Sets one Schulbegleiter's Zuweisung with a child on a date, for that date
 * only or from it on. The SB app ("/") shows the children of each date.
 */
export const changeAssignmentAction = serverAction(
  async (input: AssignmentChangeInput) => {
    await requireAdmin();
    await ChildrenFacade.changeAssignment(input);
    revalidateSchedule();
    return { success: true as const };
  },
);

export const resetAssignmentDayAction = serverAction(
  async (childId: string, profileId: string, date: string) => {
    await requireAdmin();
    await ChildrenFacade.resetAssignmentDay(childId, profileId, date);
    revalidateSchedule();
    return { success: true as const };
  },
);

/** Start dates of Zuweisung versions (on or after `date`) a change replaces. */
export const listAssignmentVersionsFromAction = serverAction(
  async (childId: string, profileId: string, date: string) => {
    await requireAdmin();
    return ChildrenFacade.listAssignmentVersionsFrom(childId, profileId, date);
  },
);

export const saveWeeklyPlanAction = serverAction(
  async (input: WeeklyPlanInput) => {
    await requireAdmin();
    await ChildrenFacade.saveWeeklyPlan(input);
    revalidateSchedule();
    return { success: true as const };
  },
);

/** Start dates of plan versions (on or after `validFrom`) a save replaces. */
export const listPlanVersionsFromAction = serverAction(
  async (childId: string, validFrom: string) => {
    await requireAdmin();
    return ChildrenFacade.listPlanVersionsFrom(childId, validFrom);
  },
);

export const setDayScheduleAction = serverAction(
  async (input: DayScheduleInput) => {
    await requireAdmin();
    await ChildrenFacade.setDaySchedule(input);
    revalidateSchedule();
    return { success: true as const };
  },
);

export const resetDayScheduleAction = serverAction(
  async (childId: string, date: string) => {
    await requireAdmin();
    await ChildrenFacade.resetDaySchedule(childId, date);
    revalidateSchedule();
    return { success: true as const };
  },
);

export const saveAbsenceAction = serverAction(async (input: AbsenceInput) => {
  await requireAdmin();
  await ChildrenFacade.saveAbsence(input);
  revalidatePath(ROUTE);
  return { success: true as const };
});

export const deleteAbsenceAction = serverAction(async (id: string) => {
  await requireAdmin();
  await ChildrenFacade.deleteAbsence(id);
  revalidatePath(ROUTE);
  return { success: true as const };
});

export const listWorkEventsForChildAction = serverAction(
  async (childId: string, query?: HistoryQuery) => {
    await requireAdmin();

    const parsedQuery = query ? HistoryQuerySchema.parse(query) : undefined;
    const bounds = await ChildrenFacade.getEventDateBoundsForChild(childId);
    const period = resolveHistoryPeriod(parsedQuery, bounds);

    const events = await ChildrenFacade.listWorkEventsForChild(
      childId,
      historyRange(period),
      period.order,
    );
    // Corrections the Schulbegleiter has not confirmed yet, which the admin
    // can take back ("Korrektur zurücknehmen"), and the signed originals
    // that would come back.
    const takeBacks = await ChildrenFacade.findCorrectionsToTakeBack(events);

    // Fetch each signed event's signature once, in parallel; failed/missing
    // fetches just leave the row without an image rather than aborting the
    // whole load. Bounded to the selected period, so this never fans out across
    // a child's entire history.
    const signaturesByEventId = new Map<string, string>();
    await Promise.all(
      events
        .filter((e) => e.signatureKey)
        .map(async (e) => {
          try {
            const bytes = await downloadObject(e.signatureKey!);
            signaturesByEventId.set(e.id, bytes.toString("base64"));
          } catch {
            // skip
          }
        }),
    );

    return {
      year: period.year,
      month: period.month,
      // Earliest month with data (null when the child has none). Drives the
      // picker's selectable range (everything before it is disabled, like the
      // future) and the export dialog's year floor.
      earliest: bounds
        ? {
            year: bounds.earliest.getUTCFullYear(),
            month: bounds.earliest.getUTCMonth() + 1,
          }
        : null,
      events: events.map((e) => ({
        id: e.id,
        date: formatIsoDateUtc(e.date),
        startTime: e.startTime,
        endTime: e.endTime,
        note: e.note,
        type: e.type,
        userName: e.user.name,
        userId: e.userId,
        deleted: e.deleted,
        signed: !!e.signatureKey,
        signatureBase64: signaturesByEventId.get(e.id) ?? null,
        canTakeBackCorrection: takeBacks.corrections.has(e.id),
        // A deleted, signed entry whose correction can be taken back: taking
        // it back brings this entry back with its signature.
        hasCorrectionToTakeBack: takeBacks.originals.has(e.id),
        // The month of that correction, where it is taken back: an admin may
        // have moved it to another month. Only the month, nothing else about
        // the correction.
        correctionToTakeBackMonth: monthOf(takeBacks.originals.get(e.id)),
      })),
    };
  },
);

export const createWorkEventAsAdminAction = serverAction(
  async (input: WorkEventInput) => {
    const actor = auditActor(await requireAdmin());
    await ChildrenFacade.createWorkEventAsAdmin(actor, input);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

export const updateWorkEventAsAdminAction = serverAction(
  async (id: string, input: UpdateWorkEventInput) => {
    const actor = auditActor(await requireAdmin());
    await ChildrenFacade.updateWorkEventAsAdmin(actor, id, input);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

export const deleteWorkEventAsAdminAction = serverAction(async (id: string) => {
  const actor = auditActor(await requireAdmin());
  await ChildrenFacade.deleteWorkEventAsAdmin(actor, id);
  revalidatePath(ROUTE);
  return { success: true as const };
});

// A restore withdraws every other live version of the entry (#396). The
// history asks first what it would withdraw (previewRestoreWorkEventAsAdmin-
// Action) and names it in the question; the restore then gets that list and
// refuses if it is no longer true.
export const previewRestoreWorkEventAsAdminAction = serverAction(
  async (id: string) => {
    await requireAdmin();
    return {
      withdrawals: await ChildrenFacade.previewRestoreWorkEventAsAdmin(id),
    };
  },
);

export const restoreWorkEventAsAdminAction = serverAction(
  async (id: string, expectedWithdrawals?: ExpectedRestoreWithdrawals) => {
    const actor = auditActor(await requireAdmin());
    await ChildrenFacade.restoreWorkEventAsAdmin(
      actor,
      id,
      expectedWithdrawals,
    );
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

// "Korrektur zurücknehmen": takes back an admin's correction the
// Schulbegleiter has not confirmed yet; the signed entry it replaced counts
// again, with its signature.
export const takeBackCorrectionAsAdminAction = serverAction(
  async (id: string) => {
    const actor = auditActor(await requireAdmin());
    await ChildrenFacade.takeBackCorrectionAsAdmin(actor, id);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

export const listChildWeekEntriesAction = serverAction(
  async (
    childId: string,
    weekStart: string,
  ): Promise<SerializedChildWeekEntries> => {
    await requireAdmin();
    // Crosses children and timesheet (the Schulbegleiter's sick reports).
    const { entries, sick } = await getChildWeekEntries(
      childId,
      parseValidIsoDate(weekStart),
    );
    return {
      entries: entries.map((e) => ({
        id: e.id,
        date: e.date.toISOString().slice(0, 10),
        startTime: e.startTime,
        endTime: e.endTime,
        userName: e.user.name,
        signed: e.signatureKey !== null,
        note: e.note,
      })),
      sick: sick.map((x) => ({
        userId: x.userId,
        date: x.date.toISOString().slice(0, 10),
      })),
    };
  },
);

export const createVertretungAction = serverAction(
  async (input: VertretungInput) => {
    await requireAdmin();
    await ChildrenFacade.createVertretung(input);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

export const updateVertretungAction = serverAction(
  async (childId: string, date: string, input: UpdateVertretungInput) => {
    await requireAdmin();
    await ChildrenFacade.updateVertretung(childId, date, input);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

export const deleteVertretungAction = serverAction(
  async (childId: string, date: string) => {
    await requireAdmin();
    await ChildrenFacade.deleteVertretung(childId, date);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

export const reportChildSickAction = serverAction(
  async (input: { childId: string; date: string; note?: string }) => {
    const { id: userId } = await requireAuth();
    const date = parseValidIsoDate(input.date);

    await ChildrenFacade.assertChildrenAccessForUser(
      userId,
      [input.childId],
      date,
    );

    await ChildrenFacade.saveAbsence(
      { childId: input.childId, date: input.date, note: input.note },
      userId,
    );

    revalidatePath("/");
    return { success: true as const };
  },
);

export const cancelChildSickAction = serverAction(async (absenceId: string) => {
  const { id: userId } = await requireAuth();

  const absence = await ChildrenFacade.getAbsenceByIdForCreator(
    absenceId,
    userId,
  );
  if (!absence) {
    throw new UserError(
      "Krankmeldung nicht gefunden oder nicht von dir erstellt.",
    );
  }

  // Up to and including the day of the absence, so a report filed ahead (on
  // Monday for Wednesday) can be taken back when plans change. A report filed
  // afterwards for a day already past can still be taken back on the day it
  // was made. A report covers one day (one row per child and day). Both days
  // by the Berlin clock, as the time recording shows them, not by UTC (which
  // has the previous day until 1:00, 2:00 in summer) or the server's zone.
  const today = todayIsoBerlin();
  const absenceDay = formatIsoDateUtc(absence.date);
  const reportDay = isoDateInBerlin(absence.createdAt);
  if (today > absenceDay && today > reportDay) {
    throw new UserError(
      "Rücknahme ist nur bis zum Tag der Abwesenheit oder am Tag der Meldung möglich.",
    );
  }

  await ChildrenFacade.deleteAbsence(absenceId);
  revalidatePath("/");
  return { success: true as const };
});
