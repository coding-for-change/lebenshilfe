import "server-only";

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import type { AssignmentSource } from "@/lib/assignments";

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
  },
  on: Date,
) {
  const planId = await assignmentPlanIdOn(data.childId, data.profileId, on);
  // Tandem is no longer set (the column stays for older data).
  return prisma.childAssignment.create({
    data: { ...data, tandem: false, planId },
  });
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

const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/**
 * Saves a Zuweisung version of one Schulbegleiter with one child, valid from
 * `validFrom`. Their versions starting on or after that date are replaced,
 * and so is their own change of that very date (the change is made from
 * it); earlier versions, and so past weeks, stay untouched. No blocks = no
 * longer assigned from then on.
 */
export async function saveAssignmentPlanVersion(data: {
  childId: string;
  profileId: string;
  validFrom: string;
  blocks: { weekday: number; startTime: string; endTime: string }[];
}) {
  const { childId, profileId } = data;
  const validFrom = isoToDate(data.validFrom);
  return prisma.$transaction(async (tx) => {
    await tx.assignmentPlan.deleteMany({
      where: { childId, profileId, validFrom: { gte: validFrom } },
    });
    await tx.assignmentDay.deleteMany({
      where: { childId, profileId, date: validFrom },
    });
    return tx.assignmentPlan.create({
      data: {
        childId,
        profileId,
        validFrom,
        blocks: {
          // Tandem is no longer set (the column stays for older data).
          create: data.blocks.map((b) => ({
            ...b,
            childId,
            profileId,
            tandem: false,
          })),
        },
      },
    });
  });
}

/**
 * Start dates of one Schulbegleiter's Zuweisung versions with a child on or
 * after a date (replaced when saving from it).
 */
export async function listAssignmentPlanVersionsFrom(
  childId: string,
  profileId: string,
  dateIso: string,
) {
  return prisma.assignmentPlan.findMany({
    where: { childId, profileId, validFrom: { gte: isoToDate(dateIso) } },
    select: { validFrom: true },
    orderBy: { validFrom: "asc" },
  });
}

/**
 * Replaces one Schulbegleiter's Zuweisung with a child on one date (no
 * blocks = not there that day).
 */
export async function setAssignmentDay(data: {
  childId: string;
  profileId: string;
  date: string;
  blocks: { startTime: string; endTime: string }[];
}) {
  const { childId, profileId } = data;
  const date = isoToDate(data.date);
  return prisma.$transaction(async (tx) => {
    const day = await tx.assignmentDay.upsert({
      where: { childId_profileId_date: { childId, profileId, date } },
      create: { childId, profileId, date },
      update: {},
    });
    await tx.assignmentDayBlock.deleteMany({ where: { dayId: day.id } });
    if (data.blocks.length > 0) {
      await tx.assignmentDayBlock.createMany({
        data: data.blocks.map((b) => ({ ...b, dayId: day.id })),
      });
    }
    return day;
  });
}

/** Removes a date's own Zuweisung: the weekly version applies again. */
export async function deleteAssignmentDay(
  childId: string,
  profileId: string,
  dateIso: string,
) {
  await prisma.assignmentDay.deleteMany({
    where: { childId, profileId, date: isoToDate(dateIso) },
  });
}

/** Zuweisungen of one Schulbegleiter with one child, with their account. */
export type AssignmentSourceWithProfile = AssignmentSource & {
  userId: string | null;
  userName: string;
};

/**
 * Zuweisung versions and one-day changes per (child, Schulbegleiter), in the
 * shape of `@/lib/assignments`, filtered by child, profile or account. With
 * a range, only versions that can be in effect in it (validFrom <= to) and
 * changed dates in it are loaded.
 */
export async function loadAssignmentSources(
  where: { childIds?: string[]; profileId?: string; userId?: string },
  range?: { from: Date; to: Date },
): Promise<AssignmentSourceWithProfile[]> {
  if (where.childIds?.length === 0) return [];
  const scope = {
    ...(where.childIds ? { childId: { in: where.childIds } } : {}),
    ...(where.profileId ? { profileId: where.profileId } : {}),
    ...(where.userId ? { profile: { userId: where.userId } } : {}),
  };
  const [plans, days] = await Promise.all([
    prisma.assignmentPlan.findMany({
      where: {
        ...scope,
        ...(range ? { validFrom: { lte: range.to } } : {}),
      },
      include: {
        blocks: { orderBy: [{ weekday: "asc" }, { startTime: "asc" }] },
        profile: { select: { userId: true, name: true } },
      },
      orderBy: { validFrom: "asc" },
    }),
    prisma.assignmentDay.findMany({
      where: {
        ...scope,
        ...(range ? { date: { gte: range.from, lte: range.to } } : {}),
      },
      include: {
        blocks: { orderBy: { startTime: "asc" } },
        profile: { select: { userId: true, name: true } },
      },
      orderBy: { date: "asc" },
    }),
  ]);

  const sources = new Map<string, AssignmentSourceWithProfile>();
  const sourceOf = (row: {
    childId: string;
    profileId: string;
    profile: { userId: string | null; name: string };
  }) => {
    const key = `${row.childId}|${row.profileId}`;
    let source = sources.get(key);
    if (!source) {
      source = {
        childId: row.childId,
        profileId: row.profileId,
        userId: row.profile.userId,
        userName: row.profile.name,
        versions: [],
        days: [],
      };
      sources.set(key, source);
    }
    return source;
  };
  for (const p of plans) {
    sourceOf(p).versions.push({
      id: p.id,
      validFrom: formatIsoDateUtc(p.validFrom),
      blocks: p.blocks.map((b) => ({
        id: b.id,
        weekday: b.weekday,
        startTime: b.startTime,
        endTime: b.endTime,
      })),
    });
  }
  for (const d of days) {
    sourceOf(d).days.push({
      date: formatIsoDateUtc(d.date),
      blocks: d.blocks.map((b) => ({
        id: b.id,
        startTime: b.startTime,
        endTime: b.endTime,
      })),
    });
  }
  return [...sources.values()];
}

/**
 * Children by id with what the Schulbegleiter app shows of a child it is
 * assigned to: the name and the ±15-minute flags. By first name.
 */
export async function listChildrenForSchoolAssistantApp(childIds: string[]) {
  if (childIds.length === 0) return [];
  return prisma.child.findMany({
    where: { id: { in: childIds } },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      vorviertelstunde: true,
      nachviertelstunde: true,
    },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
  });
}
