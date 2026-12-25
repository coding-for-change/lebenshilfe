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
  CreateChildInput,
  DayScheduleInput,
  DeleteChildInput,
  UpdateAbsenceNoteInput,
  SchoolAssistantWeeklyPlanInput,
  WeeklyPlanInput,
  UpdateChildInput,
  UpdateVertretungInput,
  VertretungInput,
  WorkEventInput,
  UpdateWorkEventInput,
  HistoryQuery,
  ExpectedRestoreWithdrawals,
  SickDayInput,
  UpdateSickDayInput,
} from "./schemas";
import { HistoryQuerySchema, SickDayYearSchema } from "./schemas";
import { resolveHistoryPeriod, historyRange, monthOf } from "./history-period";
import { UserError } from "@/lib/action-result";
import { isoDateInBerlin, todayIsoBerlin } from "@/lib/dates";
import { parseValidIsoDate } from "@/lib/iso-date";
import type {
  BusyTime,
  SerializedChildDay,
  SerializedChildWeekEntries,
} from "./serialize";
import { getChildWeekEntries } from "@/use-cases/get-child-week-entries";
import { getChildDay } from "@/use-cases/get-child-day";
import { listSickSchoolAssistants } from "@/use-cases/list-sick-school-assistants";
import { formatIsoDateUtc } from "@/lib/utils";
import { entryVersion } from "@/lib/entry-version";
import { isOpenCorrection } from "@/lib/open-correction";

const ROUTE = "/admin/children";
// The admin enters and corrects a Schulbegleiter's own sick days on the
// Schulbegleiter's page (decided 2026-12-21).
const SCHOOL_ASSISTANTS_ROUTE = "/admin/school-assistants";

// A second sick report for a child and date that already has one is refused,
// and the stored one stays as it is (#416, ChildrenFacade.addAbsence).
const ALREADY_SICK_TO_ADMIN =
  "Das Kind ist für diesen Tag bereits krank gemeldet. Der vorhandene Krankheitstag bleibt unverändert.";
const ALREADY_SICK_TO_SCHULBEGLEITER =
  "Das Kind ist für diesen Tag bereits krank gemeldet. Sie müssen es nicht noch einmal melden.";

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

// `input.confirmation` is the sentence the admin typed; the deletion checks it
// whenever anything besides the child itself is stored about it (#422).
export const deleteChildAction = serverAction(
  async (id: string, input?: DeleteChildInput) => {
    await requireAdmin();
    await ChildrenFacade.delete(id, input);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

// Stundenplan. The weekly plan is edited as a whole ("gültig ab"); the
// calendar only changes single dates. The SB app ("/") shows the Stundenplan
// too, so both routes are revalidated. A change that leaves Vertretungen with
// nothing to cover is saved only when confirmed; else the answer names them
// (`savePlanChange` asks).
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
    const result = await ChildrenFacade.changeAssignment(input);
    if (result.success) revalidateSchedule();
    return result;
  },
);

export const resetAssignmentDayAction = serverAction(
  async (
    childId: string,
    profileId: string,
    date: string,
    confirmed?: true,
  ) => {
    await requireAdmin();
    const result = await ChildrenFacade.resetAssignmentDay(
      childId,
      profileId,
      date,
      confirmed,
    );
    if (result.success) revalidateSchedule();
    return result;
  },
);

/** The children a Schulbegleiter can be planned with, as of a date. */
export const getPlanningChildrenAction = serverAction(
  async (profileId: string, date: string) => {
    await requireAdmin();
    return ChildrenFacade.getPlanningChildren(profileId, date);
  },
);

/**
 * When each Schulbegleiter is planned with another child on a date, for
 * "Wer springt ein?" (free people first, busy ones marked): times and the
 * other child's name only.
 */
export const listBusyTimesAction = serverAction(
  async (childId: string, date: string): Promise<BusyTime[]> => {
    await requireAdmin();
    const day = formatIsoDateUtc(parseValidIsoDate(date));
    return ChildrenFacade.listBusyTimes(day, childId);
  },
);

/**
 * The Schulbegleiter reported sick on a date, for "Wer springt ein?"
 * (offered last and disabled): profile ids only, the same for every admin.
 * Crosses timesheet and school-assistants.
 */
export const listSickSchoolAssistantsAction = serverAction(
  async (date: string): Promise<string[]> => {
    await requireAdmin();
    const day = formatIsoDateUtc(parseValidIsoDate(date));
    return listSickSchoolAssistants(day);
  },
);

/**
 * One date of a child's plan, for tap-to-place in the Schulbegleiter's
 * calendar. Crosses children and timesheet (who is reported sick).
 */
export const getChildDayAction = serverAction(
  async (childId: string, date: string): Promise<SerializedChildDay> => {
    await requireAdmin();
    const day = formatIsoDateUtc(parseValidIsoDate(date));
    return getChildDay(childId, day);
  },
);

/** Saves a Schulbegleiter's weekly schedule, with several children at once. */
export const saveSchoolAssistantWeeklyPlanAction = serverAction(
  async (input: SchoolAssistantWeeklyPlanInput) => {
    await requireAdmin();
    const result = await ChildrenFacade.saveSchoolAssistantWeeklyPlan(input);
    if (result.success) revalidateSchedule();
    return result;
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
    const result = await ChildrenFacade.saveWeeklyPlan(input);
    if (result.success) revalidateSchedule();
    return result;
  },
);

/** Weekday and start date of the Stundenplan versions from `validFrom` on. */
export const listPlanVersionsFromAction = serverAction(
  async (childId: string, validFrom: string) => {
    await requireAdmin();
    return ChildrenFacade.listPlanVersionsFrom(childId, validFrom);
  },
);

export const setDayScheduleAction = serverAction(
  async (input: DayScheduleInput) => {
    await requireAdmin();
    const result = await ChildrenFacade.setDaySchedule(input);
    if (result.success) revalidateSchedule();
    return result;
  },
);

export const resetDayScheduleAction = serverAction(
  async (childId: string, date: string, confirmed?: true) => {
    await requireAdmin();
    const result = await ChildrenFacade.resetDaySchedule(
      childId,
      date,
      confirmed,
    );
    if (result.success) revalidateSchedule();
    return result;
  },
);

export const saveAbsenceAction = serverAction(async (input: AbsenceInput) => {
  await requireAdmin();
  // Who entered an admin's sick day is not recorded yet (#81).
  const stored = await ChildrenFacade.addAbsence(input, null);
  if (!stored) throw new UserError(ALREADY_SICK_TO_ADMIN);
  revalidatePath(ROUTE);
  return { success: true as const };
});

export const deleteAbsenceAction = serverAction(async (id: string) => {
  await requireAdmin();
  await ChildrenFacade.deleteAbsence(id);
  revalidatePath(ROUTE);
  return { success: true as const };
});

// "Notiz bearbeiten" on a child's sick day: admins only, for any sick day,
// whoever reported it (decided 2026-12-21). Recorded in the audit log without
// the note's text (ChildrenFacade.updateAbsenceNote).
export const updateAbsenceNoteAction = serverAction(
  async (id: string, input: UpdateAbsenceNoteInput) => {
    const actor = auditActor(await requireAdmin());
    await ChildrenFacade.updateAbsenceNote(actor, id, input);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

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
        // What the edit dialog sends back, so a save after a change in
        // between is refused (updateWorkEventAsAdmin).
        version: entryVersion(e),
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
        // An admin's correction that waits for the Schulbegleiter's
        // signature. Deleting it leaves the signed entry it replaced
        // withdrawn, and the delete question says so.
        isOpenCorrection: isOpenCorrection(e),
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
    return ChildrenFacade.previewRestoreWorkEventAsAdmin(id);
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

// ----- A Schulbegleiter's own sick days, entered by an admin ----------------
// (decided 2026-12-21). The admin enters and corrects them; the
// Schulbegleiter signs them in "Änderungen bestätigen", or rejects a
// correction (rejectCorrectionAction). Deleting one, taking back a
// correction and restoring use the actions above, as for any entry.

// The year's sick days of the Schulbegleiter with the profile `profileId`,
// for the list on their page, and the months they have handed over (the
// dialog warns before a sick day goes into one). Null for a profile whose
// invitation is open.
export const listSickDaysForSchoolAssistantAction = serverAction(
  async (profileId: string, year: number) => {
    await requireAdmin();
    const listed = await ChildrenFacade.listSickDaysOfSchoolAssistant(
      profileId,
      SickDayYearSchema.parse(year),
    );
    if (!listed) return null;
    return {
      sickDays: listed.events.map((e) => ({
        id: e.id,
        // What the edit dialog sends back, so a save after a change in
        // between is refused (updateSickDayAsAdmin).
        version: entryVersion(e),
        date: formatIsoDateUtc(e.date),
        note: e.note,
        signed: !!e.signatureKey,
        // An admin's correction of a signed sick day that the
        // Schulbegleiter has not confirmed yet.
        isCorrection: isOpenCorrection(e),
        // Such a correction that can be taken back now.
        canTakeBackCorrection: listed.corrections.has(e.id),
      })),
      handedOverMonths: listed.handedOverMonths,
    };
  },
);

export const createSickDayAsAdminAction = serverAction(
  async (input: SickDayInput) => {
    const actor = auditActor(await requireAdmin());
    await ChildrenFacade.createSickDayAsAdmin(actor, input);
    revalidatePath(SCHOOL_ASSISTANTS_ROUTE);
    return { success: true as const };
  },
);

export const updateSickDayAsAdminAction = serverAction(
  async (id: string, input: UpdateSickDayInput) => {
    const actor = auditActor(await requireAdmin());
    await ChildrenFacade.updateSickDayAsAdmin(actor, id, input);
    revalidatePath(SCHOOL_ASSISTANTS_ROUTE);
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
        userId: e.userId,
        reported: e.type === "WORK" && e.requestId !== null,
        kind: e.type === "INDIRECT" ? ("indirect" as const) : ("work" as const),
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
  async (id: string, input: UpdateVertretungInput) => {
    await requireAdmin();
    await ChildrenFacade.updateVertretung(id, input);
    revalidatePath(ROUTE);
    return { success: true as const };
  },
);

export const deleteVertretungAction = serverAction(async (id: string) => {
  await requireAdmin();
  await ChildrenFacade.deleteVertretung(id);
  revalidatePath(ROUTE);
  return { success: true as const };
});

export const reportChildSickAction = serverAction(
  async (input: { childId: string; date: string; note?: string }) => {
    const { id: userId } = await requireAuth();
    const date = parseValidIsoDate(input.date);

    await ChildrenFacade.assertChildrenAccessForUser(
      userId,
      [input.childId],
      date,
    );

    // Only after the access check, so the refusal never tells someone who
    // doesn't accompany the child on that day that it is sick.
    const stored = await ChildrenFacade.addAbsence(
      { childId: input.childId, date: input.date, note: input.note },
      userId,
    );
    if (!stored) throw new UserError(ALREADY_SICK_TO_SCHULBEGLEITER);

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
      "Krankmeldung nicht gefunden oder nicht von Ihnen erstellt.",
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

  await ChildrenFacade.withdrawSickReport(absenceId);
  revalidatePath("/");
  return { success: true as const };
});
