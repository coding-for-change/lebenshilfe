import "server-only";

import { prisma, withTransaction, type Db } from "@/lib/prisma";
import {
  EventType,
  PendingRequestKind,
  PendingVertretungStatus,
  type Event,
  type PendingVertretungRequest,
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
import { runInHandOverTransaction as runInHandOverLock } from "@/lib/month-handover";

/** The transaction client the facade hands back to these services. */
export type { Db };

/** Runs several of the writes below as one transaction. */
export function runInTransaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
  return prisma.$transaction(fn);
}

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

type RequestAuditAction = "CREATED" | "RESOLVED" | "REJECTED" | "WITHDRAWN";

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

export async function listIndirectRequestsForUser(
  substituteUserId: string,
  from: Date,
  to: Date,
) {
  return prisma.pendingVertretungRequest.findMany({
    where: {
      substituteUserId,
      kind: PendingRequestKind.INDIRECT,
      status: PendingVertretungStatus.PENDING,
      date: { gte: from, lt: to },
    },
    orderBy: { date: "asc" },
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

export async function findExistingVertretungForSubstitute(args: {
  childId: string;
  date: Date;
  substituteUserId: string;
  // When given, only a block that overlaps this time counts.
  overlapping?: { startTime: string; endTime: string };
}) {
  // ChildVertretung is keyed by SchoolAssistantProfile; the caller passes the
  // logged-in Schulbegleiter's User id, which we reach via the profile relation.
  return prisma.childVertretung.findFirst({
    where: {
      childId: args.childId,
      date: args.date,
      substituteProfile: { userId: args.substituteUserId },
      ...(args.overlapping && {
        startTime: { lt: args.overlapping.endTime },
        endTime: { gt: args.overlapping.startTime },
      }),
    },
    select: { id: true },
  });
}

/**
 * Raw Stundenplan data of a child for one date: the weekly plan version in
 * effect (latest `validFrom` <= date) and the date's own Stundenplan, if any.
 * Resolution happens in the facade.
 */
export async function findScheduleSourceForDate(childId: string, date: Date) {
  const [plan, day] = await Promise.all([
    prisma.schedulePlan.findFirst({
      where: { childId, validFrom: { lte: date } },
      orderBy: { validFrom: "desc" },
      include: { blocks: true },
    }),
    prisma.scheduleDay.findUnique({
      where: { childId_date: { childId, date } },
      include: { blocks: true },
    }),
  ]);
  return { plan, day };
}

/**
 * Raw Zuweisung data of a child for one date: the versions that can be in
 * effect then (validFrom <= date) and the date's own changes, per
 * Schulbegleiter with their account. Resolution happens in the facade.
 */
export async function findAssignmentSourcesForDate(
  childId: string,
  date: Date,
) {
  const [plans, days] = await Promise.all([
    prisma.assignmentPlan.findMany({
      where: { childId, validFrom: { lte: date } },
      include: {
        blocks: true,
        profile: { select: { userId: true } },
      },
    }),
    prisma.assignmentDay.findMany({
      where: { childId, date },
      include: {
        blocks: true,
        profile: { select: { userId: true } },
      },
    }),
  ]);
  return { plans, days };
}

export async function insertChildVertretungBlocks(
  args: {
    childId: string;
    substituteUserId: string;
    /** Whom it replaces; null = everyone assigned that day. */
    replacedProfileId: string | null;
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
            ...(args.replacedProfileId
              ? { replacedProfile: { connect: { id: args.replacedProfileId } } }
              : {}),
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
  args: { userId: string; requestId: string },
  db: Db = prisma,
) {
  return db.event.findMany({
    where: {
      requestId: args.requestId,
      userId: args.userId,
      type: EventType.WORK,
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
          reason: "vertretung-withdrawn",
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
