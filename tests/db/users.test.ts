import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  inviteAdminUserAction,
  promoteUserToOwnerAction,
  removeAdminUserAction,
  resetUserTwoFactorAction,
  unlockUserTwoFactorAction,
} from "@/features/users/actions";
import {
  deleteSchoolAssistantAction,
  getSchoolAssistantDeletionSummaryAction,
} from "@/features/school-assistants/actions";
import { DELETION_CONFIRMATION_PHRASE } from "@/features/school-assistants/schemas";
import { deleteObjects } from "@/lib/storage";
import { actAs, type TestUser } from "../session";
import {
  asText,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

describeDb("audit log: users", () => {
  let owner: TestUser;
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    owner = await createUser(Role.OWNER);
    admin = await createUser(Role.ADMIN);
  });

  it("records an invitation by reference, without the email", async () => {
    actAs(admin);
    ok(
      await inviteAdminUserAction({
        name: "Neue Person",
        email: "neue.person@example.test",
        role: Role.ADMIN,
      }),
    );
    const invitation = await prisma.invitation.findFirstOrThrow();
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "USER_INVITED",
      actorUserId: admin.id,
      actorRole: "ADMIN",
      objectType: "Invitation",
      objectId: invitation.id,
      details: { role: "ADMIN", replacesEarlier: false },
    });
    expect(asText(record)).not.toContain("neue.person");
  });

  it("records a role change old → new", async () => {
    actAs(owner);
    ok(await promoteUserToOwnerAction(admin.id));
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "USER_ROLE_CHANGED",
      actorUserId: owner.id,
      actorRole: "OWNER",
      objectId: admin.id,
      subjectUserId: admin.id,
      details: { from: "ADMIN", to: "OWNER" },
    });
  });

  it("records a 2FA reset and unlock by an admin", async () => {
    await prisma.twoFactor.create({
      data: {
        id: "tf_1",
        userId: owner.id,
        secret: "x",
        backupCodes: "x",
        failedVerificationCount: 10,
        lockedUntil: new Date(Date.now() + 60_000),
      },
    });
    const other = await createUser(Role.ADMIN);
    actAs(owner);
    ok(await unlockUserTwoFactorAction(other.id));
    ok(await resetUserTwoFactorAction(other.id));
    const records = await auditRecords();
    expect(records.map((r) => [r.action, r.subjectUserId])).toEqual([
      ["TWO_FACTOR_UNLOCKED", other.id],
      ["TWO_FACTOR_RESET", other.id],
    ]);
    expect(records[1].details).toMatchObject({
      targetRole: "ADMIN",
      wasEnabled: true,
    });
  });

  it("records a removed admin, and keeps that admin's own records", async () => {
    actAs(admin);
    ok(
      await inviteAdminUserAction({
        name: "Jemand",
        email: "jemand@example.test",
        role: Role.ADMIN,
      }),
    );
    actAs(owner);
    ok(await removeAdminUserAction(admin.id));

    expect(
      await prisma.user.findUnique({ where: { id: admin.id } }),
    ).toBeNull();
    const records = await auditRecords();
    expect(records.map((r) => [r.action, r.actorUserId])).toEqual([
      ["USER_INVITED", admin.id],
      ["USER_REMOVED", owner.id],
    ]);
    expect(records[1]).toMatchObject({
      subjectUserId: admin.id,
      details: { role: "ADMIN" },
    });
  });

  describe("deleting a Schulbegleiter", () => {
    async function schoolAssistantWithData() {
      const { user: sb, profile } = await createSchoolAssistant();
      const child = await createChild();
      for (const weekday of [0, 2]) {
        await prisma.childAssignment.create({
          data: { childId: child.id, profileId: profile.id, weekday },
        });
      }
      await createEntry({
        userId: sb.id,
        childId: child.id,
        signatureKey: "signatures/events/entry.png",
      });
      await createEntry({ userId: sb.id, childId: child.id, deleted: true });
      await prisma.monthlyReport.create({
        data: {
          userId: sb.id,
          year: 2026,
          month: 10,
          supervisorName: "Lehrkraft",
          supervisorSignatureKey: "signatures/monthly/report.png",
        },
      });
      await prisma.pendingVertretungRequest.create({
        data: {
          substituteUserId: sb.id,
          childNameText: "Irgendwer",
          date: new Date("2026-11-02T00:00:00.000Z"),
          startTime: "08:00",
          endTime: "12:00",
          signatureKey: "signatures/vertretung-requests/request.png",
        },
      });
      return { sb, profile };
    }

    it("records the counts the admin confirmed, in the deletion transaction", async () => {
      const { sb, profile } = await schoolAssistantWithData();
      actAs(admin);
      const shown = ok(
        await getSchoolAssistantDeletionSummaryAction(profile.id),
      );
      ok(
        await deleteSchoolAssistantAction(profile.id, {
          confirmation: DELETION_CONFIRMATION_PHRASE,
        }),
      );

      expect(await prisma.event.count()).toBe(0);
      const records = await auditRecords();
      expect(records.map((r) => r.action)).toEqual([
        "SCHOOL_ASSISTANT_DELETED",
        "SIGNATURE_FILES_DELETED",
      ]);
      expect(records[0]).toMatchObject({
        actorUserId: admin.id,
        objectType: "SchoolAssistantProfile",
        objectId: profile.id,
        subjectUserId: sb.id,
        details: {
          account: "deleted",
          typedConfirmation: true,
          deleted: {
            entries: {
              total: 1,
              signed: 1,
              firstDate: "2026-11-02",
              lastDate: "2026-11-02",
              history: 1,
            },
            monthlyReports: 1,
            requests: { total: 1, open: 1 },
            assignedChildren: 1,
            vertretungen: 0,
            workshopAttendances: 0,
          },
        },
      });
      // What the dialog showed is what the record says went.
      const { account, requiresTypedConfirmation, ...counts } = shown;
      expect(records[0].details).toEqual({
        account,
        typedConfirmation: requiresTypedConfirmation,
        deleted: counts,
      });
      expect(records[1]).toMatchObject({
        actorUserId: admin.id,
        objectId: profile.id,
        subjectUserId: sb.id,
        details: { deleted: 3, failed: 0 },
      });
      // Counts only: no storage keys, no names.
      expect(asText(records)).not.toMatch(/signatures\/|Irgendwer|Lehrkraft/);
    });

    it("records signature files that could not be deleted", async () => {
      const { profile } = await schoolAssistantWithData();
      vi.mocked(deleteObjects).mockResolvedValueOnce({
        deleted: 2,
        failed: ["signatures/monthly/report.png"],
      });
      actAs(admin);
      ok(
        await deleteSchoolAssistantAction(profile.id, {
          confirmation: DELETION_CONFIRMATION_PHRASE,
        }),
      );

      const [record] = await auditRecords({
        action: "SIGNATURE_FILES_DELETED",
      });
      expect(record.details).toEqual({ deleted: 2, failed: 1 });
    });

    it("deletes and records nothing without the typed confirmation", async () => {
      const { profile } = await schoolAssistantWithData();
      actAs(admin);
      const result = await deleteSchoolAssistantAction(profile.id, {
        confirmation: "falsch",
      });

      expect(result.ok).toBe(false);
      expect(await prisma.event.count()).toBe(2);
      expect(await auditRecords()).toHaveLength(0);
    });
  });
});
