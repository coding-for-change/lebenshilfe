import "server-only";

import { prisma } from "@/lib/prisma";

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

export async function findAbsenceById(id: string) {
  return prisma.childAbsence.findUnique({ where: { id } });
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
 * error names one (on MySQL its `meta.target` is the index name). Read from
 * the code, not with `instanceof`: in `next dev` the error can come from
 * another copy of the generated client than the one this file would import.
 * Without a target it can only be that index: the table's only other unique
 * key is its generated id.
 */
function isDuplicateChildDate(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, meta } = error as {
    code?: unknown;
    meta?: { target?: unknown };
  };
  if (code !== "P2002") return false;
  return meta?.target === undefined || meta.target === CHILD_DATE_INDEX;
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
