import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  deleteObjects,
  listObjects,
  uploadSignaturePng,
  type StoredObject,
} from "@/lib/storage";
import { signatureKeysInUse } from "@/lib/signature-references";
import {
  findUnusedSignatures,
  main,
  reportLines,
  SIGNATURE_FOLDERS,
} from "../../scripts/list-unused-signatures";
import {
  createChild,
  createEntry,
  createMonthlyReport,
  createSchoolAssistant,
  dateOnly,
  describeDb,
  resetDatabase,
} from "./helpers";

// scripts/list-unused-signatures.ts lists the signature images that no row
// uses and that are older than seven days. It only reads: storage is the
// mock of tests/setup.ts, which the tests fill folder by folder.
// Generated test data only.

const NOW = new Date("2026-12-22T12:00:00Z");
/** Eight days before NOW: old enough to be listed. */
const OLD = new Date("2026-12-14T12:00:00Z");
/** Six days before NOW: too young, its write may still be on its way. */
const YOUNG = new Date("2026-12-16T12:00:00Z");

/** Storage holds `objects`, each in the folder its key starts with. */
function storageHolds(objects: StoredObject[]) {
  vi.mocked(listObjects).mockImplementation(async (folder) =>
    objects.filter(({ key }) => key.startsWith(folder)),
  );
}

describeDb("listing the signature images no row uses", () => {
  let userId: string;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    userId = (await createSchoolAssistant()).user.id;
    childId = (await createChild()).id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const events = (name: string) => `signatures/events/${userId}/${name}.png`;

  describe("signatureKeysInUse", () => {
    it("finds a key in every column that holds a signature, withdrawn entries included", async () => {
      await createEntry({
        userId,
        childId,
        signatureKey: events("live"),
      });
      await createEntry({
        userId,
        childId,
        signatureKey: events("withdrawn"),
        deleted: true,
      });
      await createEntry({
        userId,
        childId,
        previousSignatureKey: events("restored"),
      });
      await prisma.pendingVertretungRequest.create({
        data: {
          substituteUserId: userId,
          childNameText: "Lina B.",
          date: dateOnly("2026-11-02"),
          startTime: "08:00",
          endTime: "12:00",
          signatureKey: `signatures/vertretung-requests/${userId}/request.png`,
        },
      });
      await createMonthlyReport(userId);
      const monthly = `signatures/monthly/${userId}/2026-11.png`;

      const inUse = await signatureKeysInUse(prisma, [
        events("live"),
        events("withdrawn"),
        events("restored"),
        `signatures/vertretung-requests/${userId}/request.png`,
        monthly,
        events("unused"),
        `signatures/monthly/${userId}/2026-10.png`,
      ]);

      expect([...inUse].sort()).toEqual(
        [
          events("live"),
          events("withdrawn"),
          events("restored"),
          `signatures/vertretung-requests/${userId}/request.png`,
          monthly,
        ].sort(),
      );
    });

    it("counts a key as used when a row holds it in other case, as the database compares", async () => {
      await createEntry({ userId, childId, signatureKey: events("Mixed") });

      const inUse = await signatureKeysInUse(prisma, [events("mixed")]);

      expect([...inUse]).toEqual([events("mixed")]);
    });

    it("checks more keys than fit into one query", async () => {
      const keys = Array.from({ length: 1_201 }, (_, i) => events(`k${i}`));
      await createEntry({ userId, childId, signatureKey: keys[0] });
      await createEntry({ userId, childId, signatureKey: keys[700] });
      await createMonthlyReport(userId, {
        supervisorSignatureKey: keys[1_200],
      });

      const inUse = await signatureKeysInUse(prisma, [...keys, keys[700]]);

      expect([...inUse].sort()).toEqual(
        [keys[0], keys[700], keys[1_200]].sort(),
      );
    });

    it("asks nothing for no keys", async () => {
      const findMany = vi.spyOn(prisma.event, "findMany");

      expect(await signatureKeysInUse(prisma, [])).toEqual(new Set());
      expect(findMany).not.toHaveBeenCalled();
    });
  });

  describe("findUnusedSignatures", () => {
    it("lists, per folder, the old images that no row uses, and leaves young ones and those of unknown age out", async () => {
      await createEntry({ userId, childId, signatureKey: events("used") });
      await createEntry({
        userId,
        childId,
        signatureKey: events("withdrawn"),
        deleted: true,
      });
      await createMonthlyReport(userId);
      storageHolds([
        { key: events("used"), lastModified: OLD },
        { key: events("withdrawn"), lastModified: OLD },
        { key: events("unused-b"), lastModified: OLD },
        { key: events("unused-a"), lastModified: OLD },
        { key: events("young"), lastModified: YOUNG },
        { key: events("no-date"), lastModified: null },
        { key: `signatures/monthly/${userId}/2026-11.png`, lastModified: OLD },
        { key: `signatures/monthly/${userId}/2026-10.png`, lastModified: OLD },
        {
          key: `signatures/indirect-requests/${userId}/withdrawn.png`,
          lastModified: OLD,
        },
      ]);

      const reports = await findUnusedSignatures(NOW);

      expect(
        vi.mocked(listObjects).mock.calls.map(([folder]) => folder),
      ).toEqual(SIGNATURE_FOLDERS);
      expect(reports).toEqual([
        {
          folder: "signatures/events/",
          images: 6,
          old: 4,
          unused: [events("unused-a"), events("unused-b")],
        },
        {
          folder: "signatures/monthly/",
          images: 2,
          old: 2,
          unused: [`signatures/monthly/${userId}/2026-10.png`],
        },
        {
          folder: "signatures/vertretung-requests/",
          images: 0,
          old: 0,
          unused: [],
        },
        {
          folder: "signatures/indirect-requests/",
          images: 1,
          old: 1,
          unused: [`signatures/indirect-requests/${userId}/withdrawn.png`],
        },
      ]);
    });

    it("counts an image of exactly seven days as young", async () => {
      storageHolds([
        {
          key: events("seven-days"),
          lastModified: new Date("2026-12-15T12:00:00Z"),
        },
        {
          key: events("a-moment-older"),
          lastModified: new Date("2026-12-15T11:59:59Z"),
        },
      ]);

      const [eventsFolder] = await findUnusedSignatures(NOW);

      expect(eventsFolder.unused).toEqual([events("a-moment-older")]);
    });

    it("deletes nothing and changes no row", async () => {
      await createEntry({ userId, childId, signatureKey: events("used") });
      storageHolds([
        { key: events("used"), lastModified: OLD },
        { key: events("unused"), lastModified: OLD },
      ]);
      const before = await prisma.event.findMany();

      await findUnusedSignatures(NOW);

      expect(await prisma.event.findMany()).toEqual(before);
      expect(deleteObjects).not.toHaveBeenCalled();
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });
  });

  describe("what it prints", () => {
    it("prints counts per folder, then the unused keys, and no more", async () => {
      storageHolds([
        { key: events("unused"), lastModified: OLD },
        { key: `signatures/monthly/${userId}/2026-10.png`, lastModified: OLD },
        { key: events("young"), lastModified: YOUNG },
      ]);
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      await main(NOW);

      expect(log.mock.calls.map(([line]) => line)).toEqual([
        "Signature images older than 7 days that no row uses. Nothing was deleted.",
        "signatures/events/: 2 images, 1 older than 7 days, 1 unused",
        "signatures/monthly/: 1 images, 1 older than 7 days, 1 unused",
        "signatures/vertretung-requests/: 0 images, 0 older than 7 days, 0 unused",
        "signatures/indirect-requests/: 0 images, 0 older than 7 days, 0 unused",
        "Unused in total: 2",
        events("unused"),
        `signatures/monthly/${userId}/2026-10.png`,
      ]);
    });

    it("says so when every old image is used", () => {
      expect(
        reportLines([
          { folder: "signatures/events/", images: 3, old: 2, unused: [] },
        ]),
      ).toEqual([
        "Signature images older than 7 days that no row uses. Nothing was deleted.",
        "signatures/events/: 3 images, 2 older than 7 days, 0 unused",
        "Unused in total: 0",
      ]);
    });
  });
});
