import "server-only";

import { EventType, type Prisma } from "@/generated/prisma";

// The rule of #412 (decided 2026-12-19): one Schulbegleiter has at most one
// live entry for a child at any time. Every way an entry is made or brought
// back checks it: the Schulbegleiter's form, a Vertretung, the admin's entry,
// correction and restore, and the admin's decision on a request. The check
// runs in the transaction that writes the entry, after that transaction has
// locked the child (lockChildren), so two saves at the same moment can't
// both pass it. Entries of two different Schulbegleiter may overlap (two
// people with one child; #423 flags them), and so may one Schulbegleiter's
// entries for two children at the same time.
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

/** The time an entry would take: whose, for which child, when. */
export type EntrySlot = {
  userId: string;
  childId: string;
  date: Date;
  startTime: string;
  endTime: string;
  /** Entries to leave out: the entry itself, versions the write replaces. */
  excludeIds?: string[];
};

/**
 * The live work and indirect entries of `slot.userId` for `slot.childId` on
 * `slot.date` whose time overlaps `startTime`–`endTime`, earliest first.
 * Touching ends don't overlap (08:00–10:00 and 10:00–12:00). An entry without
 * times counts as the whole day. Times are compared as text, which is right
 * for the "HH:MM" every way in now checks (#399).
 */
export async function findOverlappingEntries(tx: Db, slot: EntrySlot) {
  return tx.event.findMany({
    where: {
      userId: slot.userId,
      childId: slot.childId,
      date: slot.date,
      deleted: false,
      type: { in: [EventType.WORK, EventType.INDIRECT] },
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
 * admin, about the Schulbegleiter.
 */
export function overlapRefusal(
  existing: { startTime: string | null; endTime: string | null },
  to: "schulbegleiter" | "admin",
): string {
  const span =
    existing.startTime && existing.endTime
      ? `${existing.startTime}–${existing.endTime}`
      : "ganztägig";
  return to === "schulbegleiter"
    ? `Für diese Zeit haben Sie bei diesem Kind bereits einen Eintrag (${span}).`
    : `Für diese Zeit hat die Schulbegleitung bei diesem Kind bereits einen Eintrag (${span}).`;
}
