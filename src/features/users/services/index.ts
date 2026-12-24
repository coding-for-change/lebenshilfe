import "server-only";

import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { randomUUID } from "crypto";
import { UserError } from "@/lib/action-result";
import { recordAudit, type AuditActor } from "@/lib/audit";

/** The confirmation of the backup codes, for an account without 2FA. */
export const TWO_FACTOR_NOT_SET_UP =
  "Die Zwei-Faktor-Authentifizierung ist für Ihr Konto noch nicht eingerichtet.";

export async function getUserByEmail(email: string) {
  return prisma.user.findUnique({ where: { email } });
}

export async function findUserById(id: string) {
  return prisma.user.findUnique({ where: { id } });
}

export async function createUser(email: string, name: string, role: Role) {
  return prisma.user.create({
    data: {
      id: randomUUID(), // Standard string ID matching Auth setups
      email,
      name,
      role,
    },
  });
}

export async function getAllSchoolAssistants() {
  return prisma.user.findMany({ where: { role: Role.SCHOOL_ASSISTANT } });
}

export async function listAdminUsers() {
  const users = await prisma.user.findMany({
    where: { role: { in: [Role.ADMIN, Role.OWNER] } },
    orderBy: [{ role: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      createdAt: true,
      twoFactorEnabled: true,
      // Surface whether a two_factor row exists at all — a stale/partially
      // enrolled row can linger with twoFactorEnabled=false and block a fresh
      // setup (better-auth's enable() inherits its `verified` flag), so admins
      // need to be able to reset it even when 2FA reads as disabled.
      _count: { select: { twoFactors: true } },
    },
  });
  return users.map(({ _count, ...user }) => ({
    ...user,
    hasTwoFactorRow: _count.twoFactors > 0,
  }));
}

export async function countOwners() {
  return prisma.user.count({ where: { role: Role.OWNER } });
}

export async function updateUserRole(
  id: string,
  role: Role,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.user.findUniqueOrThrow({
      where: { id },
      select: { role: true },
    });
    const updated = await tx.user.update({ where: { id }, data: { role } });
    await recordAudit(tx, {
      actor,
      action: "USER_ROLE_CHANGED",
      objectType: "User",
      objectId: id,
      subjectUserId: id,
      details: { from: before.role, to: updated.role },
    });
    return updated;
  });
}

export async function deleteUserById(id: string) {
  return prisma.user.delete({ where: { id } });
}

// Clears a user's 2FA enrollment so they must set up a fresh authenticator on
// next sign-in (admin recovery for a user who lost their device and codes).
export async function resetUserTwoFactor(id: string, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id } });
    if (!user) {
      throw new UserError("Benutzer nicht gefunden.");
    }
    const { count } = await tx.twoFactor.deleteMany({ where: { userId: id } });
    // The backup codes went with the enrollment, and so does the
    // confirmation that they were saved: the next set-up asks for it again.
    await tx.user.update({
      where: { id },
      data: { twoFactorEnabled: false, twoFactorBackupCodesConfirmedAt: null },
    });
    await recordAudit(tx, {
      actor,
      action: "TWO_FACTOR_RESET",
      objectType: "User",
      objectId: id,
      subjectUserId: id,
      details: {
        targetRole: user.role,
        wasEnabled: user.twoFactorEnabled,
        removedEnrollments: count,
      },
    });
    return user;
  });
}

// Drops any leftover two_factor row for a user who has NOT completed 2FA setup
// (twoFactorEnabled=false). An interrupted enrollment leaves a stale row behind;
// better-auth's enable() then inherits that row's `verified` flag onto the fresh
// secret, so every code the user enters reads as invalid. Clearing it first lets
// a new setup start clean. Deliberately a no-op when 2FA is actually enabled, so
// it can never wipe a working enrollment.
export async function clearUnverifiedTwoFactor(id: string) {
  const user = await prisma.user.findUnique({
    where: { id },
    select: { twoFactorEnabled: true },
  });
  if (!user || user.twoFactorEnabled) return;
  await prisma.twoFactor.deleteMany({ where: { userId: id } });
}

// The user confirms in the 2FA set-up that they saved their backup codes:
// only then is the set-up finished (decided 2026-12-23). Only for an account
// with 2FA set up; a second confirmation changes nothing and records nothing.
// The record says that it happened, never the codes.
export async function confirmTwoFactorBackupCodes(
  id: string,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({
      where: {
        id,
        twoFactorEnabled: true,
        twoFactorBackupCodesConfirmedAt: null,
      },
      data: { twoFactorBackupCodesConfirmedAt: new Date() },
    });
    if (count === 0) {
      const user = await tx.user.findUnique({
        where: { id },
        select: { twoFactorEnabled: true },
      });
      if (!user?.twoFactorEnabled) {
        throw new UserError(TWO_FACTOR_NOT_SET_UP);
      }
      return;
    }
    await recordAudit(tx, {
      actor,
      action: "TWO_FACTOR_BACKUP_CODES_CONFIRMED",
      objectType: "User",
      objectId: id,
      subjectUserId: id,
    });
  });
}

// Lifts a temporary 2FA lockout (better-auth's accountLockout) without deleting
// the enrollment: resets the failed-attempt counter and clears lockedUntil, so
// the user can enter a valid code again immediately instead of waiting it out.
export async function unlockUserTwoFactor(id: string, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
    const result = await tx.twoFactor.updateMany({
      where: { userId: id },
      data: { failedVerificationCount: 0, lockedUntil: null },
    });
    await recordAudit(tx, {
      actor,
      action: "TWO_FACTOR_UNLOCKED",
      objectType: "User",
      objectId: id,
      subjectUserId: id,
    });
    return result;
  });
}

// Atomically delete a user, refusing to remove the final OWNER.
export async function deleteUserWithLastOwnerGuard(
  id: string,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id } });
    if (!user) {
      throw new UserError("Benutzer nicht gefunden.");
    }
    if (user.role === Role.OWNER) {
      const owners = await tx.user.count({ where: { role: Role.OWNER } });
      if (owners <= 1) {
        throw new UserError(
          "Der letzte Hauptadmin kann nicht entfernt werden.",
        );
      }
    }
    await tx.user.delete({ where: { id } });
    await recordAudit(tx, {
      actor,
      action: "USER_REMOVED",
      objectType: "User",
      objectId: id,
      subjectUserId: id,
      details: { role: user.role },
    });
    return user;
  });
}

/**
 * The account fields for a data-subject export (Art. 15/20 DSGVO), every
 * stored session (also the expired ones, which still hold an IP address and a
 * browser), the sign-in methods and the 2FA state. Selected field by field:
 * password hashes and provider tokens (account table), 2FA secrets and backup
 * codes, and session tokens are never read here.
 */
export async function findAccountForDataExport(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      emailVerified: true,
      twoFactorEnabled: true,
      twoFactorBackupCodesConfirmedAt: true,
      banned: true,
      banReason: true,
      banExpires: true,
      createdAt: true,
      updatedAt: true,
      sessions: {
        select: {
          createdAt: true,
          updatedAt: true,
          expiresAt: true,
          ipAddress: true,
          userAgent: true,
        },
        orderBy: { createdAt: "asc" },
      },
      accounts: {
        select: { providerId: true, createdAt: true, updatedAt: true },
        orderBy: { createdAt: "asc" },
      },
      twoFactors: {
        select: {
          verified: true,
          failedVerificationCount: true,
          lockedUntil: true,
        },
      },
    },
  });
}
