import { requireOwner } from "@/lib/auth-guards";
import { UserFacade } from "@/features/users/facade";
import { auditActor } from "@/lib/audit";

export async function promoteUserToOwnerUseCase(userId: string) {
  const actor = auditActor(await requireOwner());
  await UserFacade.promoteToOwner(actor, userId);
  return { success: true };
}
