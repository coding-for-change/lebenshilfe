import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import { EventType, type Prisma } from "@/generated/prisma";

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

/**
 * Locks the pool row and its entries until the transaction ends. A new entry
 * for the pool waits for the lock (its foreign-key check reads the pool row),
 * and so does a change to one of its entries, such as a confirmation that
 * signs it. So the signed hours read after this in the same transaction are
 * exactly the ones the delete takes off the pool. Run it first in the
 * deletion transaction. False when there is no such pool.
 */
export async function lockPoolForDeletion(id: string, tx: Db) {
  const pools = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM pool WHERE id = ${id} FOR UPDATE`;
  if (pools.length === 0) return false;
  await tx.$queryRaw`SELECT id FROM event WHERE poolId = ${id} FOR UPDATE`;
  return true;
}
