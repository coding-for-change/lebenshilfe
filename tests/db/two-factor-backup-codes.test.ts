import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { ownTwoFactorSetup } from "@/lib/two-factor-setup";
import { confirmTwoFactorBackupCodesAction } from "@/app/2fa/setup/actions";
import { resetUserTwoFactorAction } from "@/features/users/actions";
import { TWO_FACTOR_NOT_SET_UP } from "@/features/users/services";
import { actAs, type TestUser } from "../session";
import {
  asText,
  auditRecords,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";
import {
  PASSWORD,
  cookiesFrom,
  createAccount,
  requestHeaders,
  setUpTwoFactor,
  signIn,
  totpCode,
} from "./sign-in-helpers";

// The 2FA set-up is finished only once the user confirms that they saved the
// backup codes, and the server stores when (decided 2026-12-23). Until then
// the set-up page shows the same codes again on every visit; requireAdmin()
// and requireOwner() send the user there (src/lib/auth-guards.test.ts). New
// codes, a 2FA turned off or reset, need a new confirmation.

/** The account as the session hands it to the guards and the set-up page. */
async function sessionUser(id: string): Promise<TestUser> {
  return prisma.user.findUniqueOrThrow({
    where: { id },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      twoFactorEnabled: true,
      twoFactorBackupCodesConfirmedAt: true,
    },
  });
}

async function confirmedAt(id: string) {
  return (await sessionUser(id)).twoFactorBackupCodesConfirmedAt;
}

/** The action ends with a redirect, which Next.js throws. */
async function confirmAndGetRedirect(...args: unknown[]) {
  const call = confirmTwoFactorBackupCodesAction as (
    ...args: unknown[]
  ) => ReturnType<typeof confirmTwoFactorBackupCodesAction>;
  const error = await call(...args).then(
    () => expect.fail("expected a redirect"),
    (e: unknown) => e as { digest?: string },
  );
  // NEXT_REDIRECT;<type>;<url>;<status>;
  return error.digest?.split(";")[2];
}

/** An admin signed in with 2FA set up through Better Auth, not confirmed. */
async function adminWithTwoFactor() {
  const account = await createAccount(Role.ADMIN);
  const first = await signIn(account.email);
  const setUp = await setUpTwoFactor(account, cookiesFrom(first.headers));
  return { ...account, ...setUp };
}

describeDb("2FA: confirming that the backup codes are saved", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describe("the confirmation (confirmTwoFactorBackupCodesAction)", () => {
    async function unconfirmed(role: Role) {
      const user = await createUser(role);
      return prisma.user.update({
        where: { id: user.id },
        data: { twoFactorEnabled: true, twoFactorBackupCodesConfirmedAt: null },
      });
    }

    it.each([Role.ADMIN, Role.OWNER, Role.SCHOOL_ASSISTANT])(
      "confirms the codes of a %s's own account, records it, and goes on to the start page",
      async (role) => {
        const me = await unconfirmed(role);
        const other = await unconfirmed(Role.ADMIN);
        actAs(await sessionUser(me.id));

        expect(await confirmAndGetRedirect()).toBe("/");

        expect(await confirmedAt(me.id)).toBeInstanceOf(Date);
        expect(await confirmedAt(other.id)).toBeNull();
        const records = await auditRecords();
        expect(records).toEqual([
          expect.objectContaining({
            action: "TWO_FACTOR_BACKUP_CODES_CONFIRMED",
            actorUserId: me.id,
            actorRole: role,
            objectType: "User",
            objectId: me.id,
            subjectUserId: me.id,
            details: null,
          }),
        ]);
      },
    );

    it("confirms only the caller's account, whatever the request names", async () => {
      const me = await unconfirmed(Role.ADMIN);
      const other = await unconfirmed(Role.ADMIN);
      actAs(await sessionUser(me.id));

      // A forged request could send another account's id.
      expect(await confirmAndGetRedirect(other.id)).toBe("/");

      expect(await confirmedAt(me.id)).toBeInstanceOf(Date);
      expect(await confirmedAt(other.id)).toBeNull();
    });

    it("changes and records nothing when the codes are confirmed already", async () => {
      const me = await unconfirmed(Role.ADMIN);
      actAs(await sessionUser(me.id));
      await confirmAndGetRedirect();
      const before = await databaseSnapshot();

      expect(await confirmAndGetRedirect()).toBe("/");

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("refuses an account without 2FA and changes nothing", async () => {
      const me = await createUser(Role.SCHOOL_ASSISTANT);
      actAs(me);
      const before = await databaseSnapshot();

      expect(await confirmTwoFactorBackupCodesAction()).toEqual({
        ok: false,
        error: TWO_FACTOR_NOT_SET_UP,
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("refuses a caller without a session and changes nothing", async () => {
      await unconfirmed(Role.ADMIN);
      actAs(null);
      const before = await databaseSnapshot();

      await expect(confirmTwoFactorBackupCodesAction()).rejects.toThrow(
        "not signed in",
      );

      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  describe("the set-up page (ownTwoFactorSetup)", () => {
    it("shows the codes the set-up created, the same on every visit, until they are confirmed", async () => {
      const admin = await adminWithTwoFactor();
      expect(admin.backupCodes).toHaveLength(10);
      actAs(await sessionUser(admin.id));

      expect(await ownTwoFactorSetup()).toEqual({
        step: "confirm",
        backupCodes: admin.backupCodes,
      });
      // A reload, or a new sign-in: the same codes again.
      expect(await ownTwoFactorSetup()).toEqual({
        step: "confirm",
        backupCodes: admin.backupCodes,
      });

      await confirmAndGetRedirect();
      actAs(await sessionUser(admin.id));
      expect(await ownTwoFactorSetup()).toEqual({ step: "done" });
      expect(asText(await auditRecords())).not.toContain(admin.backupCodes[0]);
    });

    it("starts with the password for an account without 2FA", async () => {
      actAs(await createUser(Role.SCHOOL_ASSISTANT));

      expect(await ownTwoFactorSetup()).toEqual({ step: "enable" });
    });

    // 2FA on, not confirmed, and no stored set-up: Better Auth has no codes
    // to read. The page says how an admin resets it, instead of failing,
    // and never starts a new set-up over the 2FA that is on.
    it("says the set-up is incomplete when 2FA is on but its stored set-up is gone", async () => {
      const admin = await adminWithTwoFactor();
      await prisma.twoFactor.deleteMany({ where: { userId: admin.id } });
      actAs(await sessionUser(admin.id));
      const before = await databaseSnapshot();

      expect(await ownTwoFactorSetup()).toEqual({
        step: "incomplete",
        ownerAccount: false,
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("hands the confirmation to the guards with the session", async () => {
      const admin = await adminWithTwoFactor();
      const session = async () =>
        (await auth.api.getSession({
          headers: requestHeaders("203.0.113.7", admin.session),
        }))!.user;

      expect(await session()).toMatchObject({
        twoFactorEnabled: true,
        twoFactorBackupCodesConfirmedAt: null,
      });

      actAs(await sessionUser(admin.id));
      await confirmAndGetRedirect();

      expect((await session()).twoFactorBackupCodesConfirmedAt).toEqual(
        await confirmedAt(admin.id),
      );
    });
  });

  describe("new codes need a new confirmation", () => {
    /** An admin with 2FA set up and the codes confirmed. */
    async function confirmedAdmin() {
      const admin = await adminWithTwoFactor();
      actAs(await sessionUser(admin.id));
      await confirmAndGetRedirect();
      return admin;
    }

    it("clears it when Better Auth makes new codes, not when it refuses to", async () => {
      const admin = await confirmedAdmin();
      const confirmed = await confirmedAt(admin.id);

      await expect(
        auth.api.generateBackupCodes({
          body: { password: "falsches-passwort-123" },
          headers: requestHeaders("203.0.113.7", admin.session),
        }),
      ).rejects.toThrow();
      expect(await confirmedAt(admin.id)).toEqual(confirmed);

      const { backupCodes } = await auth.api.generateBackupCodes({
        body: { password: PASSWORD },
        headers: requestHeaders("203.0.113.7", admin.session),
      });

      expect(await confirmedAt(admin.id)).toBeNull();
      actAs(await sessionUser(admin.id));
      expect(await ownTwoFactorSetup()).toEqual({
        step: "confirm",
        backupCodes,
      });
    });

    it("clears it when 2FA is turned off, not when turning it off is refused", async () => {
      const admin = await confirmedAdmin();
      const confirmed = await confirmedAt(admin.id);

      await expect(
        auth.api.disableTwoFactor({
          body: { password: "falsches-passwort-123" },
          headers: requestHeaders("203.0.113.7", admin.session),
        }),
      ).rejects.toThrow();
      expect(await confirmedAt(admin.id)).toEqual(confirmed);

      await auth.api.disableTwoFactor({
        body: { password: PASSWORD },
        headers: requestHeaders("203.0.113.7", admin.session),
      });

      expect(await sessionUser(admin.id)).toMatchObject({
        twoFactorEnabled: false,
        twoFactorBackupCodesConfirmedAt: null,
      });
    });

    it("keeps it when a new set-up of an account with 2FA is refused", async () => {
      const admin = await confirmedAdmin();
      const before = await databaseSnapshot();

      await expect(
        auth.api.enableTwoFactor({
          body: { password: PASSWORD },
          headers: requestHeaders("203.0.113.7", admin.session),
        }),
      ).rejects.toThrow();

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("keeps it when a backup code signs the admin in", async () => {
      const admin = await confirmedAdmin();
      const confirmed = await confirmedAt(admin.id);

      const challenge = await signIn(admin.email);
      expect(challenge.response).toMatchObject({ twoFactorRedirect: true });
      await auth.api.verifyBackupCode({
        body: { code: admin.backupCodes[0] },
        headers: requestHeaders("203.0.113.7", cookiesFrom(challenge.headers)),
      });

      expect(await confirmedAt(admin.id)).toEqual(confirmed);
    });

    it("clears it when an admin resets the 2FA", async () => {
      const admin = await confirmedAdmin();
      const owner = await createUser(Role.OWNER);
      actAs(owner);

      ok(await resetUserTwoFactorAction(admin.id));

      expect(await sessionUser(admin.id)).toMatchObject({
        twoFactorEnabled: false,
        twoFactorBackupCodesConfirmedAt: null,
      });
    });

    it("asks for a new confirmation after a new set-up", async () => {
      const admin = await confirmedAdmin();
      await auth.api.disableTwoFactor({
        body: { password: PASSWORD },
        headers: requestHeaders("203.0.113.7", admin.session),
      });
      const signedIn = await signIn(admin.email);

      const again = await setUpTwoFactor(admin, cookiesFrom(signedIn.headers));

      expect(again.backupCodes).not.toEqual(admin.backupCodes);
      actAs(await sessionUser(admin.id));
      expect(await ownTwoFactorSetup()).toEqual({
        step: "confirm",
        backupCodes: again.backupCodes,
      });
      expect(await totpCode(admin.id)).toMatch(/^\d{6}$/);
    });
  });

  // The migration that added the column: accounts that had 2FA set up are
  // past the codes step. The test database already has the column (the
  // migration ran while it was empty); this runs the migration's backfill,
  // read from the migration file, against sample rows.
  describe("the migration", () => {
    const MIGRATION =
      "prisma/migrations/20261223140000_two_factor_backup_codes_confirmed/migration.sql";

    function backfillStatements(): string[] {
      return readFileSync(MIGRATION, "utf8")
        .replace(/--[^\n]*/g, "")
        .split(";")
        .map((statement) => statement.trim())
        .filter((statement) => /^UPDATE\b/i.test(statement));
    }

    it("counts an account with 2FA set up as confirmed, and no other", async () => {
      const enrolled = await createUser(Role.ADMIN);
      const without = await createUser(Role.SCHOOL_ASSISTANT);
      await prisma.user.updateMany({
        data: { twoFactorBackupCodesConfirmedAt: null },
      });
      expect(backfillStatements()).toHaveLength(1);

      for (const statement of backfillStatements()) {
        await prisma.$executeRawUnsafe(statement);
      }

      expect(await confirmedAt(enrolled.id)).toBeInstanceOf(Date);
      expect(await confirmedAt(without.id)).toBeNull();
      // The guards let the admin in, the set-up page sends them on.
      actAs(await sessionUser(enrolled.id));
      expect(await ownTwoFactorSetup()).toEqual({ step: "done" });
    });
  });
});
