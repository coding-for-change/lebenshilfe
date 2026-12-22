import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import { EventType, type Prisma } from "@/generated/prisma/client";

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

export async function createPool(data: {
  name: string;
  schoolId: string;
  kostentraegerId: string;
}) {
  return prisma.pool.create({ data });
}

export async function updatePool(
  id: string,
  data: { name?: string; schoolId?: string; kostentraegerId?: string },
) {
  return prisma.pool.update({ where: { id }, data });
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
