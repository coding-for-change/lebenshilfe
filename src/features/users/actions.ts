"use server";

import { serverAction } from "@/lib/server-action";

import { revalidatePath } from "next/cache";
import { Role } from "@/generated/prisma/client";
import { requireAdmin, requireOwner } from "@/lib/auth-guards";
import { UserError } from "@/lib/action-result";
import { auditActor } from "@/lib/audit";
import { InvitationFacade } from "@/features/invitations/facade";
import { inviteAdminUserUseCase } from "@/use-cases/invite-admin-user";
import { UserFacade } from "./facade";
import type { InviteAdminUserInput } from "./schemas";

const ROUTE = "/admin/user-management";

// Inviting checks users, invitations and Schulbegleiter, so it stays a use
// case. The use case checks again and records the inviting admin.
export const inviteAdminUserAction = serverAction(
  async (input: InviteAdminUserInput) => {
    await requireAdmin();
    await inviteAdminUserUseCase(input);
    revalidatePath(ROUTE);
    return { success: true };
  },
);

export const promoteUserToOwnerAction = serverAction(async (userId: string) => {
  const actor = auditActor(await requireOwner());
  await UserFacade.promoteToOwner(actor, userId);
  revalidatePath(ROUTE);
  return { success: true };
});

export const removeAdminUserAction = serverAction(async (userId: string) => {
  const actor = await requireAdmin();

  if (actor.id === userId) {
    throw new UserError("Sie können sich nicht selbst entfernen.");
  }

  const target = await UserFacade.getById(userId);
  if (!target) {
    throw new UserError("Benutzer nicht gefunden.");
  }
  if (target.role === Role.SCHOOL_ASSISTANT) {
    throw new UserError(
      "Schulbegleiter können hier nicht entfernt werden. Bitte über die Schulbegleiter-Verwaltung.",
    );
  }
  if (target.role === Role.OWNER) {
    await requireOwner();
  }

  // The facade enforces the "always at least one owner" invariant inside a transaction.
  await UserFacade.removeUser(auditActor(actor), userId);
  revalidatePath(ROUTE);
  return { success: true };
});

export const resetUserTwoFactorAction = serverAction(async (userId: string) => {
  const actor = auditActor(await requireAdmin());

  const target = await UserFacade.getById(userId);
  if (!target) {
    throw new UserError("Benutzer nicht gefunden.");
  }
  // Only an owner may reset an owner's second factor; any admin may reset others'.
  if (target.role === Role.OWNER) {
    await requireOwner();
  }

  await UserFacade.resetTwoFactor(actor, userId);
  revalidatePath(ROUTE);
  return { success: true };
});

export const unlockUserTwoFactorAction = serverAction(
  async (userId: string) => {
    const actor = auditActor(await requireAdmin());

    const target = await UserFacade.getById(userId);
    if (!target) {
      throw new UserError("Benutzer nicht gefunden.");
    }
    // Only an owner may lift an owner's lockout; any admin may unlock others'.
    if (target.role === Role.OWNER) {
      await requireOwner();
    }

    await UserFacade.unlockTwoFactor(actor, userId);
    revalidatePath(ROUTE);
    return { success: true };
  },
);

// Admin invitations belong to the invitations feature; these two actions only
// call its facade.
export const resendAdminInvitationAction = serverAction(
  async (invitationId: string) => {
    const actor = auditActor(await requireAdmin());

    const invitation = await InvitationFacade.getById(invitationId);
    if (!invitation) {
      throw new UserError("Einladung nicht gefunden.");
    }
    if (invitation.role === Role.OWNER) {
      await requireOwner();
    }

    // With the name the admin entered (null on an invitation sent before
    // the name was stored: then the person still types it).
    await InvitationFacade.regenerateAndSend(
      actor,
      invitation.email,
      invitation.role,
      invitation.name,
    );
    revalidatePath(ROUTE);
    return { success: true };
  },
);

export const cancelAdminInvitationAction = serverAction(
  async (invitationId: string) => {
    const actor = auditActor(await requireAdmin());

    const invitation = await InvitationFacade.getById(invitationId);
    if (!invitation) {
      throw new UserError("Einladung nicht gefunden.");
    }
    if (invitation.role === Role.OWNER) {
      await requireOwner();
    }

    await InvitationFacade.cancelById(actor, invitationId);
    revalidatePath(ROUTE);
    return { success: true };
  },
);
