import { randomUUID } from "node:crypto";
import { hashPassword, symmetricDecrypt } from "better-auth/crypto";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import type { Role } from "@/generated/prisma";

// Signing in through Better Auth's own endpoints in database tests: an
// account with a password, the request headers a browser sends, and a 2FA
// set-up as the set-up page makes it.

export const PASSWORD = "ein-sehr-langes-test-passwort";
export const BROWSER = "Mozilla/5.0 (audit test)";

export function requestHeaders(ip: string, cookie?: string) {
  const headers = new Headers({ "x-forwarded-for": ip, "user-agent": BROWSER });
  if (cookie) headers.set("cookie", cookie);
  return headers;
}

/** The cookies a response sets, as a request's Cookie header. */
export function cookiesFrom(headers: Headers | null | undefined): string {
  return (headers?.getSetCookie() ?? [])
    .map((line) => line.split(";")[0])
    .filter((pair) => !pair.endsWith("="))
    .join("; ");
}

/** A user with an email-and-password account, as Better Auth's sign-up stores it. */
export async function createAccount(role: Role) {
  const id = randomUUID();
  const email = `${id}@example.test`;
  await prisma.user.create({
    data: { id, email, name: "Test", role, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      id: randomUUID(),
      accountId: id,
      providerId: "credential",
      userId: id,
      password: await hashPassword(PASSWORD),
    },
  });
  return { id, email };
}

export async function signIn(
  email: string,
  password = PASSWORD,
  ip = "203.0.113.7",
) {
  return auth.api.signInEmail({
    body: { email, password },
    headers: requestHeaders(ip),
    returnHeaders: true,
  });
}

/** The current code of the user's authenticator app. */
export async function totpCode(userId: string) {
  const ctx = await auth.$context;
  const row = await prisma.twoFactor.findFirstOrThrow({ where: { userId } });
  const secret = await symmetricDecrypt({
    key: ctx.secretConfig,
    data: row.secret,
  });
  return (await auth.api.generateTOTP({ body: { secret } })).code;
}

/**
 * Sets 2FA up for a signed-in account the way the set-up page does: the
 * password, then the app's code. Returns the backup codes the set-up showed
 * and the session the set-up ends with.
 */
export async function setUpTwoFactor(
  account: { id: string },
  session: string,
  ip = "203.0.113.7",
) {
  const enabled = await auth.api.enableTwoFactor({
    body: { password: PASSWORD },
    headers: requestHeaders(ip, session),
  });
  if (enabled.method !== "totp") throw new Error("expected a TOTP set-up");
  const confirmed = await auth.api.verifyTOTP({
    body: { code: await totpCode(account.id) },
    headers: requestHeaders(ip, session),
    returnHeaders: true,
  });
  return {
    backupCodes: enabled.backupCodes,
    session: cookiesFrom(confirmed.headers),
  };
}
