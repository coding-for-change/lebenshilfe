import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import { recordAudit, type AuditActor, type AuditDetails } from "@/lib/audit";
import { loadPlanBlocks } from "@/lib/block-plan-query";
import type { PlanBlock } from "@/lib/block-plan";
import { parseIsoDate, type IsoDate } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";

// Stundenplan blocks with validity periods (#516, draft): reads and writes.
// The rules live in ChildrenFacade and src/lib/block-plan.ts; these only
// read and save.

export type PlanAuditAction =
  | "SCHEDULE_BLOCK_CREATED"
  | "SCHEDULE_BLOCK_TIMES_CHANGED"
  | "SCHEDULE_BLOCK_COVER_CHANGED"
  | "SCHEDULE_BLOCK_REMOVED";

/** Every block of the child with its whole history. */
export async function listPlanBlocksForChild(childId: string, db: Db = prisma) {
  return loadPlanBlocks(db, { childId });
}

/** The child of a block, read before its transaction locks the child. */
export async function findBlockChildId(blockId: string) {
  const block = await prisma.scheduleBlock.findUnique({
    where: { id: blockId },
    select: { childId: true },
  });
  return block?.childId ?? null;
}

export async function findPlanBlock(blockId: string, db: Db = prisma) {
  const [block] = await loadPlanBlocks(db, { id: blockId });
  return block ?? null;
}

/** The names of the people, for messages; unknown IDs are missing. */
export async function findProfileNames(
  profileIds: string[],
  db: Db = prisma,
): Promise<Map<string, string>> {
  if (profileIds.length === 0) return new Map();
  const rows = await db.schoolAssistantProfile.findMany({
    where: { id: { in: profileIds } },
    select: { id: true, name: true },
  });
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * The last day of each person's latest handed-over month (a monthly report
 * exists for it), by profile. All people when `profileIds` is not given.
 * A person without an account or without a report is missing.
 */
export async function listHandedOverUntil(
  profileIds?: string[],
  db: Db = prisma,
): Promise<Map<string, IsoDate>> {
  if (profileIds && profileIds.length === 0) return new Map();
  const profiles = await db.schoolAssistantProfile.findMany({
    where: {
      userId: { not: null },
      ...(profileIds && { id: { in: profileIds } }),
    },
    select: {
      id: true,
      user: {
        select: {
          monthlyReports: {
            select: { year: true, month: true },
            orderBy: [{ year: "desc" }, { month: "desc" }],
            take: 1,
          },
        },
      },
    },
  });
  const out = new Map<string, IsoDate>();
  for (const p of profiles) {
    const latest = p.user?.monthlyReports[0];
    if (!latest) continue;
    // Day 0 of the next month is the last day of this one.
    out.set(
      p.id,
      formatIsoDateUtc(new Date(Date.UTC(latest.year, latest.month, 0))),
    );
  }
  return out;
}

const date = (d: IsoDate | null) => (d === null ? null : parseIsoDate(d));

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
        validFrom: date(v.validFrom),
        validUntil: date(v.validUntil),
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
        validFrom: date(c.validFrom),
        validUntil: date(c.validUntil),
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

/** One audit record of a plan change, in the change's transaction. */
export async function recordPlanAudit(
  tx: Db,
  actor: AuditActor,
  action: PlanAuditAction,
  block: { id: string; childId: string },
  details: AuditDetails,
) {
  await recordAudit(tx, {
    actor,
    action,
    objectType: "ScheduleBlock",
    objectId: block.id,
    childId: block.childId,
    details,
  });
}
