import "server-only";

import { prisma, withTransaction, type Db } from "@/lib/prisma";
import {
  EventType,
  PendingRequestKind,
  PendingVertretungStatus,
  type Event,
  type PendingVertretungRequest,
  type Prisma,
} from "@/generated/prisma";
import { UserError } from "@/lib/action-result";
import {
  entryAudit,
  recordAudit,
  requestAudit,
  type AuditActor,
  type AuditDetails,
} from "@/lib/audit";
import {
  findOverlappingEntries as findEntriesOverlapping,
  runInChildrenTransaction,
  type EntrySlot,
} from "@/lib/entry-overlap";
import { findHolidayOfChild as findChildHoliday } from "@/lib/entry-holiday";
import {
  lockHandOver,
  runInHandOverTransaction as runInHandOverLock,
  runInOwnEntryTransaction as runInOwnEntryLocks,
} from "@/lib/month-handover";
import {
  undoUncheckedMatch,
  withdrawEntriesOfRequest,
  withoutUncheckedMatches,
  type UnmatchReason,
} from "@/lib/unchecked-match";
import { CHILD_NAME_ORDER, ENTRY_ORDER } from "@/lib/list-order";
import { byQueueOrder } from "../queue-order";

/** The transaction client the facade hands back to these services. */
export type { Db };

/**
 * Runs several of the writes below as one transaction whose first statement
 * locks the child, as every write of a child's entries that checks the
 * others does (#412, runInChildrenTransaction).
 */
export function runInChildTransaction<T>(
  childId: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return runInChildrenTransaction(prisma, [childId], fn);
}

/**
 * Runs several of the writes below as one transaction whose first statement
 * takes the Schulbegleiter's hand-over lock, which the hand-over of a month
 * takes too (src/lib/month-handover.ts, F11).
 */
export function runInHandOverTransaction<T>(
  userId: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return runInHandOverLock(prisma, userId, fn);
}

/**
 * Runs several of the writes below as one transaction that locks the
 * children, when there are any, as every write of a child's entries does
 * (#412), then the Schulbegleiter's profile and hand-over lock, under which
 * the caller checks that the month is not handed over (#526,
 * src/lib/month-handover.ts): the Schulbegleiter's own Vertretung, and its
 * undo; and an admin's change of a match on submission, which changes the
 * Schulbegleiter's existing entries (#587).
 */
export function runInOwnEntryTransaction<T>(
  userId: string,
  childIds: string | (string | null)[] | null,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  const ids = [childIds].flat().filter((id): id is string => Boolean(id));
  return runInOwnEntryLocks(
    prisma,
    userId,
    ids.length > 0 ? { childIds: ids } : { nowhere: true },
    fn,
  );
}

/**
 * The person's live work and indirect entries for the child on the day that
 * overlap the slot's time, earliest first (src/lib/entry-overlap.ts).
 */
export async function findOverlappingEntries(slot: EntrySlot, db: Db = prisma) {
  return findEntriesOverlapping(db, slot);
}

/**
 * The holiday of the plan of the child's school that covers the day, or null
 * (src/lib/entry-holiday.ts, #424).
 */
export async function findHolidayOfChild(
  childId: string,
  date: Date,
  db: Db = prisma,
) {
  return findChildHoliday(db, childId, date);
}

// The audit record of a request (requestAudit): its structured fields, never
// the typed child name or the note.
async function recordRequestAudit(
  tx: Db,
  what: Parameters<typeof requestAudit>[0],
  actor: AuditActor,
  request: PendingVertretungRequest,
  details: AuditDetails = {},
) {
  await recordAudit(tx, requestAudit(what, actor, request, details));
}

/**
 * Stores a request with its audit record. `createdAt` is when the
 * Schulbegleiter sent it, as the facade took it when the submission arrived:
 * the lists order a day's requests by it (SENT_ORDER, byQueueOrder).
 */
export async function createPendingVertretungRequest(
  data: {
    substituteUserId: string;
    childNameText: string;
    date: Date;
    startTime: string;
    endTime: string;
    signatureKey: string;
    matchedChildId: string | null;
    matchConfidence: number | null;
    status: PendingVertretungStatus;
    createdAt: Date;
    kind?: PendingRequestKind;
    note?: string | null;
    awaitingAdminCheck?: boolean;
  },
  actor: AuditActor,
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const request = await tx.pendingVertretungRequest.create({ data });
    await recordRequestAudit(tx, "CREATED", actor, request);
    return request;
  });
}

/**
 * What the admin's list of a kind shows, in its order (byQueueOrder): every
 * open request, and every request matched to a child on submission that
 * waits for an admin's confirmation (with the child it was matched to). Only
 * the fields the list shows, and when each was sent.
 */
export async function listQueueRequests(kind: PendingRequestKind) {
  return prisma.pendingVertretungRequest.findMany({
    where: {
      kind,
      OR: [
        { status: PendingVertretungStatus.PENDING },
        { awaitingAdminCheck: true },
      ],
    },
    select: {
      id: true,
      status: true,
      awaitingAdminCheck: true,
      childNameText: true,
      date: true,
      startTime: true,
      endTime: true,
      note: true,
      matchedChildId: true,
      createdAt: true,
      substituteUser: { select: { name: true } },
    },
    orderBy: [
      { date: "asc" },
      { startTime: "asc" },
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });
}

export async function findRequestById(id: string) {
  return prisma.pendingVertretungRequest.findUnique({ where: { id } });
}

// Only a PENDING request changes state; a second, concurrent decision finds
// none and rolls its transaction back instead of creating a second entry.
async function decidePendingRequest(
  tx: Db,
  id: string,
  data: {
    status: PendingVertretungStatus;
    resolvedChildId?: string;
    resolvedByUserId: string;
  },
) {
  const { count } = await tx.pendingVertretungRequest.updateMany({
    where: { id, status: PendingVertretungStatus.PENDING },
    data: { ...data, resolvedAt: new Date() },
  });
  if (count === 0) {
    throw new UserError("Dieser Antrag wurde bereits bearbeitet.");
  }
  return tx.pendingVertretungRequest.findUniqueOrThrow({ where: { id } });
}

export async function resolveRequest(
  id: string,
  resolvedChildId: string,
  actor: AuditActor,
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const request = await decidePendingRequest(tx, id, {
      status: PendingVertretungStatus.RESOLVED,
      resolvedChildId,
      resolvedByUserId: actor.userId,
    });
    await recordRequestAudit(tx, "RESOLVED", actor, request);
    return request;
  });
}

export async function rejectRequest(id: string, actor: AuditActor, db?: Db) {
  return withTransaction(db, async (tx) => {
    const request = await decidePendingRequest(tx, id, {
      status: PendingVertretungStatus.REJECTED,
      resolvedByUserId: actor.userId,
    });
    await recordRequestAudit(tx, "REJECTED", actor, request);
    return request;
  });
}

export async function countPendingRequests(
  kind: PendingRequestKind = PendingRequestKind.VERTRETUNG,
) {
  return prisma.pendingVertretungRequest.count({
    where: { status: PendingVertretungStatus.PENDING, kind },
  });
}

export async function insertIndirectWorkEvent(
  args: {
    childId: string;
    userId: string;
    date: Date;
    startTime: string;
    endTime: string;
    signatureKey: string;
    note: string;
    requestId: string;
  },
  actor: AuditActor,
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const event = await tx.event.create({
      data: { ...args, type: EventType.INDIRECT, deleted: false },
    });
    await recordAudit(
      tx,
      entryAudit("ENTRY_CREATED", actor, event, { requestId: args.requestId }),
    );
    return event;
  });
}

/**
 * Requests by day, and on a day in the order they were sent (`createdAt`,
 * createPendingVertretungRequest).
 */
const SENT_ORDER = [
  { date: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.PendingVertretungRequestOrderByWithRelationInput[];

export async function listRequestsForUser(
  substituteUserId: string,
  from: Date,
  to: Date,
) {
  return prisma.pendingVertretungRequest.findMany({
    where: {
      substituteUserId,
      kind: PendingRequestKind.VERTRETUNG,
      status: {
        in: [PendingVertretungStatus.PENDING, PendingVertretungStatus.RESOLVED],
      },
      date: { gte: from, lt: to },
    },
    orderBy: SENT_ORDER,
  });
}

// Open, and matched on submission but not yet checked by an admin: the
// Schulbegleiter sees both alike, as waiting for the admin.
export async function listIndirectRequestsForUser(
  substituteUserId: string,
  from: Date,
  to: Date,
) {
  return prisma.pendingVertretungRequest.findMany({
    where: {
      substituteUserId,
      kind: PendingRequestKind.INDIRECT,
      OR: [
        { status: PendingVertretungStatus.PENDING },
        { awaitingAdminCheck: true },
      ],
      date: { gte: from, lt: to },
    },
    orderBy: SENT_ORDER,
  });
}

/**
 * The Schulbegleiter's requests that were matched to a child on submission
 * and wait for an admin's check, any day: what their own views leave out
 * until then (the entries linked to them).
 */
export async function listUncheckedMatchesForUser(
  substituteUserId: string,
  db: Db = prisma,
) {
  return db.pendingVertretungRequest.findMany({
    where: { substituteUserId, awaitingAdminCheck: true },
    select: { id: true, kind: true, matchedChildId: true, date: true },
  });
}

/**
 * What tells two children apart in the admin's lists and in the child picker
 * of Handlungsbedarf: the name, the school, the cost bearer, the pool (if
 * any) and the versions of its Zuweisungen, for the regular Schulbegleiter.
 * Nothing else of the child: no notes, no Bescheid.
 */
const CHILD_OPTION = {
  id: true,
  firstName: true,
  lastName: true,
  school: { select: { name: true } },
  kostentraeger: { select: { name: true } },
  pool: { select: { name: true } },
  assignmentPlans: {
    select: {
      id: true,
      weekday: true,
      validFrom: true,
      blocks: { select: { startTime: true, endTime: true } },
      profile: { select: { id: true, name: true } },
    },
    orderBy: [{ profile: { name: "asc" } }, { id: "asc" }],
  },
} satisfies Prisma.ChildSelect;

/**
 * The children the ids name (every child without them), by last and first
 * name, two of the same name in the order they were made (CHILD_NAME_ORDER),
 * with what tells them apart (CHILD_OPTION).
 */
export async function listChildOptions(childIds?: string[]) {
  return prisma.child.findMany({
    where: childIds ? { id: { in: [...new Set(childIds)] } } : undefined,
    select: CHILD_OPTION,
    orderBy: CHILD_NAME_ORDER,
  });
}

/**
 * An admin's confirmation in Handlungsbedarf: each request matched on
 * submission that still waits is marked as checked and recorded. The others
 * are left alone. Returns how many were confirmed.
 *
 * The transaction first locks the hand-over row of every Schulbegleiter
 * involved (lockHandOver, by primary key, in a fixed order), whose ids are
 * read before it: every write of their entries and requests takes that row
 * before those rows (src/lib/month-handover.ts), and so does deleting them,
 * whose cascade reaches the requests.
 */
export async function markChecked(requestIds: string[], actor: AuditActor) {
  const owners = await prisma.pendingVertretungRequest.findMany({
    where: { id: { in: requestIds } },
    select: { substituteUserId: true },
  });
  const userIds = [...new Set(owners.map((r) => r.substituteUserId))].sort();
  return prisma.$transaction(async (tx) => {
    for (const userId of userIds) await lockHandOver(tx, userId);
    const requests = await tx.pendingVertretungRequest.findMany({
      where: { id: { in: requestIds }, awaitingAdminCheck: true },
    });
    if (requests.length === 0) return 0;
    const { count: checked } = await tx.pendingVertretungRequest.updateMany({
      where: {
        id: { in: requests.map((r) => r.id) },
        awaitingAdminCheck: true,
      },
      data: { awaitingAdminCheck: false },
    });
    // Another admin's check at the same moment: only one of them records it.
    if (checked !== requests.length) {
      throw new UserError(
        "Diese Zuordnungen wurden gerade bestätigt, geändert oder zurückgezogen. Bitte laden Sie die Seite neu.",
      );
    }
    // Recorded in the order of the admin's list.
    await recordAudit(
      tx,
      [...requests]
        .sort(byQueueOrder)
        .map((request) => requestAudit("CHECKED", actor, request)),
    );
    return requests.length;
  });
}

// The Schulbegleiter withdraws their own open request. The audit record keeps
// the request's structured fields.
export async function deleteOwnRequest(id: string, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
    const request = await tx.pendingVertretungRequest.findUnique({
      where: { id },
    });
    if (!request) throw new UserError("Antrag nicht gefunden.");
    if (request.substituteUserId !== actor.userId) {
      throw new UserError("Keine Berechtigung.");
    }
    if (request.status !== PendingVertretungStatus.PENDING) {
      throw new UserError("Nur offene Anträge können gelöscht werden.");
    }
    await tx.pendingVertretungRequest.delete({ where: { id } });
    await recordRequestAudit(tx, "WITHDRAWN", actor, request);
  });
}

export async function deletePendingVertretungRequestById(
  id: string,
  actor: AuditActor,
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const request = await tx.pendingVertretungRequest.delete({
      where: { id },
    });
    await recordRequestAudit(tx, "WITHDRAWN", actor, request);
    return request;
  });
}

/**
 * The Vertretungen planned for the Schulbegleiter on the day, each with its
 * child's name: the children their own day view shows them that day. One
 * without times takes all of the replaced person's time. A Vertretung they
 * reported by a typed name is no planned one: only its entry records it.
 */
export async function listPlannedVertretungen(args: {
  substituteUserId: string;
  date: Date;
}) {
  // A Vertretung is keyed by SchoolAssistantProfile; the caller passes the
  // logged-in Schulbegleiter's User id, which we reach via the profile relation.
  return prisma.vertretung.findMany({
    where: {
      date: args.date,
      substituteProfile: { userId: args.substituteUserId },
    },
    select: {
      childId: true,
      startTime: true,
      endTime: true,
      child: { select: { firstName: true, lastName: true } },
    },
  });
}

/**
 * The children of the Vertretungen the Schulbegleiter reported themselves on
 * the day: their live work entries linked to a request. A child matched on
 * submission that an admin has not checked yet is left out, as their day
 * view leaves it out.
 */
export async function listOwnReportedChildren(args: {
  substituteUserId: string;
  date: Date;
}) {
  const entries = await prisma.event.findMany({
    where: {
      userId: args.substituteUserId,
      date: args.date,
      type: EventType.WORK,
      deleted: false,
      requestId: { not: null },
    },
    select: {
      requestId: true,
      child: { select: { id: true, firstName: true, lastName: true } },
    },
  });
  return (await withoutUncheckedMatches(prisma, entries)).flatMap(
    (e) => e.child ?? [],
  );
}

/**
 * An admin takes back the match of a request that waits for a confirmation
 * (src/lib/unchecked-match.ts): its entries go, and it is open
 * again, without a child. Returns it, or null when it waits for none.
 */
export async function undoMatch(
  requestId: string,
  actor: AuditActor,
  reason: UnmatchReason,
  db: Db,
) {
  return undoUncheckedMatch(db, requestId, actor, reason);
}

/**
 * The Schulbegleiter's Zuweisungen that can be in effect from `from` to `to`
 * (inclusive), with the children's names. Resolution happens in the facade.
 */
export async function findOwnAssignmentSources(
  substituteUserId: string,
  from: Date,
  to: Date,
) {
  const child = { select: { id: true, firstName: true, lastName: true } };
  const profile = { userId: substituteUserId };
  const [plans, days] = await Promise.all([
    prisma.assignmentPlan.findMany({
      where: { profile, validFrom: { lte: to } },
      include: { blocks: true, child },
    }),
    prisma.assignmentDay.findMany({
      where: { profile, date: { gte: from, lte: to } },
      include: { blocks: true, child },
    }),
  ]);
  return { plans, days };
}

export async function insertVertretungWorkEvent(
  args: {
    childId: string;
    userId: string;
    date: Date;
    startTime: string;
    endTime: string;
    signatureKey: string;
    requestId?: string;
  },
  actor: AuditActor,
  db?: Db,
) {
  const { requestId } = args;
  return withTransaction(db, async (tx) => {
    // The request's id links the entry to it (Event.requestId); undoing the
    // Vertretung finds the entry by it.
    const event = await tx.event.create({
      data: { ...args, type: EventType.WORK, deleted: false },
    });
    await recordAudit(
      tx,
      entryAudit("ENTRY_CREATED", actor, event, requestId ? { requestId } : {}),
    );
    return event;
  });
}

// Undoing a Vertretung withdraws the entries that belong to it, and nothing
// else: the Schulbegleiter may have other entries for the same child on the
// same day, and those stay. The entries that belong to it carry its request's
// id (Event.requestId): the entry created from the request, and every admin
// correction of it, however often it was corrected, restored or confirmed.
// Returns the ones that are still active, which is what the undo withdraws.
// Versions that an admin moved to another Schulbegleiter (refused since
// 2026-12-21; old data still has them) carry the id too, but are theirs now
// and stay.
export async function findVertretungEntryVersions(
  args: { userId: string; requestId: string; type?: EventType },
  db: Db = prisma,
) {
  return db.event.findMany({
    where: {
      requestId: args.requestId,
      userId: args.userId,
      type: args.type ?? EventType.WORK,
      deleted: false,
    },
    orderBy: ENTRY_ORDER,
  });
}

// Withdrawn entries are soft-deleted like every other withdrawn entry, so
// they stay on record for the audit log (src/lib/unchecked-match.ts).
export async function softDeleteVertretungWorkEvents(
  events: Event[],
  requestId: string,
  actor: AuditActor,
  db?: Db,
  reason = "vertretung-withdrawn",
) {
  if (events.length === 0) return 0;
  return withTransaction(db, (tx) =>
    withdrawEntriesOfRequest(tx, events, requestId, actor, reason),
  );
}

// The given months that the Schulbegleiter has already handed over to the
// teacher (a monthly report exists for them), oldest first. The undo always
// passes at least the Vertretung's own month.
export async function findHandedOverMonths(
  userId: string,
  months: { year: number; month: number }[],
  db: Db = prisma,
) {
  return db.monthlyReport.findMany({
    where: { userId, OR: months },
    select: { year: true, month: true },
    orderBy: [{ year: "asc" }, { month: "asc" }],
  });
}

// ----- Data-subject export (Art. 15/20 DSGVO) ------------------------------

/** Every Vertretung and indirect-service request a user submitted. */
export async function listAllRequestsForUserDataExport(
  substituteUserId: string,
) {
  return prisma.pendingVertretungRequest.findMany({
    where: { substituteUserId },
    select: {
      id: true,
      kind: true,
      childNameText: true,
      date: true,
      startTime: true,
      endTime: true,
      note: true,
      status: true,
      signatureKey: true,
      createdAt: true,
      resolvedAt: true,
      resolvedChild: { select: { firstName: true, lastName: true } },
    },
    orderBy: SENT_ORDER,
  });
}

/**
 * The requests matched to a child: automatically on submission
 * (`matchedChildId`) or by an admin (`resolvedChildId`). Requests whose typed
 * name was never matched are not attributed to any child.
 */
export async function listRequestsForChildDataExport(childId: string) {
  return prisma.pendingVertretungRequest.findMany({
    where: { OR: [{ matchedChildId: childId }, { resolvedChildId: childId }] },
    select: {
      id: true,
      kind: true,
      childNameText: true,
      date: true,
      startTime: true,
      endTime: true,
      note: true,
      status: true,
      createdAt: true,
      resolvedAt: true,
      substituteUser: { select: { name: true } },
    },
    orderBy: SENT_ORDER,
  });
}
