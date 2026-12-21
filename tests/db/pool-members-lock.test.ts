import { beforeEach, expect, it } from "vitest";
import { prisma, type Db } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  setPoolAssistantsAction,
  setPoolChildrenAction,
} from "@/features/pools/actions";
import { actAs } from "../session";
import {
  createChild,
  createPool,
  createSchoolAssistant,
  createUser,
  describeDb,
  resetDatabase,
} from "./helpers";

// Setting a pool's children or Schulbegleiter checks that every id is a
// member and moves them in one transaction that locks the listed members
// first (#425). Here another connection deletes a listed member and commits
// only once the save waits for that member's row. A check outside the lock
// would still have seen the member, and the save would then have left them
// out without a word.

/**
 * How long the save may take to start waiting for the member's row. Below
 * Vitest's 5 s test timeout, so a run that never waits still releases the
 * held row (in `finally`) before the test is given up.
 */
const WAIT_MS = 4_000;

/**
 * Resolves once a transaction waits for a row lock, fails after WAIT_MS.
 * InnoDB refreshes INNODB_TRX only when it was last read more than 0.1 s ago,
 * so a faster poll would keep reading the same stale rows.
 */
async function untilATransactionWaitsForALock() {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: bigint }[]>`
      SELECT COUNT(*) AS waiting FROM information_schema.INNODB_TRX
      WHERE trx_state = 'LOCK WAIT'`;
    if (waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`No transaction waited for a lock within ${WAIT_MS} ms.`);
}

describeDb("pool members: the lock", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it.each([
    {
      member: "a child",
      create: async () => (await createChild()).id,
      remove: (tx: Db, id: string) => tx.child.delete({ where: { id } }),
      save: (poolId: string, id: string) =>
        setPoolChildrenAction({ poolId, childIds: [id] }),
      error:
        "Ein ausgewähltes Kind wurde nicht gefunden. Bitte die Ansicht neu laden.",
    },
    {
      member: "a Schulbegleiter",
      create: async () => (await createSchoolAssistant()).profile.id,
      remove: (tx: Db, id: string) =>
        tx.schoolAssistantProfile.delete({ where: { id } }),
      save: (poolId: string, id: string) =>
        setPoolAssistantsAction({ poolId, profileIds: [id] }),
      error:
        "Ein ausgewählter Schulbegleiter wurde nicht gefunden. Bitte die Ansicht neu laden.",
    },
  ])(
    "refuses $member deleted while the save waits for it",
    async ({ create, remove, save, error }) => {
      const pool = await createPool();
      const id = await create();
      actAs(await createUser(Role.ADMIN));

      // Another admin's deletion holds the member's row until `commit()`,
      // which `finally` always calls.
      let commit!: () => void;
      const committed = new Promise<void>((resolve) => (commit = resolve));
      let held!: () => void;
      const rowHeld = new Promise<void>((resolve) => (held = resolve));
      const deletion = prisma.$transaction(
        async (tx) => {
          await remove(tx, id);
          held();
          await committed;
        },
        { timeout: WAIT_MS + 1_000 },
      );
      let saving: ReturnType<typeof save> | undefined;
      try {
        // A failed deletion ends the wait too, instead of hanging.
        await Promise.race([rowHeld, deletion]);
        saving = save(pool.id, id);
        await untilATransactionWaitsForALock();
      } finally {
        commit();
        await deletion;
      }

      expect(await saving).toEqual({ ok: false, error });
    },
  );
});
