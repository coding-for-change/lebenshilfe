import "server-only";

import {
  EventType,
  PendingRequestKind,
  PendingVertretungStatus,
  type Event,
  type PendingVertretungRequest,
  type Prisma,
} from "@/generated/prisma";
import {
  entryAudit,
  recordAudit,
  requestAudit,
  type AuditActor,
} from "./audit";
import { ENTRY_ORDER } from "./list-order";

// A Vertretung or indirect service whose typed name matched one child on
// submission is written at once: the request as RESOLVED with the child
// (matchedChildId) and its signed entry. Nothing is planned for it.
// It waits for an admin's confirmation (awaitingAdminCheck, decided
// 2026-12-23). Until then an admin can take the match back: choose another
// child or decline the request in Handlungsbedarf (vertretung-requests), or
// delete its entry elsewhere (children). Each takes back what the match
// wrote, in the transaction of its own change, and the request is open
// again, without a child, as one whose name matched none. The Schulbegleiter
// withdrawing a request removes its entries the same way. Shared
// here like the overlap check (src/lib/entry-overlap.ts); each feature calls
// it from its services.

type Db = Prisma.TransactionClient;

/** Why an admin took a match back, for its audit record. */
export type UnmatchReason = "other-child" | "rejected" | "entry-deleted";

/**
 * The entries without those of a request that waits for an admin's
 * confirmation: what the Schulbegleiter may see. Call it with entries already
 * read: a match written after that is not among them.
 */
export async function withoutUncheckedMatches<
  E extends { requestId: string | null },
>(db: Db, entries: E[]): Promise<E[]> {
  const requestIds = entries.flatMap((e) => e.requestId ?? []);
  if (requestIds.length === 0) return entries;
  const unchecked = await db.pendingVertretungRequest.findMany({
    where: { id: { in: requestIds }, awaitingAdminCheck: true },
    select: { id: true },
  });
  const hidden = new Set(unchecked.map((r) => r.id));
  return entries.filter((e) => !(e.requestId && hidden.has(e.requestId)));
}

/**
 * Withdraws the given entries of the request `requestId` (soft delete, so
 * they stay on record), each recorded as ENTRY_DELETED with the reason and
 * the request's id.
 */
export async function withdrawEntriesOfRequest(
  db: Db,
  entries: Event[],
  requestId: string,
  actor: AuditActor,
  reason: string,
) {
  if (entries.length === 0) return 0;
  await db.event.updateMany({
    where: { id: { in: entries.map((e) => e.id) } },
    data: { deleted: true },
  });
  await recordAudit(
    db,
    entries.map((event) =>
      entryAudit("ENTRY_DELETED", actor, event, {
        mode: "soft",
        reason,
        requestId,
      }),
    ),
  );
  return entries.length;
}

/**
 * Takes back the match of the request `requestId` while it waits for an
 * admin's confirmation: its live entries are withdrawn, and the request is
 * open again (PENDING), without a child, recorded as UNMATCHED with the
 * child it had and the reason. Returns the request as it is now, or null
 * when it waits for no confirmation (confirmed, withdrawn or taken back
 * meanwhile, or never matched): then nothing changes. Run it in the
 * caller's transaction, after the matched child's lock.
 */
export async function undoUncheckedMatch(
  db: Db,
  requestId: string,
  actor: AuditActor,
  reason: UnmatchReason,
): Promise<PendingVertretungRequest | null> {
  const request = await db.pendingVertretungRequest.findUnique({
    where: { id: requestId },
  });
  if (!request?.awaitingAdminCheck) return null;
  // Only a request that still waits changes, so of two admins at the same
  // moment only one takes the match back.
  const { count } = await db.pendingVertretungRequest.updateMany({
    where: { id: requestId, awaitingAdminCheck: true },
    data: {
      status: PendingVertretungStatus.PENDING,
      matchedChildId: null,
      matchConfidence: null,
      awaitingAdminCheck: false,
    },
  });
  if (count === 0) return null;
  const indirect = request.kind === PendingRequestKind.INDIRECT;
  // Found by their link to the request; versions an admin moved to another
  // Schulbegleiter (refused since 2026-12-21) are theirs and stay.
  const entries = await db.event.findMany({
    where: {
      requestId,
      userId: request.substituteUserId,
      type: indirect ? EventType.INDIRECT : EventType.WORK,
      deleted: false,
    },
    orderBy: ENTRY_ORDER,
  });
  await withdrawEntriesOfRequest(
    db,
    entries,
    requestId,
    actor,
    `match-${reason}`,
  );
  await recordAudit(db, requestAudit("UNMATCHED", actor, request, { reason }));
  return db.pendingVertretungRequest.findUniqueOrThrow({
    where: { id: requestId },
  });
}

/**
 * After an admin deleted the entry `entry`: when it was the last live entry
 * of a request that waits for an admin's confirmation, the match is taken
 * back (undoUncheckedMatch), so the request is open again in Handlungsbedarf
 * instead of waiting for a confirmation of an entry that
 * is gone. Run it in the transaction that deleted the entry.
 */
export async function releaseMatchOfDeletedEntry(
  db: Db,
  entry: Pick<Event, "requestId" | "userId">,
  actor: AuditActor,
) {
  if (!entry.requestId) return;
  const live = await db.event.count({
    where: { requestId: entry.requestId, userId: entry.userId, deleted: false },
  });
  if (live > 0) return;
  await undoUncheckedMatch(db, entry.requestId, actor, "entry-deleted");
}
