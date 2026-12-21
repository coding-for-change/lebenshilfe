import "server-only";

import type { Prisma } from "@/generated/prisma";
import type { IsoDate } from "./dates";
import { formatIsoDateUtc } from "./utils";
import type { PlanBlock } from "./block-plan";

// Reading Stundenplan blocks (#516) from the database, for every feature that
// reads the plan of a date: children, timesheet, handlungsbedarf and
// vertretung-requests. Each calls it from its services with its own database
// client (only services hold one), like src/lib/entry-overlap.ts.

type Db = Pick<Prisma.TransactionClient, "scheduleBlock">;

function exceptionInclude(range?: { from: Date; to: Date }) {
  return {
    where: range ? { date: { gte: range.from, lte: range.to } } : undefined,
    include: { covers: { select: { profileId: true } } },
    orderBy: { date: "asc" as const },
  };
}

export function planBlockInclude(range?: { from: Date; to: Date }) {
  return {
    versions: { orderBy: { validFrom: "asc" as const } },
    covers: true,
    exceptions: exceptionInclude(range),
  } satisfies Prisma.ScheduleBlockInclude;
}

export type PlanBlockRow = Prisma.ScheduleBlockGetPayload<{
  include: ReturnType<typeof planBlockInclude>;
}>;

function iso(date: Date | null): IsoDate | null {
  return date === null ? null : formatIsoDateUtc(date);
}

/** A block as the database holds it, as the plain data block-plan.ts reads. */
export function toPlanBlock(row: PlanBlockRow): PlanBlock {
  return {
    id: row.id,
    childId: row.childId,
    weekday: row.weekday,
    versions: row.versions.map((v) => ({
      validFrom: iso(v.validFrom),
      validUntil: iso(v.validUntil),
      startTime: v.startTime,
      endTime: v.endTime,
    })),
    covers: row.covers.map((c) => ({
      profileId: c.profileId,
      validFrom: iso(c.validFrom),
      validUntil: iso(c.validUntil),
    })),
    exceptions: row.exceptions.map((e) => ({
      id: e.id,
      date: formatIsoDateUtc(e.date),
      startTime: e.startTime,
      endTime: e.endTime,
      cancelled: e.cancelled,
      coverOverride: e.coverOverride,
      profileIds: e.covers.map((c) => c.profileId),
    })),
  };
}

/**
 * The blocks that `where` selects, with their whole history of times and
 * people, and their exceptions between `range.from` and `range.to` (all of
 * them without a range).
 */
export async function loadPlanBlocks(
  db: Db,
  where: Prisma.ScheduleBlockWhereInput,
  range?: { from: Date; to: Date },
): Promise<PlanBlock[]> {
  const rows = await db.scheduleBlock.findMany({
    where,
    include: planBlockInclude(range),
    orderBy: [{ weekday: "asc" }, { createdAt: "asc" }],
  });
  return rows.map(toPlanBlock);
}

/**
 * Selects the blocks a person is part of in the regular plan or in an
 * exception between `from` and `to` (both included).
 */
export function blocksOfProfileWhere(
  profileWhere: Prisma.SchoolAssistantProfileWhereInput,
  from: Date,
  to: Date,
): Prisma.ScheduleBlockWhereInput {
  return {
    OR: [
      {
        covers: {
          some: {
            profile: profileWhere,
            AND: [
              { OR: [{ validFrom: null }, { validFrom: { lte: to } }] },
              { OR: [{ validUntil: null }, { validUntil: { gte: from } }] },
            ],
          },
        },
      },
      {
        exceptions: {
          some: {
            date: { gte: from, lte: to },
            covers: { some: { profile: profileWhere } },
          },
        },
      },
    ],
  };
}
