"use server";

import { serverAction } from "@/lib/server-action";

import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth-guards";
import { auditActor } from "@/lib/audit";
import { addDays, startOfWeekUtc, type IsoDate } from "@/lib/dates";
import { parseValidIsoDate } from "@/lib/iso-date";
import { formatIsoDateUtc } from "@/lib/utils";
import { TimesheetFacade } from "./facade";
import { ChildrenFacade } from "@/features/children/facade";
import { getOwnRecordedDays } from "@/use-cases/get-own-recorded-days";
import { createTimesheetEvent } from "@/use-cases/create-timesheet-event";
import { createIndirectEventByName } from "@/use-cases/create-indirect-event-by-name";
import type {
  ConfirmWorkEventsInput,
  CreateEventInput,
  CreateIndirectByNameInput,
  CreatePoolWorkEventInput,
  SubmitMonthlyReportInput,
} from "./schemas";

/**
 * The caller's own week of a date the start page has not loaded: their
 * assigned children with the Stundenplan (an entry recorded late, or a
 * child's sick day far ahead), and what they recorded, as the start page
 * shows it for the months it loads.
 */
export const getOwnChildrenInWeekOfAction = serverAction(
  async (date: string) => {
    const user = await requireAuth();
    const day = parseValidIsoDate(date);
    const monday = startOfWeekUtc(day);
    const [week, recorded] = await Promise.all([
      ChildrenFacade.getOwnChildrenInWeekOf(user.id, day),
      getOwnRecordedDays(user.id, monday, addDays(monday, 7)),
    ]);
    return {
      ...week,
      holidays: week.holidays.map((h) => ({
        ...h,
        startDate: formatIsoDateUtc(h.startDate) as IsoDate,
        endDate: formatIsoDateUtc(h.endDate) as IsoDate,
      })),
      events: recorded.events,
      childAbsences: recorded.childAbsences,
      substituteOn: recorded.substituteOn,
      pendingVertretungRequests: recorded.pendingVertretungRequests,
      pendingIndirectRequests: recorded.pendingIndirectRequests,
    };
  },
);

export const createEventAction = serverAction(
  async (input: CreateEventInput) => {
    const actor = auditActor(await requireAuth());
    const result = await createTimesheetEvent(actor, input);
    revalidatePath("/");
    return result;
  },
);

export const createPoolWorkEventAction = serverAction(
  async (input: CreatePoolWorkEventInput) => {
    const actor = auditActor(await requireAuth());
    const result = await TimesheetFacade.createPoolWorkEvent(actor, input);
    revalidatePath("/");
    return result;
  },
);

export const createIndirectEventByNameAction = serverAction(
  async (input: CreateIndirectByNameInput) => {
    const actor = auditActor(await requireAuth());
    const result = await createIndirectEventByName(actor, input);
    revalidatePath("/");
    return result;
  },
);

export const deleteEventAction = serverAction(async (eventId: string) => {
  const actor = auditActor(await requireAuth());
  await TimesheetFacade.deleteEvent(actor, eventId);
  revalidatePath("/");
});

// "Ablehnen" (#414): the Schulbegleiter rejects an admin's correction of
// their own signed entry instead of deleting it; the entry comes back with
// their signature. The correction must be theirs (ChildrenFacade checks it).
export const rejectCorrectionAction = serverAction(async (eventId: string) => {
  const actor = auditActor(await requireAuth());
  await ChildrenFacade.rejectCorrection(actor, eventId);
  revalidatePath("/");
});

export const submitMonthlyReportAction = serverAction(
  async (input: SubmitMonthlyReportInput) => {
    const actor = auditActor(await requireAuth());
    await TimesheetFacade.submitMonthlyReport(actor, input);
    revalidatePath("/");
  },
);

export const confirmWorkEventsAction = serverAction(
  async (input: ConfirmWorkEventsInput) => {
    const actor = auditActor(await requireAuth());
    const result = await TimesheetFacade.confirmWorkEvents(actor, input);
    revalidatePath("/");
    return result;
  },
);
