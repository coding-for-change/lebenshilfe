import "server-only";

import type { Prisma } from "@/generated/prisma";
import { UserError } from "@/lib/action-result";

// The transaction of the feature's own services, which hold the database
// client (src/lib/entry-overlap.ts does the same).
type Db = Prisma.TransactionClient;

// A pool and a child name a school and a cost bearer. Both features save
// them the same way, so that a school or cost bearer deleted meanwhile is
// refused with a message instead of failing on the foreign key (#417 for a
// pool, #589 for a child).

/** A school that is gone: deleted, or deleted meanwhile. */
export const SCHOOL_NOT_FOUND = "Schule nicht gefunden.";

/** A cost bearer that is gone: deleted, or deleted meanwhile. */
export const COST_BEARER_NOT_FOUND = "Kostenträger nicht gefunden.";

/**
 * Refuses a save whose school or cost bearer no longer exists, with
 * SCHOOL_NOT_FOUND or COST_BEARER_NOT_FOUND. An id left out or null (no
 * school, or unlinking it) is not checked.
 *
 * Locks each row it finds until the transaction ends (SELECT … FOR SHARE),
 * the school first: deleting that school or cost bearer at the same moment
 * waits until the save is done, then sees what was saved and refuses
 * ("… ist noch 1 Kind zugeordnet."). One deleted before, or at that moment
 * with its lock taken first, is not found here, so the save is refused
 * instead of failing on its foreign key. Take it after the lock of the row
 * being saved (the pool's, the child's), right before the write: nothing
 * locks a school or cost bearer and then a pool or child.
 */
export async function assertSchoolAndCostBearerExist(
  tx: Db,
  ids: { schoolId?: string | null; kostentraegerId?: string | null },
): Promise<void> {
  if (typeof ids.schoolId === "string") {
    const schools = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM school WHERE id = ${ids.schoolId} FOR SHARE`;
    if (schools.length === 0) throw new UserError(SCHOOL_NOT_FOUND);
  }
  if (typeof ids.kostentraegerId === "string") {
    const costBearers = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM kostentraeger WHERE id = ${ids.kostentraegerId} FOR SHARE`;
    if (costBearers.length === 0) throw new UserError(COST_BEARER_NOT_FOUND);
  }
}
