import "server-only";

import {
  getUserByEmail,
  findUserById,
  createUser,
  deleteUserById,
  deleteUserWithLastOwnerGuard,
  getAllSchoolAssistants,
  listAdminUsers,
  countOwners,
  updateUserRole,
  resetUserTwoFactor,
  clearUnverifiedTwoFactor,
  confirmTwoFactorBackupCodes,
  unlockUserTwoFactor,
  findAccountForDataExport,
} from "./services";
import { Role } from "@/generated/prisma";
import { UserError } from "@/lib/action-result";
import type { AuditActor } from "@/lib/audit";

export const UserFacade = {
  async ensureUserExistsAndProvision(email: string, role: Role, name: string) {
    const existing = await getUserByEmail(email);
    if (existing) {
      return existing;
    }
    return createUser(email, name, role);
  },

  async getSchoolAssistants() {
    return getAllSchoolAssistants();
  },

  async deleteUser(targetId: string) {
    return deleteUserById(targetId);
  },

  // ----- User-management surface (Admin & Owner) -----

  async listAdminUsers() {
    return listAdminUsers();
  },

  async countOwners() {
    return countOwners();
  },

  async getById(id: string) {
    return findUserById(id);
  },

  async getByEmail(email: string) {
    return getUserByEmail(email);
  },

  async promoteToOwner(actor: AuditActor, userId: string) {
    const user = await findUserById(userId);
    if (!user) {
      throw new UserError("Benutzer nicht gefunden.");
    }
    if (user.role === Role.OWNER) {
      return user;
    }
    if (user.role !== Role.ADMIN) {
      throw new UserError("Nur Admins können zum Hauptadmin befördert werden.");
    }
    return updateUserRole(userId, Role.OWNER, actor);
  },

  // Removes a user, enforcing the "always at least one owner" invariant atomically.
  async removeUser(actor: AuditActor, userId: string) {
    return deleteUserWithLastOwnerGuard(userId, actor);
  },

  async resetTwoFactor(actor: AuditActor, userId: string) {
    return resetUserTwoFactor(userId, actor);
  },

  // Self-service cleanup before a fresh 2FA enrollment: removes a stale row left
  // by an interrupted setup so better-auth's enable() starts from a clean slate.
  async clearUnverifiedTwoFactor(userId: string) {
    return clearUnverifiedTwoFactor(userId);
  },

  /**
   * The user confirms that they saved their backup codes, which finishes the
   * 2FA set-up. Only their own account (the action passes the caller), and
   * only with 2FA set up.
   */
  async confirmTwoFactorBackupCodes(actor: AuditActor, userId: string) {
    return confirmTwoFactorBackupCodes(userId, actor);
  },

  async unlockTwoFactor(actor: AuditActor, userId: string) {
    return unlockUserTwoFactor(userId, actor);
  },

  /**
   * Account data and active sessions for a data-subject export, without any
   * secret (password hash, 2FA secret, backup codes, session token). Null if
   * there is no such account.
   */
  async getAccountForDataExport(userId: string) {
    return findAccountForDataExport(userId);
  },
};
