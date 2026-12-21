import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { lockPoolForDeletion } from "@/features/pools/services";
import {
  createEntry,
  createPool,
  createSchoolAssistant,
  describeDb,
  resetDatabase,
} from "./helpers";

// Deleting a pool locks the pool row and its entries first
// (lockPoolForDeletion, SELECT … FOR UPDATE), so no entry of the pool can be
// signed or added while the deletion counts the signed hours it checks the
// typed sentence against (#397). Here a second connection tries to write
// while the lock is held. Without the lock it would go through at once.

/** How long a write may take before it counts as waiting for the lock. */
const WAIT_MS = 1000;

describeDb("pool deletion: the lock", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  /**
   * Holds the deletion lock in one transaction, runs `write` on another
   * connection, and tells whether the write waited for the lock. Releases the
   * lock afterwards and returns the write's result.
   */
  async function writeWhileLocked<T>(poolId: string, write: () => Promise<T>) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const deletion = prisma.$transaction(
      async (tx) => {
        await lockPoolForDeletion(poolId, tx);
        locked();
        await released;
      },
      { timeout: 30_000 },
    );
    await lockTaken;

    const writing = write();
    const outcome = await Promise.race([
      writing.then(() => "done" as const),
      new Promise<"waiting">((resolve) =>
        setTimeout(() => resolve("waiting"), WAIT_MS),
      ),
    ]);
    release();
    await deletion;
    return { outcome, result: await writing };
  }

  it("makes signing one of the pool's entries wait (entry rows)", async () => {
    const pool = await createPool();
    const { user } = await createSchoolAssistant();
    const unsigned = await createEntry({ userId: user.id, poolId: pool.id });
    const signatureKey = `signatures/events/${user.id}/confirm-1.png`;

    const { outcome } = await writeWhileLocked(pool.id, () =>
      prisma.event.update({
        where: { id: unsigned.id },
        data: { signatureKey },
      }),
    );

    expect(outcome).toBe("waiting");
    // Once the lock is released, the entry is signed.
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: unsigned.id } }),
    ).toMatchObject({ signatureKey });
  });

  it("makes a new entry for the pool wait (pool row)", async () => {
    const pool = await createPool();
    const { user } = await createSchoolAssistant();

    const { outcome } = await writeWhileLocked(pool.id, () =>
      prisma.event.create({
        data: {
          userId: user.id,
          poolId: pool.id,
          type: "WORK",
          date: new Date("2026-11-02T00:00:00.000Z"),
          startTime: "08:00",
          endTime: "12:00",
          signatureKey: `signatures/events/${user.id}/1.png`,
        },
      }),
    );

    expect(outcome).toBe("waiting");
    expect(await prisma.event.count({ where: { poolId: pool.id } })).toBe(1);
  });

  it("finds no pool to lock when it does not exist", async () => {
    expect(
      await prisma.$transaction((tx) => lockPoolForDeletion("no-such", tx)),
    ).toBe(false);
  });
});
