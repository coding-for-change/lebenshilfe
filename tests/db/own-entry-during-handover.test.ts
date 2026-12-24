import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects, uploadSignaturePng } from "@/lib/storage";
import { lockChildren } from "@/lib/entry-overlap";
import { lockHandOver } from "@/lib/month-handover";
import { EventType, type Prisma } from "@/generated/prisma";
import {
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
  deleteEventAction,
} from "@/features/timesheet/actions";
import {
  createVertretungRequestAction,
  deleteOwnVertretungAction,
} from "@/features/vertretung-requests/actions";
import {
  deletePoolById,
  listPoolMembers,
  lockPoolForDeletion,
} from "@/features/pools/services";
import {
  deleteProfileById,
  lockProfileForDeletion,
} from "@/features/school-assistants/services";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  createChild,
  createPool,
  createSchoolAssistant,
  createVertretung,
  databaseSnapshot,
  dateOnly,
  describeDb,
  holdLocks,
  ok,
  resetDatabase,
  signedEntry,
  whileHeld,
  yesFor,
} from "./helpers";

// Once a month is handed over to the teacher, the Schulbegleiter can't add or
// withdraw an own entry in it (the month lock). Every own write checks that
// under the hand-over's lock, the Schulbegleiter's user row (#526,
// src/lib/month-handover.ts): an entry saved on another device at the moment
// of the hand-over is either in the month the teacher signs, or refused. It
// never lands in the month after the teacher signed it.
//
// Here a second connection plays the hand-over: it takes that lock and writes
// the monthly report, and keeps its transaction open while the own write
// runs. Without the lock, the write checks the month before the report is
// committed and goes through.
//
// Generated test data only: every name is made up.

const MONDAY = "2026-11-02";
const LOCKED = {
  ok: false,
  error: "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.",
};

describeDb("an own entry saved while its month is being handed over", () => {
  let sb: TestUser;
  let profileId: string;
  let child: Awaited<ReturnType<typeof createChild>>;
  let poolId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    profileId = assistant.profile.id;
    child = await createChild({ firstName: "Lina", lastName: "Beispielkind" });
    // Monday is weekday 0: the Schulbegleiter may record work for Lina then.
    await assign(child.id, profileId);
    poolId = (await createPool({ profileIds: [profileId] })).id;
  });

  /** The hand-over of November, in the held transaction: lock, then report. */
  async function handOverNovember(tx: Prisma.TransactionClient) {
    await lockHandOver(tx, sb.id);
    await tx.monthlyReport.create({
      data: {
        userId: sb.id,
        year: 2026,
        month: 11,
        supervisorName: "Lehrkraft",
        supervisorSignatureKey: `signatures/monthly/${sb.id}/2026-11-${randomUUID()}.png`,
      },
    });
  }

  /** Every table but the monthly reports, which the hand-over writes. */
  async function allButReports() {
    const snapshot = await databaseSnapshot();
    delete snapshot.monthly_report;
    return snapshot;
  }

  const uploadedKeys = () =>
    vi.mocked(uploadSignaturePng).mock.calls.map(([key]) => key);
  const deletedKeys = () =>
    vi.mocked(deleteObjects).mock.calls.flatMap(([keys]) => keys);

  describe.each<{
    what: string;
    setUp?: () => Promise<unknown>;
    save: () => Promise<unknown>;
  }>([
    {
      what: "a work entry",
      save: () =>
        createEventAction({
          type: EventType.WORK,
          date: MONDAY,
          childIds: [child.id],
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "an indirect entry",
      save: () =>
        createEventAction({
          type: EventType.INDIRECT,
          date: MONDAY,
          childIds: [child.id],
          startTime: "13:00",
          endTime: "14:00",
          note: "Elterngespräch vorbereitet",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "an indirect entry by the child's name",
      save: () =>
        createIndirectEventByNameAction({
          childNameText: "Lina Beispielkind",
          ...yesFor(child.id),
          date: MONDAY,
          startTime: "13:00",
          endTime: "14:00",
          note: "Elterngespräch vorbereitet",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "an own sick day",
      save: () =>
        createEventAction({
          type: EventType.SICK,
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "pool work",
      save: () =>
        createPoolWorkEventAction({
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "a Vertretung by the child's name",
      save: () =>
        createVertretungRequestAction({
          childNameText: "Lina Beispielkind",
          ...yesFor(child.id),
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      // Only the work entry is written then, next to the admin's blocks.
      what: "a Vertretung by the child's name whose blocks an admin already set up",
      setUp: () => createVertretung(child.id, profileId, { date: MONDAY }),
      save: () =>
        createVertretungRequestAction({
          childNameText: "Lina Beispielkind",
          ...yesFor(child.id),
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
    },
  ])("$what", ({ setUp, save }) => {
    it("waits for the hand-over, then is refused, writes nothing and keeps no image", async () => {
      await setUp?.();
      actAs(sb);
      const before = await allButReports();

      const { outcome, result } = await whileHeld(handOverNovember, save);

      expect(outcome).toBe("waiting");
      expect(result).toEqual(LOCKED);
      expect(await allButReports()).toEqual(before);
      // The check before the upload couldn't see the uncommitted report; the
      // refused entry's image is deleted again.
      expect(uploadedKeys()).toHaveLength(1);
      expect(deletedKeys()).toEqual(uploadedKeys());
    });
  });

  it("withdrawing an own entry waits for the hand-over, then is refused, and the entry stays", async () => {
    const entry = await signedEntry({
      userId: sb.id,
      childId: child.id,
      date: MONDAY,
    });
    actAs(sb);
    const before = await allButReports();

    const { outcome, result } = await whileHeld(handOverNovember, () =>
      deleteEventAction(entry.id),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual(LOCKED);
    expect(await allButReports()).toEqual(before);
  });

  it("withdrawing own pool work waits for the hand-over, then is refused, and the entry stays", async () => {
    const entry = await signedEntry({ userId: sb.id, poolId, date: MONDAY });
    actAs(sb);
    const before = await allButReports();

    const { outcome, result } = await whileHeld(handOverNovember, () =>
      deleteEventAction(entry.id),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual(LOCKED);
    expect(await allButReports()).toEqual(before);
  });

  it("withdrawing an own sick day waits for the hand-over, then is refused, and the sick day stays", async () => {
    const sickDay = await signedEntry({
      userId: sb.id,
      type: EventType.SICK,
      startTime: null,
      endTime: null,
      date: MONDAY,
    });
    actAs(sb);
    const before = await allButReports();

    const { outcome, result } = await whileHeld(handOverNovember, () =>
      deleteEventAction(sickDay.id),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual(LOCKED);
    expect(await allButReports()).toEqual(before);
  });

  it("undoing an own Vertretung waits for the hand-over, then is refused, and the Vertretung stays", async () => {
    actAs(sb);
    ok(
      await createVertretungRequestAction({
        childNameText: "Lina Beispielkind",
        ...yesFor(child.id),
        date: MONDAY,
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      }),
    );
    const request = await prisma.pendingVertretungRequest.findFirstOrThrow({
      where: { substituteUserId: sb.id },
    });
    const before = await allButReports();

    const { outcome, result } = await whileHeld(handOverNovember, () =>
      deleteOwnVertretungAction(request.id),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({
      ok: false,
      error:
        "Die Vertretung kann nicht mehr gelöscht werden: Der November 2026 wurde bereits an die Lehrkraft übergeben und ist gesperrt. Bitte wenden Sie sich an die Verwaltung.",
    });
    expect(await allButReports()).toEqual(before);
  });

  it("goes through when the hand-over is of another month", async () => {
    actAs(sb);

    const { result } = await whileHeld(
      async (tx: Prisma.TransactionClient) => {
        await lockHandOver(tx, sb.id);
        await tx.monthlyReport.create({
          data: {
            userId: sb.id,
            year: 2026,
            month: 10,
            supervisorName: "Lehrkraft",
            supervisorSignatureKey: `signatures/monthly/${sb.id}/2026-10-${randomUUID()}.png`,
          },
        });
      },
      () =>
        createEventAction({
          type: EventType.WORK,
          date: MONDAY,
          childIds: [child.id],
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
    );

    ok(result);
    expect(
      await prisma.event.findMany({
        select: { date: true, userId: true, deleted: true },
      }),
    ).toEqual([{ date: dateOnly(MONDAY), userId: sb.id, deleted: false }]);
  });

  // The order of the locks: the child's first, then the Schulbegleiter's user
  // row. An admin's new entry for the child takes the child's lock and then,
  // through the foreign-key check of its insert, reads the person's row
  // (ChildrenFacade: runInChildTransaction, then the insert). With the
  // person's row first, the own entry would hold that row and wait for the
  // child, while the admin's entry holds the child and waits for the row: a
  // deadlock, and one of the two saves would fail.
  it("and an admin's new entry for the same child at the same moment both go through, without a deadlock", async () => {
    actAs(sb);
    // The admin's write has taken the child's lock.
    const admin = await holdLocks((tx) => lockChildren(tx, [child.id]));
    let finished = false;
    const saving = createEventAction({
      type: EventType.WORK,
      date: MONDAY,
      childIds: [child.id],
      startTime: "08:00",
      endTime: "10:00",
      signaturePngBase64: SIGNATURE,
    });
    const settled = saving.then(
      () => (finished = true),
      () => (finished = true),
    );

    try {
      // The own entry waits for the child.
      expect(
        await admin.waitedForBy(1, { done: () => finished, settled }),
      ).toBe(true);
      // The admin's insert: its foreign-key check reads the person's row.
      await admin.run((tx) =>
        tx.event.create({
          data: {
            userId: sb.id,
            childId: child.id,
            type: EventType.WORK,
            date: dateOnly(MONDAY),
            startTime: "10:00",
            endTime: "12:00",
          },
        }),
      );
    } finally {
      await admin.release();
    }

    ok(await saving);
    expect(
      await prisma.event.findMany({
        select: { startTime: true, signatureKey: true },
        orderBy: { startTime: "asc" },
      }),
    ).toEqual([
      { startTime: "08:00", signatureKey: expect.any(String) },
      { startTime: "10:00", signatureKey: null },
    ]);
  });

  // A withdrawal locks the entry's child before the person's row too. The
  // writer played here locks the child, claims the entry (its row), then
  // inserts the correction, whose foreign-key check reads the person's row:
  // an admin's edit of the same signed entry before #587 (since then the
  // edit locks the person's profile and row before the entry, like the
  // withdrawal). A withdrawal that took the person's row first would wait
  // for the entry's row while holding it: a deadlock. With the child first,
  // it waits for the edit, then finds the entry withdrawn by the correction.
  it("withdrawing an own entry while an admin edits it waits for the edit, without a deadlock", async () => {
    const entry = await signedEntry({
      userId: sb.id,
      childId: child.id,
      date: MONDAY,
    });
    actAs(sb);
    // The admin's edit has locked the child and claimed the entry.
    const admin = await holdLocks(async (tx) => {
      await lockChildren(tx, [child.id]);
      await tx.event.updateMany({
        where: { id: entry.id, deleted: false },
        data: { deleted: true },
      });
    });
    let finished = false;
    const withdrawing = deleteEventAction(entry.id);
    const settled = withdrawing.then(
      () => (finished = true),
      () => (finished = true),
    );

    try {
      expect(
        await admin.waitedForBy(1, { done: () => finished, settled }),
      ).toBe(true);
      // The correction: its foreign-key check reads the person's row.
      await admin.run((tx) =>
        tx.event.create({
          data: {
            userId: sb.id,
            childId: child.id,
            type: EventType.WORK,
            date: dateOnly(MONDAY),
            startTime: "08:00",
            endTime: "11:00",
            replacesEventId: entry.id,
          },
        }),
      );
    } finally {
      await admin.release();
    }

    expect(await withdrawing).toEqual({
      ok: false,
      error: "Eintrag nicht gefunden.",
    });
    expect(
      await prisma.event.findMany({
        where: { deleted: false },
        select: { endTime: true, replacesEventId: true },
      }),
    ).toEqual([{ endTime: "11:00", replacesEventId: entry.id }]);
  });

  // An own Vertretung by the child's name writes a request and an entry for
  // the Schulbegleiter, under their profile's and their row's lock. Deleting the
  // Schulbegleiter, and an admin saving their profile with a name, lock the
  // profile, then the person's row (lockProfileForDeletion,
  // updateProfilePartial). So the own write takes the profile before the
  // person's row as well; with the profile after it, the two would wait for
  // each other in a circle, and one of them would fail.
  describe.each<{
    what: string;
    lockProfile: (tx: Prisma.TransactionClient) => Promise<unknown>;
    lockUser: (tx: Prisma.TransactionClient) => Promise<unknown>;
  }>([
    {
      what: "deleting that Schulbegleiter",
      lockProfile: (tx) =>
        tx.$queryRaw`SELECT userId FROM school_assistant_profile WHERE id = ${profileId} FOR UPDATE`,
      lockUser: (tx) =>
        tx.$queryRaw`SELECT id FROM \`user\` WHERE id = ${sb.id} FOR UPDATE`,
    },
    {
      what: "an admin saving their name",
      lockProfile: (tx) =>
        tx.schoolAssistantProfile.update({
          where: { id: profileId },
          data: { name: "Testperson Neu" },
        }),
      lockUser: (tx) =>
        tx.user.update({
          where: { id: sb.id },
          data: { name: "Testperson Neu" },
        }),
    },
  ])(
    "an own Vertretung by the child's name, and $what at the same moment",
    ({ lockProfile, lockUser }) => {
      it("both go through, without a deadlock", async () => {
        actAs(sb);
        const admin = await holdLocks(lockProfile);
        let finished = false;
        const saving = createVertretungRequestAction({
          childNameText: "Lina Beispielkind",
          ...yesFor(child.id),
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        });
        const settled = saving.then(
          () => (finished = true),
          () => (finished = true),
        );

        try {
          // The Vertretung waits for the profile.
          expect(
            await admin.waitedForBy(1, { done: () => finished, settled }),
          ).toBe(true);
          // The admin's side goes on to the person's row.
          await admin.run(lockUser);
        } finally {
          await admin.release();
        }

        ok(await saving);
        expect(
          await prisma.pendingVertretungRequest.findMany({
            select: { matchedChildId: true, date: true },
          }),
        ).toEqual([{ matchedChildId: child.id, date: dateOnly(MONDAY) }]);
        expect(
          await prisma.event.findMany({
            select: { userId: true, signatureKey: true },
          }),
        ).toEqual([{ userId: sb.id, signatureKey: expect.any(String) }]);
      });
    },
  );

  it("an own Vertretung by the child's name while that Schulbegleiter is deleted: the deletion goes through, and the Vertretung fails without a deadlock", async () => {
    actAs(sb);
    // The deletion holds its first locks, profile and person's row
    // (SchoolAssistantsFacade.delete).
    const deletion = await holdLocks((tx) =>
      lockProfileForDeletion(profileId, tx),
    );
    let finished = false;
    const saving = createVertretungRequestAction({
      childNameText: "Lina Beispielkind",
      ...yesFor(child.id),
      date: MONDAY,
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
    });
    const failure = saving.then(
      () => null,
      (error: unknown) => error,
    );
    const settled = failure.then(() => (finished = true));

    try {
      // The Vertretung waits for the profile.
      expect(
        await deletion.waitedForBy(1, { done: () => finished, settled }),
      ).toBe(true);
      // The deletion goes on and deletes the profile and the account, whose
      // index entries the waiting Vertretung must not hold.
      await deletion.run((tx) =>
        deleteProfileById(
          profileId,
          {
            allowAccountDeletion: true,
            audit: { actor: { userId: sb.id, role: null }, details: {} },
          },
          tx,
        ),
      );
    } finally {
      await deletion.release();
    }

    // The Schulbegleiter is gone, so their Vertretung can't be saved: it
    // fails because their account is missing, not in a deadlock.
    const message = String(await failure);
    expect(message).toMatch(/foreign key constraint/i);
    expect(message).not.toMatch(/deadlock/i);
    expect(await prisma.schoolAssistantProfile.count()).toBe(0);
    expect(await prisma.pendingVertretungRequest.count()).toBe(0);
    expect(await prisma.event.count()).toBe(0);
  });

  // Deleting the Schulbegleiter's pool takes the pool off their profile
  // (lockPoolForDeletion). It locks the pool, its children and profiles, and
  // only then its entries, in the app's order: holding the entries, it would
  // wait for the profile an own entry holds, while the own entry, whose new
  // row lands next to the pool's in the entries' index, waits for it (#527).
  it("an own entry for a child while the Schulbegleiter's pool is deleted: both go through, without a deadlock", async () => {
    actAs(sb);
    const deletion = await holdLocks(async (tx) =>
      lockPoolForDeletion(poolId, await listPoolMembers(poolId), tx),
    );
    let finished = false;
    const saving = createEventAction({
      type: EventType.WORK,
      date: MONDAY,
      childIds: [child.id],
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
    });
    const settled = saving.then(
      () => (finished = true),
      () => (finished = true),
    );

    try {
      // The own entry waits for the profile.
      expect(
        await deletion.waitedForBy(1, { done: () => finished, settled }),
      ).toBe(true);
      // The deletion goes on and deletes the pool.
      await deletion.run((tx) => deletePoolById(poolId, tx));
    } finally {
      await deletion.release();
    }

    ok(await saving);
    expect(await prisma.pool.count()).toBe(0);
    expect(
      await prisma.event.findMany({ select: { childId: true, poolId: true } }),
    ).toEqual([{ childId: child.id, poolId: null }]);
  });
});
