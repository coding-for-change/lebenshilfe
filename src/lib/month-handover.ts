import "server-only";

import {
  PendingVertretungStatus,
  type Prisma,
} from "@/generated/prisma/client";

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

type Db = Prisma.TransactionClient;

/** What starts a transaction: the database client a feature's service holds. */
type TransactionStarter = {
  $transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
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
 * How many of the Schulbegleiter's requests, of either kind, for a day in
 * the month are still open (PENDING). A request is theirs when they sent it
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
      status: PendingVertretungStatus.PENDING,
      date: {
        gte: new Date(Date.UTC(year, month - 1, 1)),
        lt: new Date(Date.UTC(year, month, 1)),
      },
    },
  });
}
