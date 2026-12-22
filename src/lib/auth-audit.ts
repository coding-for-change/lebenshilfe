import "server-only";

import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getIP, isAPIError } from "better-auth/api";
import type { Prisma } from "@/generated/prisma/client";
import { errorFields, logger } from "./logger";
import { auditLogRow, recordAudit, type AuditEntry } from "./audit";

/**
 * Sign-in events for the audit log (issue #81): sign-in succeeded or failed,
 * sign-out, password reset requested or completed, 2FA enabled or disabled,
 * invitation accepted. Each record carries the client's IP address and browser.
 *
 * These events change nothing of ours that the record could share a
 * transaction with; Better Auth makes its own writes. The record is written
 * right after them, and a failure to write it does not fail the sign-in: the
 * record goes to the server log instead (writeAuthAudit).
 *
 * A failed sign-in stores the user only if an account exists for the email.
 * The typed email itself is never stored.
 *
 * src/lib/auth.ts passes in the database client: in src/lib only auth.ts (and
 * child-matching.ts) may import @/lib/prisma.
 */

/** The client the sign-in events are read and written with: prisma. */
export type AuthAuditDb = Pick<Prisma.TransactionClient, "auditLog" | "user">;

export type RequestOrigin = {
  ipAddress: string | null;
  userAgent: string | null;
};

/**
 * IP address and browser of the request. The IP is resolved like Better Auth
 * does for sessions and rate limits (same headers and trusted proxies), but an
 * IPv6 address is kept whole instead of being cut to its /64 network.
 */
export function requestOrigin(
  source: { headers?: Headers | null; request?: Request | null } | null,
  advanced: BetterAuthOptions["advanced"],
): RequestOrigin {
  const headers = source?.headers ?? source?.request?.headers ?? null;
  if (!headers) return { ipAddress: null, userAgent: null };
  return {
    ipAddress: getIP(headers, {
      advanced: {
        ...advanced,
        ipAddress: { ...advanced?.ipAddress, ipv6Subnet: 128 },
      },
    }),
    userAgent: headers.get("user-agent"),
  };
}

/**
 * Writes the record. If that fails, the server log is the fallback: one line
 * with the fixed message "[audit-fallback] could not record a sign-in event"
 * (for alerts to match on) and the fields the record would have held
 * (auditLogRow: actor and role, action, object, subject, time, IP address and
 * browser clipped like in the record, details), plus the error's name and
 * code. Never the error itself: its message can hold the call's arguments
 * (errorFields in ./logger).
 */
async function writeAuthAudit(db: AuthAuditDb, entry: AuditEntry) {
  const createdAt = new Date();
  try {
    await recordAudit(db, entry);
  } catch (error) {
    logger.error(
      { ...auditLogRow(entry, createdAt), ...errorFields(error) },
      "[audit-fallback] could not record a sign-in event",
    );
  }
}

async function findAccountByEmail(db: AuthAuditDb, email: unknown) {
  if (typeof email !== "string" || !email.trim()) return null;
  return db.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: { id: true, role: true },
  });
}

function failureCode(returned: unknown): string | null {
  if (!isAPIError(returned)) return null;
  const body = returned.body as { code?: unknown } | undefined;
  return typeof body?.code === "string" ? body.code : String(returned.status);
}

const SIGN_IN = "/sign-in/email";
const VERIFY_TOTP = "/two-factor/verify-totp";
const VERIFY_BACKUP_CODE = "/two-factor/verify-backup-code";
const DISABLE_TWO_FACTOR = "/two-factor/disable";
const REQUEST_PASSWORD_RESET = "/request-password-reset";

const AUDITED_PATHS = new Set([
  SIGN_IN,
  VERIFY_TOTP,
  VERIFY_BACKUP_CODE,
  DISABLE_TWO_FACTOR,
  REQUEST_PASSWORD_RESET,
]);

const recordEndpointEvent = (db: AuthAuditDb) =>
  createAuthMiddleware(async (ctx) => {
    const path = ctx.path ?? "";
    const origin = requestOrigin(ctx, ctx.context.options.advanced);
    const returned = ctx.context.returned;
    const failed = isAPIError(returned);
    const newSession = ctx.context.newSession;

    if (path === SIGN_IN) {
      if (failed) {
        const account = await findAccountByEmail(db, ctx.body?.email);
        await writeAuthAudit(db, {
          actor: account ? { userId: account.id, role: account.role } : null,
          action: "SIGN_IN_FAILED",
          objectType: account ? "User" : null,
          objectId: account?.id ?? null,
          subjectUserId: account?.id ?? null,
          ...origin,
          details: { stage: "password", reason: failureCode(returned) },
        });
        return;
      }
      // This plugin comes after twoFactor, whose hook has already replaced the
      // session with a 2FA challenge when the account needs a second factor.
      const challenge =
        typeof returned === "object" &&
        returned !== null &&
        "twoFactorRedirect" in returned;
      if (challenge) {
        const account = await findAccountByEmail(db, ctx.body?.email);
        if (!account) return;
        await writeAuthAudit(db, {
          actor: { userId: account.id, role: account.role },
          action: "SIGN_IN_SECOND_FACTOR_REQUIRED",
          objectType: "User",
          objectId: account.id,
          subjectUserId: account.id,
          ...origin,
          details: { stage: "password" },
        });
        return;
      }
      if (newSession) {
        await writeAuthAudit(db, {
          actor: auditUser(newSession.user),
          action: "SIGN_IN_SUCCEEDED",
          objectType: "Session",
          objectId: newSession.session.id,
          subjectUserId: newSession.user.id,
          ...origin,
          details: { method: "password", secondFactor: false },
        });
      }
      return;
    }

    if (path === VERIFY_TOTP || path === VERIFY_BACKUP_CODE) {
      const method = path === VERIFY_TOTP ? "totp" : "backup-code";
      // The second step of a sign-in carries the signed 2FA challenge cookie
      // and no session yet. With a session, the code confirms a 2FA set-up.
      const challengeCookie = ctx.context.createAuthCookie("two_factor").name;
      const challengeId = await ctx.getSignedCookie(
        challengeCookie,
        ctx.context.secret,
      );
      const hasSessionCookie = Boolean(
        ctx.getCookie(ctx.context.authCookies.sessionToken.name),
      );

      if (challengeId && !hasSessionCookie) {
        if (failed) {
          // Still there after a wrong code (gone once the attempts ran out).
          const challengeValue =
            await ctx.context.internalAdapter.findVerificationValue(
              challengeId,
            );
          const user = challengeValue
            ? await db.user.findUnique({
                where: { id: challengeValue.value },
                select: { id: true, role: true },
              })
            : null;
          await writeAuthAudit(db, {
            actor: user ? { userId: user.id, role: user.role } : null,
            action: "SIGN_IN_FAILED",
            objectType: user ? "User" : null,
            objectId: user?.id ?? null,
            subjectUserId: user?.id ?? null,
            ...origin,
            details: {
              stage: "second-factor",
              method,
              reason: failureCode(returned),
            },
          });
          return;
        }
        if (newSession) {
          await writeAuthAudit(db, {
            actor: auditUser(newSession.user),
            action: "SIGN_IN_SUCCEEDED",
            objectType: "Session",
            objectId: newSession.session.id,
            subjectUserId: newSession.user.id,
            ...origin,
            details: { method, secondFactor: true },
          });
        }
        return;
      }

      // Completing the 2FA set-up turns 2FA on and issues a new session.
      if (!failed && newSession?.user.twoFactorEnabled) {
        await writeAuthAudit(db, {
          actor: auditUser(newSession.user),
          action: "TWO_FACTOR_ENABLED",
          objectType: "User",
          objectId: newSession.user.id,
          subjectUserId: newSession.user.id,
          ...origin,
        });
      }
      return;
    }

    if (path === DISABLE_TWO_FACTOR) {
      if (!failed && newSession) {
        await writeAuthAudit(db, {
          actor: auditUser(newSession.user),
          action: "TWO_FACTOR_DISABLED",
          objectType: "User",
          objectId: newSession.user.id,
          subjectUserId: newSession.user.id,
          ...origin,
        });
      }
      return;
    }

    if (path === REQUEST_PASSWORD_RESET) {
      // The response is the same for every email; so is the work done here.
      const account = await findAccountByEmail(db, ctx.body?.email);
      await writeAuthAudit(db, {
        actor: account ? { userId: account.id, role: account.role } : null,
        action: "PASSWORD_RESET_REQUESTED",
        objectType: account ? "User" : null,
        objectId: account?.id ?? null,
        subjectUserId: account?.id ?? null,
        ...origin,
        details: failed ? { reason: failureCode(returned) } : undefined,
      });
    }
  });

function auditUser(user: { id: string; role?: unknown }) {
  return {
    userId: user.id,
    role: typeof user.role === "string" ? user.role : null,
  };
}

/**
 * Better Auth plugin that records the endpoint-level sign-in events. Register
 * it after twoFactor: plugin hooks run in order, and a password sign-in only
 * counts as signed in once twoFactor has decided whether it needs a code.
 */
export function auditLogPlugin(db: AuthAuditDb) {
  return {
    id: "audit-log",
    hooks: {
      after: [
        {
          matcher: (context) => AUDITED_PATHS.has(context.path ?? ""),
          handler: recordEndpointEvent(db),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

/** Sign-out: called from the session delete hook on /sign-out. */
export async function recordSignOut(
  db: AuthAuditDb,
  session: { id: string; userId: string },
  origin: RequestOrigin,
) {
  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { role: true },
  });
  await writeAuthAudit(db, {
    actor: { userId: session.userId, role: user?.role ?? null },
    action: "SIGN_OUT",
    objectType: "Session",
    objectId: session.id,
    subjectUserId: session.userId,
    ...origin,
  });
}

/** A completed password reset (Better Auth's onPasswordReset). */
export async function recordPasswordReset(
  db: AuthAuditDb,
  user: { id: string; role?: unknown },
  origin: RequestOrigin,
) {
  await writeAuthAudit(db, {
    actor: auditUser(user),
    action: "PASSWORD_RESET_COMPLETED",
    objectType: "User",
    objectId: user.id,
    subjectUserId: user.id,
    ...origin,
  });
}

/**
 * An invitation used to sign up (the user create hook). Written after the
 * invitation was marked used: like every sign-in event, a failure to record
 * it is logged and does not undo the sign-up or the invitation's use.
 */
export async function recordInvitationAccepted(
  db: AuthAuditDb,
  user: { id: string; role?: unknown },
  invitationId: string,
  origin: RequestOrigin,
) {
  const actor = auditUser(user);
  await writeAuthAudit(db, {
    actor,
    action: "INVITATION_ACCEPTED",
    objectType: "Invitation",
    objectId: invitationId,
    subjectUserId: user.id,
    ...origin,
    details: { role: actor.role },
  });
}
