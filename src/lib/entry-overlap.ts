import "server-only";

import { EventType, type Prisma } from "@/generated/prisma/client";

// The rule of #412 (decided 2026-12-19): one Schulbegleiter has at most one
// live entry for a child at any time. Every way an entry is made or brought
// back checks it: the Schulbegleiter's form, a Vertretung, the admin's entry,
// correction and restore, and the admin's decision on a request. The check
// runs in the transaction that writes the entry, after that transaction has
// locked the child (lockChildren), so two saves at the same moment can't
// both pass it. Entries of two different Schulbegleiter may overlap (two
// people with one child; #423 flags them), and so may one Schulbegleiter's
// entries for two children at the same time.
// Pool work follows the same rule within its pool (decided 2026-12-21): one
// Schulbegleiter has at most one live entry in a pool at any time. The
// Schulbegleiter's pool entry and the admin's correction and restore of pool
// work check it, after locking the pool (lockPool). A pool entry and an
// entry for a child at the same time are not checked against each other.
// Shared by the features that write entries (children, timesheet,
// vertretung-requests); each calls it from its services.

type Db = Prisma.TransactionClient;

/** What starts a transaction: the database client a feature's service holds. */
type TransactionStarter = {
  $transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
};

/**
 * Locks the children's rows until the transaction ends (SELECT … FOR UPDATE),
 * one by one in a fixed order, so two writers never wait for each other in a
 * circle. Take it first, before reading any entry: a read before it would fix
 * the transaction's snapshot, and later reads would miss entries saved while
 * it waited.
 */
export async function lockChildren(tx: Db, childIds: string[]) {
  for (const id of [...new Set(childIds)].sort()) {
    await tx.$queryRaw`SELECT id FROM child WHERE id = ${id} FOR UPDATE`;
  }
}

/**
 * Runs `fn` in one transaction whose first statements lock the children
 * (lockChildren): every write of a new entry that checks the others for an
 * overlap. `client` is the database client, which only a feature's services
 * hold; each of them passes it in (runInChildTransaction).
 */
export function runInChildrenTransaction<T>(
  client: TransactionStarter,
  childIds: string[],
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return client.$transaction(async (tx) => {
    await lockChildren(tx, childIds);
    return fn(tx);
  });
}

/**
 * Locks the pool's row until the transaction ends (SELECT … FOR UPDATE), as
 * lockChildren does for a child, and says whether the pool exists. Every
 * write of pool work that checks the others for an overlap takes it first,
 * before reading any entry, and so does a change of the pool's members
 * (PoolsFacade.setChildren, setAssistants, which lock the children or
 * profiles after it); deleting a pool takes the same row first too
 * (lockPoolForDeletion). Nothing locks a child and then a pool, so none of
 * them waits for another in a circle. A pool that no longer exists locks
 * nothing.
 */
export async function lockPool(tx: Db, poolId: string): Promise<boolean> {
  const pools = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM pool WHERE id = ${poolId} FOR UPDATE`;
  return pools.length > 0;
}

/**
 * Runs `fn` in one transaction whose first statement locks the pool
 * (lockPool): a new pool entry, which has no row to start from yet.
 */
export function runInPoolTransaction<T>(
  client: TransactionStarter,
  poolId: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return client.$transaction(async (tx) => {
    await lockPool(tx, poolId);
    return fn(tx);
  });
}

/**
 * The time an entry would take: whose, when, and where: for which child, or
 * in which pool.
 */
export type EntrySlot = {
  userId: string;
  date: Date;
  startTime: string;
  endTime: string;
  /** Entries to leave out: the entry itself, versions the write replaces. */
  excludeIds?: string[];
} & (
  | { childId: string; poolId?: undefined }
  | { poolId: string; childId?: undefined }
);

/** Whom a refusal names the time of: an entry for a child, or pool work. */
export type SlotPlace = "child" | "pool";

/** Whether the slot is for a child or in a pool. */
export function placeOfSlot(slot: EntrySlot): SlotPlace {
  return slot.childId === undefined ? "pool" : "child";
}

/**
 * The live entries of `slot.userId` on `slot.date` whose time overlaps
 * `startTime`–`endTime`, earliest first: for a child, the work and indirect
 * entries for `slot.childId`; in a pool, the pool work in `slot.poolId`.
 * Touching ends don't overlap (08:00–10:00 and 10:00–12:00). An entry without
 * times counts as the whole day. Times are compared as text, which is right
 * for the "HH:MM" every way in now checks (#399).
 */
export async function findOverlappingEntries(tx: Db, slot: EntrySlot) {
  return tx.event.findMany({
    where: {
      userId: slot.userId,
      ...(slot.childId === undefined
        ? { poolId: slot.poolId, type: EventType.WORK }
        : {
            childId: slot.childId,
            type: { in: [EventType.WORK, EventType.INDIRECT] },
          }),
      date: slot.date,
      deleted: false,
      id: { notIn: slot.excludeIds ?? [] },
      OR: [
        { startTime: null },
        { endTime: null },
        { startTime: { lt: slot.endTime }, endTime: { gt: slot.startTime } },
      ],
    },
    select: { id: true, startTime: true, endTime: true },
    orderBy: { startTime: "asc" },
  });
}

/**
 * The refusal for an entry whose time `existing` already covers, naming its
 * time. To the Schulbegleiter, in their own words (decided 2026-12-19); to an
 * admin, about the Schulbegleiter. For pool work it names the pool instead
 * of the child (decided 2026-12-21).
 */
export function overlapRefusal(
  existing: { startTime: string | null; endTime: string | null },
  to: "schulbegleiter" | "admin",
  place: SlotPlace,
): string {
  const span =
    existing.startTime && existing.endTime
      ? `${existing.startTime}–${existing.endTime}`
      : "ganztägig";
  const where = place === "pool" ? "in diesem Pool" : "bei diesem Kind";
  return to === "schulbegleiter"
    ? `Für diese Zeit haben Sie ${where} bereits einen Eintrag (${span}).`
    : `Für diese Zeit hat die Schulbegleitung ${where} bereits einen Eintrag (${span}).`;
}
