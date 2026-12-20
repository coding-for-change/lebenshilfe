import "server-only";

import { prisma } from "@/lib/prisma";

const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

export async function listVertretungenForChild(childId: string) {
  return prisma.childVertretung.findMany({
    where: { childId },
    include: { substituteProfile: true },
    orderBy: { date: "asc" },
  });
}

export async function listVertretungenForUserAsSubstitute(
  userId: string,
  from: Date,
  to: Date,
) {
  return prisma.childVertretung.findMany({
    where: { substituteProfile: { userId }, date: { gte: from, lt: to } },
    // The substitute only sees the child's name and the Vertretung itself.
    include: {
      child: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          vorviertelstunde: true,
          nachviertelstunde: true,
        },
      },
    },
    orderBy: { date: "asc" },
  });
}

export async function createVertretungBlocks(data: {
  childId: string;
  substituteProfileId: string;
  date: Date;
  timeBlocks: { startTime: string; endTime: string }[];
}) {
  await prisma.childVertretung.createMany({
    data: data.timeBlocks.map((block) => ({
      childId: data.childId,
      substituteProfileId: data.substituteProfileId,
      date: data.date,
      startTime: block.startTime,
      endTime: block.endTime,
    })),
  });
}

export async function updateVertretungSubstituteForDate(
  childId: string,
  date: Date,
  substituteProfileId: string,
) {
  await prisma.childVertretung.updateMany({
    where: { childId, date },
    data: { substituteProfileId },
  });
}

export async function deleteVertretungByChildAndDate(
  childId: string,
  date: Date,
) {
  await prisma.childVertretung.deleteMany({ where: { childId, date } });
}

/** Vertretung rows (date + substitute) of a child for a Stundenplan re-sync. */
export async function listVertretungRowsForSync(
  childId: string,
  scope: { dates: string[] } | { from: string },
) {
  return prisma.childVertretung.findMany({
    where: {
      childId,
      ...("dates" in scope
        ? { date: { in: scope.dates.map(isoToDate) } }
        : { date: { gte: isoToDate(scope.from) } }),
    },
    select: {
      date: true,
      substituteProfileId: true,
      startTime: true,
      endTime: true,
    },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
}

/** Replaces a child's Vertretung rows of the given dates in one transaction. */
export async function replaceVertretungBlocks(
  childId: string,
  dates: Date[],
  rows: {
    substituteProfileId: string;
    date: Date;
    startTime: string;
    endTime: string;
  }[],
) {
  await prisma.$transaction([
    prisma.childVertretung.deleteMany({
      where: { childId, date: { in: dates } },
    }),
    prisma.childVertretung.createMany({
      data: rows.map((r) => ({ childId, ...r })),
    }),
  ]);
}

export async function getVertretungCoverage(
  userId: string,
  childIds: string[],
  date: Date,
): Promise<Set<string>> {
  if (childIds.length === 0) return new Set();
  const rows = await prisma.childVertretung.findMany({
    where: { substituteProfile: { userId }, childId: { in: childIds }, date },
    select: { childId: true },
  });
  return new Set(rows.map((r) => r.childId));
}
