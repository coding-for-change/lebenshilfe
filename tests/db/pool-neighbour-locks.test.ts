import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role, type Prisma } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  setPoolAssistantsAction,
  setPoolChildrenAction,
} from "@/features/pools/actions";
import { lockChildren } from "@/lib/entry-overlap";
import {
  deletePoolById,
  listPoolMembers,
  lockPool,
  lockPoolForDeletion,
  lockProfilesAndListUnknown,
} from "@/features/pools/services";
import {
  deleteChildById,
  lockChildForDeletion,
} from "@/features/children/services";
import {
  deleteProfileById,
  lockProfileForDeletion,
} from "@/features/school-assistants/services";
import { actAs } from "../session";
import {
  createPool,
  createUser,
  describeDb,
  holdLocks,
  ok,
  resetDatabase,
} from "./helpers";

// Changing a pool's children or Schulbegleiter, and deleting the pool next to
// it in the `poolId` index, or that next pool's first member, at the same
// moment. A change that took the leaving members off with one range update on
// the `poolId` index (`WHERE poolId = ? AND id NOT IN (…)`) locked one entry
// past the range: the next pool's first member, its index entry and then its
// row. A deletion holds that row first and needs the index entry later, so
// the two waited for each other in a circle, and MySQL cancelled one of them.
// The change now takes the leaving members off one by one, by primary key.
//
// "pool-a" and "pool-b" are next to each other in the index, and so are their
// members. 400 other children and Schulbegleiter, in no pool, make MySQL use
// the `poolId` index, as it does with real data; with a handful of rows it
// reads the whole table instead.
//
// Generated test data only: every name is made up.

const OTHERS = 400;

/** Children or Schulbegleiter, in the two pools and around them. */
type Rows = {
  table: "child" | "school_assistant_profile";
  /** Creates the rows in no pool: `ids` and OTHERS more. */
  create: (ids: string[]) => Promise<unknown>;
  /** Puts the rows in the pool. */
  join: (poolId: string, ids: string[]) => Promise<unknown>;
  /** The member change of a pool, as an admin sends it. */
  setMembers: (poolId: string, ids: string[]) => Promise<ActionResult<unknown>>;
  /** The pool a row is in now. */
  poolOf: (id: string) => Promise<string | null>;
};

const children: Rows = {
  table: "child",
  create: (ids) =>
    prisma.child.createMany({
      data: [
        ...ids.map((id) => ({ id, firstName: "Mia", lastName: id })),
        ...Array.from({ length: OTHERS }, (_, n) => ({
          firstName: "Ben",
          lastName: `Beispiel ${n}`,
        })),
      ],
    }),
  join: (poolId, ids) =>
    prisma.child.updateMany({ where: { id: { in: ids } }, data: { poolId } }),
  setMembers: (poolId, childIds) => setPoolChildrenAction({ poolId, childIds }),
  poolOf: async (id) =>
    (await prisma.child.findUniqueOrThrow({ where: { id } })).poolId,
};

const assistants: Rows = {
  table: "school_assistant_profile",
  create: (ids) =>
    prisma.schoolAssistantProfile.createMany({
      data: [
        ...ids.map((id) => ({
          id,
          name: `Testperson ${id}`,
          email: `${id}@example.test`,
        })),
        ...Array.from({ length: OTHERS }, (_, n) => ({
          name: `Testperson ${n}`,
          email: `testperson-${n}@example.test`,
        })),
      ],
    }),
  join: (poolId, ids) =>
    prisma.schoolAssistantProfile.updateMany({
      where: { id: { in: ids } },
      data: { poolId },
    }),
  setMembers: (poolId, profileIds) =>
    setPoolAssistantsAction({ poolId, profileIds }),
  poolOf: async (id) =>
    (await prisma.schoolAssistantProfile.findUniqueOrThrow({ where: { id } }))
      .poolId,
};

/**
 * Pool A with member a-1, pool B with member b-1, and a-2 in no pool yet.
 * Returns the ids.
 */
async function twoPools(rows: Rows, prefix: string) {
  const ids = {
    a1: `${prefix}-a-1`,
    a2: `${prefix}-a-2`,
    b1: `${prefix}-b-1`,
  };
  await createPool({ id: "pool-a" });
  await createPool({ id: "pool-b" });
  await rows.create([ids.a1, ids.a2, ids.b1]);
  await rows.join("pool-a", [ids.a1]);
  await rows.join("pool-b", [ids.b1]);
  // Fresh statistics, so MySQL plans with the rows just created.
  await prisma.$executeRawUnsafe(`ANALYZE TABLE ${rows.table}`);
  return ids;
}

/**
 * Holds `hold` while an admin adds a-2 to pool A, until the change waits or
 * is done, then runs `finish` in the held transaction and commits.
 */
async function changePoolAWhile(
  rows: Rows,
  ids: { a1: string; a2: string },
  hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
  finish: (tx: Prisma.TransactionClient) => Promise<unknown>,
) {
  const held = await holdLocks(hold);
  let finished = false;
  const changing = rows.setMembers("pool-a", [ids.a1, ids.a2]);
  const settled = changing.then(
    () => (finished = true),
    () => (finished = true),
  );
  try {
    await held.waitedForBy(1, { done: () => finished, settled });
    await held.run(finish);
  } finally {
    await held.release();
  }
  ok(await changing);
}

describeDb("a member change of a pool, and a deletion next to it", () => {
  beforeEach(async () => {
    await resetDatabase();
    actAs(await createUser(Role.ADMIN));
  });

  describe.each([
    { what: "children", rows: children },
    { what: "Schulbegleiter", rows: assistants },
  ])("the pool's $what", ({ rows }) => {
    it("deleting the next pool at the same moment: both go through, without a deadlock", async () => {
      const ids = await twoPools(rows, rows.table);

      const members = await listPoolMembers("pool-b");

      await changePoolAWhile(
        rows,
        ids,
        // The deletion's first locks: the pool, then its members' rows.
        async (tx) => {
          await lockPool(tx, "pool-b");
          await lockChildren(tx, members.childIds);
          await lockProfilesAndListUnknown(members.profileIds, tx);
        },
        // The rest of it, to the end: the same locks again (already held),
        // the check for new members, the entries, the delete.
        async (tx) => {
          expect(await lockPoolForDeletion("pool-b", members, tx)).toBe(
            "locked",
          );
          await deletePoolById("pool-b", tx);
        },
      );

      expect(await prisma.pool.findMany({ select: { id: true } })).toEqual([
        { id: "pool-a" },
      ]);
      expect(await rows.poolOf(ids.a2)).toBe("pool-a");
      expect(await rows.poolOf(ids.b1)).toBeNull();
    });
  });

  it("deleting the next pool's first child at the same moment: both go through, without a deadlock", async () => {
    const ids = await twoPools(children, "child");

    await changePoolAWhile(
      children,
      ids,
      (tx) => lockChildForDeletion(ids.b1, tx),
      (tx) => deleteChildById(ids.b1, tx),
    );

    expect(await prisma.child.count({ where: { id: ids.b1 } })).toBe(0);
    expect(await children.poolOf(ids.a2)).toBe("pool-a");
  });

  it("deleting the next pool's first Schulbegleiter at the same moment: both go through, without a deadlock", async () => {
    const ids = await twoPools(assistants, "profile");
    const admin = await createUser(Role.ADMIN);

    await changePoolAWhile(
      assistants,
      ids,
      (tx) => lockProfileForDeletion(ids.b1, tx),
      (tx) =>
        deleteProfileById(
          ids.b1,
          {
            allowAccountDeletion: true,
            audit: { actor: { userId: admin.id, role: "ADMIN" }, details: {} },
          },
          tx,
        ),
    );

    expect(
      await prisma.schoolAssistantProfile.count({ where: { id: ids.b1 } }),
    ).toBe(0);
    expect(await assistants.poolOf(ids.a2)).toBe("pool-a");
  });
});
