import "server-only";

import { prisma } from "@/lib/prisma";
import { EventType } from "@/generated/prisma";

export async function findSickEventsInRange(from: Date, to: Date) {
  return prisma.event.findMany({
    where: {
      type: EventType.SICK,
      deleted: false,
      date: { gte: from, lte: to },
    },
    select: {
      id: true,
      userId: true,
      date: true,
      user: { select: { id: true, name: true } },
    },
  });
}

export async function findAssignmentsByUserIds(userIds: string[]) {
  if (userIds.length === 0) return [];
  const rows = await prisma.childAssignment.findMany({
    where: { profile: { userId: { in: userIds } } },
    select: {
      weekday: true,
      child: { select: { id: true, firstName: true, lastName: true } },
      profile: { select: { userId: true } },
    },
  });
  return rows.map(({ profile, ...rest }) => ({
    ...rest,
    userId: profile.userId as string,
  }));
}

export async function findVertretungenInRange(from: Date, to: Date) {
  const rows = await prisma.childVertretung.findMany({
    where: { date: { gte: from, lte: to } },
    select: {
      childId: true,
      date: true,
      child: { select: { firstName: true, lastName: true } },
      substituteProfile: { select: { userId: true, name: true } },
    },
  });
  // Reach the substitute's account through the profile relation. A pending
  // profile has no linked User (userId null); it can never be "also sick" (no
  // User → no sick Event), so the empty id simply never matches a sick key.
  return rows.map(({ substituteProfile, ...rest }) => ({
    ...rest,
    substituteUserId: substituteProfile.userId ?? "",
    substituteUser: { name: substituteProfile.name },
  }));
}

export async function findChildAbsencesInRange(from: Date, to: Date) {
  return prisma.childAbsence.findMany({
    where: { date: { gte: from, lte: to } },
    select: {
      childId: true,
      date: true,
      note: true,
      child: { select: { firstName: true, lastName: true } },
    },
  });
}

export async function findWorkEventsForChildrenOnDates(
  pairs: { childId: string; date: Date }[],
) {
  if (pairs.length === 0) return [];
  return prisma.event.findMany({
    where: {
      type: EventType.WORK,
      deleted: false,
      OR: pairs.map((p) => ({ childId: p.childId, date: p.date })),
    },
    select: {
      id: true,
      childId: true,
      date: true,
      startTime: true,
      endTime: true,
      userId: true,
      user: { select: { name: true } },
    },
  });
}

/**
 * Raw Stundenplan data for a range (read-only on the children's tables):
 * children with a Stundenplan and their school holidays in the range, the
 * weekly plan versions that can apply in the range (the one in effect at
 * `from` per child, plus versions starting within the range) and the days
 * changed individually in the range. Resolution happens in the facade.
 */
export async function findScheduleSourcesInRange(from: Date, to: Date) {
  const inEffectAtFrom = await prisma.schedulePlan.groupBy({
    by: ["childId"],
    where: { validFrom: { lte: from } },
    _max: { validFrom: true },
  });
  const [children, plans, days] = await Promise.all([
    prisma.child.findMany({
      where: {
        OR: [{ schedulePlans: { some: {} } }, { scheduleDays: { some: {} } }],
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        school: {
          select: {
            holidayPlan: {
              select: {
                holidays: {
                  where: { startDate: { lte: to }, endDate: { gte: from } },
                  select: { startDate: true, endDate: true },
                },
              },
            },
          },
        },
      },
    }),
    prisma.schedulePlan.findMany({
      where: {
        OR: [
          { validFrom: { gt: from, lte: to } },
          ...inEffectAtFrom.flatMap((g) =>
            g._max.validFrom
              ? [{ childId: g.childId, validFrom: g._max.validFrom }]
              : [],
          ),
        ],
      },
      include: { blocks: true },
    }),
    prisma.scheduleDay.findMany({
      where: { date: { gte: from, lte: to } },
      include: { blocks: true },
    }),
  ]);
  return { children, plans, days };
}

/** All child assignments (weekday-based). Used for unassigned-block detection. */
export async function findAllAssignments() {
  return prisma.childAssignment.findMany({
    select: { childId: true, weekday: true },
  });
}

/**
 * All WORK events touching a child in the range. Returned with startTime/endTime
 * so the facade can sum daily minutes per (child, date) and compare against
 * Schedule minutes. The child's name is included so the facade can label a
 * flagged child even when they have no Schedule row (scheduled = 0).
 */
export async function findChildWorkEventsInRange(from: Date, to: Date) {
  return prisma.event.findMany({
    where: {
      type: EventType.WORK,
      deleted: false,
      date: { gte: from, lte: to },
      childId: { not: null },
    },
    select: {
      childId: true,
      date: true,
      startTime: true,
      endTime: true,
      child: { select: { firstName: true, lastName: true } },
    },
  });
}

/**
 * All children currently missing the Schweigepflichtsentbindung. Static — not
 * date-bound.
 */
export async function findChildrenMissingSchweigepflicht() {
  return prisma.child.findMany({
    where: { schweigepflichtsentbindung: false },
    select: { id: true, firstName: true, lastName: true },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
}
