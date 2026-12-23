import "server-only";

import { EventType } from "@/generated/prisma";
import { prisma, type Db } from "@/lib/prisma";

const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

export async function listVertretungenForUserAsSubstitute(
  userId: string,
  from: Date,
  to: Date,
) {
  return prisma.vertretung.findMany({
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
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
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

/** A child's Vertretungen on some dates, or from a date on. */
export async function listVertretungenOfChild(
  childId: string,
  scope: { date: string } | { from: string },
  db: Db = prisma,
) {
  return db.vertretung.findMany({
    where: {
      childId,
      date:
        "date" in scope
          ? isoToDate(scope.date)
          : { gte: isoToDate(scope.from) },
    },
    include: {
      replacedProfile: { select: { name: true } },
      substituteProfile: { select: { name: true } },
    },
    orderBy: [{ date: "asc" }, { startTime: "asc" }, { createdAt: "asc" }],
  });
}

export async function findVertretung(id: string, db: Db = prisma) {
  return db.vertretung.findUnique({ where: { id } });
}

export async function createVertretung(
  data: {
    childId: string;
    date: Date;
    replacedProfileId: string;
    substituteProfileId: string;
    startTime: string | null;
    endTime: string | null;
  },
  db: Db = prisma,
) {
  return db.vertretung.create({ data });
}

/** Changes a Vertretung. False when there is none (deleted meanwhile). */
export async function updateVertretung(
  id: string,
  data: {
    substituteProfileId: string;
    startTime: string | null;
    endTime: string | null;
  },
  db: Db = prisma,
): Promise<boolean> {
  const { count } = await db.vertretung.updateMany({ where: { id }, data });
  return count > 0;
}

/**
 * Deletes a Vertretung. False when there is none (deleted meanwhile); nothing
 * is deleted then.
 */
export async function deleteVertretung(
  id: string,
  db: Db = prisma,
): Promise<boolean> {
  const { count } = await db.vertretung.deleteMany({ where: { id } });
  return count > 0;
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
    prisma.vertretung.findMany({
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
