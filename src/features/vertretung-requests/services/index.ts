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

/** Runs several of the writes below as one transaction. */
export function runInTransaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
  return prisma.$transaction(fn);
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
  const { requestId, ...fields } = args;
  return withTransaction(db, async (tx) => {
    const event = await tx.event.create({
      data: { ...fields, type: EventType.INDIRECT, deleted: false },
    });
    await recordAudit(
      tx,
      entryAudit("ENTRY_CREATED", actor, event, { requestId }),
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
}) {
  // ChildVertretung is keyed by SchoolAssistantProfile; the caller passes the
  // logged-in Schulbegleiter's User id, which we reach via the profile relation.
  return prisma.childVertretung.findFirst({
    where: {
      childId: args.childId,
      date: args.date,
      substituteProfile: { userId: args.substituteUserId },
    },
    select: { id: true },
  });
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
  const { requestId, ...fields } = args;
  return withTransaction(db, async (tx) => {
    const event = await tx.event.create({
      data: { ...fields, type: EventType.WORK, deleted: false },
    });
    await recordAudit(
      tx,
      entryAudit("ENTRY_CREATED", actor, event, requestId ? { requestId } : {}),
    );
    return event;
  });
}

// The most corrections of one entry the undo follows (see below). Every step
// is an admin correcting a version the Schulbegleiter had already confirmed,
// so real chains are a few steps long. A longer one means the data is not
// what this code expects, and the undo refuses instead of guessing.
export const MAX_VERTRETUNG_CORRECTIONS = 50;

// Undoing a Vertretung withdraws the entry that belongs to it, and nothing
// else: the Schulbegleiter may have other entries for the same child on the
// same day, and those stay. The Vertretung's entry is the one signed with the
// request's signature (both paths that create it reuse the request's
// signatureKey). An admin's correction of a signed entry soft-deletes it and
// creates a new version pointing at it through replacesEventId; once the
// Schulbegleiter confirms that version, the next correction points at it in
// turn. So the corrections are followed from the signed original to the
// newest version. Returns every version that is still active, which is what
// the undo withdraws. Versions that an admin moved to another Schulbegleiter
// are theirs now and are not followed.
export async function findVertretungEntryVersions(
  args: {
    userId: string;
    childId: string;
    signatureKey: string;
  },
  db: Db = prisma,
) {
  const scope = {
    userId: args.userId,
    childId: args.childId,
    type: EventType.WORK,
  };
  const signed = await db.event.findMany({
    where: { ...scope, signatureKey: args.signatureKey },
    select: { id: true },
  });
  if (signed.length === 0) return [];
  const versionIds = new Set(signed.map((e) => e.id));
  // Breadth-first, one step of corrections per query. Ids already seen are
  // dropped, so a loop in the links ends the walk instead of repeating it.
  let frontier = [...versionIds];
  for (let step = 0; frontier.length > 0; step++) {
    const corrections = await db.event.findMany({
      where: { ...scope, replacesEventId: { in: frontier } },
      select: { id: true },
    });
    frontier = corrections.map((e) => e.id).filter((id) => !versionIds.has(id));
    if (frontier.length > 0 && step === MAX_VERTRETUNG_CORRECTIONS) {
      throw new UserError(
        "Diese Vertretung wurde zu oft korrigiert und kann nicht automatisch gelöscht werden. Bitte wende dich an die Verwaltung.",
      );
    }
    for (const id of frontier) versionIds.add(id);
  }
  return db.event.findMany({
    where: { id: { in: [...versionIds] }, deleted: false },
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
// teacher (a monthly report exists for them), oldest first.
export async function findHandedOverMonths(
  userId: string,
  months: { year: number; month: number }[],
  db: Db = prisma,
) {
  if (months.length === 0) return [];
  return db.monthlyReport.findMany({
    where: { userId, OR: months },
    select: { year: true, month: true },
    orderBy: [{ year: "asc" }, { month: "asc" }],
  });
}
