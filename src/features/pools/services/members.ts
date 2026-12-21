import "server-only";

import { prisma, type Db } from "@/lib/prisma";

// Replaces the full set of members on a pool: unlinks those removed, links the
// listed ones (moving them out of any other pool — one pool per member). Run
// in the transaction that locked the listed ones (lock…AndListUnknown).
export async function setPoolChildren(
  poolId: string,
  childIds: string[],
  tx: Db,
) {
  await tx.child.updateMany({
    where: { poolId, id: { notIn: childIds } },
    data: { poolId: null },
  });
  await tx.child.updateMany({
    where: { id: { in: childIds } },
    data: { poolId },
  });
}

export async function setPoolAssistants(
  poolId: string,
  profileIds: string[],
  tx: Db,
) {
  await tx.schoolAssistantProfile.updateMany({
    where: { poolId, id: { notIn: profileIds } },
    data: { poolId: null },
  });
  await tx.schoolAssistantProfile.updateMany({
    where: { id: { in: profileIds } },
    data: { poolId },
  });
}

/**
 * Runs `fn` in one database transaction: the locks and checks of the pool and
 * its members, then the write (see `PoolsFacade.setChildren`).
 */
export async function runInMembersTransaction<T>(fn: (tx: Db) => Promise<T>) {
  return prisma.$transaction(fn);
}

/**
 * Locks the pool's row until the transaction ends (SELECT … FOR UPDATE). False
 * when there is no such pool. The member changes take it first, before the
 * members: deleting a pool locks the pool row before its members too, so the
 * two run one after the other instead of waiting for each other in a circle.
 */
export async function lockPool(poolId: string, tx: Db) {
  const pools = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM pool WHERE id = ${poolId} FOR UPDATE`;
  return pools.length > 0;
}

/**
 * Locks the rows of the listed children until the transaction ends (SELECT …
 * FOR UPDATE), one by one in a fixed order, and returns the ids that belong to
 * no child. A locked child cannot be deleted before the transaction ends, and
 * one deleted before is not found, so a write after this in the same
 * transaction reaches exactly the children found here.
 */
export async function lockChildrenAndListUnknown(childIds: string[], tx: Db) {
  return lockAndListUnknown(
    childIds,
    (id) => tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM child WHERE id = ${id} FOR UPDATE`,
  );
}

/** Like `lockChildrenAndListUnknown`, for Schulbegleiter profiles. */
export async function lockProfilesAndListUnknown(profileIds: string[], tx: Db) {
  return lockAndListUnknown(
    profileIds,
    (id) => tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM school_assistant_profile WHERE id = ${id} FOR UPDATE`,
  );
}

async function lockAndListUnknown(
  ids: string[],
  lock: (id: string) => Promise<{ id: string }[]>,
) {
  const unknown: string[] = [];
  for (const id of [...new Set(ids)].sort()) {
    if ((await lock(id)).length === 0) unknown.push(id);
  }
  return unknown;
}
