"use server";

import { serverAction } from "@/lib/server-action";

import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth-guards";
import { auditActor } from "@/lib/audit";
import type { IsoDate } from "@/lib/dates";
import { parseValidIsoDate } from "@/lib/iso-date";
import { formatIsoDateUtc } from "@/lib/utils";
import { TimesheetFacade } from "./facade";
import { ChildrenFacade } from "@/features/children/facade";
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
 * The caller's assigned children in the week of a date the start page has not
 * loaded (an entry recorded late, or a child's sick day far ahead).
 */
export const getOwnChildrenInWeekOfAction = serverAction(
  async (date: string) => {
    const user = await requireAuth();
    const week = await ChildrenFacade.getOwnChildrenInWeekOf(
      user.id,
      parseValidIsoDate(date),
    );
    return {
      ...week,
      holidays: week.holidays.map((h) => ({
        ...h,
        startDate: formatIsoDateUtc(h.startDate) as IsoDate,
        endDate: formatIsoDateUtc(h.endDate) as IsoDate,
      })),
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
