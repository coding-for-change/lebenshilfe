"use server";

import { serverAction } from "@/lib/server-action";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth-guards";
import { UserError } from "@/lib/action-result";
import { SchoolAssistantsFacade } from "./facade";
import type {
  CreateSchoolAssistantInput,
  DeleteSchoolAssistantInput,
  UpdateSchoolAssistantInput,
} from "./schemas";
import { createSchoolAssistantUseCase } from "@/use-cases/create-school-assistant";
import { resendSchoolAssistantInvitationUseCase } from "@/use-cases/resend-school-assistant-invitation";
import { deleteSchoolAssistantUseCase } from "@/use-cases/delete-school-assistant";

const ROUTE = "/admin/school-assistants";

// Creating, deleting and re-inviting a Schulbegleiter also touch accounts and
// invitations, so they stay use cases. Each use case checks again and records
// the acting admin.
export const createSchoolAssistantAction = serverAction(
  async (input: CreateSchoolAssistantInput) => {
    await requireAdmin();
    await createSchoolAssistantUseCase(input);
    revalidatePath(ROUTE);
    return { success: true };
  },
);

export const updateSchoolAssistantAction = serverAction(
  async (profileId: string, input: UpdateSchoolAssistantInput) => {
    await requireAdmin();
    await SchoolAssistantsFacade.update(profileId, input);
    revalidatePath(ROUTE);
    // A rename also affects the assignment chips and Einsatz labels in the
    // child calendar (which read user.name), so refresh that route too.
    revalidatePath("/admin/children");
    return { success: true };
  },
);

// What the delete dialog lists before the admin confirms.
export const getSchoolAssistantDeletionSummaryAction = serverAction(
  async (profileId: string) => {
    await requireAdmin();
    const summary = await SchoolAssistantsFacade.getDeletionSummary(profileId);
    if (!summary) throw new UserError("Schulbegleiter nicht gefunden.");
    return summary;
  },
);

// `input.confirmation` is the phrase the admin typed; the deletion checks it
// whenever an account goes with the profile.
export const deleteSchoolAssistantAction = serverAction(
  async (profileId: string, input: DeleteSchoolAssistantInput) => {
    await requireAdmin();
    await deleteSchoolAssistantUseCase(profileId, input);
    revalidatePath(ROUTE);
    return { success: true };
  },
);

export const resendSchoolAssistantInvitationAction = serverAction(
  async (profileId: string) => {
    await requireAdmin();
    await resendSchoolAssistantInvitationUseCase(profileId);
    revalidatePath(ROUTE);
    return { success: true };
  },
);

export const listWorkEventsForUserAction = serverAction(
  async (userId: string) => {
    await requireAdmin();
    const events = await SchoolAssistantsFacade.listWorkEventsForUser(userId);
    return events.map((e) => ({
      id: e.id,
      date: e.date.toISOString().slice(0, 10),
      startTime: e.startTime,
      endTime: e.endTime,
      note: e.note,
      childName: e.child
        ? `${e.child.firstName} ${e.child.lastName}`
        : "Unbekannt",
      childId: e.childId,
      deleted: e.deleted,
    }));
  },
);
