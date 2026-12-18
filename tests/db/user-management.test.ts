import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/mail";
import { Role } from "@/generated/prisma";
import {
  inviteAdminUserAction,
  promoteUserToOwnerAction,
  removeAdminUserAction,
  resetUserTwoFactorAction,
  unlockUserTwoFactorAction,
} from "@/features/users/actions";
import { UserFacade } from "@/features/users/facade";
import { prepareTwoFactorSetupAction } from "@/app/2fa/setup/actions";
import { UserError, type ActionResult } from "@/lib/action-result";
import { auditActor } from "@/lib/audit";
import {
  canInviteAsRole,
  canPromoteToOwner,
  canRemoveTarget,
  canResetTwoFactor,
  canUnlockTwoFactor,
} from "@/lib/roles";
import { actAs, type TestUser } from "../session";
import {
  auditRecords,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// User management and 2FA administration: the refusals the existing tests in
// users.test.ts and invitations.test.ts leave out. Only through the actions in
// src/features/users/actions.ts (the use cases behind them may move), and the
// last-owner guard through the facade, since the actions never reach it.

const NOT_FOUND = "Benutzer nicht gefunden.";

/** Every table user management writes to. */
async function userTables() {
  return {
    users: await prisma.user.findMany({ orderBy: { id: "asc" } }),
    twoFactors: await prisma.twoFactor.findMany({ orderBy: { id: "asc" } }),
    invitations: await prisma.invitation.findMany({ orderBy: { id: "asc" } }),
    profiles: await prisma.schoolAssistantProfile.findMany({
      orderBy: { id: "asc" },
    }),
    audit: await auditRecords(),
  };
}

async function twoFactorRow(userId: string) {
  return prisma.twoFactor.create({
    data: {
      id: randomUUID(),
      userId,
      secret: "secret",
      backupCodes: "codes",
      verified: false,
    },
  });
}

describeDb("user management", () => {
  let owner: TestUser;
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    owner = await createUser(Role.OWNER);
    admin = await createUser(Role.ADMIN);
  });

  describe("promoting to Hauptadmin", () => {
    it("refuses an unknown user and a Schulbegleiter, and changes nothing", async () => {
      const { user: sb } = await createSchoolAssistant();
      actAs(owner);
      const before = await userTables();

      expect(await promoteUserToOwnerAction("kein-solcher-benutzer")).toEqual({
        ok: false,
        error: NOT_FOUND,
      });
      expect(await promoteUserToOwnerAction(sb.id)).toEqual({
        ok: false,
        error: "Nur Admins können zum Owner befördert werden.",
      });

      expect(await userTables()).toEqual(before);
    });

    it("leaves a Hauptadmin as is, without an audit record", async () => {
      const other = await createUser(Role.OWNER);
      actAs(owner);
      const before = await userTables();

      ok(await promoteUserToOwnerAction(other.id));

      expect(await userTables()).toEqual(before);
    });
  });

  it.each<[string, () => Promise<string>, string]>([
    [
      "an account",
      async () => (await createUser(Role.ADMIN)).email,
      "Es existiert bereits ein Benutzer mit dieser E-Mail.",
    ],
    [
      "an account, typed in capitals with spaces",
      async () =>
        ` ${(await createUser(Role.SCHOOL_ASSISTANT)).email.toUpperCase()} `,
      "Es existiert bereits ein Benutzer mit dieser E-Mail.",
    ],
    [
      "a pending Schulbegleiter entry",
      async () =>
        (
          await prisma.schoolAssistantProfile.create({
            data: { email: "offen@example.test", name: "Offener Eintrag" },
          })
        ).email,
      "Für diese E-Mail gibt es einen offenen Schulbegleiter-Eintrag. Bitte löschen Sie ihn zuerst unter „Schulbegleiter“.",
    ],
  ])(
    "refuses to invite an admin for an email with %s, and sends nothing",
    async (_, emailInUse, error) => {
      const email = await emailInUse();
      actAs(admin);
      const before = await userTables();

      expect(
        await inviteAdminUserAction({
          name: "Neue Person",
          email,
          role: Role.ADMIN,
        }),
      ).toEqual({ ok: false, error });

      expect(await userTables()).toEqual(before);
      expect(sendMail).not.toHaveBeenCalled();
    },
  );

  it("refuses to reset or unlock the 2FA of an unknown user, or to remove one", async () => {
    actAs(owner);
    const before = await userTables();

    for (const action of [
      resetUserTwoFactorAction,
      unlockUserTwoFactorAction,
      removeAdminUserAction,
    ]) {
      expect(await action("kein-solcher-benutzer")).toEqual({
        ok: false,
        error: NOT_FOUND,
      });
    }

    expect(await userTables()).toEqual(before);
  });

  it("never removes the last Hauptadmin (facade guard)", async () => {
    const before = await userTables();

    // The actions cannot get here (an admin may not remove a Hauptadmin, and
    // a Hauptadmin may not remove themselves); two removals racing can.
    const lastOwner = UserFacade.removeUser(auditActor(owner), owner.id);
    await expect(lastOwner).rejects.toBeInstanceOf(UserError);
    await expect(lastOwner).rejects.toThrow(
      "Der letzte Owner kann nicht entfernt werden.",
    );
    await expect(
      UserFacade.removeUser(auditActor(owner), "kein-solcher-benutzer"),
    ).rejects.toThrow(NOT_FOUND);
    expect(await userTables()).toEqual(before);

    // With a second Hauptadmin, one of them may go.
    const second = await createUser(Role.OWNER);
    await UserFacade.removeUser(auditActor(owner), second.id);
    expect(
      await prisma.user.findUnique({ where: { id: second.id } }),
    ).toBeNull();
    expect(await UserFacade.countOwners()).toBe(1);
  });

  it.each([
    [Role.SCHOOL_ASSISTANT, Role.ADMIN],
    [Role.ADMIN, Role.ADMIN],
    [Role.ADMIN, Role.OWNER],
    [Role.OWNER, Role.ADMIN],
    [Role.OWNER, Role.OWNER],
  ])(
    "roles.ts offers a %s the same actions on a %s that the server allows",
    async (actorRole, targetRole) => {
      const actor =
        actorRole === Role.OWNER
          ? owner
          : actorRole === Role.ADMIN
            ? admin
            : await createUser(Role.SCHOOL_ASSISTANT);
      // A second Hauptadmin, so the last-owner guard decides no removal here.
      await createUser(Role.OWNER);
      const target = async () => (await createUser(targetRole)).id;
      // Allowed: the action went through. Refused: a guard said no.
      const allowed = (call: Promise<ActionResult<unknown>>) =>
        call.then(
          (result) => result.ok,
          (error: unknown) => {
            if (String(error).includes("test auth guard")) return false;
            throw error;
          },
        );
      actAs(actor);

      expect({
        invite: await allowed(
          inviteAdminUserAction({
            name: "Neue Person",
            email: `${randomUUID()}@example.test`,
            role: targetRole,
          }),
        ),
        unlock: await allowed(unlockUserTwoFactorAction(await target())),
        reset: await allowed(resetUserTwoFactorAction(await target())),
        promote: await allowed(promoteUserToOwnerAction(await target())),
        remove: await allowed(removeAdminUserAction(await target())),
      }).toEqual({
        invite: canInviteAsRole(actorRole, targetRole),
        unlock: canUnlockTwoFactor(actorRole, targetRole),
        reset: canResetTwoFactor(actorRole, targetRole),
        promote: canPromoteToOwner(actorRole),
        remove: canRemoveTarget(actorRole, targetRole),
      });
    },
  );

  describe("preparing a 2FA set-up", () => {
    it.each([Role.SCHOOL_ASSISTANT, Role.ADMIN, Role.OWNER])(
      "clears the left-over 2FA row of a %s who has not finished the set-up, and only theirs",
      async (role) => {
        const me = await prisma.user.update({
          where: { id: (await createUser(role)).id },
          data: { twoFactorEnabled: false },
        });
        await twoFactorRow(me.id);
        await prisma.user.update({
          where: { id: admin.id },
          data: { twoFactorEnabled: false },
        });
        const someoneElses = await twoFactorRow(admin.id);
        actAs({ ...me, twoFactorEnabled: false });

        ok(await prepareTwoFactorSetupAction());

        expect(await prisma.twoFactor.findMany()).toEqual([someoneElses]);
      },
    );

    it("keeps the 2FA row of a person whose 2FA is on", async () => {
      await twoFactorRow(owner.id);
      actAs(owner);
      const before = await userTables();

      ok(await prepareTwoFactorSetupAction());

      expect(await userTables()).toEqual(before);
    });

    it("refuses an anonymous caller and changes nothing", async () => {
      await prisma.user.update({
        where: { id: admin.id },
        data: { twoFactorEnabled: false },
      });
      await twoFactorRow(admin.id);
      actAs(null);
      const before = await userTables();

      await expect(prepareTwoFactorSetupAction()).rejects.toThrow(
        "not signed in",
      );

      expect(await userTables()).toEqual(before);
    });
  });
});
