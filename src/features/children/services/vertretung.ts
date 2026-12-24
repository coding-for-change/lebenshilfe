import "server-only";

import { EventType } from "@/generated/prisma";
import { ENTRY_ORDER } from "@/lib/list-order";
import { prisma, type Db } from "@/lib/prisma";
import { withoutUncheckedMatches } from "@/lib/unchecked-match";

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
    // The start page shows a day's Vertretungen in this order.
    orderBy: [
      { date: "asc" },
      { startTime: "asc" },
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });
}

/**
 * The Vertretungen a Schulbegleiter reported themselves (by the child's
 * name), in a range (inclusive): the live work entries linked to their
 * request. The entry is the only record of such a Vertretung; nothing is
 * planned for it. Of one person, or of some children.
 *
 * Of one person, a child their typed name was matched to is left out until
 * an admin has checked the match: until then they see the request as open,
 * like one whose name matched no child (decided 2026-12-23).
 */
export async function listReportedVertretungen(
  of: { userId: string } | { childIds: string[] },
  from: Date,
  to: Date,
) {
  const entries = await prisma.event.findMany({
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
    orderBy: ENTRY_ORDER,
  });
  return "userId" in of ? withoutUncheckedMatches(prisma, entries) : entries;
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
    orderBy: [
      { date: "asc" },
      { startTime: "asc" },
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });
}

/**
 * The Vertretungen of one date, of one child or of every child: only the
 * fields the calendars' plan reads (whom, by whom, when), no notes.
 */
export async function listVertretungenOnDate(
  where: { date: string; childId?: string },
  db: Db = prisma,
) {
  return db.vertretung.findMany({
    where: {
      date: isoToDate(where.date),
      ...(where.childId ? { childId: where.childId } : {}),
    },
    select: {
      id: true,
      childId: true,
      date: true,
      startTime: true,
      endTime: true,
      replacedProfileId: true,
      substituteProfileId: true,
      replacedProfile: { select: { name: true } },
      substituteProfile: { select: { userId: true, name: true } },
    },
    orderBy: [{ startTime: "asc" }, { createdAt: "asc" }, { id: "asc" }],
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
 * a Vertretung an admin planned, or by one it reported itself that day. A
 * reported one whose typed name's match an admin has not checked yet doesn't
 * count until then (#645): listReportedVertretungen leaves it out, and a
 * match plans nothing, so it is never among the planned ones.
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
