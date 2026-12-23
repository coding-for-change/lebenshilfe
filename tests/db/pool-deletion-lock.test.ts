import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { auditActor } from "@/lib/audit";
import { Role } from "@/generated/prisma";
import { deletePoolAction } from "@/features/pools/actions";
import {
  POOL_CHANGED_DURING_DELETION,
  POOL_DELETION_CONFIRMATION_MISMATCH,
  POOL_DELETION_CONFIRMATION_PHRASE,
} from "@/features/pools/schemas";
import {
  deletePoolById,
  listPoolMembers,
  lockChildrenAndListUnknown,
  lockPool,
  lockPoolForDeletion,
  lockProfilesAndListUnknown,
  setPoolAssistants,
  setPoolChildren,
} from "@/features/pools/services";
import { deleteSchoolAssistantAction } from "@/features/school-assistants/actions";
import { DELETION_CONFIRMATION_PHRASE } from "@/features/school-assistants/schemas";
import {
  deleteProfileById,
  lockProfileForDeletion,
} from "@/features/school-assistants/services";
import type { Prisma } from "@/generated/prisma";
import { actAs, type TestUser } from "../session";
import {
  createChild,
  createEntry,
  createPool,
  createSchoolAssistant,
  createUser,
  describeDb,
  holdLocks,
  ok,
  resetDatabase,
  whileHeld,
} from "./helpers";

// Deleting a pool locks the pool row and its entries first
// (lockPoolForDeletion, SELECT … FOR UPDATE), so no entry of the pool can be
// signed or added while the deletion counts the signed hours it checks the
// typed sentence against (#397). Here a second connection tries to write
// while the lock is held. Without the lock it would go through at once.
//
// Between the pool and its entries it locks the pool's children and
// Schulbegleiter, in the app's order (src/lib/month-handover.ts), so it never
// waits for one of them in a circle with a deletion of that Schulbegleiter
// (#527). Those tests hold one side's first locks until the other waits, then
// let it finish.
//
// Generated test data only: every name is made up.

/** The pool deletion's locks, as `PoolsFacade.delete` takes them. */
async function lockForDeletion(poolId: string, tx: Prisma.TransactionClient) {
  return lockPoolForDeletion(poolId, await listPoolMembers(poolId), tx);
}

describeDb("pool deletion: the lock", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("makes signing one of the pool's entries wait (entry rows)", async () => {
    const pool = await createPool();
    const { user } = await createSchoolAssistant();
    const unsigned = await createEntry({ userId: user.id, poolId: pool.id });
    const signatureKey = `signatures/events/${user.id}/confirm-1.png`;

    const { outcome } = await whileHeld(
      (tx) => lockForDeletion(pool.id, tx),
      () =>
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

    const { outcome } = await whileHeld(
      (tx) => lockForDeletion(pool.id, tx),
      () =>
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

  it.each<{
    what: string;
    change: (members: {
      childId: string;
      profileId: string;
    }) => Promise<unknown>;
  }>([
    {
      what: "one of its children",
      change: ({ childId }) =>
        prisma.child.update({
          where: { id: childId },
          data: { firstName: "Mira" },
        }),
    },
    {
      what: "one of its Schulbegleiter",
      change: ({ profileId }) =>
        prisma.schoolAssistantProfile.update({
          where: { id: profileId },
          data: { name: "Testperson Neu" },
        }),
    },
  ])("makes a change of $what wait (its row)", async ({ change }) => {
    const { profile } = await createSchoolAssistant();
    const child = await createChild();
    const pool = await createPool({
      childIds: [child.id],
      profileIds: [profile.id],
    });

    const { outcome } = await whileHeld(
      (tx) => lockForDeletion(pool.id, tx),
      () => change({ childId: child.id, profileId: profile.id }),
    );

    expect(outcome).toBe("waiting");
  });

  it("finds no pool to lock when it does not exist", async () => {
    expect(
      await prisma.$transaction((tx) => lockForDeletion("no-such", tx)),
    ).toBe("gone");
  });
});

// The deletion reads which children and Schulbegleiter are in the pool before
// its transaction (listPoolMembers). Read inside it, before the locks, that
// read would fix the transaction's snapshot, and the signed hours read after
// the locks would miss a signature committed while the deletion waited.
describeDb("a pool entry signed while the pool's deletion waits for it", () => {
  beforeEach(async () => {
    await resetDatabase();
    actAs(await createUser(Role.ADMIN));
  });

  it("is counted: without the typed sentence, nothing is deleted", async () => {
    const { user, profile } = await createSchoolAssistant();
    const pool = await createPool({ profileIds: [profile.id] });
    const unsigned = await createEntry({ userId: user.id, poolId: pool.id });
    // The Schulbegleiter confirms the entry with their signature, not yet
    // committed.
    const signing = await holdLocks((tx) =>
      tx.event.update({
        where: { id: unsigned.id },
        data: { signatureKey: `signatures/events/${user.id}/confirm-1.png` },
      }),
    );
    let finished = false;
    // The admin deletes the pool without the sentence: no signed hours yet.
    const deleting = deletePoolAction(pool.id);
    const settled = deleting.then(
      () => (finished = true),
      () => (finished = true),
    );

    try {
      // The deletion waits for the entry.
      expect(
        await signing.waitedForBy(1, { done: () => finished, settled }),
      ).toBe(true);
    } finally {
      await signing.release();
    }

    expect(await deleting).toEqual({
      ok: false,
      error: POOL_DELETION_CONFIRMATION_MISMATCH,
    });
    expect(await prisma.pool.count()).toBe(1);
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: unsigned.id } }),
    ).toMatchObject({ poolId: pool.id });
  });
});

describeDb(
  "deleting a pool and one of its Schulbegleiter at the same moment (#527)",
  () => {
    let admin: TestUser;
    let sb: TestUser;
    let profileId: string;
    let poolId: string;

    beforeEach(async () => {
      await resetDatabase();
      const assistant = await createSchoolAssistant();
      sb = assistant.user;
      profileId = assistant.profile.id;
      poolId = (await createPool({ profileIds: [profileId] })).id;
      // Signed pool work: deleting the Schulbegleiter deletes it with them,
      // and deleting the pool takes the pool off it.
      await createEntry({
        userId: sb.id,
        poolId,
        signatureKey: `signatures/events/${sb.id}/1.png`,
      });
      admin = await createUser(Role.ADMIN);
      actAs(admin);
    });

    async function expectBothDeleted() {
      expect(await prisma.pool.count()).toBe(0);
      expect(await prisma.schoolAssistantProfile.count()).toBe(0);
      expect(await prisma.user.count({ where: { id: sb.id } })).toBe(0);
      expect(await prisma.event.count()).toBe(0);
    }

    it("the Schulbegleiter's deletion first: both go through, without a deadlock", async () => {
      // The Schulbegleiter's deletion holds its first locks, profile and
      // user row (as SchoolAssistantsFacade.delete takes them).
      const deletion = await holdLocks((tx) =>
        lockProfileForDeletion(profileId, tx),
      );
      let finished = false;
      const deletingPool = deletePoolAction(poolId, {
        confirmation: POOL_DELETION_CONFIRMATION_PHRASE,
      });
      const settled = deletingPool.then(
        () => (finished = true),
        () => (finished = true),
      );

      try {
        // The pool's deletion waits for the profile.
        expect(
          await deletion.waitedForBy(1, { done: () => finished, settled }),
        ).toBe(true);
        // The Schulbegleiter's deletion goes on and deletes.
        await deletion.run((tx) =>
          deleteProfileById(
            profileId,
            {
              allowAccountDeletion: true,
              audit: { actor: auditActor(admin), details: {} },
            },
            tx,
          ),
        );
      } finally {
        await deletion.release();
      }

      ok(await deletingPool);
      await expectBothDeleted();
    });

    it("the pool's deletion first: both go through, without a deadlock", async () => {
      // The pool's deletion holds all its locks (PoolsFacade.delete).
      const deletion = await holdLocks((tx) => lockForDeletion(poolId, tx));
      let finished = false;
      const deletingSb = deleteSchoolAssistantAction(profileId, {
        confirmation: DELETION_CONFIRMATION_PHRASE,
      });
      const settled = deletingSb.then(
        () => (finished = true),
        () => (finished = true),
      );

      try {
        // The Schulbegleiter's deletion waits for the profile.
        expect(
          await deletion.waitedForBy(1, { done: () => finished, settled }),
        ).toBe(true);
        // The pool's deletion goes on and deletes.
        await deletion.run((tx) => deletePoolById(poolId, tx));
      } finally {
        await deletion.release();
      }

      ok(await deletingSb);
      await expectBothDeleted();
    });
  },
);

describeDb("a pool that gains a member just before its deletion", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  describe.each<{
    what: string;
    newMember: () => Promise<{ childIds: string[]; profileIds: string[] }>;
    join: (
      poolId: string,
      member: { childIds: string[]; profileIds: string[] },
      tx: Prisma.TransactionClient,
    ) => Promise<unknown>;
  }>([
    {
      what: "a child",
      newMember: async () => ({
        childIds: [(await createChild()).id],
        profileIds: [],
      }),
      join: async (poolId, { childIds }, tx) => {
        await lockChildrenAndListUnknown(childIds, tx);
        await setPoolChildren(poolId, childIds, tx);
      },
    },
    {
      what: "a Schulbegleiter",
      newMember: async () => ({
        childIds: [],
        profileIds: [(await createSchoolAssistant()).profile.id],
      }),
      join: async (poolId, { profileIds }, tx) => {
        await lockProfilesAndListUnknown(profileIds, tx);
        await setPoolAssistants(poolId, profileIds, tx);
      },
    },
  ])("$what", ({ newMember, join }) => {
    it("is refused, and nothing is deleted", async () => {
      const pool = await createPool();
      const member = await newMember();
      // Another admin adds the member: the pool's lock, then the member's
      // (PoolsFacade.setChildren, setAssistants), not yet committed.
      const adding = await holdLocks(async (tx) => {
        await lockPool(tx, pool.id);
        await join(pool.id, member, tx);
      });
      actAs(admin);
      let finished = false;
      // The deletion reads the members before its transaction, then waits
      // for the pool's row.
      const deleting = deletePoolAction(pool.id);
      const settled = deleting.then(
        () => (finished = true),
        () => (finished = true),
      );

      try {
        expect(
          await adding.waitedForBy(1, { done: () => finished, settled }),
        ).toBe(true);
      } finally {
        await adding.release();
      }

      expect(await deleting).toEqual({
        ok: false,
        error: POOL_CHANGED_DURING_DELETION,
      });
      // The pool is still there, with its new member.
      expect(await listPoolMembers(pool.id)).toEqual(member);
    });
  });
});
