import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";

export type AssignmentWithProfile = Prisma.ChildAssignmentGetPayload<{
  include: { profile: true };
}>;

export async function listAssignmentsForChild(childId: string) {
  return prisma.childAssignment.findMany({
    where: { childId },
    include: { profile: true },
    orderBy: [{ weekday: "asc" }, { startTime: "asc" }],
  });
}

export async function listAssignmentsForUser(userId: string) {
  return prisma.childAssignment.findMany({
    where: { profile: { userId } },
    include: { child: true },
    orderBy: [{ weekday: "asc" }, { startTime: "asc" }],
  });
}

export async function createAssignment(
  data: {
    childId: string;
    profileId: string;
    weekday: number;
    startTime: string;
    endTime: string;
  },
  db: Db = prisma,
) {
  return db.childAssignment.create({ data });
}

/** Runs `fn` in one transaction: a Zuweisung or Vertretung with its checks. */
export function runInPlanTransaction<T>(
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(fn);
}

/**
 * Locks the Zuweisung's row until the transaction ends (SELECT … FOR UPDATE)
 * and returns its weekday and times, or null when it is gone. While it is
 * locked, nothing else can change or delete it, so a change written after it
 * in `tx` finds it as returned.
 */
export async function lockAssignment(
  id: string,
  tx: Db,
): Promise<{ weekday: number; startTime: string; endTime: string } | null> {
  const rows = await tx.$queryRaw<
    { weekday: number; startTime: string; endTime: string }[]
  >`
    SELECT weekday, startTime, endTime FROM child_assignment WHERE id = ${id} FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * Locks the Schulbegleiter profile's row for reading until the transaction
 * ends (SELECT … FOR SHARE) and says whether it is still there: for a
 * Zuweisung or Vertretung that names them. While it is locked, the
 * Schulbegleiter can't be deleted (their deletion waits for it), so what is
 * written in `tx` can't fail on its foreign key; a deletion that came first
 * is seen here. Take it after the child's lock, as every writer locks the
 * child before a person (ARCHITECTURE.md).
 */
export async function lockProfileForPlan(
  profileId: string,
  tx: Db,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM school_assistant_profile WHERE id = ${profileId} FOR SHARE`;
  return rows.length > 0;
}

/** A Zuweisung's weekday never changes (ChildrenFacade.updateAssignment). */
export async function updateAssignment(
  id: string,
  data: Partial<{
    profileId: string;
    startTime: string;
    endTime: string;
  }>,
  db: Db = prisma,
) {
  return db.childAssignment.update({ where: { id }, data });
}

/**
 * Deletes the Zuweisung `id`. False when there is none, for example when
 * another admin deleted it meanwhile; nothing is deleted then.
 */
export async function deleteAssignmentById(id: string): Promise<boolean> {
  const { count } = await prisma.childAssignment.deleteMany({
    where: { id },
  });
  return count > 0;
}

/**
 * Returns the set of childIds that userId has a recurring assignment for
 * on the given weekday (Mon=0..Sun=6). Used for cross-feature access checks.
 */
export async function getAssignmentCoverage(
  userId: string,
  childIds: string[],
  weekday: number,
): Promise<Set<string>> {
  if (childIds.length === 0) return new Set();
  const rows = await prisma.childAssignment.findMany({
    where: { profile: { userId }, childId: { in: childIds }, weekday },
    select: { childId: true },
  });
  return new Set(rows.map((r) => r.childId));
}
