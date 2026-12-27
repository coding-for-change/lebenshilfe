import "server-only";

import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { createElement } from "react";
import { prisma } from "./prisma";
import { Role, SchulbegleiterStatus } from "@/generated/prisma";
import { sendMail } from "./mail";
import { renderEmail } from "./email/render";
import { ResetPasswordEmail } from "./email/templates/reset-password-email";
import { errorFields, logBetterAuth, logger } from "@/lib/logger";
import { haveIBeenPwned, twoFactor } from "better-auth/plugins";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import type { BetterAuthOptions } from "better-auth";
import { INVITE_TOKEN_HEADER } from "./invite-token";
import { setting } from "./settings";
import { SHORT_TEXT_MAX_LENGTH, tooLong } from "./text-limits";
import {
  auditLogPlugin,
  recordInvitationAccepted,
  recordPasswordReset,
  recordSignOut,
  requestOrigin,
} from "./auth-audit";

// Better Auth's endpoints that replace or remove a user's backup codes:
// setting 2FA up (new codes, also when an unfinished set-up is started
// again), turning it off, and new codes. The app calls only the first; the
// others are reachable with the password.
const BACKUP_CODES_REPLACED_PATHS = new Set([
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
]);

const INVALID_INVITATION_MESSAGE =
  "Diese Einladung ist nicht mehr gültig. Bitte öffnen Sie den Link aus der neuesten Einladungs-E-Mail.";

// The invitation a sign-up may use: the one whose link was opened (token),
// unused, not expired or withdrawn, and for this email. Null otherwise.
async function findUsableInvitation(token: string | null, email: string) {
  if (!token) return null;
  const invite = await prisma.invitation.findUnique({ where: { token } });
  if (
    !invite ||
    invite.isUsed ||
    invite.expiresAt <= new Date() ||
    invite.email.toLowerCase() !== email.toLowerCase()
  ) {
    return null;
  }
  return invite;
}

// The name the admin entered for the person an invitation is for: a
// Schulbegleiter's is in their profile, an Admin's or Hauptadmin's in the
// invitation. Null when there is none: an admin invitation sent before the
// name was stored, or a Schulbegleiter invitation without a profile. The
// onboarding page shows the same name, locked
// (src/use-cases/get-onboarding-state.ts).
async function invitedName(invite: {
  email: string;
  role: Role;
  name: string | null;
}): Promise<string | null> {
  if (invite.role !== Role.SCHOOL_ASSISTANT) return invite.name;
  const profile = await prisma.schoolAssistantProfile.findUnique({
    where: { email: invite.email },
    select: { name: true },
  });
  return profile?.name ?? null;
}

// Rendering and sending are not awaited by the reset request (see
// sendResetPassword below). The server is a long-running Node process, so the
// mail still goes out; a failure is logged instead of reaching the caller.
function sendResetPasswordMail(to: string, resetUrl: string) {
  void (async () => {
    const { html, text } = await renderEmail(
      createElement(ResetPasswordEmail, { resetUrl }),
    );
    await sendMail({
      to,
      subject: `Passwort zurücksetzen – ${setting("branding.name")}`,
      html,
      text,
    });
  })().catch((error) => {
    logger.error({ err: error }, "[auth] could not send the reset mail");
  });
}

// The invitation a sign-up request was made with, or null. Read from the
// request header, never derived from the email: an email can have several
// invitations (an old Schulbegleiter one and a newer Admin one), and only the
// link that was actually opened may decide the role.
function inviteTokenOf(
  ctx: { headers?: Headers } | null | undefined,
): string | null {
  return ctx?.headers?.get(INVITE_TOKEN_HEADER) ?? null;
}

// Rate limiting protects the auth endpoints (brute force / credential stuffing)
// in production. Outside production it is off by default so local scripts that
// fire many auth requests in a row aren't throttled — e.g. `npm run db:seed`,
// which signs up every seed user in a loop through auth.handler. Set
// RATE_LIMIT_ENABLED to override in either direction (RATE_LIMIT_ENABLED=true to
// exercise the limits locally, =false to disable them anywhere).
const rateLimitEnabled =
  process.env.RATE_LIMIT_ENABLED !== undefined
    ? process.env.RATE_LIMIT_ENABLED === "true"
    : process.env.NODE_ENV === "production";

const advanced = {
  // Pin the Secure cookie flag to production rather than relying on inferred
  // protocol/URL. NODE_ENV=production is set in the Dockerfile; local dev runs
  // over http (incl. dev:local on a LAN IP), where a Secure cookie is rejected.
  useSecureCookies: process.env.NODE_ENV === "production",
  // Rate limits are per client IP, read from X-Forwarded-For (Better Auth's
  // default). That is trustworthy only because the reverse proxy, our only
  // ingress, replaces any client-sent X-Forwarded-For with the real peer address
  // (verified: a forged header is ignored). If a CDN or load balancer is ever
  // put in front, set advanced.ipAddress.trustedProxies to its ranges, or all
  // clients end up in one shared "no-trusted-ip" bucket. The audit log reads
  // the client IP the same way (src/lib/auth-audit.ts).
} satisfies BetterAuthOptions["advanced"];

export const auth = betterAuth({
  database: prismaAdapter(prisma, {
    provider: "mysql",
  }),
  // Better Auth's own log lines go through the server logger, without their
  // free arguments (logBetterAuth): its console logger would print an error
  // with its message, which can quote the email of a sign-up.
  // Don't set `level`: Better Auth's default ("warn") keeps its info lines out,
  // such as "Sign-up attempt for existing email: …", and an explicit level
  // also logs the message of every refused auth request.
  logger: { log: logBetterAuth },
  // Better Auth endpoints this app never calls. Profiles are not self-service
  // here (names and roles are managed by admins in the app), so the update
  // endpoint stays off instead of exposing every client-settable user field.
  // /verify-password checks a password for the signed-in user; nothing here
  // uses it, and with a stolen session it would be a password-guessing oracle.
  disabledPaths: ["/update-user", "/verify-password"],
  hooks: {
    // Runs before Better Auth looks the email up (user hooks run before the
    // plugins', so also before the breach check). Without it, a sign-up
    // without a valid invitation answered 422 "user already exists" for
    // registered emails and 403 for all others, so anyone could test which
    // addresses have an account. Now every such attempt gets the same 403.
    // The user.create hook below checks the same again for its own path.
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/sign-up/email") return;
      const email = typeof ctx.body?.email === "string" ? ctx.body.email : "";
      if (!(await findUsableInvitation(inviteTokenOf(ctx), email))) {
        throw new APIError("FORBIDDEN", {
          message: INVALID_INVITATION_MESSAGE,
        });
      }
    }),
    // The backup codes the user confirmed as saved are gone once 2FA is set
    // up anew (new codes), turned off (no codes) or given new codes, so the
    // confirmation goes too: the new codes go through the 2FA set-up's
    // confirmation like the first ones. Only after a request that went
    // through: a refused one (a wrong password) changed no codes, and
    // clearing the confirmation then would show the old codes again.
    after: createAuthMiddleware(async (ctx) => {
      if (!BACKUP_CODES_REPLACED_PATHS.has(ctx.path)) return;
      if (isAPIError(ctx.context.returned)) return;
      const userId = ctx.context.session?.user.id;
      if (!userId) return;
      await prisma.user.update({
        where: { id: userId },
        data: { twoFactorBackupCodesConfirmedAt: null },
      });
    }),
  },
  plugins: [
    // Reject breached passwords (HIBP k-anonymity: only a hashed SHA-1 prefix leaves the server).
    haveIBeenPwned({
      customPasswordCompromisedMessage:
        "Dieses Passwort taucht in bekannten Datenlecks auf. Bitte wählen Sie ein anderes.",
    }),
    // TOTP (authenticator app) as the only second factor — no email/SMS OTP.
    // better-auth encrypts the TOTP secret at rest with BETTER_AUTH_SECRET; backup
    // codes default to plaintext, so encrypt them too.
    twoFactor({
      issuer: "Lebenshilfe München",
      backupCodeOptions: { storeBackupCodes: "encrypted" },
    }),
    // Sign-in events for the audit log. Must stay after twoFactor (see there).
    auditLogPlugin(prisma),
  ],
  rateLimit: {
    enabled: rateLimitEnabled,
    storage: "database",
    // Tightened per-IP limits on top of better-auth's defaults. Uses the
    // RateLimit table (prisma/schema.prisma) so counters survive restarts and
    // are shared across replicas — the default in-process Map does not.
    customRules: {
      "/sign-in/email": { window: 60, max: 10 },
      // The reset request. (This rule was keyed "/forget-password", a path
      // Better Auth no longer has, so only its looser default applied.)
      "/request-password-reset": { window: 300, max: 3 },
      "/reset-password": { window: 300, max: 5 },
    },
  },
  user: {
    additionalFields: {
      role: {
        type: "string",
        required: false,
        // Never accepted from a request body. Without this, Better Auth's
        // built-in /update-user (and /sign-up/email) take `role` from the
        // client, so any signed-in user could set their own role. Roles are
        // assigned only server-side: by the invitation in the create hook
        // below, and by the users feature (promote to owner).
        input: false,
      },
      // When the user confirmed in the 2FA set-up that they saved their
      // backup codes; null until then. requireAdmin()/requireOwner() read it
      // from the session (src/lib/auth-guards.ts). Never taken from a
      // request: only the confirmation in the set-up sets it (the users
      // feature), and the hook below clears it.
      twoFactorBackupCodesConfirmedAt: {
        type: "date",
        required: false,
        input: false,
      },
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 12,
    // Invalidate all existing sessions on password reset, so resetting a
    // compromised account actually logs out an attacker holding a live session.
    revokeSessionsOnPasswordReset: true,
    // Only called for registered emails. Awaiting the mail here made those
    // requests ~20x slower than for unknown emails, so the response time
    // revealed which addresses have an account. The mail is sent in the
    // background instead.
    sendResetPassword: async ({ url, user }) => {
      sendResetPasswordMail(user.email, url);
    },
    onPasswordReset: async ({ user }, request) => {
      await recordPasswordReset(
        prisma,
        user,
        requestOrigin({ request }, advanced),
      );
    },
  },
  session: {
    // Sliding session: expires 7 days after last use (idle timeout); active
    // sessions refresh at most once per day. Every admin login is additionally
    // gated by 2FA, and the cookie is Secure/HttpOnly/SameSite.
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },
  advanced,
  databaseHooks: {
    session: {
      delete: {
        // The session row is gone after a sign-out, so it is recorded here,
        // once the delete went through. Other deletes (the 2FA challenge
        // replacing a password session, revocation on password reset) are
        // not sign-outs.
        after: async (session, ctx) => {
          if (ctx?.path !== "/sign-out") return;
          await recordSignOut(prisma, session, requestOrigin(ctx, advanced));
        },
      },
    },
    user: {
      create: {
        // Registration requires the invitation whose link was opened: it must
        // exist, be unused, not be expired or withdrawn, and belong to this
        // email. The role is taken from exactly that invitation.
        before: async (user, ctx) => {
          const invite = await findUsableInvitation(
            inviteTokenOf(ctx),
            user.email,
          );
          if (!invite) {
            throw new APIError("FORBIDDEN", {
              message: INVALID_INVITATION_MESSAGE,
            });
          }
          // The account gets the name the admin entered, whatever name the
          // request sends: the form shows it locked, but a request can be
          // changed. Only where the admin entered none (see invitedName) does
          // the person's own typed name count.
          const name = (await invitedName(invite)) ?? user.name;
          // A name longer than its column failed in the database with
          // "Failed to create user" (#401).
          if (name.length > SHORT_TEXT_MAX_LENGTH) {
            throw new APIError("BAD_REQUEST", { message: tooLong("Der Name") });
          }
          return {
            data: {
              ...user,
              name,
              role: invite.role,
            },
          };
        },
        after: async (user, ctx) => {
          // Consume the invitation as part of the sign-up itself, and close any
          // other open invitation for this email: the person has an account now,
          // so no other link may create a second one or a different role.
          // Their names go too: the account holds the name now, and a closed
          // invitation needs none (data minimisation).
          const token = inviteTokenOf(ctx);
          if (token) {
            let inviteId: string | null = null;
            try {
              inviteId = await prisma.$transaction(async (tx) => {
                const invite = await tx.invitation.update({
                  where: { token },
                  data: { isUsed: true, name: null },
                });
                await tx.invitation.updateMany({
                  where: { email: invite.email, isUsed: false },
                  data: { expiresAt: new Date(0), name: null },
                });
                return invite.id;
              });
            } catch (error) {
              // The account exists at this point; failing the request now would
              // only tell the person their sign-up failed when it did not.
              logger.error(
                { ...errorFields(error), userId: user.id },
                "[auth] could not consume the invitation after sign-up",
              );
            }
            // Like the other sign-in events, the record follows the change
            // and fails open: the invitation is used even if it cannot be
            // recorded.
            if (inviteId) {
              await recordInvitationAccepted(
                prisma,
                user,
                inviteId,
                requestOrigin(ctx, advanced),
              );
            }
          }

          if (user.role !== Role.SCHOOL_ASSISTANT) return;
          try {
            await prisma.schoolAssistantProfile.update({
              where: { email: user.email },
              data: {
                userId: user.id,
                status: SchulbegleiterStatus.ACCEPTED,
              },
            });
          } catch (error) {
            // No matching profile (e.g. legacy invite without wizard data) — log and continue.
            logger.error(
              { ...errorFields(error), userId: user.id },
              "[auth] could not link Schulbegleiter profile",
            );
          }
        },
      },
    },
  },
});
