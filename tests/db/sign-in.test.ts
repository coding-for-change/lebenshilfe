import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hashPassword, symmetricDecrypt } from "better-auth/crypto";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/client";
import { INVITE_TOKEN_HEADER } from "@/lib/invite-token";
import { asText, auditRecords, describeDb, resetDatabase } from "./helpers";

const PASSWORD = "ein-sehr-langes-test-passwort";
const BROWSER = "Mozilla/5.0 (audit test)";

function requestHeaders(ip: string, cookie?: string) {
  const headers = new Headers({ "x-forwarded-for": ip, "user-agent": BROWSER });
  if (cookie) headers.set("cookie", cookie);
  return headers;
}

/** The cookies a response sets, as a request's Cookie header. */
function cookiesFrom(headers: Headers | null | undefined): string {
  return (headers?.getSetCookie() ?? [])
    .map((line) => line.split(";")[0])
    .filter((pair) => !pair.endsWith("="))
    .join("; ");
}

async function createAccount(role: Role) {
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

async function signIn(email: string, password = PASSWORD, ip = "203.0.113.7") {
  return auth.api.signInEmail({
    body: { email, password },
    headers: requestHeaders(ip),
    returnHeaders: true,
  });
}

describeDb("audit log: sign-in", () => {
  beforeEach(async () => {
    await resetDatabase();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("records a successful sign-in and the sign-out, with IP and browser", async () => {
    const user = await createAccount(Role.SCHOOL_ASSISTANT);
    const { headers } = await signIn(user.email);
    await auth.api.signOut({
      headers: requestHeaders("203.0.113.8", cookiesFrom(headers)),
    });

    const session = await auditRecords({ action: "SIGN_IN_SUCCEEDED" });
    expect(session).toHaveLength(1);
    expect(session[0]).toMatchObject({
      actorUserId: user.id,
      actorRole: "SCHOOL_ASSISTANT",
      objectType: "Session",
      ipAddress: "203.0.113.7",
      userAgent: BROWSER,
      details: { method: "password", secondFactor: false },
    });
    const [signOut] = await auditRecords({ action: "SIGN_OUT" });
    expect(signOut).toMatchObject({
      actorUserId: user.id,
      objectId: session[0].objectId,
      ipAddress: "203.0.113.8",
      userAgent: BROWSER,
    });
  });

  it("records a failed sign-in for an existing account with its user", async () => {
    const user = await createAccount(Role.SCHOOL_ASSISTANT);
    await expect(signIn(user.email, "falsches-passwort-123")).rejects.toThrow();
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "SIGN_IN_FAILED",
      actorUserId: user.id,
      subjectUserId: user.id,
      ipAddress: "203.0.113.7",
      userAgent: BROWSER,
      details: { stage: "password", reason: "INVALID_EMAIL_OR_PASSWORD" },
    });
  });

  it("records a failed sign-in for an unknown email without the email", async () => {
    await expect(signIn("niemand@example.test")).rejects.toThrow();
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "SIGN_IN_FAILED",
      actorUserId: null,
      subjectUserId: null,
      ipAddress: "203.0.113.7",
    });
    expect(asText(record)).not.toContain("niemand");
  });

  it("records a sign-in without an email as failed, without a user", async () => {
    await expect(signIn("   ")).rejects.toThrow();
    const records = await auditRecords();
    expect(records).toEqual([
      expect.objectContaining({
        action: "SIGN_IN_FAILED",
        actorUserId: null,
        objectType: null,
        subjectUserId: null,
        ipAddress: "203.0.113.7",
        details: { stage: "password", reason: expect.any(String) },
      }),
    ]);
  });

  it("records a password reset request without the email", async () => {
    const user = await createAccount(Role.SCHOOL_ASSISTANT);
    for (const email of [user.email, "unbekannt@example.test"]) {
      await auth.api.requestPasswordReset({
        body: { email, redirectTo: "/reset-password" },
        headers: requestHeaders("203.0.113.9"),
      });
    }
    const records = await auditRecords({ action: "PASSWORD_RESET_REQUESTED" });
    expect(records.map((r) => r.actorUserId)).toEqual([user.id, null]);
    expect(asText(records)).not.toContain("unbekannt");
  });

  it("records a completed password reset", async () => {
    const user = await createAccount(Role.SCHOOL_ASSISTANT);
    await auth.api.requestPasswordReset({
      body: { email: user.email, redirectTo: "/reset-password" },
      headers: requestHeaders("203.0.113.9"),
    });
    const verification = await prisma.verification.findFirstOrThrow({
      where: { identifier: { startsWith: "reset-password:" } },
    });
    // The breached-password check asks an external service; it knows no
    // breach of this password.
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(""));
    // Through the HTTP handler, as the reset page calls it.
    const headers = requestHeaders("203.0.113.12");
    headers.set("content-type", "application/json");
    headers.set("origin", "http://localhost:3000");
    const response = await auth.handler(
      new Request("http://localhost:3000/api/auth/reset-password", {
        method: "POST",
        headers,
        body: JSON.stringify({
          newPassword: "ein-anderes-sehr-langes-passwort",
          token: verification.identifier.slice("reset-password:".length),
        }),
      }),
    );
    expect(response.status).toBe(200);

    const [record] = await auditRecords({
      action: "PASSWORD_RESET_COMPLETED",
    });
    expect(record).toMatchObject({
      actorUserId: user.id,
      actorRole: "SCHOOL_ASSISTANT",
      subjectUserId: user.id,
      ipAddress: "203.0.113.12",
      userAgent: BROWSER,
    });
  });

  it("records an accepted invitation", async () => {
    const invitation = await prisma.invitation.create({
      data: {
        email: "neu@example.test",
        token: "invite-token-1",
        role: Role.ADMIN,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(""));
    const headers = requestHeaders("203.0.113.13");
    headers.set(INVITE_TOKEN_HEADER, invitation.token);
    const { user } = await auth.api.signUpEmail({
      body: { email: "neu@example.test", password: PASSWORD, name: "Neu" },
      headers,
    });

    const [record] = await auditRecords({ action: "INVITATION_ACCEPTED" });
    expect(record).toMatchObject({
      actorUserId: user.id,
      actorRole: "ADMIN",
      objectType: "Invitation",
      objectId: invitation.id,
      ipAddress: "203.0.113.13",
      userAgent: BROWSER,
    });
    expect(asText(record)).not.toContain("neu@example.test");
  });

  it("records turning 2FA off", async () => {
    const admin = await createAccount(Role.ADMIN);
    const first = await signIn(admin.email);
    const session = cookiesFrom(first.headers);
    await auth.api.enableTwoFactor({
      body: { password: PASSWORD },
      headers: requestHeaders("203.0.113.14", session),
    });
    const ctx = await auth.$context;
    const row = await prisma.twoFactor.findFirstOrThrow({
      where: { userId: admin.id },
    });
    const secret = await symmetricDecrypt({
      key: ctx.secretConfig,
      data: row.secret,
    });
    const { code } = await auth.api.generateTOTP({ body: { secret } });
    const confirmed = await auth.api.verifyTOTP({
      body: { code },
      headers: requestHeaders("203.0.113.14", session),
      returnHeaders: true,
    });
    const twoFactorSession = cookiesFrom(confirmed.headers);
    expect(twoFactorSession).toContain("session_token");

    // A wrong password changes nothing and records nothing.
    await expect(
      auth.api.disableTwoFactor({
        body: { password: "falsches-passwort-123" },
        headers: requestHeaders("203.0.113.15", twoFactorSession),
      }),
    ).rejects.toThrow();
    expect(await auditRecords({ action: "TWO_FACTOR_DISABLED" })).toEqual([]);

    await auth.api.disableTwoFactor({
      body: { password: PASSWORD },
      headers: requestHeaders("203.0.113.15", twoFactorSession),
    });

    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: admin.id } }))
        .twoFactorEnabled,
    ).toBe(false);
    const records = await auditRecords({ action: "TWO_FACTOR_DISABLED" });
    expect(records).toEqual([
      expect.objectContaining({
        actorUserId: admin.id,
        actorRole: "ADMIN",
        objectType: "User",
        objectId: admin.id,
        subjectUserId: admin.id,
        ipAddress: "203.0.113.15",
        userAgent: BROWSER,
      }),
    ]);
    expect(asText(records)).not.toContain(PASSWORD);
  });

  it("records 2FA set-up, the 2FA challenge, and a wrong and a right code", async () => {
    const admin = await createAccount(Role.ADMIN);

    // Set-up: signed in without 2FA, enable it and confirm with a code.
    const first = await signIn(admin.email);
    const session = cookiesFrom(first.headers);
    await auth.api.enableTwoFactor({
      body: { password: PASSWORD },
      headers: requestHeaders("203.0.113.10", session),
    });
    const ctx = await auth.$context;
    const row = await prisma.twoFactor.findFirstOrThrow({
      where: { userId: admin.id },
    });
    const secret = await symmetricDecrypt({
      key: ctx.secretConfig,
      data: row.secret,
    });
    const code = async () =>
      (await auth.api.generateTOTP({ body: { secret } })).code;
    await auth.api.verifyTOTP({
      body: { code: await code() },
      headers: requestHeaders("203.0.113.10", session),
    });

    // Next sign-in: the password is only the first step.
    const second = await signIn(admin.email, PASSWORD, "203.0.113.11");
    expect(second.response).toMatchObject({ twoFactorRedirect: true });
    const challenge = cookiesFrom(second.headers);
    await expect(
      auth.api.verifyTOTP({
        body: { code: "000000" },
        headers: requestHeaders("203.0.113.11", challenge),
      }),
    ).rejects.toThrow();
    await auth.api.verifyTOTP({
      body: { code: await code() },
      headers: requestHeaders("203.0.113.11", challenge),
    });

    const records = await auditRecords({ actorUserId: admin.id });
    expect(records.map((r) => r.action)).toEqual([
      "SIGN_IN_SUCCEEDED",
      "TWO_FACTOR_ENABLED",
      "SIGN_IN_SECOND_FACTOR_REQUIRED",
      "SIGN_IN_FAILED",
      "SIGN_IN_SUCCEEDED",
    ]);
    expect(records[3]).toMatchObject({
      ipAddress: "203.0.113.11",
      details: { stage: "second-factor", method: "totp" },
    });
    expect(records[4]).toMatchObject({
      actorRole: "ADMIN",
      objectType: "Session",
      details: { method: "totp", secondFactor: true },
    });
  });
});
