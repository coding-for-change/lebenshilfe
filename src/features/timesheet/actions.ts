"use server";

import { serverAction } from "@/lib/server-action";

import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth-guards";
import { auditActor } from "@/lib/audit";
import { TimesheetFacade } from "./facade";
import { createTimesheetEvent } from "@/use-cases/create-timesheet-event";
import { createIndirectEventByName } from "@/use-cases/create-indirect-event-by-name";
import type {
  ConfirmWorkEventsInput,
  CreateEventInput,
  CreateIndirectByNameInput,
  CreatePoolWorkEventInput,
  SubmitMonthlyReportInput,
} from "./schemas";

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
