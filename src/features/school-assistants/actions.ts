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
import { getSchoolAssistantWeek } from "@/use-cases/get-school-assistant-week";
import { parseValidIsoDate } from "@/lib/iso-date";
import { formatIsoDateUtc } from "@/lib/utils";
import type { SerializedSchoolAssistantWeek } from "./serialize";

const ROUTE = "/admin/school-assistants";

// Creating, deleting and re-inviting a Schulbegleiter also touch accounts and
// invitations, so they stay use cases. Each use case checks again and records
// the acting admin.
export const createSchoolAssistantAction = serverAction(
  async (input: CreateSchoolAssistantInput) => {
    await requireAdmin();
    const { name, invitationSent } = await createSchoolAssistantUseCase(input);
    // Also when the invitation failed: the list then shows the new person,
    // with "Einladung erneut senden" (#435).
    revalidatePath(ROUTE);
    if (!invitationSent) {
      throw new UserError(
        `${name} wurde gespeichert, aber die Einladung konnte nicht gesendet werden. Bitte „Einladung erneut senden“ nutzen.`,
      );
    }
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

// Read-only calendar of one Schulbegleiter for admins (Kalender tab in the
// Schulbegleiter detail). Planned time comes from the children (their
// Stundenplan, Zuweisungen and Vertretungen), entries from the
// Schulbegleiter's timesheet: a use case across both features.
export const getSchoolAssistantWeekAction = serverAction(
  async (
    profileId: string,
    weekStart: string,
  ): Promise<SerializedSchoolAssistantWeek> => {
    await requireAdmin();
    const from = parseValidIsoDate(weekStart);
    const { profile, children, schedule, slots, reported, events } =
      await getSchoolAssistantWeek(profileId, from);
    return {
      weekStart,
      children: children.map((c) => ({
        id: c.id,
        name: `${c.firstName} ${c.lastName}`,
        schoolName: c.school?.name ?? null,
        holidays: (c.school?.holidayPlan?.holidays ?? []).map((h) => ({
          name: h.name,
          startDate: formatIsoDateUtc(h.startDate),
          endDate: formatIsoDateUtc(h.endDate),
        })),
        scheduleDays: schedule
          .filter((d) => d.childId === c.id)
          .map((d) => ({ date: d.date, blocks: d.blocks })),
        slots: slots
          .filter((s) => s.childId === c.id)
          .map((s) => ({ date: s.date, startTime: s.start, endTime: s.end })),
        vertretungen: c.vertretungen.map((v) => ({
          date: formatIsoDateUtc(v.date),
          startTime: v.startTime,
          endTime: v.endTime,
          bySelf: v.substituteProfileId === profile.id,
          replacesSelf:
            v.substituteProfileId !== profile.id &&
            (v.replacedProfileId === null ||
              v.replacedProfileId === profile.id),
        })),
        reported: reported.flatMap((r) =>
          r.childId === c.id &&
          r.userId !== profile.userId &&
          r.startTime &&
          r.endTime
            ? [
                {
                  date: formatIsoDateUtc(r.date),
                  startTime: r.startTime,
                  endTime: r.endTime,
                },
              ]
            : [],
        ),
        absenceDates: c.absences.map((a) => formatIsoDateUtc(a.date)),
      })),
      entries: events.flatMap((e) =>
        e.type === "WORK" && e.childId && e.startTime && e.endTime
          ? [
              {
                id: e.id,
                childId: e.childId,
                date: formatIsoDateUtc(e.date),
                startTime: e.startTime,
                endTime: e.endTime,
                signed: e.signatureKey !== null,
                note: e.note,
              },
            ]
          : [],
      ),
      sickDates: events
        .filter((e) => e.type === "SICK")
        .map((e) => formatIsoDateUtc(e.date)),
    };
  },
);
