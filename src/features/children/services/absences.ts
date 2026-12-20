import "server-only";

import { Prisma } from "@/generated/prisma";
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
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return null;
    }
    throw error;
  }
}

export async function deleteAbsenceById(id: string) {
  await prisma.childAbsence.delete({ where: { id } });
}
