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

/**
 * How many (child, day) pairs one query asks for. A long period can hold
 * hundreds of sick days. On a year of data, 270 pairs in one query took 72 ms,
 * chunks of 50 to 190 pairs 5 to 8 ms. Likely cause: above 200 ranges
 * (eq_range_index_dive_limit) MySQL plans from index statistics and reads the
 * table instead of using the (childId, date) index for each pair.
 */
const PAIRS_PER_QUERY = 100;

/**
 * Live WORK entries for each (child, day) pair. Each pair is a lookup in the
 * (childId, date) index, so the cost follows the number of pairs, not the
 * number of entries in the database.
 */
export async function findWorkEventsForChildrenOnDates(
  pairs: { childId: string; date: Date }[],
) {
  const chunks: { childId: string; date: Date }[][] = [];
  for (let i = 0; i < pairs.length; i += PAIRS_PER_QUERY) {
    chunks.push(pairs.slice(i, i + PAIRS_PER_QUERY));
  }
  const results = await Promise.all(
    chunks.map((chunk) =>
      prisma.event.findMany({
        where: {
          type: EventType.WORK,
          deleted: false,
          OR: chunk.map((p) => ({ childId: p.childId, date: p.date })),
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
      }),
    ),
  );
  return results.flat();
}

/**
 * Schedule blocks across all children with the child's school holiday plan
 * attached. Used to detect uncovered weekday slots (after subtracting holiday
 * dates and existing assignments / Vertretungen). `createdAt` is when the
 * block was entered: it is not checked on days before that.
 */
export async function findAllSchedulesWithHolidayPlan() {
  return prisma.schedule.findMany({
    select: {
      childId: true,
      createdAt: true,
      weekday: true,
      startTime: true,
      endTime: true,
      child: {
        select: {
          firstName: true,
          lastName: true,
          school: {
            select: {
              holidayPlan: {
                select: {
                  holidays: { select: { startDate: true, endDate: true } },
                },
              },
            },
          },
        },
      },
    },
  });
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
 * Schedule minutes. A year holds thousands of them, so they come without the
 * child's name: the facade names a flagged child from its Stundenplan, or
 * with findChildNames.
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
    },
  });
}

/** The names of the given children. */
export async function findChildNames(ids: string[]) {
  if (ids.length === 0) return [];
  return prisma.child.findMany({
    where: { id: { in: ids } },
    select: { id: true, firstName: true, lastName: true },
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

/**
 * The first and the last day any dated item of Handlungsbedarf can come from:
 * live sick days and live work for a child (entries), a child's sick days, the
 * Vertretungen, and the first moment a Stundenplan block was entered. Each is
 * null when there is no such row. A new kind of item that reads other rows
 * must be added here, or "Gesamter Zeitraum" would miss it.
 */
export async function findDataDateBounds() {
  const [events, absences, vertretungen, schedules] = await Promise.all([
    prisma.event.aggregate({
      where: {
        deleted: false,
        OR: [
          { type: EventType.SICK },
          { type: EventType.WORK, childId: { not: null } },
        ],
      },
      _min: { date: true },
      _max: { date: true },
    }),
    prisma.childAbsence.aggregate({
      _min: { date: true },
      _max: { date: true },
    }),
    prisma.childVertretung.aggregate({
      _min: { date: true },
      _max: { date: true },
    }),
    prisma.schedule.aggregate({ _min: { createdAt: true } }),
  ]);
  return {
    days: [
      events._min.date,
      events._max.date,
      absences._min.date,
      absences._max.date,
      vertretungen._min.date,
      vertretungen._max.date,
    ].filter((d): d is Date => d !== null),
    firstScheduleCreatedAt: schedules._min.createdAt,
  };
}
