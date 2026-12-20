import "server-only";

import { prisma } from "@/lib/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import type { DayOverride, PlanVersion } from "@/lib/schedule";

const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

export type ScheduleSource = {
  childId: string;
  versions: PlanVersion[];
  days: DayOverride[];
};

/**
 * Weekly plan versions and day overrides of several children, in the shape
 * of `@/lib/schedule`. Day overrides are limited to the range when given.
 */
export async function loadScheduleSources(
  childIds: string[],
  range?: { from: Date; to: Date },
): Promise<ScheduleSource[]> {
  if (childIds.length === 0) return [];
  const [plans, days] = await Promise.all([
    prisma.schedulePlan.findMany({
      where: { childId: { in: childIds } },
      include: {
        blocks: { orderBy: [{ weekday: "asc" }, { startTime: "asc" }] },
      },
      orderBy: { validFrom: "asc" },
    }),
    prisma.scheduleDay.findMany({
      where: {
        childId: { in: childIds },
        ...(range ? { date: { gte: range.from, lte: range.to } } : {}),
      },
      include: { blocks: { orderBy: { startTime: "asc" } } },
      orderBy: { date: "asc" },
    }),
  ]);
  return childIds.map((childId) => ({
    childId,
    versions: plans
      .filter((p) => p.childId === childId)
      .map((p) => ({
        id: p.id,
        validFrom: formatIsoDateUtc(p.validFrom),
        blocks: p.blocks.map((b) => ({
          id: b.id,
          weekday: b.weekday,
          startTime: b.startTime,
          endTime: b.endTime,
        })),
      })),
    days: days
      .filter((d) => d.childId === childId)
      .map((d) => ({
        date: formatIsoDateUtc(d.date),
        blocks: d.blocks.map((b) => ({
          id: b.id,
          startTime: b.startTime,
          endTime: b.endTime,
        })),
      })),
  }));
}

/**
 * Saves a weekly plan version valid from `validFrom`. Versions starting on or
 * after that date are replaced (the new plan applies from then on); earlier
 * versions — and so past weeks — stay untouched.
 */
export async function savePlanVersion(data: {
  childId: string;
  validFrom: string;
  blocks: { weekday: number; startTime: string; endTime: string }[];
}) {
  const validFrom = isoToDate(data.validFrom);
  return prisma.$transaction(async (tx) => {
    await tx.schedulePlan.deleteMany({
      where: { childId: data.childId, validFrom: { gte: validFrom } },
    });
    return tx.schedulePlan.create({
      data: {
        childId: data.childId,
        validFrom,
        blocks: {
          create: data.blocks.map((b) => ({ ...b, childId: data.childId })),
        },
      },
    });
  });
}

/** Versions starting on or after a date (replaced when saving from it). */
export async function listPlanVersionsFrom(childId: string, dateIso: string) {
  return prisma.schedulePlan.findMany({
    where: { childId, validFrom: { gte: isoToDate(dateIso) } },
    select: { validFrom: true },
  });
}

/** Replaces the Stundenplan of one date (no blocks = no school that day). */
export async function setScheduleDay(data: {
  childId: string;
  date: string;
  blocks: { startTime: string; endTime: string }[];
}) {
  const date = isoToDate(data.date);
  return prisma.$transaction(async (tx) => {
    const day = await tx.scheduleDay.upsert({
      where: { childId_date: { childId: data.childId, date } },
      create: { childId: data.childId, date },
      update: {},
    });
    await tx.scheduleDayBlock.deleteMany({ where: { dayId: day.id } });
    if (data.blocks.length > 0) {
      await tx.scheduleDayBlock.createMany({
        data: data.blocks.map((b) => ({ ...b, dayId: day.id })),
      });
    }
    return day;
  });
}

/** Removes a date's override: the weekly plan applies again. */
export async function deleteScheduleDay(childId: string, dateIso: string) {
  await prisma.scheduleDay.deleteMany({
    where: { childId, date: isoToDate(dateIso) },
  });
}

/**
 * Whether a child is sick on a date (ChildAbsence) and the school holidays of
 * its school that include the date.
 */
export async function findChildDayStatus(childId: string, dateIso: string) {
  const date = isoToDate(dateIso);
  const [absence, child] = await Promise.all([
    prisma.childAbsence.findUnique({
      where: { childId_date: { childId, date } },
      select: { id: true },
    }),
    prisma.child.findUnique({
      where: { id: childId },
      select: {
        school: {
          select: {
            holidayPlan: {
              select: {
                holidays: {
                  where: { startDate: { lte: date }, endDate: { gte: date } },
                  select: { name: true },
                },
              },
            },
          },
        },
      },
    }),
  ]);
  return {
    absent: absence !== null,
    holidays: child?.school?.holidayPlan?.holidays ?? [],
  };
}

// ---------------------------------------------------------------------------
// Transitional: the block-by-block editing of the calendar until it saves
// whole days (setScheduleDay). Removed with that change.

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

/** The child's weekly plan version in effect on a date (latest validFrom). */
export async function findPlanVersionOn(childId: string, dateIso: string) {
  return prisma.schedulePlan.findFirst({
    where: { childId, validFrom: { lte: isoToDate(dateIso) } },
    orderBy: { validFrom: "desc" },
    select: { id: true },
  });
}

/** A version valid from 2000-01-01, the start of every child's Stundenplan. */
export async function createFirstPlanVersion(childId: string) {
  return prisma.schedulePlan.create({
    data: { childId, validFrom: isoToDate("2000-01-01") },
    select: { id: true },
  });
}

export async function createSchedule(data: {
  planId: string;
  childId: string;
  weekday: number;
  startTime: string;
  endTime: string;
}) {
  return prisma.schedule.create({ data });
}

export async function updateSchedule(
  id: string,
  data: Partial<{ weekday: number; startTime: string; endTime: string }>,
) {
  return prisma.schedule.update({ where: { id }, data });
}

export async function deleteScheduleById(id: string) {
  return prisma.schedule.delete({ where: { id } });
}
