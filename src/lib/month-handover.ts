import "server-only";

import { PendingVertretungStatus, type Prisma } from "@/generated/prisma";
import { lockChildren, lockPool } from "./entry-overlap";

// The hand-over of a month to the teacher ("an die Lehrkraft übergeben")
// waits until every request the Schulbegleiter sent for a day in that month
// is decided (F11, decided 2026-12-21): a Vertretung or indirect service
// whose typed name an admin still has to match to a child. Once assigned,
// the request becomes a signed entry on its own day; assigned after the
// hand-over, it would be billed without being in the total the teacher
// signed. Declined or withdrawn, it is no longer open either.
//
// The hand-over (timesheet) and every submission of such a request
// (vertretung-requests) take the same lock first, the Schulbegleiter's user
// row, and check under it: the hand-over that no request of the month is
// open, the submission that the month is not handed over. So they run one
// after the other, and the second sees what the first wrote. Shared here
// like the overlap check (src/lib/entry-overlap.ts); each feature calls it
// from its services.
//
// Every own entry the Schulbegleiter adds or withdraws takes the same lock,
// and checks under it that the month is not handed over (#526): a work,
// indirect, pool or sick entry (timesheet), a Vertretung with a matched name
// and its undo (vertretung-requests). So an entry saved at the moment of the
// hand-over is either in the month the teacher signs, or refused.
//
// The order of the locks is the app's: pool or child, then the
// Schulbegleiter's profile, then this row, then entries
// (runInOwnEntryTransaction). An admin's write of a child's entry or of pool
// work takes the child's or the pool's lock too, and reaches this row later,
// through the foreign-key check of the entry it inserts; taking this row
// first would make the two wait for each other in a circle. An admin's change
// of an existing entry takes these locks through runInOwnEntryTransaction as
// well, before it touches an entry (runInEntryTransaction in the children's
// services, #587). The profile comes before this row: deleting a
// Schulbegleiter and saving their profile with a name lock the profile, then
// this row, and an own Vertretung that creates blocks reaches the profile
// through their foreign-key check; with the profile after this row, the two
// would wait for each other in a circle. No transaction takes a child's,
// pool's or profile's lock after this row.
// Deleting a pool keeps the same order (lockPoolForDeletion, #527). Each of
// these rows is locked by its primary key, its id read before the
// transaction: a lock through another index holds that index entry while it
// waits for the row, and deleting the row needs the entry.

type Db = Prisma.TransactionClient;

/**
 * What starts a transaction, or runs a query outside one: the database client
 * a feature's service holds.
 */
type TransactionStarter = {
  $transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  $queryRaw: Db["$queryRaw"];
};

/**
 * Locks the Schulbegleiter's user row until the transaction ends (SELECT …
 * FOR UPDATE). Take it first, before reading anything: a read before it
 * would fix the transaction's snapshot, and later reads would miss what was
 * written while it waited.
 */
export async function lockHandOver(tx: Db, userId: string) {
  await tx.$queryRaw`SELECT id FROM \`user\` WHERE id = ${userId} FOR UPDATE`;
}

/**
 * Runs `fn` in one transaction whose first statement takes the
 * Schulbegleiter's hand-over lock (lockHandOver). `client` is the database
 * client, which only a feature's services hold.
 */
export function runInHandOverTransaction<T>(
  client: TransactionStarter,
  userId: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return client.$transaction(async (tx) => {
    await lockHandOver(tx, userId);
    return fn(tx);
  });
}

/**
 * Where an own entry is: for children, whose rows its write locks (a work or
 * indirect entry, a Vertretung), in a pool, whose row it locks (pool work),
 * or neither (an own sick day, or an entry whose child is gone).
 */
export type OwnEntryPlace =
  | { childIds: string[] }
  | { poolId: string }
  | { nowhere: true };

/**
 * The id of the Schulbegleiter's profile: one, or none for a person without
 * a profile. Read outside the transaction that writes, before it
 * (runInOwnEntryTransaction): a read in it before its locks would fix its
 * snapshot.
 */
async function findOwnProfileIds(
  client: TransactionStarter,
  userId: string,
): Promise<string[]> {
  const profiles = await client.$queryRaw<{ id: string }[]>`
    SELECT id FROM school_assistant_profile WHERE userId = ${userId}`;
  return profiles.map((profile) => profile.id);
}

/**
 * Takes a shared lock on the Schulbegleiter's profile row until the
 * transaction ends (SELECT … FOR SHARE), the lock the foreign-key check of a
 * Vertretung block takes. Shared: an admin's assignment of a Vertretung takes
 * the same through its blocks, and the two don't wait for each other; a
 * deletion or a change of the profile, which lock it exclusively, wait.
 *
 * By primary key, so it locks the row and nothing else. A lock through the
 * `userId` index would hold that index entry while it waits for the row, and
 * deleting the Schulbegleiter, which holds the row and then removes the
 * entry, would wait for it in turn: a deadlock.
 */
export async function lockOwnProfile(tx: Db, profileId: string) {
  await tx.$queryRaw`
    SELECT id FROM school_assistant_profile WHERE id = ${profileId} FOR SHARE`;
}

/**
 * Runs `fn` in one transaction that locks the entry's place first, the
 * children (lockChildren) or the pool (lockPool), as every write of such an
 * entry does, then the Schulbegleiter's profile (lockOwnProfile), and then
 * their hand-over lock (lockHandOver), in the app's order (above). For the
 * Schulbegleiter's own entries: `fn` checks there that the month is not
 * handed over. An admin's change of an existing entry takes the same locks
 * for their order alone (#587). The locks come before any read, so what `fn`
 * reads is what was committed once they were held. Only the profile's id is
 * read before, outside the transaction (findOwnProfileIds).
 */
export async function runInOwnEntryTransaction<T>(
  client: TransactionStarter,
  userId: string,
  place: OwnEntryPlace,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  const profileIds = await findOwnProfileIds(client, userId);
  return client.$transaction(async (tx) => {
    if ("childIds" in place) await lockChildren(tx, place.childIds);
    else if ("poolId" in place) await lockPool(tx, place.poolId);
    for (const profileId of profileIds) await lockOwnProfile(tx, profileId);
    await lockHandOver(tx, userId);
    return fn(tx);
  });
}

/**
 * How many of the Schulbegleiter's requests, of either kind, for a day in
 * the month are still open (PENDING), or matched on submission and not yet
 * checked by an admin. A request is theirs when they sent it
 * as the substitute (`substituteUserId`), and its own day decides the month:
 * the entry an admin's assignment creates is theirs, on that day.
 */
export async function countOpenRequestsInMonth(
  db: Db,
  userId: string,
  year: number,
  month: number,
) {
  return db.pendingVertretungRequest.count({
    where: {
      substituteUserId: userId,
      // A request matched on submission counts until an admin has checked
      // it: the Schulbegleiter sees it as open (decided 2026-12-23).
      OR: [
        { status: PendingVertretungStatus.PENDING },
        { awaitingAdminCheck: true },
      ],
      date: {
        gte: new Date(Date.UTC(year, month - 1, 1)),
        lt: new Date(Date.UTC(year, month, 1)),
      },
    },
  });
}
