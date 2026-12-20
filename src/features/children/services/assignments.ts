import "server-only";

import { prisma } from "@/lib/prisma";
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

/** Valid-from date of the version older data and new Schulbegleiter start in. */
export const FIRST_ASSIGNMENT_VERSION = new Date("2000-01-01T00:00:00.000Z");

/**
 * The id of the Zuweisung version of one Schulbegleiter with one child that
 * is in effect on a date (latest validFrom <= date); creates the first
 * version (valid from 2000-01-01) when there is none yet.
 */
async function assignmentPlanIdOn(
  childId: string,
  profileId: string,
  on: Date,
): Promise<string> {
  const plan = await prisma.assignmentPlan.findFirst({
    where: { childId, profileId, validFrom: { lte: on } },
    orderBy: { validFrom: "desc" },
    select: { id: true },
  });
  if (plan) return plan.id;
  const first = await prisma.assignmentPlan.upsert({
    where: {
      childId_profileId_validFrom: {
        childId,
        profileId,
        validFrom: FIRST_ASSIGNMENT_VERSION,
      },
    },
    create: { childId, profileId, validFrom: FIRST_ASSIGNMENT_VERSION },
    update: {},
    select: { id: true },
  });
  return first.id;
}

/** Adds a window to the Zuweisung version in effect on `on`. */
export async function createAssignment(
  data: {
    childId: string;
    profileId: string;
    weekday: number;
    startTime: string;
    endTime: string;
    tandem: boolean;
  },
  on: Date,
) {
  const planId = await assignmentPlanIdOn(data.childId, data.profileId, on);
  return prisma.childAssignment.create({ data: { ...data, planId } });
}

/**
 * Changes a window. Given to another Schulbegleiter, it moves to their
 * version in effect on `on`.
 */
export async function updateAssignment(
  id: string,
  data: Partial<{
    profileId: string;
    weekday: number;
    startTime: string;
    endTime: string;
    tandem: boolean;
  }>,
  on: Date,
) {
  if (data.profileId) {
    const row = await prisma.childAssignment.findUniqueOrThrow({
      where: { id },
      select: { childId: true, profileId: true },
    });
    if (row.profileId !== data.profileId) {
      const planId = await assignmentPlanIdOn(row.childId, data.profileId, on);
      return prisma.childAssignment.update({
        where: { id },
        data: { ...data, planId },
      });
    }
  }
  return prisma.childAssignment.update({ where: { id }, data });
}

export async function deleteAssignmentById(id: string) {
  await prisma.childAssignment.delete({ where: { id } });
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
