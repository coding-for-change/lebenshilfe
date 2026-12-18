import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects } from "@/lib/storage";
import { PendingVertretungStatus, Role } from "@/generated/prisma";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import {
  DELETION_CONFIRMATION_MISMATCH,
  DELETION_CONFIRMATION_PHRASE,
} from "@/features/school-assistants/schemas";
import {
  deleteProfileById,
  deleteSignatureFiles,
  findDeletionImpact,
  listSignatureKeysForUser,
} from "@/features/school-assistants/services";
import {
  assign,
  asText,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  describeDb,
  resetDatabase,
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
  await prisma.childVertretung.create({
    data: {
      childId: otherChild.id,
      substituteProfileId: profile.id,
      date: day("2026-12-14"),
      startTime: "08:00",
      endTime: "12:00",
    },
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
    vi.clearAllMocks();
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
        vertretungen: 1,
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

      await deleteProfileById(profile.id, AUDIT);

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
        await prisma.childAssignment.count({
          where: { profileId: profile.id },
        }),
      ).toBe(0);
      expect(
        await prisma.childVertretung.count({
          where: { substituteProfileId: profile.id },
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
        await prisma.childAssignment.count({
          where: { profileId: other.profile.id },
        }),
      ).toBe(1);
    });

    it("keeps an account that has become an admin, with its entries", async () => {
      const { user, profile } = await schoolAssistantWithData();
      await prisma.user.update({
        where: { id: user.id },
        data: { role: Role.ADMIN },
      });

      await deleteProfileById(profile.id, AUDIT);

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
        await prisma.childAssignment.count({
          where: { profileId: profile.id },
        }),
      ).toBe(0);
    });

    it("deletes a pending invitation's profile and its assignments", async () => {
      const child = await createChild();
      const profile = await invitedProfile(child.id);
      const admin = await createUser(Role.ADMIN);

      await deleteProfileById(profile.id, AUDIT);

      expect(await prisma.schoolAssistantProfile.count()).toBe(0);
      expect(await prisma.childAssignment.count()).toBe(0);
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

      await deleteProfileById("no-such-profile", AUDIT);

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

      await deleteProfileById(profile.id, AUDIT);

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

  describe("deleteSignatureFiles", () => {
    it("hands the keys to object storage and returns what it reports", async () => {
      vi.mocked(deleteObjects).mockResolvedValueOnce({
        deleted: 1,
        failed: ["signatures/events/b.png"],
        firstError: new Error("storage down"),
      });

      const result = await deleteSignatureFiles([
        "signatures/events/a.png",
        "signatures/events/b.png",
      ]);

      expect(deleteObjects).toHaveBeenCalledWith([
        "signatures/events/a.png",
        "signatures/events/b.png",
      ]);
      expect(result).toMatchObject({
        deleted: 1,
        failed: ["signatures/events/b.png"],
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
          vertretungen: 1,
          workshopAttendances: 1,
        },
        signatureFiles: { deleted: 6, failed: 0 },
      });
      expect(await prisma.user.findUnique({ where: { id: user.id } })).toBe(
        null,
      );
      expect(await prisma.event.count()).toBe(1);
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
              vertretungen: 1,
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
      expect(deleteObjects).toHaveBeenCalledWith([]);
      expect(await prisma.event.count({ where: { userId: user.id } })).toBe(4);
      // No files went, so there is no file record.
      expect((await auditRecords()).map((r) => r.action)).toEqual([
        "SCHOOL_ASSISTANT_DELETED",
      ]);
    });
  });
});
