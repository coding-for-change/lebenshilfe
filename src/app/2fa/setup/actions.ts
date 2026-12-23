"use server";

import { redirect } from "next/navigation";
import { serverAction } from "@/lib/server-action";

import { auditActor } from "@/lib/audit";
import { requireAuth } from "@/lib/auth-guards";
import { UserFacade } from "@/features/users/facade";

// Called by the setup form right before better-auth's twoFactor.enable(). If an
// earlier enrollment was interrupted, a stale two_factor row lingers and enable()
// would inherit its `verified` flag onto the new secret, making every code read
// as invalid. Clearing it first keeps 2FA setup self-healing — no admin reset
// needed. No-op once 2FA is actually enabled (see facade/service guard).
export const prepareTwoFactorSetupAction = serverAction(async () => {
  const user = await requireAuth();
  await UserFacade.clearUnverifiedTwoFactor(user.id);
  return { success: true };
});

// "Fertig" on the backup codes: the caller confirms that they saved them,
// which finishes the 2FA set-up (decided 2026-12-23). It takes no user: it
// confirms only the caller's own account, and only once 2FA is set up. Until
// then the set-up page shows the same codes again, and requireAdmin() and
// requireOwner() send the user there. Then on to the start page.
export const confirmTwoFactorBackupCodesAction = serverAction(async () => {
  const user = await requireAuth();
  await UserFacade.confirmTwoFactorBackupCodes(auditActor(user), user.id);
  redirect("/");
});
