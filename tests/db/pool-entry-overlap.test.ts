import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects, uploadSignaturePng } from "@/lib/storage";
import { Role, type Prisma } from "@/generated/prisma/client";
import {
  createEventAction,
  createPoolWorkEventAction,
  deleteEventAction,
} from "@/features/timesheet/actions";
import type { CreatePoolWorkEventInput } from "@/features/timesheet/schemas";
import {
  restoreWorkEventAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  createChild,
  createEntry,
  createPool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  shownVersion,
  signedEntry,
  whileHeld,
} from "./helpers";

// One Schulbegleiter, one pool, one time (decided 2026-12-21): a second pool
// entry of the same Schulbegleiter in the same pool at an overlapping time is
// refused, like a second entry for the same child (#412, entry-overlap.test.ts),
// with the existing entry's time in the message. That holds for every way
// pool work is made or brought back: the Schulbegleiter's pool entry, and an
// admin's correction and restore. Entries that only touch stay allowed, and
// so do another Schulbegleiter's entries, withdrawn entries and entries in
// another pool. A pool entry and work for a child at the same time are not
// checked against each other (not part of the decision). The check runs
// under the pool's lock.
// Generated test data only: every name is made up.

const MONDAY = "2026-11-02";
const MONDAY_DATE = new Date(`${MONDAY}T00:00:00.000Z`);
/** The decided message, to the Schulbegleiter. */
const TAKEN =
  "Für diese Zeit haben Sie in diesem Pool bereits einen Eintrag (08:00–12:00).";
/** The same, to an admin, who is not the Schulbegleiter. */
const takenForAdmin = (span: string) =>
  `Für diese Zeit hat die Schulbegleitung in diesem Pool bereits einen Eintrag (${span}).`;

describeDb(
  "one Schulbegleiter, one pool, one time (decided 2026-12-21)",
  () => {
    let admin: TestUser;
    let sb: TestUser;
    let other: TestUser;
    let pool: string;
    let formerPool: string;
    let mia: string;

    beforeEach(async () => {
      await resetDatabase();
      vi.clearAllMocks();
      admin = await createUser(Role.ADMIN);
      const assistant = await createSchoolAssistant();
      sb = assistant.user;
      const second = await createSchoolAssistant();
      other = second.user;
      pool = (
        await createPool({
          name: "Pool Nord",
          profileIds: [assistant.profile.id, second.profile.id],
        })
      ).id;
      formerPool = (await createPool({ name: "Pool Süd" })).id;
      mia = (await createChild({ firstName: "Mia", lastName: "Beispielkind" }))
        .id;
      await assign(mia, assistant.profile.id, 0);
    });

    function poolWork(
      overrides: Partial<CreatePoolWorkEventInput> = {},
    ): CreatePoolWorkEventInput {
      return {
        date: MONDAY,
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
        ...overrides,
      };
    }

    /** The live entries, as whose, where (pool or child), when. */
    async function liveEntries() {
      const rows = await prisma.event.findMany({
        where: { deleted: false },
        orderBy: [{ startTime: "asc" }, { createdAt: "asc" }],
      });
      return rows.map((e) => [
        e.userId === sb.id ? "sb" : e.userId === other.id ? "other" : e.userId,
        e.poolId === pool
          ? "pool"
          : e.poolId === formerPool
            ? "former pool"
            : e.childId === mia
              ? "mia"
              : null,
        `${e.startTime}–${e.endTime}`,
      ]);
    }

    describe("the Schulbegleiter's pool entry", () => {
      it.each([
        { what: "the same time again", overrides: {} },
        {
          what: "a time inside it",
          overrides: { startTime: "09:00", endTime: "10:00" },
        },
        {
          what: "a time reaching into it",
          overrides: { startTime: "11:30", endTime: "13:00" },
        },
        {
          what: "a time around it",
          overrides: { startTime: "07:00", endTime: "13:00" },
        },
      ])(
        "refuses $what, names the entry that has the time, and stores nothing",
        async ({ overrides }) => {
          actAs(sb);
          ok(await createPoolWorkEventAction(poolWork()));
          vi.mocked(uploadSignaturePng).mockClear();
          const before = await databaseSnapshot();

          expect(await createPoolWorkEventAction(poolWork(overrides))).toEqual({
            ok: false,
            error: TAKEN,
          });

          expect(await databaseSnapshot()).toEqual(before);
          // Refused before the signature is stored.
          expect(uploadSignaturePng).not.toHaveBeenCalled();
        },
      );

      it("saves times that only touch it, another Schulbegleiter at the same time, and the same time in another pool or for a child", async () => {
        // An entry from a pool the Schulbegleiter has left since.
        await signedEntry({ userId: sb.id, poolId: formerPool });
        actAs(sb);
        ok(await createPoolWorkEventAction(poolWork()));
        ok(
          await createPoolWorkEventAction(
            poolWork({ startTime: "12:00", endTime: "13:00" }),
          ),
        );
        ok(
          await createPoolWorkEventAction(
            poolWork({ startTime: "07:00", endTime: "08:00" }),
          ),
        );
        // Not checked against pool work (not part of the decision).
        ok(
          await createEventAction({
            type: "WORK",
            date: MONDAY,
            childIds: [mia],
            startTime: "08:00",
            endTime: "12:00",
            signaturePngBase64: SIGNATURE,
          }),
        );
        actAs(other);
        ok(await createPoolWorkEventAction(poolWork()));

        expect(await liveEntries()).toEqual([
          ["sb", "pool", "07:00–08:00"],
          ["sb", "former pool", "08:00–12:00"],
          ["sb", "pool", "08:00–12:00"],
          ["sb", "mia", "08:00–12:00"],
          ["other", "pool", "08:00–12:00"],
          ["sb", "pool", "12:00–13:00"],
        ]);
      });

      it("saves the time again once the entry is withdrawn or deleted", async () => {
        // Deleted by an admin.
        await signedEntry({
          userId: sb.id,
          poolId: pool,
          startTime: "09:00",
          endTime: "10:00",
          deleted: true,
        });
        actAs(sb);
        ok(await createPoolWorkEventAction(poolWork()));
        const first = await prisma.event.findFirstOrThrow({
          where: { userId: sb.id, deleted: false },
        });
        ok(await deleteEventAction(first.id));

        ok(await createPoolWorkEventAction(poolWork()));

        expect(await liveEntries()).toEqual([["sb", "pool", "08:00–12:00"]]);
      });
    });

    describe("an admin", () => {
      it("refuses a correction or a restore of pool work over the Schulbegleiter's pool entry, and changes nothing", async () => {
        await signedEntry({ userId: sb.id, poolId: pool });
        const afternoon = await signedEntry({
          userId: sb.id,
          poolId: pool,
          startTime: "13:00",
          endTime: "15:00",
        });
        const tuesday = await signedEntry({
          userId: sb.id,
          poolId: pool,
          date: "2026-11-03",
        });
        const withdrawn = await signedEntry({
          userId: sb.id,
          poolId: pool,
          startTime: "09:00",
          endTime: "10:00",
          deleted: true,
        });
        actAs(admin);
        const before = await databaseSnapshot();

        // A new time over the morning.
        expect(
          await updateWorkEventAsAdminAction(afternoon.id, {
            version: await shownVersion(afternoon.id),
            startTime: "11:00",
          }),
        ).toEqual({ ok: false, error: takenForAdmin("08:00–12:00") });
        // Another day's entry moved onto the morning.
        expect(
          await updateWorkEventAsAdminAction(tuesday.id, {
            version: await shownVersion(tuesday.id),
            date: MONDAY,
          }),
        ).toEqual({ ok: false, error: takenForAdmin("08:00–12:00") });
        expect(await restoreWorkEventAsAdminAction(withdrawn.id)).toEqual({
          ok: false,
          error: takenForAdmin("08:00–12:00"),
        });

        expect(await databaseSnapshot()).toEqual(before);
      });

      it("checks a correction of corrected pool work in the pool too", async () => {
        const original = await signedEntry({ userId: sb.id, poolId: pool });
        await signedEntry({
          userId: sb.id,
          poolId: pool,
          startTime: "13:00",
          endTime: "15:00",
        });
        actAs(admin);
        ok(
          await updateWorkEventAsAdminAction(original.id, {
            version: await shownVersion(original.id),
            endTime: "12:30",
          }),
        );
        const correction = await prisma.event.findFirstOrThrow({
          where: { replacesEventId: original.id },
        });

        expect(
          await updateWorkEventAsAdminAction(correction.id, {
            version: await shownVersion(correction.id),
            endTime: "14:00",
          }),
        ).toEqual({ ok: false, error: takenForAdmin("13:00–15:00") });

        expect(await liveEntries()).toEqual([
          ["sb", "pool", "08:00–12:30"],
          ["sb", "pool", "13:00–15:00"],
        ]);
      });

      it("corrects pool work over its own time, and restores it when nothing else has the time", async () => {
        // Unsigned (an admin's entry): the correction changes it in place.
        const entry = await createEntry({ userId: sb.id, poolId: pool });
        const withdrawn = await signedEntry({
          userId: sb.id,
          poolId: pool,
          startTime: "13:00",
          endTime: "15:00",
          deleted: true,
        });
        // Another Schulbegleiter's entry at the restored time.
        await signedEntry({
          userId: other.id,
          poolId: pool,
          startTime: "13:00",
          endTime: "15:00",
        });
        actAs(admin);

        // The correction replaces the entry, so it doesn't collide with it.
        ok(
          await updateWorkEventAsAdminAction(entry.id, {
            version: await shownVersion(entry.id),
            endTime: "12:30",
          }),
        );
        ok(await restoreWorkEventAsAdminAction(withdrawn.id));

        expect(await liveEntries()).toEqual([
          ["sb", "pool", "08:00–12:30"],
          ["sb", "pool", "13:00–15:00"],
          ["other", "pool", "13:00–15:00"],
        ]);
      });
    });

    // Every way in checks again after it has locked the pool, in the
    // transaction that writes. A test per way: while another write holds the
    // pool's lock and saves the time, the save waits, then sees that entry and
    // is refused. Without the lock it would check before that entry is
    // committed; without the second check it would save over it.
    describe("under the pool's lock", () => {
      /** Holds the pool's lock and saves Sam's 08:00–12:00 in it. */
      async function lockPoolAndSaveTheMorning(tx: Prisma.TransactionClient) {
        await tx.$queryRaw`SELECT id FROM pool WHERE id = ${pool} FOR UPDATE`;
        await tx.event.create({
          data: {
            userId: sb.id,
            poolId: pool,
            type: "WORK",
            date: MONDAY_DATE,
            startTime: "08:00",
            endTime: "12:00",
            signatureKey: `signatures/events/${sb.id}/held.png`,
          },
        });
      }

      /**
       * Every signature image that was uploaded either signs a stored row, or
       * was deleted again: none is kept that signs nothing (#472's rule).
       */
      async function expectNoUnusedSignatureImage() {
        const uploaded = vi
          .mocked(uploadSignaturePng)
          .mock.calls.map(([key]) => key);
        const deleted = vi
          .mocked(deleteObjects)
          .mock.calls.flatMap(([keys]) => keys);
        const events = await prisma.event.findMany({
          select: { signatureKey: true },
        });
        const signing = new Set(events.map((row) => row.signatureKey));
        for (const key of uploaded) {
          expect(signing.has(key) !== deleted.includes(key)).toBe(true);
        }
      }

      it.each<{
        way: string;
        as: () => TestUser;
        before?: () => Promise<string>;
        act: (id: string) => Promise<unknown>;
        error: string;
      }>([
        {
          way: "the Schulbegleiter's pool entry",
          as: () => sb,
          act: () =>
            createPoolWorkEventAction(
              poolWork({ startTime: "09:00", endTime: "10:00" }),
            ),
          error: TAKEN,
        },
        {
          way: "the admin's correction",
          as: () => admin,
          before: async () =>
            (
              await signedEntry({
                userId: sb.id,
                poolId: pool,
                startTime: "13:00",
                endTime: "15:00",
              })
            ).id,
          act: async (id) =>
            updateWorkEventAsAdminAction(id, {
              version: await shownVersion(id),
              startTime: "11:00",
            }),
          error: takenForAdmin("08:00–12:00"),
        },
        {
          way: "the admin's restore",
          as: () => admin,
          before: async () =>
            (
              await signedEntry({
                userId: sb.id,
                poolId: pool,
                startTime: "09:00",
                endTime: "10:00",
                deleted: true,
              })
            ).id,
          act: (id) => restoreWorkEventAsAdminAction(id),
          error: takenForAdmin("08:00–12:00"),
        },
      ])(
        "$way waits for the lock, then sees the entry saved meanwhile and is refused",
        async ({ as, before, act, error }) => {
          const id = (await before?.()) ?? "";
          const stored = await prisma.event.findMany({
            orderBy: { id: "asc" },
          });
          actAs(as());

          const { outcome, result } = await whileHeld(
            lockPoolAndSaveTheMorning,
            () => act(id),
          );

          expect(outcome).toBe("waiting");
          expect(result).toEqual({ ok: false, error });
          // Only the held entry is new; the others are as they were.
          const held = await prisma.event.findFirstOrThrow({
            where: { signatureKey: `signatures/events/${sb.id}/held.png` },
          });
          expect(
            await prisma.event.findMany({
              where: { id: { not: held.id } },
              orderBy: { id: "asc" },
            }),
          ).toEqual(stored);
          // The refused save had uploaded its signature (the check before the
          // upload couldn't see the uncommitted entry); it is deleted again.
          await expectNoUnusedSignatureImage();
        },
      );

      it("saves only one of two identical pool entries sent at the same moment, and keeps no image of the other", async () => {
        actAs(sb);

        const answers = await Promise.all([
          createPoolWorkEventAction(poolWork()),
          createPoolWorkEventAction(poolWork()),
        ]);

        expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
        expect(answers.filter((answer) => !answer.ok)).toEqual([
          { ok: false, error: TAKEN },
        ]);
        expect(await liveEntries()).toEqual([["sb", "pool", "08:00–12:00"]]);
        await expectNoUnusedSignatureImage();
      });
    });
  },
);
