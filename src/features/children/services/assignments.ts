import "server-only";

import { prisma, withTransaction, type Db } from "@/lib/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import type { AssignmentSource } from "@/lib/assignments";

const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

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

/**
 * Saves one Schulbegleiter's Zuweisung with one child on one weekday, valid
 * from `validFrom`. Their versions of that weekday starting on or after that
 * date are replaced. Earlier versions, and so past weeks, and the other
 * weekdays stay untouched. No blocks = no longer there on that weekday; a
 * block without times = the whole Stundenplan.
 */
export async function saveAssignmentPlanVersion(
  data: {
    childId: string;
    profileId: string;
    weekday: number;
    validFrom: string;
    blocks: { startTime: string | null; endTime: string | null }[];
  },
  db?: Db,
) {
  const { childId, profileId, weekday } = data;
  const validFrom = isoToDate(data.validFrom);
  return withTransaction(db, async (tx) => {
    await tx.assignmentPlan.deleteMany({
      where: { childId, profileId, weekday, validFrom: { gte: validFrom } },
    });
    return tx.assignmentPlan.create({
      data: {
        childId,
        profileId,
        weekday,
        validFrom,
        blocks: { create: data.blocks },
      },
    });
  });
}

/**
 * Inserts one Schulbegleiter's Zuweisung with one child on one weekday from
 * `validFrom`, running until their next version, which stays (decided by the
 * developer 2026-12-24: a plan version runs until the next one). Only a
 * version starting on that very date is replaced. Used for the person
 * someone replaces ("ersetzen" from a date).
 */
export async function insertAssignmentPlanVersion(
  data: {
    childId: string;
    profileId: string;
    weekday: number;
    validFrom: string;
    blocks: { startTime: string | null; endTime: string | null }[];
  },
  db?: Db,
) {
  const { childId, profileId, weekday } = data;
  const validFrom = isoToDate(data.validFrom);
  return withTransaction(db, async (tx) => {
    await tx.assignmentPlan.deleteMany({
      where: { childId, profileId, weekday, validFrom },
    });
    return tx.assignmentPlan.create({
      data: {
        childId,
        profileId,
        weekday,
        validFrom,
        blocks: { create: data.blocks },
      },
    });
  });
}

/**
 * Start dates of one Schulbegleiter's Zuweisung versions with a child for one
 * weekday on or after a date (replaced when saving from it).
 */
export async function listAssignmentPlanVersionsFrom(
  childId: string,
  profileId: string,
  weekday: number,
  dateIso: string,
) {
  return prisma.assignmentPlan.findMany({
    where: {
      childId,
      profileId,
      weekday,
      validFrom: { gte: isoToDate(dateIso) },
    },
    select: { validFrom: true },
    orderBy: { validFrom: "asc" },
  });
}

/**
 * Replaces one Schulbegleiter's Zuweisung with a child on one date (no
 * blocks = not there that day).
 */
export async function setAssignmentDay(
  data: {
    childId: string;
    profileId: string;
    date: string;
    blocks: { startTime: string | null; endTime: string | null }[];
  },
  db?: Db,
) {
  const { childId, profileId } = data;
  const date = isoToDate(data.date);
  return withTransaction(db, async (tx) => {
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

/**
 * Start dates of one Schulbegleiter's Zuweisung versions after a date, with
 * every child and weekday (a weekly schedule saved from it replaces those of
 * the weekdays it changes).
 */
export async function listLaterAssignmentVersions(
  profileId: string,
  dateIso: string,
) {
  return prisma.assignmentPlan.findMany({
    where: { profileId, validFrom: { gt: isoToDate(dateIso) } },
    select: { childId: true, weekday: true, validFrom: true },
    orderBy: { validFrom: "asc" },
  });
}

/** Removes a date's own Zuweisung: the weekly version applies again. */
export async function deleteAssignmentDay(
  childId: string,
  profileId: string,
  dateIso: string,
  db: Db = prisma,
) {
  await db.assignmentDay.deleteMany({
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
  db: Db = prisma,
): Promise<AssignmentSourceWithProfile[]> {
  if (where.childIds?.length === 0) return [];
  const scope = {
    ...(where.childIds ? { childId: { in: where.childIds } } : {}),
    ...(where.profileId ? { profileId: where.profileId } : {}),
    ...(where.userId ? { profile: { userId: where.userId } } : {}),
  };
  const [plans, days] = await Promise.all([
    db.assignmentPlan.findMany({
      where: {
        ...scope,
        ...(range ? { validFrom: { lte: range.to } } : {}),
      },
      include: {
        blocks: { orderBy: { startTime: "asc" } },
        profile: { select: { userId: true, name: true } },
      },
      orderBy: [{ validFrom: "asc" }, { weekday: "asc" }],
    }),
    db.assignmentDay.findMany({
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
      weekday: p.weekday,
      validFrom: formatIsoDateUtc(p.validFrom),
      blocks: p.blocks.map((b) => ({
        id: b.id,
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
