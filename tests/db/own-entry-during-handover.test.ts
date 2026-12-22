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
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  createChild,
  createPool,
  createSchoolAssistant,
  databaseSnapshot,
  dateOnly,
  describeDb,
  holdLocks,
  ok,
  resetDatabase,
  signedEntry,
  whileHeld,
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

  describe.each<{ what: string; save: () => Promise<unknown> }>([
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
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
    },
  ])("$what", ({ save }) => {
    it("waits for the hand-over, then is refused, writes nothing and keeps no image", async () => {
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
});
