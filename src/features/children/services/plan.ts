import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import { recordAudit, type AuditActor, type AuditDetails } from "@/lib/audit";
import {
  blocksOfProfileWhere,
  loadPlanBlocks,
  savePlanBlock,
} from "@/lib/block-plan-db";
import type { IsoDate } from "@/lib/dates";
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

export { savePlanBlock };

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

/** The Schulbegleiter's profile id, null without one. */
export async function findProfileIdOfUser(userId: string, db: Db = prisma) {
  const profile = await db.schoolAssistantProfile.findUnique({
    where: { userId },
    select: { id: true },
  });
  return profile?.id ?? null;
}

/**
 * The blocks of the children, with their history and their exceptions from
 * `from` to `to` (both included).
 */
export async function listPlanBlocksOfChildren(
  childIds: string[],
  from: Date,
  to: Date,
  db: Db = prisma,
) {
  if (childIds.length === 0) return [];
  return loadPlanBlocks(db, { childId: { in: childIds } }, { from, to });
}

/**
 * The blocks a person is part of from `from` to `to` (both included), in
 * the regular plan or in an exception, with the exceptions in that range.
 */
export async function listPlanBlocksOfProfile(
  profileId: string,
  from: Date,
  to: Date,
  db: Db = prisma,
) {
  return loadPlanBlocks(db, blocksOfProfileWhere({ id: profileId }, from, to), {
    from,
    to,
  });
}

/** What a substitute sees of a child: its name and the quarter hours. */
export async function listChildrenForSubstitute(childIds: string[]) {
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
  });
}
