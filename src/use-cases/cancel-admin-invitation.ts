import { requireAdmin, requireOwner } from "@/lib/auth-guards";
import { InvitationFacade } from "@/features/invitations/facade";
import { Role } from "@/generated/prisma";
import { UserError } from "@/lib/action-result";
import { auditActor } from "@/lib/audit";

export async function cancelAdminInvitationUseCase(invitationId: string) {
  const actor = auditActor(await requireAdmin());

  const invitation = await InvitationFacade.getById(invitationId);
  if (!invitation) {
    throw new UserError("Einladung nicht gefunden.");
  }
  if (invitation.role === Role.OWNER) {
    await requireOwner();
  }

  await InvitationFacade.cancelById(actor, invitationId);
  return { success: true };
}
