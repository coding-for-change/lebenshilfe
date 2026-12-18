import { prisma } from "@/lib/prisma";
import { EventType, type Prisma } from "@/generated/prisma";
import { UserError } from "@/lib/action-result";
import { deleteObjects } from "@/lib/storage";
import { isBilledEntryType } from "../billed-entries";
import {
  entryAudit,
  entryChanges,
  recordAudit,
  type AuditActor,
} from "@/lib/audit";
import type { WorkEventInput, UpdateWorkEventInput } from "../schemas";

export type ChildWorkEvent = Prisma.EventGetPayload<{
  include: { user: true };
}>;

export async function listWorkEventsForChild(
  childId: string,
  range?: { from: Date; to: Date },
  order: Prisma.SortOrder = "desc",
): Promise<ChildWorkEvent[]> {
  return prisma.event.findMany({
    where: {
      childId,
      type: { in: [EventType.WORK, EventType.INDIRECT] },
      // `range` bounds the query to one month (or one year for "Alle") so the
      // history view never loads a child's entire event history at once.
      ...(range ? { date: { gte: range.from, lt: range.to } } : {}),
    },
    include: { user: true },
    orderBy: [{ date: order }, { createdAt: order }],
  });
}

/**
 * Earliest and latest work/indirect event dates for a child, or null when the
 * child has none. Drives the history period picker's year range and its
 * default selection (most recent month with data) without loading every row.
 */
export async function getEventDateBoundsForChild(
  childId: string,
): Promise<{ earliest: Date; latest: Date } | null> {
  const { _min, _max } = await prisma.event.aggregate({
    where: {
      childId,
      type: { in: [EventType.WORK, EventType.INDIRECT] },
    },
    _min: { date: true },
    _max: { date: true },
  });
  if (!_min.date || !_max.date) return null;
  return { earliest: _min.date, latest: _max.date };
}

export async function createWorkEventAsAdmin(
  input: WorkEventInput,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const event = await tx.event.create({
      data: {
        childId: input.childId,
        userId: input.userId,
        type: EventType.WORK,
        date: new Date(`${input.date}T00:00:00.000Z`),
        startTime: input.startTime,
        endTime: input.endTime,
        note: input.note ?? null,
      },
    });
    await recordAudit(tx, entryAudit("ENTRY_CREATED", actor, event));
    return event;
  });
}

export async function updateWorkEventAsAdmin(
  id: string,
  input: UpdateWorkEventInput,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.event.findUniqueOrThrow({ where: { id } });
    // we care about what the original event looks like, not what admins moved around.
    if (existing.signatureKey) {
      await tx.event.update({
        where: { id },
        data: { deleted: true },
      });

      const replacement = await tx.event.create({
        data: {
          childId: existing.childId,
          userId: input.userId ?? existing.userId,
          type: existing.type,
          date: input.date
            ? new Date(`${input.date}T00:00:00.000Z`)
            : existing.date,
          startTime:
            input.startTime !== undefined
              ? input.startTime
              : existing.startTime,
          endTime:
            input.endTime !== undefined ? input.endTime : existing.endTime,
          note: input.note !== undefined ? input.note : existing.note,
          signatureKey: null,
          deleted: false,
          replacesEventId: existing.id,
          // A version of a Vertretung's entry stays linked to its request, so
          // undoing the Vertretung withdraws the correction too.
          requestId: existing.requestId,
        },
      });
      await recordAudit(tx, [
        entryAudit("ENTRY_UPDATED", actor, existing, {
          mode: "replaced",
          replacementEventId: replacement.id,
          ...entryChanges(existing, replacement),
        }),
        entryAudit("ENTRY_CREATED", actor, replacement),
      ]);
      return replacement;
    }

    // An unsigned entry (created or corrected by an admin) is changed in
    // place; the audit record keeps the old values of the structured fields.
    const updated = await tx.event.update({
      where: { id },
      data: {
        userId: input.userId ?? undefined,
        date: input.date ? new Date(`${input.date}T00:00:00.000Z`) : undefined,
        startTime: input.startTime !== undefined ? input.startTime : undefined,
        endTime: input.endTime !== undefined ? input.endTime : undefined,
        note: input.note !== undefined ? input.note : undefined,
      },
    });
    await recordAudit(
      tx,
      entryAudit("ENTRY_UPDATED", actor, existing, {
        mode: "in-place",
        ...entryChanges(existing, updated),
      }),
    );
    return updated;
  });
}

// Every delete by an admin is a soft delete, signed or not: the row stays (and
// shows as deleted in the child's history, where it can be restored), so the
// audit log never points at an entry that is gone and a deleted entry keeps
// its full content, the note included (issue #81).
export async function deleteWorkEventAsAdmin(id: string, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.event.findUniqueOrThrow({ where: { id } });
    if (existing.deleted) return;
    await tx.event.update({ where: { id }, data: { deleted: true } });
    await recordAudit(
      tx,
      entryAudit("ENTRY_DELETED", actor, existing, { mode: "soft" }),
    );
  });
}

/**
 * Brings a deleted entry back. A billed entry (work, indirect) comes back
 * without its signature: a signed entry the Schulbegleiter withdrew and then
 * entered again would otherwise be billed twice. Like an admin's correction,
 * it is billed only after the Schulbegleiter confirms it with a new signature
 * (`signWorkEvents`). An entry that is never billed (a sick day) keeps its
 * signature. Returns the restored entry and the storage key of the signature
 * it lost (null if none), so the caller can remove the file once nothing else
 * points at it.
 */
export async function restoreWorkEventAsAdmin(id: string, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
    const target = await tx.event.findUniqueOrThrow({ where: { id } });
    const removedSignatureKey = isBilledEntryType(target.type)
      ? target.signatureKey
      : null;

    // Claims the row: a live entry is never "restored", which would strip its
    // signature, and of two restores sent at once only the first goes through.
    const { count } = await tx.event.updateMany({
      where: { id, deleted: true },
      data: removedSignatureKey
        ? { deleted: false, signatureKey: null }
        : { deleted: false },
    });
    if (count === 0) {
      throw new UserError("Dieser Eintrag ist nicht gelöscht.");
    }

    // Undoing an edit: the unsigned replacement that was created when this row
    // was soft-deleted leaves the calendar too, otherwise both versions would
    // appear. It is soft-deleted as well, so it stays on record.
    const replacements = await tx.event.findMany({
      where: { replacesEventId: id, signatureKey: null, deleted: false },
    });
    if (replacements.length > 0) {
      await tx.event.updateMany({
        where: { id: { in: replacements.map((r) => r.id) } },
        data: { deleted: true },
      });
    }

    // Restoring a deleted replacement re-applies its edit: the original it
    // replaced leaves the calendar again, so the entry is never counted twice.
    const original = target.replacesEventId
      ? await tx.event.findUnique({ where: { id: target.replacesEventId } })
      : null;
    const superseded = original && !original.deleted ? original : null;
    if (superseded) {
      await tx.event.update({
        where: { id: superseded.id },
        data: { deleted: true },
      });
    }

    const restored = await tx.event.findUniqueOrThrow({ where: { id } });
    await recordAudit(tx, [
      entryAudit("ENTRY_RESTORED", actor, restored, {
        signatureRemoved: removedSignatureKey !== null,
      }),
      ...replacements.map((r) =>
        entryAudit("ENTRY_DELETED", actor, r, {
          mode: "soft",
          reason: "original-restored",
          originalEventId: id,
        }),
      ),
      ...(superseded
        ? [
            entryAudit("ENTRY_DELETED", actor, superseded, {
              mode: "soft",
              reason: "replacement-restored",
              replacementEventId: id,
            }),
          ]
        : []),
    ]);
    return { restored, removedSignatureKey };
  });
}

/**
 * How many rows still point at a signature image. One image can sign several
 * entries (one per child, or one confirmation for several entries), and a
 * Vertretung or indirect-service request shares its image with its entry.
 */
export async function countSignatureKeyReferences(key: string) {
  const [events, requests, reports] = await Promise.all([
    prisma.event.count({ where: { signatureKey: key } }),
    prisma.pendingVertretungRequest.count({ where: { signatureKey: key } }),
    prisma.monthlyReport.count({ where: { supervisorSignatureKey: key } }),
  ]);
  return events + requests + reports;
}

/** Deletes a signature image from storage. Never throws, see deleteObjects. */
export async function deleteSignatureFile(key: string) {
  return deleteObjects([key]);
}

export async function listWorkEventsForChildInRange(
  childId: string,
  from: Date,
  to: Date,
): Promise<ChildWorkEvent[]> {
  return prisma.event.findMany({
    where: {
      childId,
      type: EventType.WORK,
      date: { gte: from, lte: to },
      deleted: false,
    },
    include: { user: true },
    orderBy: { date: "asc" },
  });
}
