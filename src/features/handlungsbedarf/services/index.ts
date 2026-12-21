import "server-only";

import { prisma } from "@/lib/prisma";
import { EventType } from "@/generated/prisma";
import { planBlockInclude, toPlanBlock } from "@/lib/block-plan-db";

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
 * The Stundenplan (#516) of the days from `from` to `to` (both included):
 * every block that exists on one of them, with its history and the
 * exceptions of those days; the names and school holidays of the children,
 * and the people the blocks name, with their account (null while their
 * invitation is open) and name.
 */
export async function findPlanInRange(from: Date, to: Date) {
  const rows = await prisma.scheduleBlock.findMany({
    where: {
      versions: {
        some: {
          AND: [
            { OR: [{ validFrom: null }, { validFrom: { lte: to } }] },
            { OR: [{ validUntil: null }, { validUntil: { gte: from } }] },
          ],
        },
      },
    },
    include: {
      ...planBlockInclude({ from, to }),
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
  const children = new Map<
    string,
    {
      firstName: string;
      lastName: string;
      holidays: { startDate: Date; endDate: Date }[];
    }
  >();
  const profileIds = new Set<string>();
  for (const row of rows) {
    children.set(row.childId, {
      firstName: row.child.firstName,
      lastName: row.child.lastName,
      holidays: row.child.school?.holidayPlan?.holidays ?? [],
    });
    for (const c of row.covers) profileIds.add(c.profileId);
    for (const e of row.exceptions) {
      for (const c of e.covers) profileIds.add(c.profileId);
    }
  }
  const people = await prisma.schoolAssistantProfile.findMany({
    where: { id: { in: [...profileIds] } },
    select: { id: true, userId: true, name: true },
  });
  return {
    blocks: rows.map(toPlanBlock),
    children,
    people: new Map(people.map((p) => [p.id, p])),
  };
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
