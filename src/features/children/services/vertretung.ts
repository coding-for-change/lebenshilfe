import "server-only";

import { prisma, withTransaction, type Db } from "@/lib/prisma";
import { weekdayIndex } from "@/lib/dates";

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

export async function createVertretungBlocks(
  data: {
    childId: string;
    substituteProfileId: string;
    date: Date;
    timeBlocks: { startTime: string; endTime: string }[];
  },
  db: Db = prisma,
) {
  await db.childVertretung.createMany({
    data: data.timeBlocks.map((block) => ({
      childId: data.childId,
      substituteProfileId: data.substituteProfileId,
      date: data.date,
      startTime: block.startTime,
      endTime: block.endTime,
    })),
  });
}

/**
 * Hands every block of the child's Vertretung on `date` to the substitute.
 * False when the child has no Vertretung on that date (deleted meanwhile).
 */
export async function updateVertretungSubstituteForDate(
  childId: string,
  date: Date,
  substituteProfileId: string,
  db: Db = prisma,
): Promise<boolean> {
  const { count } = await db.childVertretung.updateMany({
    where: { childId, date },
    data: { substituteProfileId },
  });
  return count > 0;
}

/**
 * Deletes every block of the child's Vertretung on `date`. False when there
 * is none (deleted meanwhile); nothing is deleted then.
 */
export async function deleteVertretungByChildAndDate(
  childId: string,
  date: Date,
  db: Db = prisma,
): Promise<boolean> {
  const { count } = await db.childVertretung.deleteMany({
    where: { childId, date },
  });
  return count > 0;
}

/**
 * Gives every Vertretung of the child on `weekday` (Mon = 0), dated `from` or
 * later, the time blocks `timeBlocks`: one row per substitute, date and
 * block, so every substitute of a date keeps their Vertretung (#432).
 * Vertretungen before `from` are left alone. Deleting the old rows and
 * writing the new ones commit together, in the caller's transaction `db` if
 * given.
 */
export async function replaceVertretungBlocksOnWeekday(
  args: {
    childId: string;
    weekday: number;
    from: Date;
    timeBlocks: { startTime: string; endTime: string }[];
  },
  db?: Db,
) {
  const { childId, weekday, from, timeBlocks } = args;
  await withTransaction(db, async (tx) => {
    const rows = (
      await tx.childVertretung.findMany({
        where: { childId, date: { gte: from } },
        select: { id: true, date: true, substituteProfileId: true },
      })
    ).filter((row) => weekdayIndex(row.date) === weekday);
    if (rows.length === 0) return;

    const covers = new Map<
      string,
      { date: Date; substituteProfileId: string }
    >();
    for (const { date, substituteProfileId } of rows) {
      covers.set(`${date.toISOString()} ${substituteProfileId}`, {
        date,
        substituteProfileId,
      });
    }

    await tx.childVertretung.deleteMany({
      where: { id: { in: rows.map((row) => row.id) } },
    });
    await tx.childVertretung.createMany({
      data: [...covers.values()].flatMap((cover) =>
        timeBlocks.map((block) => ({
          childId,
          substituteProfileId: cover.substituteProfileId,
          date: cover.date,
          startTime: block.startTime,
          endTime: block.endTime,
        })),
      ),
    });
  });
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
