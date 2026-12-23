import "server-only";

import { prisma, type Db } from "@/lib/prisma";

// Replaces the full set of members on a pool: unlinks those removed, links the
// listed ones (moving them out of any other pool — one pool per member). Run
// in the transaction that locked the pool and the listed ones
// (lock…AndListUnknown).
//
// The members who leave are found with a plain read and unlinked one by one,
// by primary key. One update over the pool's range of the `poolId` index
// would lock one entry past it: the first member of the pool next in the
// index, its index entry and then its row. Deleting that pool or that member
// holds the row first and needs the index entry later, so the two would wait
// for each other in a circle. Nobody joins while the pool's row is locked,
// and a member who left meanwhile no longer matches `poolId`.
export async function setPoolChildren(
  poolId: string,
  childIds: string[],
  tx: Db,
) {
  const members = await tx.child.findMany({
    where: { poolId },
    select: { id: true },
  });
  for (const id of leaving(members, childIds)) {
    await tx.child.updateMany({
      where: { id, poolId },
      data: { poolId: null },
    });
  }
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
  const members = await tx.schoolAssistantProfile.findMany({
    where: { poolId },
    select: { id: true },
  });
  for (const id of leaving(members, profileIds)) {
    await tx.schoolAssistantProfile.updateMany({
      where: { id, poolId },
      data: { poolId: null },
    });
  }
  await tx.schoolAssistantProfile.updateMany({
    where: { id: { in: profileIds } },
    data: { poolId },
  });
}

/** The ids of `members` that `staying` doesn't list, in a fixed order. */
function leaving(members: { id: string }[], staying: string[]) {
  const stays = new Set(staying);
  return members
    .map((member) => member.id)
    .filter((id) => !stays.has(id))
    .sort();
}

/**
 * Runs `fn` in one database transaction: the locks and checks of the pool and
 * its members, then the write (see `PoolsFacade.setChildren`).
 */
export async function runInMembersTransaction<T>(fn: (tx: Db) => Promise<T>) {
  return prisma.$transaction(fn);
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
