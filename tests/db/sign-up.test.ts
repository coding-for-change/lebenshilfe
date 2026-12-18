import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hashPassword } from "better-auth/crypto";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { Role } from "@/generated/prisma";
import { INVITE_TOKEN_HEADER } from "@/lib/invite-token";
import {
  auditRecords,
  createInvitation,
  createUser,
  describeDb,
  resetDatabase,
} from "./helpers";

// The sign-up gate in src/lib/auth.ts, through Better Auth's HTTP handler as
// the onboarding form calls it. An invitation is the only way an account
// gets a role, so every refusal must leave the database as it was.

const ORIGIN = "http://localhost:3000";
const PASSWORD = "ein-sehr-langes-test-passwort";
const INVALID_INVITATION =
  "Diese Einladung ist nicht mehr gültig. Bitte öffne den Link aus der neuesten Einladungs-E-Mail.";
const DAY = 24 * 60 * 60 * 1000;

function post(path: string, body: unknown, headers: Record<string, string>) {
  return auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": "203.0.113.30",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}

function signUp(email: string, token: string | null, name = "Neue Person") {
  return post(
    "/sign-up/email",
    { email, password: PASSWORD, name },
    token ? { [INVITE_TOKEN_HEADER]: token } : {},
  );
}

/** Every table a sign-up writes to. */
async function signUpTables() {
  return {
    users: await prisma.user.findMany({ orderBy: { id: "asc" } }),
    accounts: await prisma.account.findMany({ orderBy: { id: "asc" } }),
    sessions: await prisma.session.findMany({ orderBy: { id: "asc" } }),
    invitations: await prisma.invitation.findMany({ orderBy: { id: "asc" } }),
    profiles: await prisma.schoolAssistantProfile.findMany({
      orderBy: { id: "asc" },
    }),
    audit: await auditRecords(),
  };
}

describeDb("sign-up with an invitation", () => {
  beforeEach(async () => {
    await resetDatabase();
    // The breached-password check asks an external service; it knows no
    // breach of the test password.
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(""));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const EMAIL = "neu@example.test";

  it.each<[string, () => Promise<string | null>]>([
    [
      "without a token",
      async () => {
        await createInvitation({ email: EMAIL, role: Role.ADMIN });
        return null;
      },
    ],
    ["with an unknown token", async () => "kein-solcher-token"],
    [
      "with a used token",
      async () =>
        (
          await createInvitation({
            email: EMAIL,
            role: Role.ADMIN,
            isUsed: true,
          })
        ).token,
    ],
    [
      "with an expired token",
      async () =>
        (
          await createInvitation({
            email: EMAIL,
            role: Role.ADMIN,
            expiresAt: new Date(Date.now() - DAY),
          })
        ).token,
    ],
    [
      "with a withdrawn token",
      async () =>
        (
          await createInvitation({
            email: EMAIL,
            role: Role.ADMIN,
            expiresAt: new Date(0),
          })
        ).token,
    ],
    [
      "with a token for another email",
      async () =>
        (
          await createInvitation({
            email: "jemand.anders@example.test",
            role: Role.ADMIN,
          })
        ).token,
    ],
    [
      "for an email that already has an account",
      async () => {
        await createUser(Role.SCHOOL_ASSISTANT, { email: EMAIL });
        return null;
      },
    ],
  ])("refuses a sign-up %s with 403 and creates nothing", async (_, setup) => {
    const token = await setup();
    const before = await signUpTables();

    const response = await signUp(EMAIL, token);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      message: INVALID_INVITATION,
    });
    expect(await signUpTables()).toEqual(before);
  });

  it("takes the role from the opened link, not from a newer invitation, and closes the other link", async () => {
    const opened = await createInvitation({
      email: EMAIL,
      role: Role.ADMIN,
      createdAt: new Date(Date.now() - DAY),
    });
    const newer = await createInvitation({ email: EMAIL, role: Role.OWNER });

    const response = await signUp(EMAIL, opened.token);

    expect(response.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: EMAIL },
    });
    expect(user.role).toBe(Role.ADMIN);
    expect(
      await prisma.invitation.findUniqueOrThrow({ where: { id: opened.id } }),
    ).toMatchObject({ isUsed: true });
    expect(
      await prisma.invitation.findUniqueOrThrow({ where: { id: newer.id } }),
    ).toMatchObject({ isUsed: false, expiresAt: new Date(0) });
    const records = await auditRecords();
    expect(records).toEqual([
      expect.objectContaining({
        action: "INVITATION_ACCEPTED",
        actorUserId: user.id,
        objectId: opened.id,
        details: { role: "ADMIN" },
      }),
    ]);
  });

  it("links the new Schulbegleiter to their profile and marks it accepted", async () => {
    const invite = await createInvitation({ email: "sam@example.test" });
    const profile = await prisma.schoolAssistantProfile.create({
      data: { email: "sam@example.test", name: "Sam Beispiel" },
    });
    expect(profile.status).toBe("INVITATION_PENDING");

    const response = await signUp(
      "sam@example.test",
      invite.token,
      "Sam Beispiel",
    );

    expect(response.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: "sam@example.test" },
    });
    expect(user.role).toBe(Role.SCHOOL_ASSISTANT);
    expect(
      await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { id: profile.id },
      }),
    ).toMatchObject({ userId: user.id, status: "ACCEPTED" });
  });

  it("keeps the account but logs it when no Schulbegleiter profile matches", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    const invite = await createInvitation({
      email: "ohne.profil@example.test",
    });

    const response = await signUp("ohne.profil@example.test", invite.token);

    expect(response.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: "ohne.profil@example.test" },
    });
    expect(user.role).toBe(Role.SCHOOL_ASSISTANT);
    expect(await prisma.schoolAssistantProfile.count()).toBe(0);
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ userId: user.id }),
      "[auth] could not link Schulbegleiter profile",
    );
  });

  // Known bug A2: sign-up accepts a name that is not checked against the Schulbegleiter profile. Remove .fails when fixed.
  it.fails("names a new Schulbegleiter as in their profile", async () => {
    const invite = await createInvitation({ email: "sam@example.test" });
    await prisma.schoolAssistantProfile.create({
      data: { email: "sam@example.test", name: "Sam Beispiel" },
    });

    const response = await signUp(
      "sam@example.test",
      invite.token,
      "Ein anderer Name",
    );

    expect(response.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: "sam@example.test" },
    });
    expect(user.name).toBe("Sam Beispiel");
  });

  it("offers a signed-in person no /update-user and no /verify-password", async () => {
    const id = randomUUID();
    await prisma.user.create({
      data: {
        id,
        email: "sb@example.test",
        name: "Sam Beispiel",
        role: Role.SCHOOL_ASSISTANT,
        emailVerified: true,
      },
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
    const signIn = await post(
      "/sign-in/email",
      { email: "sb@example.test", password: PASSWORD },
      {},
    );
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
    const before = await prisma.user.findUniqueOrThrow({ where: { id } });

    const update = await post(
      "/update-user",
      { name: "Ein anderer Name", role: Role.OWNER },
      { cookie },
    );
    const verify = await post(
      "/verify-password",
      { password: PASSWORD },
      {
        cookie,
      },
    );

    expect(update.status).toBe(404);
    expect(verify.status).toBe(404);
    expect(await prisma.user.findUniqueOrThrow({ where: { id } })).toEqual(
      before,
    );
  });
});
