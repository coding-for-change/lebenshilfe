import "server-only";

import type { Prisma } from "@/generated/prisma";
import { parseIsoDate, type IsoDate } from "./dates";
import { formatIsoDateUtc } from "./utils";
import type { PlanBlock } from "./block-plan";

// Reading and saving Stundenplan blocks (#516), for every feature that reads
// the plan of a date or changes it: children, timesheet, handlungsbedarf and
// vertretung-requests. Each calls it from its services with its own database
// client (only services hold one), like src/lib/entry-overlap.ts.

type Db = Prisma.TransactionClient;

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

const toDate = (d: IsoDate | null) => (d === null ? null : parseIsoDate(d));

/**
 * Saves a block as `after`: creates it when it has no row yet (`created`),
 * deletes it when `after` is null, and otherwise replaces its versions and
 * covers and brings its exceptions in line (unchanged ones keep their row).
 * Returns the block's id. Runs in the caller's transaction.
 */
export async function savePlanBlock(
  tx: Db,
  before: PlanBlock | null,
  after: PlanBlock | null,
): Promise<string | null> {
  if (after === null) {
    if (before) await tx.scheduleBlock.delete({ where: { id: before.id } });
    return null;
  }
  let id = after.id;
  if (before === null) {
    const created = await tx.scheduleBlock.create({
      data: { childId: after.childId, weekday: after.weekday },
    });
    id = created.id;
  } else {
    await tx.scheduleBlockVersion.deleteMany({ where: { blockId: id } });
    await tx.scheduleBlockCover.deleteMany({ where: { blockId: id } });
  }
  if (after.versions.length > 0) {
    await tx.scheduleBlockVersion.createMany({
      data: after.versions.map((v) => ({
        blockId: id,
        validFrom: toDate(v.validFrom),
        validUntil: toDate(v.validUntil),
        startTime: v.startTime,
        endTime: v.endTime,
      })),
    });
  }
  if (after.covers.length > 0) {
    await tx.scheduleBlockCover.createMany({
      data: after.covers.map((c) => ({
        blockId: id,
        profileId: c.profileId,
        validFrom: toDate(c.validFrom),
        validUntil: toDate(c.validUntil),
      })),
    });
  }

  const old = new Map((before?.exceptions ?? []).map((e) => [e.date, e]));
  const kept = new Set<IsoDate>();
  for (const e of after.exceptions) {
    kept.add(e.date);
    const previous = old.get(e.date);
    const same =
      previous &&
      previous.startTime === e.startTime &&
      previous.endTime === e.endTime &&
      previous.cancelled === e.cancelled &&
      previous.coverOverride === e.coverOverride &&
      [...previous.profileIds].sort().join() ===
        [...e.profileIds].sort().join();
    if (same) continue;
    const fields = {
      startTime: e.startTime,
      endTime: e.endTime,
      cancelled: e.cancelled,
      coverOverride: e.coverOverride,
    };
    const exception = await tx.scheduleBlockException.upsert({
      where: { blockId_date: { blockId: id, date: parseIsoDate(e.date) } },
      create: { blockId: id, date: parseIsoDate(e.date), ...fields },
      update: fields,
    });
    await tx.scheduleBlockExceptionCover.deleteMany({
      where: { exceptionId: exception.id },
    });
    if (e.profileIds.length > 0) {
      await tx.scheduleBlockExceptionCover.createMany({
        data: e.profileIds.map((profileId) => ({
          exceptionId: exception.id,
          profileId,
        })),
      });
    }
  }
  const gone = [...old.keys()].filter((d) => !kept.has(d));
  if (gone.length > 0) {
    await tx.scheduleBlockException.deleteMany({
      where: { blockId: id, date: { in: gone.map(parseIsoDate) } },
    });
  }
  return id;
}
