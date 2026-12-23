import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "better-auth/crypto";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { Prisma, Role } from "@/generated/prisma";
import { INVITE_TOKEN_HEADER } from "@/lib/invite-token";
import { inviteAdminUserAction } from "@/features/users/actions";
import { actAs } from "../session";
import {
  auditRecords,
  createInvitation,
  createInvitedSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// The sign-up gate in src/lib/auth.ts, through Better Auth's HTTP handler as
// the onboarding form calls it. An invitation is the only way an account
// gets a role, so every refusal must leave the database as it was.

const ORIGIN = "http://localhost:3000";
const PASSWORD = "ein-sehr-langes-test-passwort";
const INVALID_INVITATION =
  "Diese Einladung ist nicht mehr gültig. Bitte öffnen Sie den Link aus der neuesten Einladungs-E-Mail.";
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

describeDb("sign-up with an invitation", () => {
  beforeEach(async () => {
    await resetDatabase();
    // The breached-password check asks an external service; it knows no
    // breach of the test password. A fresh Response per call: a body can be
    // read only once.
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(""),
    );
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
    const before = await databaseSnapshot();

    const response = await signUp(EMAIL, token);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      message: INVALID_INVITATION,
    });
    expect(await databaseSnapshot()).toEqual(before);
  });

  // Fields only the server sets (`input: false` in src/lib/auth.ts): the role
  // comes from the invitation, the confirmation of the 2FA backup codes from
  // the 2FA set-up. A sign-up that sends one is refused, and nothing is
  // stored, also with a valid invitation.
  it.each<[string, unknown]>([
    ["role", Role.OWNER],
    ["twoFactorBackupCodesConfirmedAt", "2026-12-23T10:00:00.000Z"],
  ])(
    "refuses a sign-up that sets %s, and creates nothing",
    async (field, value) => {
      const invite = await createInvitation({
        email: EMAIL,
        role: Role.ADMIN,
      });
      const before = await databaseSnapshot();

      const response = await post(
        "/sign-up/email",
        {
          email: EMAIL,
          password: PASSWORD,
          name: "Neue Person",
          [field]: value,
        },
        { [INVITE_TOKEN_HEADER]: invite.token },
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        message: `${field} is not allowed to be set`,
      });
      expect(await databaseSnapshot()).toEqual(before);
    },
  );

  // Both orders: a lookup by email instead of by the opened link would pick
  // the older or the newer invitation, and one of the two cases catches each.
  it.each([
    ["older", "newer"],
    ["newer", "older"],
  ])(
    "takes the role from the opened link (the %s one), not from the %s invitation for the email, and closes the other link",
    async (openedIs) => {
      // The opened link asks for ADMIN, the other one for OWNER. Created
      // oldest first, so the creation time and the insert order agree.
      const older = await createInvitation({
        email: EMAIL,
        role: openedIs === "older" ? Role.ADMIN : Role.OWNER,
        createdAt: new Date(Date.now() - DAY),
      });
      const newer = await createInvitation({
        email: EMAIL,
        role: openedIs === "older" ? Role.OWNER : Role.ADMIN,
      });
      const [opened, other] =
        openedIs === "older" ? [older, newer] : [newer, older];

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
        await prisma.invitation.findUniqueOrThrow({ where: { id: other.id } }),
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
    },
  );

  // The account gets the name the admin entered (decision A2). The form shows
  // it locked, but a request can be changed, so the server takes it from the
  // invitation (Admin, Hauptadmin) or the profile (Schulbegleiter), whatever
  // name the request sends. Before, it kept the name of the request.
  describe("the name of the new account", () => {
    const TYPED: [string, string][] = [
      ["another name", "Jemand Anders"],
      ["a name of 192 characters", "N".repeat(192)],
    ];

    it.each(TYPED)(
      "is the one on the admin invitation, when the request sends %s",
      async (_, typed) => {
        const invite = await createInvitation({
          email: EMAIL,
          role: Role.ADMIN,
          name: "Alex Admin",
        });

        const response = await signUp(EMAIL, invite.token, typed);

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          user: { name: "Alex Admin" },
        });
        expect(
          await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } }),
        ).toMatchObject({ name: "Alex Admin", role: Role.ADMIN });
      },
    );

    it.each(TYPED)(
      "is the one in the Schulbegleiter's profile, when the request sends %s",
      async (_, typed) => {
        const { invitation: invite } = await createInvitedSchoolAssistant({
          email: "sam@example.test",
          name: "Sam Beispiel",
        });

        const response = await signUp("sam@example.test", invite.token, typed);

        expect(response.status).toBe(200);
        expect(
          await prisma.user.findUniqueOrThrow({
            where: { email: "sam@example.test" },
          }),
        ).toMatchObject({ name: "Sam Beispiel", role: Role.SCHOOL_ASSISTANT });
      },
    );

    // The Schulbegleiter's name is read at sign-up, so a correction the admin
    // made after sending the invitation counts.
    it("is the profile's name as corrected after the invitation went out", async () => {
      const { invitation: invite, profile } =
        await createInvitedSchoolAssistant({
          email: "sam@example.test",
          name: "Sam Beispeil",
        });
      await prisma.schoolAssistantProfile.update({
        where: { id: profile.id },
        data: { name: "Sam Beispiel" },
      });

      const response = await signUp(
        "sam@example.test",
        invite.token,
        "Sam Beispeil",
      );

      expect(response.status).toBe(200);
      expect(
        await prisma.user.findUniqueOrThrow({
          where: { email: "sam@example.test" },
        }),
      ).toMatchObject({ name: "Sam Beispiel" });
    });

    // The whole way: the admin invites through the user management, the
    // person signs up with the link from the email.
    it("is the one the admin entered in the invite dialog, trimmed", async () => {
      actAs(await createUser(Role.OWNER));
      ok(
        await inviteAdminUserAction({
          name: "  Alex Admin  ",
          email: EMAIL,
          role: Role.ADMIN,
        }),
      );
      actAs(null);
      const invite = await prisma.invitation.findFirstOrThrow({
        where: { email: EMAIL },
      });
      expect(invite).toMatchObject({ name: "Alex Admin", role: Role.ADMIN });

      const response = await signUp(EMAIL, invite.token, "Jemand Anders");

      expect(response.status).toBe(200);
      expect(
        await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } }),
      ).toMatchObject({ name: "Alex Admin", role: Role.ADMIN });
    });

    // A typo in the name is fixed by inviting again (docs/admin/
    // benutzerverwaltung.mdx): the new invitation closes the old link.
    it("is the corrected one after the admin invited the person again", async () => {
      actAs(await createUser(Role.OWNER));
      for (const name of ["Alex Amdin", "Alex Admin"]) {
        ok(
          await inviteAdminUserAction({ name, email: EMAIL, role: Role.ADMIN }),
        );
      }
      actAs(null);
      const invitations = await prisma.invitation.findMany({
        where: { email: EMAIL },
      });
      expect(invitations).toHaveLength(2);
      // The first one is closed and keeps no name.
      const first = invitations.find((i) => i.expiresAt.getTime() === 0)!;
      const second = invitations.find((i) => i.expiresAt.getTime() !== 0)!;
      expect(first.name).toBeNull();
      expect(second.name).toBe("Alex Admin");

      expect((await signUp(EMAIL, first.token)).status).toBe(403);
      const response = await signUp(EMAIL, second.token, "Alex Amdin");

      expect(response.status).toBe(200);
      expect(
        await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } }),
      ).toMatchObject({ name: "Alex Admin" });
    });

    // Data minimisation: once the account has the name, no invitation of
    // that email keeps a copy, neither the used one nor the others the
    // sign-up closes.
    it("is kept on no invitation of the email after sign-up", async () => {
      const opened = await createInvitation({
        email: EMAIL,
        role: Role.ADMIN,
        name: "Alex Admin",
      });
      const other = await createInvitation({
        email: EMAIL,
        role: Role.OWNER,
        name: "Alex Admin",
      });

      const response = await signUp(EMAIL, opened.token, "Alex Admin");

      expect(response.status).toBe(200);
      expect(
        await prisma.invitation.findUniqueOrThrow({ where: { id: opened.id } }),
      ).toMatchObject({ isUsed: true, name: null });
      expect(
        await prisma.invitation.findUniqueOrThrow({ where: { id: other.id } }),
      ).toMatchObject({ isUsed: false, expiresAt: new Date(0), name: null });
      expect(
        await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } }),
      ).toMatchObject({ name: "Alex Admin" });
    });

    // An admin invitation sent before the name was stored has none: that
    // person types their name, as before, so nobody gets stuck.
    it("is the typed one on an admin invitation without a name", async () => {
      const invite = await createInvitation({ email: EMAIL, role: Role.ADMIN });
      expect(invite.name).toBeNull();

      const response = await signUp(EMAIL, invite.token, "Neue Person");

      expect(response.status).toBe(200);
      expect(
        await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } }),
      ).toMatchObject({ name: "Neue Person", role: Role.ADMIN });
    });
  });

  // A person whose admin invitation has no name (sent before the name was
  // stored) types their own, and its column holds 191 characters (#401).
  // Before, a longer name failed in the database, and Better Auth answered
  // 422 "Failed to create user".
  it("refuses a name of 192 characters with a message, and creates nothing", async () => {
    const invite = await createInvitation({ email: EMAIL, role: Role.ADMIN });
    const before = await databaseSnapshot();

    const response = await signUp(EMAIL, invite.token, "N".repeat(192));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      message: "Der Name ist zu lang (höchstens 191 Zeichen).",
    });
    expect(await databaseSnapshot()).toEqual(before);
  });

  it("takes a name of 191 characters", async () => {
    const invite = await createInvitation({ email: EMAIL, role: Role.ADMIN });
    const name = "N".repeat(191);

    const response = await signUp(EMAIL, invite.token, name);

    expect(response.status).toBe(200);
    expect(
      await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } }),
    ).toMatchObject({ name, role: Role.ADMIN });
  });

  it("links the new Schulbegleiter to their profile and marks it accepted", async () => {
    const { invitation: invite, profile } = await createInvitedSchoolAssistant({
      email: "sam@example.test",
      name: "Sam Beispiel",
    });
    expect(profile).toMatchObject({
      status: "INVITATION_PENDING",
      userId: null,
    });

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
      role: Role.SCHOOL_ASSISTANT,
    });

    const response = await signUp("ohne.profil@example.test", invite.token);

    expect(response.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: "ohne.profil@example.test" },
    });
    expect(user.role).toBe(Role.SCHOOL_ASSISTANT);
    expect(await prisma.schoolAssistantProfile.count()).toBe(0);
    // The error's name and code only, never the error: its message can hold
    // the call's arguments.
    expect(logged).toHaveBeenCalledWith(
      {
        errorName: "PrismaClientKnownRequestError",
        errorCode: "P2025",
        userId: user.id,
      },
      "[auth] could not link Schulbegleiter profile",
    );
  });

  // The second gate. Better Auth creates every account through its internal
  // adapter, which runs the user.create hooks of src/lib/auth.ts. A way in
  // other than the sign-up form (a plugin, a script, a social login added
  // later) never passes the first gate above, so the hook checks the opened
  // link again. Without one, it refuses, whatever invitations the email has.
  it("refuses an account created another way than through the sign-up form, even with an open invitation for its email", async () => {
    await createInvitation({ email: EMAIL, role: Role.ADMIN });
    const before = await databaseSnapshot();
    const { internalAdapter } = await auth.$context;

    await expect(
      // As Better Auth's admin plugin would create an account.
      internalAdapter.createUser(
        { email: EMAIL, name: "Neue Person", emailVerified: false },
        { method: "admin" },
      ),
    ).rejects.toMatchObject({
      status: "FORBIDDEN",
      message: INVALID_INVITATION,
    });

    expect(await databaseSnapshot()).toEqual(before);
  });

  // The account exists once the invitation is to be marked as used. If the
  // database refuses that, the sign-up still succeeds: failing it would tell
  // the person their sign-up failed when it did not.
  it("keeps the new account when its invitation cannot be marked as used, and logs that without the email", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    const { invitation: invite, profile } = await createInvitedSchoolAssistant({
      email: "sam@example.test",
      name: "Sam Beispiel",
    });
    const other = await createInvitation({
      email: "sam@example.test",
      role: Role.ADMIN,
    });
    const invitationsBefore = await prisma.invitation.findMany({
      orderBy: { id: "asc" },
    });
    // A PrismaClientValidationError prints the call's arguments, here the
    // email: the log must not get its message.
    const transaction = vi
      .spyOn(prisma, "$transaction")
      .mockRejectedValueOnce(
        new Prisma.PrismaClientValidationError(
          'Invalid `tx.invitation.updateMany()` invocation: { where: { email: "sam@example.test" } }',
          { clientVersion: "6" },
        ),
      );

    const response = await signUp(
      "sam@example.test",
      invite.token,
      "Sam Beispiel",
    );

    expect(response.status).toBe(200);
    expect(transaction).toHaveBeenCalledTimes(1);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: "sam@example.test" },
    });
    expect(user.role).toBe(Role.SCHOOL_ASSISTANT);
    // The Schulbegleiter is linked to their profile all the same.
    expect(
      await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { id: profile.id },
      }),
    ).toMatchObject({ userId: user.id, status: "ACCEPTED" });
    // Marking it used and closing the other one are one transaction, so
    // neither happened, and no acceptance is recorded.
    expect(
      await prisma.invitation.findMany({ orderBy: { id: "asc" } }),
    ).toEqual(invitationsBefore);
    expect(invitationsBefore.map((i) => i.id).sort()).toEqual(
      [invite.id, other.id].sort(),
    );
    expect(await auditRecords()).toEqual([]);
    expect(logged).toHaveBeenCalledWith(
      {
        errorName: "PrismaClientValidationError",
        errorCode: null,
        userId: user.id,
      },
      "[auth] could not consume the invitation after sign-up",
    );
    // inspect, unlike JSON, shows an error's message.
    expect(inspect(logged.mock.calls, { depth: 10 })).not.toContain(
      "sam@example.test",
    );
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
