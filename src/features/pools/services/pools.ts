import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import { lockChildren, lockPool } from "@/lib/entry-overlap";
import { EventType, type Prisma } from "@/generated/prisma";
import { lockProfilesAndListUnknown } from "./members";

export type PoolWithRelations = Prisma.PoolGetPayload<{
  include: {
    school: true;
    kostentraeger: true;
    children: true;
    assistants: true;
    _count: { select: { children: true; assistants: true } };
  };
}>;

const poolInclude = {
  school: true,
  kostentraeger: true,
  children: { orderBy: [{ lastName: "asc" }, { firstName: "asc" }] },
  assistants: { orderBy: { name: "asc" } },
  _count: { select: { children: true, assistants: true } },
} satisfies Prisma.PoolInclude;

export async function listPools(): Promise<PoolWithRelations[]> {
  return prisma.pool.findMany({
    include: poolInclude,
    orderBy: { name: "asc" },
  });
}

export async function findPoolById(id: string) {
  return prisma.pool.findUnique({ where: { id }, include: poolInclude });
}

export async function createPool(
  data: { name: string; schoolId: string; kostentraegerId: string },
  tx: Db,
) {
  return tx.pool.create({ data });
}

export async function updatePool(
  id: string,
  data: { name?: string; schoolId?: string; kostentraegerId?: string },
  tx: Db,
) {
  return tx.pool.update({ where: { id }, data });
}

/**
 * Runs `fn` in one database transaction: the locks and checks of a pool's
 * school and cost bearer, then the save (see `PoolsFacade.create` and
 * `update`).
 */
export async function runInPoolSaveTransaction<T>(fn: (tx: Db) => Promise<T>) {
  return prisma.$transaction(fn);
}

/**
 * Which of the school and the cost bearer a pool is about to be saved with
 * no longer exists, or null when both do; an id left out is not checked.
 * Locks each row it finds until the transaction ends (SELECT … FOR SHARE),
 * the school first: deleting that school or cost bearer at the same moment
 * waits until the pool is saved, then sees the pool and refuses (#417). One
 * deleted before is not found, so the save is refused instead of failing on
 * the pool's foreign key.
 */
export async function findMissingSchoolOrCostBearer(
  tx: Db,
  ids: { schoolId?: string; kostentraegerId?: string },
): Promise<"school" | "costBearer" | null> {
  if (ids.schoolId !== undefined) {
    const schools = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM school WHERE id = ${ids.schoolId} FOR SHARE`;
    if (schools.length === 0) return "school";
  }
  if (ids.kostentraegerId !== undefined) {
    const costBearers = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM kostentraeger WHERE id = ${ids.kostentraegerId} FOR SHARE`;
    if (costBearers.length === 0) return "costBearer";
  }
  return null;
}

export async function deletePoolById(id: string, db: Db = prisma) {
  await db.pool.delete({ where: { id } });
}

/**
 * The pool work the pool export bills (listEventsForPoolInRange in the
 * Kostenträger export): signed, not deleted WORK entries, of one pool or of
 * every pool, with what billing reads of them.
 */
export async function listSignedPoolWork(poolId?: string, db: Db = prisma) {
  return db.event.findMany({
    where: {
      poolId: poolId ?? { not: null },
      type: EventType.WORK,
      deleted: false,
      signatureKey: { not: null },
    },
    select: {
      poolId: true,
      userId: true,
      date: true,
      startTime: true,
      endTime: true,
    },
  });
}

/**
 * Runs `fn` in one database transaction, see `PoolsFacade.delete`. It takes
 * no lock itself: the deletion takes lockPoolForDeletion first, inside it.
 */
export async function runInPoolDeletionTransaction<T>(
  fn: (tx: Db) => Promise<T>,
) {
  return prisma.$transaction(fn);
}

/** The ids of the children and Schulbegleiter profiles in a pool. */
export type PoolMembers = { childIds: string[]; profileIds: string[] };

/**
 * Which children and Schulbegleiter profiles are in the pool now. Read before
 * the deletion's transaction, so the read doesn't fix its snapshot
 * (lockPoolForDeletion).
 */
export async function listPoolMembers(
  id: string,
  db: Db = prisma,
): Promise<PoolMembers> {
  const children = await db.child.findMany({
    where: { poolId: id },
    select: { id: true },
  });
  const profiles = await db.schoolAssistantProfile.findMany({
    where: { poolId: id },
    select: { id: true },
  });
  return {
    childIds: children.map((child) => child.id),
    profileIds: profiles.map((profile) => profile.id),
  };
}

/**
 * Locks, until the transaction ends, what deleting the pool writes, in the
 * app's order (src/lib/month-handover.ts): the pool row, then its children,
 * then its Schulbegleiter's profiles, each by primary key and in a fixed
 * order, then its entries. The delete takes the pool off all of them.
 *
 * - In this order it never waits for a child or profile while it holds the
 *   entries, which an own entry saved at that moment may wait for (#526).
 * - By primary key, it never holds a child's or profile's index entry while
 *   it waits for the row, which deleting that child or Schulbegleiter holds
 *   and then removes, with the entry (#527).
 * - A new entry for the pool waits for the pool row (its foreign-key check
 *   reads it), and a change to one of its entries, such as a confirmation
 *   that signs it, for the entries. So the signed hours read after this in
 *   the same transaction are exactly the ones the delete takes off the pool.
 *
 * `members` is what listPoolMembers read before the transaction. Nobody
 * joins the pool while its row is locked, since joining checks the row too;
 * one who joined before the lock is found here, with shared locks on the
 * index entries only. Then it locks no entry and says "changed". "gone" when
 * there is no such pool. Run it first in the deletion transaction.
 */
export async function lockPoolForDeletion(
  id: string,
  members: PoolMembers,
  tx: Db,
): Promise<"locked" | "gone" | "changed"> {
  if (!(await lockPool(tx, id))) return "gone";
  await lockChildren(tx, members.childIds);
  await lockProfilesAndListUnknown(members.profileIds, tx);
  const children = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM child WHERE poolId = ${id} FOR SHARE`;
  const profiles = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM school_assistant_profile WHERE poolId = ${id} FOR SHARE`;
  const known = new Set([...members.childIds, ...members.profileIds]);
  if ([...children, ...profiles].some((row) => !known.has(row.id))) {
    return "changed";
  }
  await tx.$queryRaw`SELECT id FROM event WHERE poolId = ${id} FOR UPDATE`;
  return "locked";
}
