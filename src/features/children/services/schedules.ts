import "server-only";

import { prisma, withTransaction, type Db } from "@/lib/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import type { DayOverride, PlanVersion } from "@/lib/schedule";

const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

export type ScheduleSource = {
  childId: string;
  versions: PlanVersion[];
  days: DayOverride[];
};

/**
 * Stundenplan versions (per weekday) and day overrides of several children, in the shape
 * of `@/lib/schedule`. Day overrides are limited to the range when given.
 */
export async function loadScheduleSources(
  childIds: string[],
  range?: { from: Date; to: Date },
  db: Db = prisma,
): Promise<ScheduleSource[]> {
  if (childIds.length === 0) return [];
  const [plans, days] = await Promise.all([
    db.schedulePlan.findMany({
      where: { childId: { in: childIds } },
      include: { blocks: { orderBy: { startTime: "asc" } } },
      orderBy: [{ validFrom: "asc" }, { weekday: "asc" }],
    }),
    db.scheduleDay.findMany({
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
        weekday: p.weekday,
        validFrom: formatIsoDateUtc(p.validFrom),
        blocks: p.blocks.map((b) => ({
          id: b.id,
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
 * Saves a child's Stundenplan for one weekday, valid from `validFrom`. The
 * weekday's versions starting on or after that date are replaced; earlier
 * versions, and so past weeks, and the other weekdays stay untouched.
 */
export async function savePlanVersion(
  data: {
    childId: string;
    weekday: number;
    validFrom: string;
    blocks: { startTime: string; endTime: string }[];
  },
  db?: Db,
) {
  const { childId, weekday } = data;
  const validFrom = isoToDate(data.validFrom);
  return withTransaction(db, async (tx) => {
    await tx.schedulePlan.deleteMany({
      where: { childId, weekday, validFrom: { gte: validFrom } },
    });
    return tx.schedulePlan.create({
      data: { childId, weekday, validFrom, blocks: { create: data.blocks } },
    });
  });
}

/**
 * Weekday and start date of each version starting on or after a date
 * (replaced when that weekday is saved from it).
 */
export async function listPlanVersionsFrom(childId: string, dateIso: string) {
  return prisma.schedulePlan.findMany({
    where: { childId, validFrom: { gte: isoToDate(dateIso) } },
    select: { weekday: true, validFrom: true },
    orderBy: [{ validFrom: "asc" }, { weekday: "asc" }],
  });
}

/** Replaces the Stundenplan of one date (no blocks = no school that day). */
export async function setScheduleDay(
  data: {
    childId: string;
    date: string;
    blocks: { startTime: string; endTime: string }[];
  },
  db?: Db,
) {
  const date = isoToDate(data.date);
  return withTransaction(db, async (tx) => {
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
export async function deleteScheduleDay(
  childId: string,
  dateIso: string,
  db: Db = prisma,
) {
  await db.scheduleDay.deleteMany({
    where: { childId, date: isoToDate(dateIso) },
  });
}

/**
 * Whether a child is sick on a date (ChildAbsence) and the school holidays of
 * its school that include the date.
 */
export async function findChildDayStatus(
  childId: string,
  dateIso: string,
  db: Db = prisma,
) {
  const date = isoToDate(dateIso);
  const [absence, child] = await Promise.all([
    db.childAbsence.findUnique({
      where: { childId_date: { childId, date } },
      select: { id: true },
    }),
    db.child.findUnique({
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
