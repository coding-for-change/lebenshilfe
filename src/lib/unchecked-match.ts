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
// (matchedChildId), its signed entry, and a Vertretung's blocks of the day.
// It waits for an admin's confirmation (awaitingAdminCheck, decided
// 2026-12-23). Until then an admin can take the match back: choose another
// child or decline the request in Handlungsbedarf (vertretung-requests), or
// delete its entry elsewhere (children). Each takes back what the match
// wrote, in the transaction of its own change, and the request is open
// again, without a child, as one whose name matched none. The Schulbegleiter
// withdrawing a request removes its entries and blocks the same way. Shared
// here like the overlap check (src/lib/entry-overlap.ts); each feature calls
// it from its services.

type Db = Prisma.TransactionClient;

/**
 * The children of the Schulbegleiter's Vertretung requests for the day whose
 * typed name matched on submission and that an admin has not checked yet.
 * The blocks such a match wrote don't count as a Vertretung planned for them
 * until then: the planned blocks the entry form gets (vertretung-requests)
 * and the check of direct work and a child's sick report by the child's id
 * (children) leave them out, as the day view does (decided 2026-12-24).
 */
export async function uncheckedVertretungMatchChildIds(
  db: Db,
  substituteUserId: string,
  date: Date,
): Promise<Set<string>> {
  const requests = await db.pendingVertretungRequest.findMany({
    where: {
      substituteUserId,
      date,
      kind: PendingRequestKind.VERTRETUNG,
      awaitingAdminCheck: true,
    },
    select: { matchedChildId: true },
  });
  return new Set(
    requests
      .map((r) => r.matchedChildId)
      .filter((id): id is string => id !== null),
  );
}

/** Why an admin took a match back, for its audit record. */
export type UnmatchReason = "other-child" | "rejected" | "entry-deleted";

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
 * Deletes the Schulbegleiter's Vertretung blocks for the child on the day,
 * unless another of their Vertretung requests, besides `exceptRequestId`,
 * stands for the child that day (assigned by an admin, or matched on
 * submission): its entry relies on those blocks, as two matched on
 * submission share the blocks the first one created.
 */
export async function deleteVertretungBlocksOfRequest(
  db: Db,
  args: {
    childId: string;
    substituteUserId: string;
    date: Date;
    exceptRequestId: string;
  },
) {
  const other = await db.pendingVertretungRequest.findFirst({
    where: {
      id: { not: args.exceptRequestId },
      substituteUserId: args.substituteUserId,
      kind: PendingRequestKind.VERTRETUNG,
      status: PendingVertretungStatus.RESOLVED,
      date: args.date,
      OR: [
        { resolvedChildId: args.childId },
        { resolvedChildId: null, matchedChildId: args.childId },
      ],
    },
    select: { id: true },
  });
  if (other) return;
  await db.childVertretung.deleteMany({
    where: {
      childId: args.childId,
      substituteProfile: { userId: args.substituteUserId },
      date: args.date,
    },
  });
}

/**
 * Takes back the match of the request `requestId` while it waits for an
 * admin's confirmation: its live entries are withdrawn, a Vertretung's
 * blocks of the day go (deleteVertretungBlocksOfRequest), and the request is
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
  if (!indirect && request.matchedChildId) {
    await deleteVertretungBlocksOfRequest(db, {
      childId: request.matchedChildId,
      substituteUserId: request.substituteUserId,
      date: request.date,
      exceptRequestId: requestId,
    });
  }
  await recordAudit(db, requestAudit("UNMATCHED", actor, request, { reason }));
  return db.pendingVertretungRequest.findUniqueOrThrow({
    where: { id: requestId },
  });
}

/**
 * After an admin deleted the entry `entry`: when it was the last live entry
 * of a request that waits for an admin's confirmation, the match is taken
 * back (undoUncheckedMatch), so the request is open again in Handlungsbedarf
 * and its blocks go, instead of waiting for a confirmation of an entry that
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
