import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { auditActor } from "@/lib/audit";
import {
  deleteObjects,
  listObjectKeys,
  uploadSignaturePng,
} from "@/lib/storage";
import { EventType, PendingVertretungStatus, Role } from "@/generated/prisma";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { ChildrenFacade } from "@/features/children/facade";
import { TimesheetFacade } from "@/features/timesheet/facade";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import {
  DELETION_CONFIRMATION_MISMATCH,
  DELETION_CONFIRMATION_PHRASE,
} from "@/features/school-assistants/schemas";
import {
  AccountDeletionNotAllowedError,
  deleteProfileById,
  deleteSignatureFiles,
  findDeletionImpact,
  listSignatureKeysForUser,
} from "@/features/school-assistants/services";
import {
  createVertretung,
  assign,
  asText,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  describeDb,
  resetDatabase,
  shownEntries,
} from "./helpers";

// Deleting a Schulbegleiter (#377) against a real database: what the services
// count before the dialog opens, which signature files they collect, and
// which rows the deletion really removes. Object storage is the shared mock
// from tests/setup.ts.

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

// The admin who deletes; audit records keep the id without a foreign key.
const ACTOR = { userId: "admin-deleting", role: "ADMIN" };
const AUDIT = { actor: ACTOR, details: { account: "test" } };

/**
 * A Schulbegleiter with an account and a bit of everything that goes with it,
 * plus another Schulbegleiter whose data must survive.
 */
async function schoolAssistantWithData() {
  const { user, profile } = await createSchoolAssistant();
  const child = await createChild();
  const otherChild = await createChild();
  // Two weekdays with the same child count as one assigned child.
  await assign(child.id, profile.id, 0);
  await assign(child.id, profile.id, 2);
  await assign(otherChild.id, profile.id, 4);

  // Two signed entries, one admin entry (unsigned), and one signed entry that
  // was edited (the soft-deleted original is "history").
  await createEntry({
    userId: user.id,
    childId: child.id,
    date: day("2025-09-03"),
    signatureKey: "signatures/events/a.png",
  });
  await createEntry({
    userId: user.id,
    childId: child.id,
    date: day("2026-12-10"),
    signatureKey: "signatures/events/b.png",
  });
  await createEntry({
    userId: user.id,
    childId: otherChild.id,
    date: day("2026-01-15"),
  });
  await createEntry({
    userId: user.id,
    childId: child.id,
    date: day("2024-05-01"),
    deleted: true,
    signatureKey: "signatures/events/old.png",
  });

  await prisma.monthlyReport.create({
    data: {
      userId: user.id,
      year: 2026,
      month: 11,
      supervisorName: "Lehrkraft Beispiel",
      supervisorSignatureKey: "signatures/monthly/2026-11.png",
    },
  });
  for (const [status, key] of [
    [PendingVertretungStatus.PENDING, "signatures/requests/open.png"],
    [PendingVertretungStatus.RESOLVED, "signatures/requests/done.png"],
  ] as const) {
    await prisma.pendingVertretungRequest.create({
      data: {
        substituteUserId: user.id,
        childNameText: "Kind Beispiel",
        date: day("2026-11-03"),
        startTime: "08:00",
        endTime: "12:00",
        signatureKey: key,
        status,
      },
    });
  }
  await createVertretung(otherChild.id, profile.id, {
    date: day("2026-12-14"),
    startTime: "08:00",
    endTime: "12:00",
  });
  // One in which someone else covers for them: it goes with them too.
  await createVertretung(child.id, (await createSchoolAssistant()).profile.id, {
    date: "2026-12-15",
    replacedProfileId: profile.id,
  });
  const workshop = await prisma.workshop.create({
    data: { name: "Erste Hilfe" },
  });
  await prisma.workshopAttendance.create({
    data: {
      workshopId: workshop.id,
      profileId: profile.id,
      attendedOn: day("2026-03-01"),
    },
  });
  await prisma.session.create({
    data: {
      id: `session-${user.id}`,
      token: `token-${user.id}`,
      userId: user.id,
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
    },
  });

  return { user, profile, child, otherChild, workshop };
}

/** Another Schulbegleiter with an entry, a report and a request on the same child. */
async function bystander(childId: string) {
  const { user, profile } = await createSchoolAssistant();
  await assign(childId, profile.id, 1);
  const entry = await createEntry({
    userId: user.id,
    childId,
    signatureKey: "signatures/events/bystander.png",
  });
  await prisma.monthlyReport.create({
    data: {
      userId: user.id,
      year: 2026,
      month: 11,
      supervisorName: "Lehrkraft Beispiel",
      supervisorSignatureKey: "signatures/monthly/bystander.png",
    },
  });
  await prisma.pendingVertretungRequest.create({
    data: {
      substituteUserId: user.id,
      childNameText: "Kind Beispiel",
      date: day("2026-11-03"),
      startTime: "08:00",
      endTime: "12:00",
      signatureKey: "signatures/requests/bystander.png",
    },
  });
  return { user, profile, entry };
}

/**
 * Object storage as a set of keys, behind the shared storage mock: uploads
 * add a key, listing reads them, deleting removes them.
 */
function fakeBucket(initial: string[] = []) {
  const keys = new Set(initial);
  vi.mocked(uploadSignaturePng).mockImplementation(async (key) => {
    keys.add(key);
    return key;
  });
  vi.mocked(listObjectKeys).mockImplementation(async (prefix) =>
    [...keys].filter((key) => key.startsWith(prefix)),
  );
  vi.mocked(deleteObjects).mockImplementation(async (toDelete) => {
    const unique = new Set(toDelete);
    for (const key of unique) keys.delete(key);
    return { deleted: unique.size, failed: [] };
  });
  return {
    keys: () => [...keys].sort(),
    keysContaining: (part: string) =>
      [...keys].filter((key) => key.includes(part)),
  };
}

// Long enough for the signature schemas; the bucket is a fake anyway.
const SIGNATURE = `data:image/png;base64,${"A".repeat(200)}`;

async function invitedProfile(childId: string) {
  const profile = await prisma.schoolAssistantProfile.create({
    data: { email: "eingeladen@example.test", name: "Eingeladen Test" },
  });
  await assign(childId, profile.id, 3);
  return profile;
}

describeDb("deleting a Schulbegleiter", () => {
  beforeEach(async () => {
    await resetDatabase();
    // Back to the storage mock of tests/setup.ts, also after fakeBucket().
    vi.resetAllMocks();
  });

  afterAll(async () => {
    // Leave no rows behind for the next test file.
    await resetDatabase();
    await prisma.$disconnect();
  });

  describe("findDeletionImpact", () => {
    it("is null for a profile that does not exist", async () => {
      expect(await findDeletionImpact("no-such-profile")).toBeNull();
    });

    it("counts the entries, reports and requests of the account, not anyone else's", async () => {
      const { user, profile, child } = await schoolAssistantWithData();
      await bystander(child.id);

      expect(await findDeletionImpact(profile.id)).toEqual({
        assignedChildren: 2,
        vertretungen: 2,
        workshopAttendances: 1,
        user: {
          id: user.id,
          role: Role.SCHOOL_ASSISTANT,
          entries: 3,
          signedEntries: 2,
          firstEntryDate: day("2025-09-03"),
          lastEntryDate: day("2026-12-10"),
          historyEntries: 1,
          monthlyReports: 1,
          requests: 2,
          openRequests: 1,
        },
      });
    });

    it("has no account counts for a pending invitation", async () => {
      const child = await createChild();
      const profile = await invitedProfile(child.id);

      expect(await findDeletionImpact(profile.id)).toEqual({
        assignedChildren: 1,
        vertretungen: 0,
        workshopAttendances: 0,
        user: null,
      });
    });

    it("has no date range for an account without entries", async () => {
      const { profile } = await createSchoolAssistant();

      const impact = await findDeletionImpact(profile.id);
      expect(impact?.user).toMatchObject({
        entries: 0,
        signedEntries: 0,
        firstEntryDate: null,
        lastEntryDate: null,
      });
    });
  });

  describe("listSignatureKeysForUser", () => {
    it("collects every signature file of the user once, history included", async () => {
      const { user, child } = await schoolAssistantWithData();
      await bystander(child.id);
      // The same file on two rows (an entry and its confirmation) counts once.
      await createEntry({
        userId: user.id,
        childId: child.id,
        date: day("2026-12-11"),
        signatureKey: "signatures/events/a.png",
      });

      const keys = await listSignatureKeysForUser(user.id);
      expect(keys.sort()).toEqual([
        "signatures/events/a.png",
        "signatures/events/b.png",
        "signatures/events/old.png",
        "signatures/monthly/2026-11.png",
        "signatures/requests/done.png",
        "signatures/requests/open.png",
      ]);
    });

    it("collects the signature a restore took off an entry", async () => {
      const { user } = await createSchoolAssistant();
      const other = await createSchoolAssistant();
      // A Vertretung's entry from a request of an earlier app version (its
      // key has no user ID, so no folder of the person holds it), restored
      // after the request was withdrawn; and one restored entry whose image
      // also signs an entry still live.
      await createEntry({
        userId: user.id,
        previousSignatureKey: "signatures/vertretung-requests/legacy.png",
      });
      await createEntry({
        userId: user.id,
        previousSignatureKey: "signatures/events/two-children.png",
      });
      await createEntry({
        userId: user.id,
        signatureKey: "signatures/events/two-children.png",
      });
      // The other person's restored entry is not theirs to delete.
      await createEntry({
        userId: other.user.id,
        previousSignatureKey: "signatures/events/other.png",
      });

      expect((await listSignatureKeysForUser(user.id)).sort()).toEqual([
        "signatures/events/two-children.png",
        "signatures/vertretung-requests/legacy.png",
      ]);
    });

    it("leaves a restored entry's image that a row of someone else still points at", async () => {
      // Entries an admin moved from one person to another after a restore
      // keep the image of the person who signed them.
      const { user } = await createSchoolAssistant();
      const signer = await createSchoolAssistant();
      const keys = {
        entry: "signatures/events/signer/entry.png",
        restored: "signatures/events/signer/restored.png",
        report: "signatures/monthly/signer/2026-11.png",
        request: "signatures/vertretung-requests/signer/request.png",
        orphan: "signatures/events/signer/orphan.png",
      };
      for (const key of Object.values(keys)) {
        await createEntry({ userId: user.id, previousSignatureKey: key });
      }
      await createEntry({ userId: signer.user.id, signatureKey: keys.entry });
      await createEntry({
        userId: signer.user.id,
        previousSignatureKey: keys.restored,
      });
      await prisma.monthlyReport.create({
        data: {
          userId: signer.user.id,
          year: 2026,
          month: 11,
          supervisorName: "Lehrkraft Beispiel",
          supervisorSignatureKey: keys.report,
        },
      });
      await prisma.pendingVertretungRequest.create({
        data: {
          substituteUserId: signer.user.id,
          childNameText: "Kind Beispiel",
          date: day("2026-11-03"),
          startTime: "08:00",
          endTime: "12:00",
          signatureKey: keys.request,
        },
      });

      // Only the image no one else points at goes with the person.
      expect(await listSignatureKeysForUser(user.id)).toEqual([keys.orphan]);
    });

    it("is empty for a user without signatures", async () => {
      const { user } = await createSchoolAssistant();
      await createEntry({ userId: user.id });

      expect(await listSignatureKeysForUser(user.id)).toEqual([]);
    });
  });

  describe("deleteProfileById", () => {
    it("deletes a Schulbegleiter's account with everything that hangs on it", async () => {
      const { user, profile, child, otherChild, workshop } =
        await schoolAssistantWithData();
      const other = await bystander(child.id);

      const result = await deleteProfileById(profile.id, {
        allowAccountDeletion: true,
        audit: AUDIT,
      });

      // It reports the account it deleted and the files its rows pointed at.
      expect(result?.deletedAccountId).toBe(user.id);
      expect(result?.signatureKeys.sort()).toEqual([
        "signatures/events/a.png",
        "signatures/events/b.png",
        "signatures/events/old.png",
        "signatures/monthly/2026-11.png",
        "signatures/requests/done.png",
        "signatures/requests/open.png",
      ]);
      const gone = { userId: user.id };
      expect(
        await prisma.schoolAssistantProfile.findUnique({
          where: { id: profile.id },
        }),
      ).toBeNull();
      expect(await prisma.user.findUnique({ where: { id: user.id } })).toBe(
        null,
      );
      expect(await prisma.event.count({ where: gone })).toBe(0);
      expect(await prisma.monthlyReport.count({ where: gone })).toBe(0);
      expect(await prisma.session.count({ where: gone })).toBe(0);
      expect(
        await prisma.pendingVertretungRequest.count({
          where: { substituteUserId: user.id },
        }),
      ).toBe(0);
      expect(
        await prisma.assignmentPlanBlock.count({
          where: { plan: { profileId: profile.id } },
        }),
      ).toBe(0);
      expect(
        await prisma.vertretung.count({
          where: {
            OR: [
              { substituteProfileId: profile.id },
              { replacedProfileId: profile.id },
            ],
          },
        }),
      ).toBe(0);
      expect(
        await prisma.workshopAttendance.count({
          where: { profileId: profile.id },
        }),
      ).toBe(0);

      // The children, the workshop and the other Schulbegleiter stay.
      expect(await prisma.child.count()).toBe(2);
      expect(
        await prisma.child.findUnique({ where: { id: otherChild.id } }),
      ).not.toBeNull();
      expect(
        await prisma.workshop.findUnique({ where: { id: workshop.id } }),
      ).not.toBeNull();
      expect(
        await prisma.event.findUnique({ where: { id: other.entry.id } }),
      ).not.toBeNull();
      expect(
        await prisma.monthlyReport.count({ where: { userId: other.user.id } }),
      ).toBe(1);
      expect(
        await prisma.pendingVertretungRequest.count({
          where: { substituteUserId: other.user.id },
        }),
      ).toBe(1);
      expect(
        await prisma.assignmentPlanBlock.count({
          where: { plan: { profileId: other.profile.id } },
        }),
      ).toBe(1);
    });

    it("keeps an account that has become an admin, with its entries", async () => {
      const { user, profile } = await schoolAssistantWithData();
      await prisma.user.update({
        where: { id: user.id },
        data: { role: Role.ADMIN },
      });

      const result = await deleteProfileById(profile.id, {
        allowAccountDeletion: true,
        audit: AUDIT,
      });

      // No account went, so there are no files to delete.
      expect(result).toEqual({ deletedAccountId: null, signatureKeys: [] });
      expect(
        await prisma.schoolAssistantProfile.findUnique({
          where: { id: profile.id },
        }),
      ).toBeNull();
      expect(
        await prisma.user.findUnique({ where: { id: user.id } }),
      ).toMatchObject({ role: Role.ADMIN });
      expect(await prisma.event.count({ where: { userId: user.id } })).toBe(4);
      expect(
        await prisma.monthlyReport.count({ where: { userId: user.id } }),
      ).toBe(1);
      // What hangs on the profile goes with it.
      expect(
        await prisma.assignmentPlanBlock.count({
          where: { plan: { profileId: profile.id } },
        }),
      ).toBe(0);
    });

    it("deletes a pending invitation's profile and its assignments", async () => {
      const child = await createChild();
      const profile = await invitedProfile(child.id);
      const admin = await createUser(Role.ADMIN);

      const result = await deleteProfileById(profile.id, {
        allowAccountDeletion: false,
        audit: AUDIT,
      });

      expect(result).toEqual({ deletedAccountId: null, signatureKeys: [] });
      expect(await prisma.schoolAssistantProfile.count()).toBe(0);
      expect(await prisma.assignmentPlanBlock.count()).toBe(0);
      expect(await prisma.user.count()).toBe(1);
      expect(
        await prisma.user.findUnique({ where: { id: admin.id } }),
      ).not.toBeNull();
      // No account went with it.
      const [record] = await auditRecords();
      expect(record).toMatchObject({
        action: "SCHOOL_ASSISTANT_DELETED",
        objectId: profile.id,
        subjectUserId: null,
      });
    });

    it("does nothing for a profile that does not exist", async () => {
      const { profile } = await createSchoolAssistant();

      expect(
        await deleteProfileById("no-such-profile", {
          allowAccountDeletion: true,
          audit: AUDIT,
        }),
      ).toBeNull();

      expect(await prisma.schoolAssistantProfile.count()).toBe(1);
      expect(
        await prisma.schoolAssistantProfile.findUnique({
          where: { id: profile.id },
        }),
      ).not.toBeNull();
      expect(await prisma.user.count()).toBe(1);
      expect(await auditRecords()).toEqual([]);
    });

    it("records the deletion with the actor and the given details", async () => {
      const { user, profile } = await schoolAssistantWithData();

      await deleteProfileById(profile.id, {
        allowAccountDeletion: true,
        audit: AUDIT,
      });

      expect(await auditRecords()).toEqual([
        expect.objectContaining({
          actorUserId: ACTOR.userId,
          actorRole: "ADMIN",
          action: "SCHOOL_ASSISTANT_DELETED",
          objectType: "SchoolAssistantProfile",
          objectId: profile.id,
          subjectUserId: user.id,
          childId: null,
          details: { account: "test" },
        }),
      ]);
    });
  });

  describe("deleteProfileById: one transaction", () => {
    it("deletes nothing, not even the profile, when deleting the account was not allowed", async () => {
      const { user, profile } = await schoolAssistantWithData();

      await expect(
        deleteProfileById(profile.id, {
          allowAccountDeletion: false,
          audit: AUDIT,
        }),
      ).rejects.toThrow(AccountDeletionNotAllowedError);

      expect(
        await prisma.schoolAssistantProfile.findUnique({
          where: { id: profile.id },
        }),
      ).not.toBeNull();
      expect(
        await prisma.user.findUnique({ where: { id: user.id } }),
      ).not.toBeNull();
      expect(await prisma.event.count({ where: { userId: user.id } })).toBe(4);
      expect(
        await prisma.assignmentPlanBlock.count({
          where: { plan: { profileId: profile.id } },
        }),
      ).toBe(3);
      // The audit record is rolled back with the deletion.
      expect(await auditRecords()).toEqual([]);
    });

    it("changes nothing when deleting the account fails after the profile is deleted", async () => {
      const { user, profile } = await schoolAssistantWithData();
      // A row that refers to the account and forbids deleting it: the account
      // delete, the step after the profile delete, fails in the database.
      await prisma.$executeRawUnsafe(
        "CREATE TABLE test_blocks_user_delete (user_id VARCHAR(191) NOT NULL, CONSTRAINT test_blocks_user_delete_fk FOREIGN KEY (user_id) REFERENCES `user`(id) ON DELETE RESTRICT) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
      );
      try {
        await prisma.$executeRawUnsafe(
          "INSERT INTO test_blocks_user_delete (user_id) VALUES (?)",
          user.id,
        );

        await expect(
          SchoolAssistantsFacade.delete(
            profile.id,
            { confirmation: DELETION_CONFIRMATION_PHRASE },
            ACTOR,
          ),
        ).rejects.toThrow();

        // The profile is still there, so the admin can see it and try again;
        // the account, its entries and its files are untouched.
        expect(
          await prisma.schoolAssistantProfile.findUnique({
            where: { id: profile.id },
          }),
        ).not.toBeNull();
        expect(
          await prisma.user.findUnique({ where: { id: user.id } }),
        ).not.toBeNull();
        expect(await prisma.event.count({ where: { userId: user.id } })).toBe(
          4,
        );
        expect(
          await prisma.assignmentPlanBlock.count({
            where: { plan: { profileId: profile.id } },
          }),
        ).toBe(3);
        expect(deleteObjects).not.toHaveBeenCalled();
        expect(await auditRecords()).toEqual([]);
      } finally {
        await prisma.$executeRawUnsafe(
          "DROP TABLE IF EXISTS test_blocks_user_delete",
        );
      }
    });
  });

  describe("deleteSignatureFiles", () => {
    it("deletes the given files and everything in the given folders, and returns what storage reports", async () => {
      vi.mocked(listObjectKeys).mockImplementation(async (folder) =>
        folder === "signatures/events/user-1/"
          ? ["signatures/events/user-1/a.png", "signatures/events/user-1/x.png"]
          : [],
      );
      vi.mocked(deleteObjects).mockResolvedValueOnce({
        deleted: 2,
        failed: ["signatures/events/user-1/x.png"],
        firstError: new Error("storage down"),
      });

      const result = await deleteSignatureFiles({
        keys: ["signatures/events/user-1/a.png", "signatures/requests/r.png"],
        folders: ["signatures/events/user-1/", "signatures/monthly/user-1/"],
      });

      expect(listObjectKeys).toHaveBeenCalledTimes(2);
      // Each file once, also when a row points at a file in the folder.
      expect(deleteObjects).toHaveBeenCalledWith([
        "signatures/events/user-1/a.png",
        "signatures/requests/r.png",
        "signatures/events/user-1/x.png",
      ]);
      expect(result).toMatchObject({
        deleted: 2,
        failed: ["signatures/events/user-1/x.png"],
        unlistedFolders: [],
      });
    });

    it("still deletes the given files when a folder cannot be listed, and reports the folder", async () => {
      const listError = new Error("AccessDenied");
      vi.mocked(listObjectKeys).mockImplementation(async (folder) => {
        if (folder === "signatures/monthly/user-1/") throw listError;
        return [];
      });

      const result = await deleteSignatureFiles({
        keys: ["signatures/events/user-1/a.png"],
        folders: ["signatures/events/user-1/", "signatures/monthly/user-1/"],
      });

      expect(deleteObjects).toHaveBeenCalledWith([
        "signatures/events/user-1/a.png",
      ]);
      expect(result).toEqual({
        deleted: 1,
        failed: [],
        unlistedFolders: ["signatures/monthly/user-1/"],
        firstError: listError,
      });
    });
  });

  describe("SchoolAssistantsFacade.delete", () => {
    it("refuses without the typed phrase and deletes nothing", async () => {
      const { user, profile } = await schoolAssistantWithData();

      await expect(
        SchoolAssistantsFacade.delete(
          profile.id,
          { confirmation: "Ich bestätige" },
          ACTOR,
        ),
      ).rejects.toThrow(DELETION_CONFIRMATION_MISMATCH);

      expect(await prisma.user.findUnique({ where: { id: user.id } })).not.toBe(
        null,
      );
      expect(await prisma.event.count({ where: { userId: user.id } })).toBe(4);
      expect(deleteObjects).not.toHaveBeenCalled();
      expect(await auditRecords()).toEqual([]);
    });

    it("deletes the rows, then the signature files, and reports the counts", async () => {
      const { user, profile, child } = await schoolAssistantWithData();
      const other = await bystander(child.id);

      const result = await SchoolAssistantsFacade.delete(
        profile.id,
        { confirmation: DELETION_CONFIRMATION_PHRASE },
        ACTOR,
      );

      expect(result).toEqual({
        summary: {
          account: "deleted",
          requiresTypedConfirmation: true,
          entries: {
            total: 3,
            signed: 2,
            firstDate: "2025-09-03",
            lastDate: "2026-12-10",
            history: 1,
          },
          monthlyReports: 1,
          requests: { total: 2, open: 1 },
          assignedChildren: 2,
          vertretungen: 2,
          workshopAttendances: 1,
        },
        signatureFiles: { deleted: 6, failed: 0 },
      });
      expect(await prisma.user.findUnique({ where: { id: user.id } })).toBe(
        null,
      );
      expect(await prisma.event.count()).toBe(1);
      // The account's own folders are emptied too, and only those.
      expect(vi.mocked(listObjectKeys).mock.calls.map(([p]) => p)).toEqual([
        `signatures/events/${user.id}/`,
        `signatures/monthly/${user.id}/`,
        `signatures/vertretung-requests/${user.id}/`,
        `signatures/indirect-requests/${user.id}/`,
      ]);
      expect(deleteObjects).toHaveBeenCalledTimes(1);
      const [keys] = vi.mocked(deleteObjects).mock.calls[0];
      expect([...keys].sort()).toEqual([
        "signatures/events/a.png",
        "signatures/events/b.png",
        "signatures/events/old.png",
        "signatures/monthly/2026-11.png",
        "signatures/requests/done.png",
        "signatures/requests/open.png",
      ]);
      // The other Schulbegleiter's files are not touched.
      expect(keys).not.toContain("signatures/events/bystander.png");
      expect(
        await prisma.event.findUnique({ where: { id: other.entry.id } }),
      ).not.toBeNull();

      // Two records: the deletion with the confirmed counts, then the files.
      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          actorUserId: ACTOR.userId,
          actorRole: "ADMIN",
          action: "SCHOOL_ASSISTANT_DELETED",
          objectType: "SchoolAssistantProfile",
          objectId: profile.id,
          subjectUserId: user.id,
          details: {
            account: "deleted",
            typedConfirmation: true,
            deleted: {
              entries: {
                total: 3,
                signed: 2,
                firstDate: "2025-09-03",
                lastDate: "2026-12-10",
                history: 1,
              },
              monthlyReports: 1,
              requests: { total: 2, open: 1 },
              assignedChildren: 2,
              vertretungen: 2,
              workshopAttendances: 1,
            },
          },
        }),
        expect.objectContaining({
          actorUserId: ACTOR.userId,
          action: "SIGNATURE_FILES_DELETED",
          objectId: profile.id,
          subjectUserId: user.id,
          details: { deleted: 6, failed: 0 },
        }),
      ]);
      // Counts only: no names, e-mail addresses or storage keys.
      const text = asText(records);
      expect(text).not.toContain(user.name);
      expect(text).not.toContain(user.email);
      expect(text).not.toContain("signatures/");
      expect(text).not.toContain("Lehrkraft");
    });

    it("keeps the files of an account that has become an admin", async () => {
      const { user, profile } = await schoolAssistantWithData();
      await prisma.user.update({
        where: { id: user.id },
        data: { role: Role.OWNER },
      });

      const result = await SchoolAssistantsFacade.delete(profile.id, {}, ACTOR);

      expect(result.summary.account).toBe("kept");
      expect(listObjectKeys).not.toHaveBeenCalled();
      expect(deleteObjects).not.toHaveBeenCalled();
      expect(await prisma.event.count({ where: { userId: user.id } })).toBe(4);
      // No files went, so there is no file record.
      expect((await auditRecords()).map((r) => r.action)).toEqual([
        "SCHOOL_ASSISTANT_DELETED",
      ]);
    });
  });

  // The files of rows that are already gone: the Schulbegleiter withdrew a
  // signed entry or a Vertretung before the admin deleted them.
  describe("files without a row", () => {
    const WEDNESDAY = "2026-11-04";

    it("deletes the signature of an entry the Schulbegleiter withdrew earlier", async () => {
      const bucket = fakeBucket(["signatures/events/someone-else/keep.png"]);
      const { user, profile } = await createSchoolAssistant();
      const child = await createChild();
      await TimesheetFacade.createEvent(auditActor(user), {
        type: EventType.WORK,
        date: WEDNESDAY,
        childIds: [child.id],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      });
      const entry = await prisma.event.findFirstOrThrow({
        where: { userId: user.id },
      });
      await TimesheetFacade.deleteEvent(auditActor(user), entry.id);
      // The entry is withdrawn (kept only as deleted history since the audit
      // log, #380); its file is still there.
      expect(
        await prisma.event.count({
          where: { userId: user.id, deleted: false },
        }),
      ).toBe(0);
      expect(bucket.keysContaining(user.id)).toHaveLength(1);

      await SchoolAssistantsFacade.delete(
        profile.id,
        { confirmation: DELETION_CONFIRMATION_PHRASE },
        ACTOR,
      );

      expect(bucket.keysContaining(user.id)).toEqual([]);
      expect(bucket.keys()).toEqual([
        "signatures/events/someone-else/keep.png",
      ]);
    });

    it("keeps the image of a signature a restore took off, until the Schulbegleiter is deleted", async () => {
      const legacyKey = "signatures/vertretung-requests/legacy-request.png";
      const bucket = fakeBucket([legacyKey]);
      const { user, profile } = await createSchoolAssistant();
      const admin = auditActor(await createUser(Role.ADMIN));
      const child = await createChild();
      // An entry the Schulbegleiter signed, which an admin deletes and
      // restores; and the entry of a Vertretung from a request of an earlier
      // app version, withdrawn with its request, which an admin restores.
      await TimesheetFacade.createEvent(auditActor(user), {
        type: EventType.WORK,
        date: WEDNESDAY,
        childIds: [child.id],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      });
      const entry = await prisma.event.findFirstOrThrow({
        where: { userId: user.id },
      });
      const [entryKey] = bucket.keysContaining(user.id);
      const vertretung = await createEntry({
        userId: user.id,
        childId: child.id,
        signatureKey: legacyKey,
        deleted: true,
      });
      await ChildrenFacade.deleteWorkEventAsAdmin(admin, entry.id);
      await ChildrenFacade.restoreWorkEventAsAdmin(admin, entry.id);
      await ChildrenFacade.restoreWorkEventAsAdmin(admin, vertretung.id);

      // Both are back unsigned; their images stay, and the rows remember them.
      // Looked up by id: the two rows can be made in the same millisecond.
      const rows = await prisma.event.findMany({
        where: { userId: user.id },
        select: { id: true, signatureKey: true, previousSignatureKey: true },
      });
      expect(new Map(rows.map(({ id, ...row }) => [id, row]))).toEqual(
        new Map([
          [entry.id, { signatureKey: null, previousSignatureKey: entryKey }],
          [
            vertretung.id,
            { signatureKey: null, previousSignatureKey: legacyKey },
          ],
        ]),
      );
      expect(bucket.keys()).toEqual([entryKey, legacyKey].sort());

      await SchoolAssistantsFacade.delete(
        profile.id,
        { confirmation: DELETION_CONFIRMATION_PHRASE },
        ACTOR,
      );

      // Both go with the Schulbegleiter, also the one outside their folders.
      expect(bucket.keys()).toEqual([]);
    });

    // Review of #380, Y5: an entry keeps only the latest signature a restore
    // took off it. Before, the older image stayed in storage with no row
    // pointing at it; under a request key of an earlier app version (outside
    // the person's folders) even the deletion of the Schulbegleiter missed it.
    it("leaves no image without a row when a second restore replaces the remembered signature", async () => {
      const legacyKey = "signatures/vertretung-requests/legacy-twice.png";
      const bucket = fakeBucket([legacyKey]);
      const { user, profile } = await createSchoolAssistant();
      const admin = auditActor(await createUser(Role.ADMIN));
      const child = await createChild();
      // The entry of a Vertretung from a request of an earlier app version,
      // withdrawn with its request. An admin restores it, the Schulbegleiter
      // confirms it, and it is deleted and restored once more.
      const entry = await createEntry({
        userId: user.id,
        childId: child.id,
        signatureKey: legacyKey,
        deleted: true,
      });
      await ChildrenFacade.restoreWorkEventAsAdmin(admin, entry.id);
      await TimesheetFacade.confirmWorkEvents(auditActor(user), {
        entries: await shownEntries([entry.id]),
        signaturePngBase64: SIGNATURE,
      });
      const [confirmKey] = bucket.keysContaining(user.id);
      await ChildrenFacade.deleteWorkEventAsAdmin(admin, entry.id);
      await ChildrenFacade.restoreWorkEventAsAdmin(admin, entry.id);

      // Every image left is one a row points at, so the person's data export
      // finds it through their rows.
      expect(
        await prisma.event.findUniqueOrThrow({
          where: { id: entry.id },
          select: { signatureKey: true, previousSignatureKey: true },
        }),
      ).toEqual({ signatureKey: null, previousSignatureKey: confirmKey });
      expect(bucket.keys()).toEqual([confirmKey]);

      await SchoolAssistantsFacade.delete(
        profile.id,
        { confirmation: DELETION_CONFIRMATION_PHRASE },
        ACTOR,
      );

      expect(bucket.keys()).toEqual([]);
    });

    it("deletes the signature of a Vertretung the Schulbegleiter withdrew earlier", async () => {
      const bucket = fakeBucket();
      const { user, profile } = await createSchoolAssistant();
      const child = await createChild();
      const other = await createSchoolAssistant();
      // Both submit a Vertretung for the same child; only the first withdraws.
      for (const substitute of [user, other.user]) {
        await VertretungRequestsFacade.create(auditActor(substitute), {
          childNameText: `${child.firstName} ${child.lastName}`,
          date: WEDNESDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        });
      }
      const request = await prisma.pendingVertretungRequest.findFirstOrThrow({
        where: { substituteUserId: user.id },
      });
      await VertretungRequestsFacade.deleteOwnVertretung(
        request.id,
        auditActor(user),
      );
      expect(
        await prisma.pendingVertretungRequest.count({
          where: { substituteUserId: user.id },
        }),
      ).toBe(0);
      expect(
        await prisma.event.count({
          where: { userId: user.id, deleted: false },
        }),
      ).toBe(0);
      const [withdrawnFile] = bucket.keysContaining(
        "signatures/vertretung-requests/",
      );
      const otherFile = (
        await prisma.pendingVertretungRequest.findFirstOrThrow({
          where: { substituteUserId: other.user.id },
        })
      ).signatureKey;
      expect(bucket.keys()).toEqual([withdrawnFile, otherFile].sort());

      await SchoolAssistantsFacade.delete(
        profile.id,
        { confirmation: DELETION_CONFIRMATION_PHRASE },
        ACTOR,
      );

      // The withdrawn Vertretung's file is gone; the other Schulbegleiter's
      // stays.
      expect(bucket.keys()).toEqual([otherFile]);
    });

    it("deletes the signature of an indirect-service request the Schulbegleiter withdrew earlier", async () => {
      const bucket = fakeBucket();
      const { user, profile } = await createSchoolAssistant();
      // A name that matches no child: the request waits for an admin.
      const request = await VertretungRequestsFacade.createIndirectRequest(
        auditActor(user),
        {
          childNameText: "Kind ohne Treffer",
          date: WEDNESDAY,
          startTime: "13:00",
          endTime: "14:00",
          note: "Gespräch mit der Lehrkraft",
          signaturePngBase64: SIGNATURE,
        },
        { matchByName: true },
      );
      expect(request).toEqual({ status: "QUEUED" });
      const { id } = await prisma.pendingVertretungRequest.findFirstOrThrow({
        where: { substituteUserId: user.id },
      });
      await VertretungRequestsFacade.deleteOwn(id, auditActor(user));
      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(bucket.keys()).toHaveLength(1);

      await SchoolAssistantsFacade.delete(
        profile.id,
        { confirmation: DELETION_CONFIRMATION_PHRASE },
        ACTOR,
      );

      expect(bucket.keys()).toEqual([]);
    });
  });
});
