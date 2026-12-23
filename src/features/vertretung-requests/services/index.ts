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
import { insertSharedNameCheck as insertSharedNameMark } from "@/lib/shared-name-check";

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
 * Runs several of the writes below as one transaction that locks the child,
 * when there is one, as every write of a child's entries does (#412), and
 * then the Schulbegleiter's hand-over lock, under which the caller checks
 * that the month is not handed over (#526, src/lib/month-handover.ts): the
 * Schulbegleiter's own Vertretung, and its undo.
 */
export function runInOwnEntryTransaction<T>(
  userId: string,
  childId: string | null,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return runInOwnEntryLocks(
    prisma,
    userId,
    childId ? { childIds: [childId] } : { nowhere: true },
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

type RequestAuditAction =
  | "CREATED"
  | "RESOLVED"
  | "REJECTED"
  | "WITHDRAWN"
  | "CHECKED";

// The audit record of a request. The typed child name and the note are free
// text and stay out of it; the record has the request's structured fields.
async function recordRequestAudit(
  tx: Db,
  what: RequestAuditAction,
  actor: AuditActor,
  request: PendingVertretungRequest,
  details: AuditDetails = {},
) {
  const prefix =
    request.kind === PendingRequestKind.INDIRECT
      ? "INDIRECT_REQUEST"
      : "VERTRETUNG_REQUEST";
  await recordAudit(tx, {
    actor,
    action: `${prefix}_${what}`,
    objectType: "PendingVertretungRequest",
    objectId: request.id,
    childId: request.resolvedChildId ?? request.matchedChildId,
    subjectUserId: request.substituteUserId,
    details: {
      request: {
        kind: request.kind,
        status: request.status,
        date: request.date.toISOString().slice(0, 10),
        startTime: request.startTime,
        endTime: request.endTime,
        matchedChildId: request.matchedChildId,
        resolvedChildId: request.resolvedChildId,
        hasNote: Boolean(request.note && request.note.trim()),
      },
      ...details,
    },
  });
}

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

export async function listPendingRequests(
  kind: PendingRequestKind = PendingRequestKind.VERTRETUNG,
) {
  return prisma.pendingVertretungRequest.findMany({
    where: { status: PendingVertretungStatus.PENDING, kind },
    include: {
      substituteUser: { select: { id: true, name: true, email: true } },
    },
    orderBy: { date: "asc" },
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
    orderBy: { date: "asc" },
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
    orderBy: { date: "asc" },
  });
}

/**
 * The Schulbegleiter's requests that were matched to a child on submission
 * and wait for an admin's check, any day: what their own views leave out
 * until then (the entries linked to them, a Vertretung's blocks).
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
 * What "Zu prüfen" shows of the child an entry was saved on, for the admin to
 * check it against: the name, the school and the regular Schulbegleiter (one
 * name per Zuweisung), as the child picker of the queues shows them.
 */
const CHILD_TO_CHECK = {
  id: true,
  firstName: true,
  lastName: true,
  school: { select: { name: true } },
  assignments: { select: { profile: { select: { name: true } } } },
} satisfies Prisma.ChildSelect;

async function listChildrenToCheck(childIds: string[]) {
  const children = await prisma.child.findMany({
    where: { id: { in: [...new Set(childIds)] } },
    select: CHILD_TO_CHECK,
  });
  return new Map(children.map((c) => [c.id, c]));
}

/**
 * Every request matched to a child on submission that waits for an admin's
 * check, by date, with who sent it and the child it was matched to (null
 * when the child was deleted since). Only what "Zu prüfen" shows.
 */
export async function listRequestsAwaitingCheck() {
  const requests = await prisma.pendingVertretungRequest.findMany({
    where: { awaitingAdminCheck: true },
    select: {
      id: true,
      kind: true,
      date: true,
      startTime: true,
      endTime: true,
      note: true,
      matchedChildId: true,
      substituteUser: { select: { name: true } },
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });
  const children = await listChildrenToCheck(
    requests.flatMap((r) => r.matchedChildId ?? []),
  );
  return requests.map((r) => ({
    ...r,
    matchedChild: (r.matchedChildId && children.get(r.matchedChildId)) || null,
  }));
}

/**
 * Every entry with a shared-name note that waits for an admin's check
 * (SharedNameCheck), by date, with who saved it and the child it was saved
 * on (null when the child was deleted since). An entry that is no longer
 * live (withdrawn, deleted, or replaced by an admin's correction) is left
 * out. Only what "Zu prüfen" shows.
 */
export async function listSharedNameChecks() {
  const marks = await prisma.sharedNameCheck.findMany({
    where: { event: { deleted: false } },
    select: {
      id: true,
      event: {
        select: {
          type: true,
          date: true,
          startTime: true,
          endTime: true,
          note: true,
          childId: true,
          user: { select: { name: true } },
        },
      },
    },
    orderBy: [{ event: { date: "asc" } }, { createdAt: "asc" }],
  });
  const children = await listChildrenToCheck(
    marks.flatMap((m) => m.event.childId ?? []),
  );
  return marks.map((m) => ({
    ...m,
    child: (m.event.childId && children.get(m.event.childId)) || null,
  }));
}

/**
 * Notes an entry for "Zu prüfen": another child has the name it was typed
 * with (src/lib/shared-name-check.ts). In the caller's transaction, the one
 * that writes the entry.
 */
export async function insertSharedNameCheck(eventId: string, db: Db) {
  await insertSharedNameMark(db, eventId);
}

/** The fields of an entry its audit record holds (entryAudit). */
const AUDITED_EVENT = {
  id: true,
  type: true,
  date: true,
  startTime: true,
  endTime: true,
  childId: true,
  poolId: true,
  userId: true,
  signatureKey: true,
  note: true,
  replacesEventId: true,
} satisfies Prisma.EventSelect;

/**
 * An admin's check in "Zu prüfen": each request matched on submission that
 * still waits is marked as checked, and each shared-name note of a live
 * entry is deleted; each is recorded. The others are left alone. Returns how
 * many were checked.
 *
 * The transaction first locks the hand-over row of every Schulbegleiter
 * involved (lockHandOver, by primary key, in a fixed order), whose ids are
 * read before it: every write of their entries and requests takes that row
 * before those rows (src/lib/month-handover.ts), and so does deleting them,
 * whose cascade reaches both the requests and the notes.
 */
export async function markChecked(
  items: { requestIds: string[]; sharedNameIds: string[] },
  actor: AuditActor,
) {
  const { requestIds, sharedNameIds } = items;
  const [owners, markOwners] = await Promise.all([
    prisma.pendingVertretungRequest.findMany({
      where: { id: { in: requestIds } },
      select: { substituteUserId: true },
    }),
    prisma.sharedNameCheck.findMany({
      where: { id: { in: sharedNameIds } },
      select: { event: { select: { userId: true } } },
    }),
  ]);
  const userIds = [
    ...new Set([
      ...owners.map((r) => r.substituteUserId),
      ...markOwners.map((m) => m.event.userId),
    ]),
  ].sort();
  return prisma.$transaction(async (tx) => {
    for (const userId of userIds) await lockHandOver(tx, userId);
    // Recorded in the order of the admin's list.
    const requests = await tx.pendingVertretungRequest.findMany({
      where: { id: { in: requestIds }, awaitingAdminCheck: true },
      orderBy: [{ date: "asc" }, { startTime: "asc" }, { createdAt: "asc" }],
    });
    const marks = await tx.sharedNameCheck.findMany({
      where: { id: { in: sharedNameIds }, event: { deleted: false } },
      select: { id: true, event: { select: AUDITED_EVENT } },
      orderBy: [
        { event: { date: "asc" } },
        { event: { startTime: "asc" } },
        { createdAt: "asc" },
      ],
    });
    if (requests.length + marks.length === 0) return 0;
    const { count: checked } = await tx.pendingVertretungRequest.updateMany({
      where: {
        id: { in: requests.map((r) => r.id) },
        awaitingAdminCheck: true,
      },
      data: { awaitingAdminCheck: false },
    });
    const { count: deleted } = await tx.sharedNameCheck.deleteMany({
      where: { id: { in: marks.map((m) => m.id) } },
    });
    // Another admin's check at the same moment: only one of them records it.
    if (checked !== requests.length || deleted !== marks.length) {
      throw new UserError(
        "Diese Einträge wurden gerade geprüft oder zurückgezogen. Bitte laden Sie die Seite neu.",
      );
    }
    for (const request of requests) {
      await recordRequestAudit(tx, "CHECKED", actor, {
        ...request,
        awaitingAdminCheck: false,
      });
    }
    await recordAudit(
      tx,
      marks.map((m) => entryAudit("ENTRY_SHARED_NAME_CHECKED", actor, m.event)),
    );
    return requests.length + marks.length;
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
 * The blocks of the Vertretungen planned for the Schulbegleiter on the day,
 * each with its child's name: the children their own day view shows them
 * that day, and only those. The blocks of a Vertretung matched on
 * submission that an admin has not checked yet are left out, as the day
 * view leaves them out.
 */
export async function listPlannedVertretungBlocks(args: {
  substituteUserId: string;
  date: Date;
}) {
  // ChildVertretung is keyed by SchoolAssistantProfile; the caller passes the
  // logged-in Schulbegleiter's User id, which we reach via the profile relation.
  const [blocks, unchecked] = await Promise.all([
    prisma.childVertretung.findMany({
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
    }),
    prisma.pendingVertretungRequest.findMany({
      where: {
        substituteUserId: args.substituteUserId,
        date: args.date,
        kind: PendingRequestKind.VERTRETUNG,
        awaitingAdminCheck: true,
      },
      select: { matchedChildId: true },
    }),
  ]);
  const hidden = new Set(unchecked.map((r) => r.matchedChildId));
  return blocks.filter((b) => !hidden.has(b.childId));
}

/**
 * Whether another Vertretung request of the Schulbegleiter, besides
 * `exceptId`, stands for the child on the day: assigned by an admin, or
 * matched on submission. Its entry relies on that day's blocks.
 */
export async function hasOtherVertretungRequestForChildDay(
  args: {
    childId: string;
    substituteUserId: string;
    date: Date;
    exceptId: string;
  },
  db: Db = prisma,
) {
  const other = await db.pendingVertretungRequest.findFirst({
    where: {
      id: { not: args.exceptId },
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
  return other !== null;
}

/**
 * The children the Schulbegleiter supports with a Zuweisung, on any weekday,
 * with their names: children their own views show them.
 */
export async function listOwnAssignedChildren(substituteUserId: string) {
  return prisma.child.findMany({
    where: { assignments: { some: { profile: { userId: substituteUserId } } } },
    select: { id: true, firstName: true, lastName: true },
  });
}

/** Whether the Schulbegleiter has Vertretung blocks for the child that day. */
export async function hasVertretungBlocks(
  args: { childId: string; substituteUserId: string; date: Date },
  db: Db = prisma,
) {
  const block = await db.childVertretung.findFirst({
    where: {
      childId: args.childId,
      date: args.date,
      substituteProfile: { userId: args.substituteUserId },
    },
    select: { id: true },
  });
  return block !== null;
}

export async function getScheduleTimeBlocks(childId: string, weekday: number) {
  return prisma.schedule.findMany({
    where: { childId, weekday },
    select: { startTime: true, endTime: true },
  });
}

export async function insertChildVertretungBlocks(
  args: {
    childId: string;
    substituteUserId: string;
    date: Date;
    blocks: { startTime: string; endTime: string }[];
  },
  db?: Db,
) {
  // ChildVertretung is keyed by SchoolAssistantProfile. The submitter is a
  // logged-in Schulbegleiter (a real User), so connect to their profile via the
  // unique userId. createMany cannot use a relation connect, so create the
  // blocks individually within one transaction.
  return withTransaction(db, async (tx) => {
    const created = [];
    for (const b of args.blocks) {
      created.push(
        await tx.childVertretung.create({
          data: {
            child: { connect: { id: args.childId } },
            substituteProfile: { connect: { userId: args.substituteUserId } },
            date: args.date,
            startTime: b.startTime,
            endTime: b.endTime,
          },
        }),
      );
    }
    return created;
  });
}

export async function deleteChildVertretungForSubstitute(
  args: {
    childId: string;
    substituteUserId: string;
    date: Date;
  },
  db: Db = prisma,
) {
  return db.childVertretung.deleteMany({
    where: {
      childId: args.childId,
      substituteProfile: { userId: args.substituteUserId },
      date: args.date,
    },
  });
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
  });
}

// Withdrawn entries are soft-deleted like every other withdrawn entry, so
// they stay on record for the audit log.
export async function softDeleteVertretungWorkEvents(
  events: Event[],
  requestId: string,
  actor: AuditActor,
  db?: Db,
  reason = "vertretung-withdrawn",
) {
  if (events.length === 0) return 0;
  return withTransaction(db, async (tx) => {
    await tx.event.updateMany({
      where: { id: { in: events.map((e) => e.id) } },
      data: { deleted: true },
    });
    await recordAudit(
      tx,
      events.map((event) =>
        entryAudit("ENTRY_DELETED", actor, event, {
          mode: "soft",
          reason,
          requestId,
        }),
      ),
    );
    return events.length;
  });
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
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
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
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });
}
