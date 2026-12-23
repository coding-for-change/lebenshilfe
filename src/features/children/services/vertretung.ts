import "server-only";

import { EventType } from "@/generated/prisma";
import { prisma, withTransaction, type Db } from "@/lib/prisma";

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

/**
 * The Vertretungen a Schulbegleiter reported themselves (by the child's
 * name), in a range (inclusive): the live work entries linked to their
 * request. The entry is the only record of such a Vertretung; nothing is
 * planned for it. Of one person, or of some children.
 */
export async function listReportedVertretungen(
  of: { userId: string } | { childIds: string[] },
  from: Date,
  to: Date,
) {
  return prisma.event.findMany({
    where: {
      ...("userId" in of
        ? { userId: of.userId, childId: { not: null } }
        : { childId: { in: of.childIds } }),
      type: EventType.WORK,
      deleted: false,
      requestId: { not: null },
      date: { gte: from, lte: to },
    },
    // The substitute only sees the child's name and the Vertretung itself.
    select: {
      id: true,
      requestId: true,
      userId: true,
      childId: true,
      date: true,
      startTime: true,
      endTime: true,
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
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
}

/**
 * Which Vertretung rows of a date a change or delete applies to: those
 * replacing one Schulbegleiter (`null` = the older ones replacing
 * everyone), or every row of the date when not given.
 */
function replacedFilter(replacedProfileId: string | null | undefined) {
  return replacedProfileId === undefined ? {} : { replacedProfileId };
}

export async function createVertretungBlocks(data: {
  childId: string;
  substituteProfileId: string;
  replacedProfileId: string | null;
  date: Date;
  timeBlocks: { startTime: string; endTime: string }[];
}) {
  await prisma.childVertretung.createMany({
    data: data.timeBlocks.map((block) => ({
      childId: data.childId,
      substituteProfileId: data.substituteProfileId,
      replacedProfileId: data.replacedProfileId,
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
  replacedProfileId?: string | null,
) {
  await prisma.childVertretung.updateMany({
    where: { childId, date, ...replacedFilter(replacedProfileId) },
    data: { substituteProfileId },
  });
}

export async function deleteVertretungByChildAndDate(
  childId: string,
  date: Date,
  replacedProfileId?: string | null,
) {
  await prisma.childVertretung.deleteMany({
    where: { childId, date, ...replacedFilter(replacedProfileId) },
  });
}

/**
 * Vertretung rows (date, substitute, replaced Schulbegleiter, times) of a
 * child on some dates or from a date on: for a re-sync, and to see whom a
 * date's Vertretungen replace.
 */
export async function listVertretungRowsForSync(
  childId: string,
  scope: { dates: string[] } | { from: string },
  db: Db = prisma,
) {
  return db.childVertretung.findMany({
    where: {
      childId,
      ...("dates" in scope
        ? { date: { in: scope.dates.map(isoToDate) } }
        : { date: { gte: isoToDate(scope.from) } }),
    },
    select: {
      date: true,
      substituteProfileId: true,
      replacedProfileId: true,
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
    replacedProfileId: string | null;
    date: Date;
    startTime: string;
    endTime: string;
  }[],
  db?: Db,
) {
  await withTransaction(db, async (tx) => {
    await tx.childVertretung.deleteMany({
      where: { childId, date: { in: dates } },
    });
    await tx.childVertretung.createMany({
      data: rows.map((r) => ({ childId, ...r })),
    });
  });
}

/**
 * Which of the children the account covers on a date without a Zuweisung: by
 * a planned Vertretung, or by one it reported itself that day.
 */
export async function getVertretungCoverage(
  userId: string,
  childIds: string[],
  date: Date,
): Promise<Set<string>> {
  if (childIds.length === 0) return new Set();
  const [planned, reported] = await Promise.all([
    prisma.childVertretung.findMany({
      where: { substituteProfile: { userId }, childId: { in: childIds }, date },
      select: { childId: true },
    }),
    listReportedVertretungen({ userId }, date, date),
  ]);
  const asked = new Set(childIds);
  return new Set([
    ...planned.map((r) => r.childId),
    ...reported.flatMap((r) =>
      r.childId && asked.has(r.childId) ? [r.childId] : [],
    ),
  ]);
}
