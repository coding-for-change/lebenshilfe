import { requireAdmin } from "@/lib/auth-guards";
import { InvitationFacade } from "@/features/invitations/facade";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import type { DeleteSchoolAssistantInput } from "@/features/school-assistants/schemas";
import { logBusinessEvent } from "@/lib/logger";
import { UserError } from "@/lib/action-result";
import { auditActor } from "@/lib/audit";

/**
 * An admin deletes a Schulbegleiter entry. Also withdraws any open invitation
 * for that email: otherwise the link in the invitation email would still work
 * and create an account for a Schulbegleiter who no longer exists.
 *
 * If the Schulbegleiter has an account, `input.confirmation` must carry the
 * typed confirmation phrase (checked in SchoolAssistantsFacade.delete).
 */
export async function deleteSchoolAssistantUseCase(
  profileId: string,
  input: DeleteSchoolAssistantInput,
) {
  const actor = await requireAdmin();

  const profile = await SchoolAssistantsFacade.getById(profileId);
  if (!profile) {
    throw new UserError("Schulbegleiter nicht gefunden.");
  }

  // `deleted` holds who was deleted and the counts of what went with them;
  // the facade also records them in the audit log.
  const deleted = await SchoolAssistantsFacade.delete(
    profileId,
    input,
    auditActor(actor),
  );
  await InvitationFacade.cancelOpenForEmail(profile.email);

  const { summary, signatureFiles } = deleted;
  logBusinessEvent("SCHOOL_ASSISTANT_DELETED", {
    profileId,
    deletedByUserId: actor.id,
    account: summary.account,
    entries: summary.entries.total,
    signedEntries: summary.entries.signed,
    monthlyReports: summary.monthlyReports,
    requests: summary.requests.total,
    assignedChildren: summary.assignedChildren,
    vertretungen: summary.vertretungen,
    signatureFilesDeleted: signatureFiles.deleted,
    signatureFilesFailed: signatureFiles.failed,
  });

  return { success: true };
}
