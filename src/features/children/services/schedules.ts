import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import { lockChildEntries } from "./events";

export async function listSchedulesForChild(childId: string) {
  return prisma.schedule.findMany({
    where: { childId },
    orderBy: [{ weekday: "asc" }, { startTime: "asc" }],
  });
}

export async function listSchedulesForChildren(childIds: string[]) {
  if (childIds.length === 0) return [];
  return prisma.schedule.findMany({
    where: { childId: { in: childIds } },
    orderBy: [{ weekday: "asc" }, { startTime: "asc" }],
  });
}

/** The times of the child's Stundenplan blocks on a weekday, earliest first. */
export async function listScheduleBlocksForChildWeekday(
  childId: string,
  weekday: number,
  db: Db = prisma,
) {
  return db.schedule.findMany({
    where: { childId, weekday },
    select: { startTime: true, endTime: true },
    orderBy: { startTime: "asc" },
  });
}

export async function findScheduleById(id: string, db: Db = prisma) {
  return db.schedule.findUnique({ where: { id } });
}

/**
 * Runs `fn` in one transaction whose first statement locks the child of the
 * Stundenplan block `id` (lockChildEntries), like runInEntryTransaction does
 * for an entry. The child is read before the transaction starts, so the
 * transaction's reads all come after the lock. A block's child never changes.
 * Without such a block, `fn` runs without a lock (and finds no block).
 */
export async function runInScheduleTransaction<T>(
  id: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  const schedule = await prisma.schedule.findUnique({
    where: { id },
    select: { childId: true },
  });
  return prisma.$transaction(async (tx) => {
    if (schedule) await lockChildEntries(schedule.childId, tx);
    return fn(tx);
  });
}

export async function createSchedule(
  data: {
    childId: string;
    weekday: number;
    startTime: string;
    endTime: string;
  },
  db: Db = prisma,
) {
  return db.schedule.create({ data });
}

/** A block's weekday never changes (ChildrenFacade.updateSchedule). */
export async function updateSchedule(
  id: string,
  data: Partial<{ startTime: string; endTime: string }>,
  db: Db = prisma,
) {
  return db.schedule.update({ where: { id }, data });
}

export async function deleteScheduleById(id: string, db: Db = prisma) {
  return db.schedule.delete({ where: { id } });
}
