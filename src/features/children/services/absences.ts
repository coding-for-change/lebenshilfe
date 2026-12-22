import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import type { ChildAbsence } from "@/generated/prisma/client";
import { recordAudit, type AuditActor } from "@/lib/audit";
import { formatIsoDateUtc } from "@/lib/utils";

export async function listAbsencesForChild(childId: string) {
  return prisma.childAbsence.findMany({
    where: { childId },
    orderBy: { date: "desc" },
  });
}

export async function listAbsencesForChildrenInRange(
  childIds: string[],
  from: Date,
  to: Date,
) {
  if (childIds.length === 0) return [];
  return prisma.childAbsence.findMany({
    where: {
      childId: { in: childIds },
      date: { gte: from, lte: to },
    },
    orderBy: { date: "asc" },
  });
}

export async function findAbsenceById(id: string, db: Db = prisma) {
  return db.childAbsence.findUnique({ where: { id } });
}

export async function findAbsenceByIdAndCreator(
  id: string,
  createdByUserId: string,
) {
  return prisma.childAbsence.findFirst({
    where: { id, createdByUserId },
  });
}

/** The unique index on (childId, date), as its migration named it. */
const CHILD_DATE_INDEX = "child_absence_childId_date_key";

/**
 * Whether `error` is the database refusing a second sick day for the same
 * child and date: Prisma's code P2002, on the (childId, date) index when the
 * error names one. Prisma 7 names it in
 * `meta.driverAdapterError.cause.constraint.index`, as MySQL reports it
 * (tests/db/prisma-errors.test.ts). Read from the code, not with
 * `instanceof`: in `next dev` the error can come from another copy of the
 * generated client than the one this file would import. Without an index it
 * can only be that one: the table's only other unique key is its generated
 * id.
 */
function isDuplicateChildDate(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, meta } = error as {
    code?: unknown;
    meta?: {
      driverAdapterError?: { cause?: { constraint?: { index?: unknown } } };
    };
  };
  if (code !== "P2002") return false;
  const index = meta?.driverAdapterError?.cause?.constraint?.index;
  return index === undefined || index === CHILD_DATE_INDEX;
}

/**
 * Stores a sick day, or returns null and changes nothing when the child
 * already has one on that date. The unique index on (childId, date) decides,
 * so two reports at the same moment can't both be stored.
 */
export async function createAbsenceIfNone(data: {
  childId: string;
  date: Date;
  note: string | null;
  createdByUserId: string | null;
}) {
  try {
    return await prisma.childAbsence.create({ data });
  } catch (error) {
    if (isDuplicateChildDate(error)) return null;
    throw error;
  }
}

export async function deleteAbsenceById(id: string) {
  await prisma.childAbsence.delete({ where: { id } });
}

/** Runs `fn` in one transaction (an admin's change of a sick day's note). */
export async function runInAbsenceTransaction<T>(
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(fn);
}

/** Whether a note has text; its content never goes into the audit log. */
function hasNote(note: string | null): boolean {
  return note !== null && note.trim() !== "";
}

/**
 * An admin's change of the note of the sick day `existing`, read in the
 * transaction `tx` (runInAbsenceTransaction, taken by the facade). The write
 * claims the row on `version`, the sick day as the admin's dialog showed it
 * (its `updatedAt`, entryVersion): if it changed since, also at this very
 * moment, nothing changes and null comes back. The change is recorded in the
 * same transaction: who, the sick day and its child, its date, and the note
 * only as changed and as present before and after, never its text (health
 * data, src/lib/audit.ts).
 */
export async function updateAbsenceNote(
  existing: ChildAbsence,
  note: string | null,
  version: Date,
  actor: AuditActor,
  tx: Db,
) {
  const { count } = await tx.childAbsence.updateMany({
    where: { id: existing.id, updatedAt: version },
    data: { note },
  });
  if (count === 0) return null;
  const updated = await tx.childAbsence.findUniqueOrThrow({
    where: { id: existing.id },
  });
  await recordAudit(tx, {
    actor,
    action: "CHILD_ABSENCE_NOTE_UPDATED",
    objectType: "ChildAbsence",
    objectId: existing.id,
    childId: existing.childId,
    details: {
      date: formatIsoDateUtc(existing.date),
      hadNote: hasNote(existing.note),
      hasNote: hasNote(updated.note),
      changedWithoutContent: ["note"],
    },
  });
  return updated;
}
