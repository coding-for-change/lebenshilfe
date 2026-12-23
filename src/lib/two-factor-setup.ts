import "server-only";

import { isAPIError } from "better-auth/api";

import { auth } from "./auth";
import { requireAuth } from "./auth-guards";
import { errorFields, logger } from "./logger";
import { isOwner } from "./roles";

/**
 * Where the signed-in user's 2FA set-up stands (decided 2026-12-23):
 * - `enable`: 2FA is not set up. The set-up starts with the password.
 * - `confirm`: 2FA is set up, but the user has not yet confirmed that they
 *   saved the backup codes. The set-up shows the same codes again, on every
 *   visit (a reload, a new sign-in), until they confirm.
 * - `incomplete`: 2FA is on and not confirmed, but its stored set-up is gone
 *   or can't be read, so there are no codes to show. Only an admin's
 *   "2FA zurücksetzen" in the Benutzerverwaltung clears it: an owner's
 *   account only another owner (canResetTwoFactor in src/lib/roles.ts).
 * - `done`: confirmed. Nothing is left to set up, and the codes are never
 *   shown again.
 */
export type TwoFactorSetupState =
  | { step: "enable" }
  | { step: "confirm"; backupCodes: string[] }
  | { step: "incomplete"; ownerAccount: boolean }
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
  try {
    const { backupCodes } = await auth.api.viewBackupCodes({
      body: { userId: user.id },
    });
    return { step: "confirm", backupCodes };
  } catch (error) {
    // Better Auth refuses to read the codes when the account has 2FA on but
    // no stored set-up (BACKUP_CODES_NOT_ENABLED), or one whose codes don't
    // decrypt to a list (INVALID_BACKUP_CODE). Then the page says what to do
    // instead of failing. Never the `enable` step: setting 2FA up anew over
    // one that is on is the admin's reset, not the user's. Any other error
    // (the database not reachable) is not a broken set-up and still fails.
    if (!isAPIError(error)) throw error;
    // Without the account: errorFields gives only the error's name and code.
    logger.error(
      errorFields(error),
      "[2fa] the backup codes of a set-up waiting for its confirmation could not be read",
    );
    return { step: "incomplete", ownerAccount: isOwner(user.role) };
  }
}
