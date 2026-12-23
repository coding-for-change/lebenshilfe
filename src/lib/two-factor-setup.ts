import "server-only";

import { auth } from "./auth";
import { requireAuth } from "./auth-guards";

/**
 * Where the signed-in user's 2FA set-up stands (decided 2026-12-23):
 * - `enable`: 2FA is not set up. The set-up starts with the password.
 * - `confirm`: 2FA is set up, but the user has not yet confirmed that they
 *   saved the backup codes. The set-up shows the same codes again, on every
 *   visit (a reload, a new sign-in), until they confirm.
 * - `done`: confirmed. Nothing is left to set up, and the codes are never
 *   shown again.
 */
export type TwoFactorSetupState =
  | { step: "enable" }
  | { step: "confirm"; backupCodes: string[] }
  | { step: "done" };

/**
 * The 2FA set-up of the signed-in user, and only theirs (requireAuth). The
 * backup codes are read with Better Auth's server-only endpoint, which
 * decrypts them (they are stored encrypted, src/lib/auth.ts). They go to this
 * user's set-up page and nowhere else, and are never logged.
 */
export async function ownTwoFactorSetup(): Promise<TwoFactorSetupState> {
  const user = await requireAuth();
  if (!user.twoFactorEnabled) return { step: "enable" };
  if (user.twoFactorBackupCodesConfirmedAt) return { step: "done" };
  const { backupCodes } = await auth.api.viewBackupCodes({
    body: { userId: user.id },
  });
  return { step: "confirm", backupCodes };
}
