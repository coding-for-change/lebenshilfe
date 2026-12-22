import { Role } from "@/generated/prisma/client";
import { requireAdmin } from "@/lib/auth-guards";
import { InvitationFacade } from "@/features/invitations/facade";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { auditActor } from "@/lib/audit";

export async function resendSchoolAssistantInvitationUseCase(
  profileId: string,
) {
  const actor = auditActor(await requireAdmin());
  const email = await SchoolAssistantsFacade.getEmailForResend(profileId);
  // No name: sign-up reads the Schulbegleiter's name from their profile.
  await InvitationFacade.regenerateAndSend(
    actor,
    email,
    Role.SCHOOL_ASSISTANT,
    null,
  );
  return { success: true };
}
