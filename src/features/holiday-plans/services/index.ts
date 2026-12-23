import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import type { HolidayPlanEntry, Prisma } from "@/generated/prisma";
import {
  auditChanges,
  recordAudit,
  type AuditActor,
  type AuditDetails,
  type AuditEntry,
} from "@/lib/audit";
import { formatIsoDateUtc } from "@/lib/utils";
import { HOLIDAY_ORDER } from "@/lib/list-order";

export type HolidayPlanWithRelations = Prisma.HolidayPlanGetPayload<{
  include: {
    holidays: true;
    _count: { select: { schools: true } };
  };
}>;

const planInclude = {
  holidays: { orderBy: HOLIDAY_ORDER },
  _count: { select: { schools: true } },
} satisfies Prisma.HolidayPlanInclude;

/** The transaction client the facade hands back to these services. */
export type { Db };

export async function listHolidayPlans(): Promise<HolidayPlanWithRelations[]> {
  return prisma.holidayPlan.findMany({
    include: planInclude,
    orderBy: [{ name: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
}

export async function findHolidayPlanById(id: string, db: Db = prisma) {
  return db.holidayPlan.findUnique({ where: { id }, include: planInclude });
}

export type EntryData = {
  name: string | null;
  startDate: Date;
  endDate: Date;
};

// ----- Audit (#424) ----------------------------------------------------------
// Holiday plans decide on which days direct work can be recorded and billed,
// so every change of a plan or a holiday is recorded, in the transaction of
// the change. Dates with their values; a name is free text and is recorded
// only as present or changed (src/lib/audit.ts).

/** What a holiday's audit record holds: its plan, its days, whether named. */
function holidaySnapshot(holiday: HolidayPlanEntry): AuditDetails {
  return {
    planId: holiday.planId,
    startDate: formatIsoDateUtc(holiday.startDate),
    endDate: formatIsoDateUtc(holiday.endDate),
    hasName: holiday.name !== null,
  };
}

function holidayAudit(
  action: "HOLIDAY_CREATED" | "HOLIDAY_UPDATED" | "HOLIDAY_DELETED",
  actor: AuditActor,
  holiday: HolidayPlanEntry,
  details: AuditDetails,
): AuditEntry {
  return {
    actor,
    action,
    objectType: "HolidayPlanEntry",
    objectId: holiday.id,
    details,
  };
}

function planAudit(
  action:
    | "HOLIDAY_PLAN_CREATED"
    | "HOLIDAY_PLAN_UPDATED"
    | "HOLIDAY_PLAN_DELETED",
  actor: AuditActor,
  planId: string,
  details: AuditDetails,
): AuditEntry {
  return {
    actor,
    action,
    objectType: "HolidayPlan",
    objectId: planId,
    details,
  };
}

/** A plan and its first holidays, each recorded. */
export async function createHolidayPlan(
  name: string,
  entries: EntryData[],
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const plan = await tx.holidayPlan.create({ data: { name } });
    // One by one (not createMany), so every holiday's id goes into its
    // record.
    const holidays: HolidayPlanEntry[] = [];
    for (const entry of entries) {
      holidays.push(
        await tx.holidayPlanEntry.create({
          data: { planId: plan.id, ...entry },
        }),
      );
    }
    await recordAudit(tx, [
      planAudit("HOLIDAY_PLAN_CREATED", actor, plan.id, {
        holidayCount: holidays.length,
      }),
      ...holidays.map((holiday) =>
        holidayAudit("HOLIDAY_CREATED", actor, holiday, {
          holiday: holidaySnapshot(holiday),
        }),
      ),
    ]);
    return plan;
  });
}

/** Renames a plan; recorded when the name changed. */
export async function updateHolidayPlan(
  id: string,
  data: { name: string },
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    await lockHolidayPlan(id, tx);
    const before = await tx.holidayPlan.findUniqueOrThrow({ where: { id } });
    const plan = await tx.holidayPlan.update({ where: { id }, data });
    if (plan.name !== before.name) {
      await recordAudit(
        tx,
        planAudit("HOLIDAY_PLAN_UPDATED", actor, id, {
          changedWithoutContent: ["name"],
        }),
      );
    }
    return plan;
  });
}

/** Runs `fn` in one transaction. */
export function runInTransaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
  return prisma.$transaction(fn);
}

/**
 * Locks the plan's row until the transaction ends (SELECT … FOR UPDATE), and
 * says whether the plan is still there. A school that is given the plan at
 * that moment waits for it (its foreign-key check reads the row), so a count
 * of the plan's schools taken after it stays true until the transaction
 * ends. Take it first, before reading anything else.
 */
export async function lockHolidayPlan(id: string, tx: Db): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM holiday_plan WHERE id = ${id} FOR UPDATE`;
  return rows.length > 0;
}

/**
 * Deletes a plan with its holidays (the database deletes them with it), and
 * records the plan and each holiday. `plan` is the plan as read in `tx`.
 */
export async function deleteHolidayPlan(
  plan: HolidayPlanWithRelations,
  actor: AuditActor,
  tx: Db,
) {
  await tx.holidayPlan.delete({ where: { id: plan.id } });
  await recordAudit(tx, [
    planAudit("HOLIDAY_PLAN_DELETED", actor, plan.id, {
      holidayCount: plan.holidays.length,
    }),
    ...plan.holidays.map((holiday) =>
      holidayAudit("HOLIDAY_DELETED", actor, holiday, {
        holiday: holidaySnapshot(holiday),
        reason: "plan-deleted",
      }),
    ),
  ]);
}

/**
 * The holiday `id` as it is now, locked until the transaction ends
 * (SELECT … FOR UPDATE), or null. So two changes of one holiday at the same
 * moment run one after the other, and each records what it changed from.
 */
export async function findEntryForUpdate(id: string, tx: Db) {
  await tx.$queryRaw`SELECT id FROM holiday_plan_entry WHERE id = ${id} FOR UPDATE`;
  return tx.holidayPlanEntry.findUnique({ where: { id } });
}

/**
 * Adds a holiday to its plan and records it, in the caller's transaction
 * `tx`, which locked the plan first (lockHolidayPlan).
 */
export async function createEntry(
  data: { planId: string } & EntryData,
  actor: AuditActor,
  tx: Db,
) {
  const holiday = await tx.holidayPlanEntry.create({ data });
  await recordAudit(
    tx,
    holidayAudit("HOLIDAY_CREATED", actor, holiday, {
      holiday: holidaySnapshot(holiday),
    }),
  );
  return holiday;
}

/**
 * Changes a holiday, `before` being the holiday as the caller read it in
 * `tx`, and records what changed: the days with their old and new value, the
 * name only as changed. A change that changes nothing is not recorded.
 */
export async function updateEntry(
  before: HolidayPlanEntry,
  patch: Partial<EntryData>,
  actor: AuditActor,
  tx: Db,
) {
  const holiday = await tx.holidayPlanEntry.update({
    where: { id: before.id },
    data: patch,
  });
  const fields = (h: HolidayPlanEntry) => ({
    startDate: formatIsoDateUtc(h.startDate),
    endDate: formatIsoDateUtc(h.endDate),
    name: h.name,
  });
  const { changes, changedWithoutContent } = auditChanges(
    fields(before),
    fields(holiday),
    ["name"],
  );
  if (Object.keys(changes).length > 0 || changedWithoutContent.length > 0) {
    await recordAudit(
      tx,
      holidayAudit("HOLIDAY_UPDATED", actor, holiday, {
        planId: holiday.planId,
        changes,
        changedWithoutContent,
      }),
    );
  }
  return holiday;
}

/** Deletes a holiday as the caller read it in `tx`, and records it. */
export async function deleteEntry(
  holiday: HolidayPlanEntry,
  actor: AuditActor,
  tx: Db,
) {
  await tx.holidayPlanEntry.delete({ where: { id: holiday.id } });
  await recordAudit(
    tx,
    holidayAudit("HOLIDAY_DELETED", actor, holiday, {
      holiday: holidaySnapshot(holiday),
    }),
  );
}

// Holiday entries for the given plans that overlap [rangeStart, rangeEnd].
// Drives the Schulbegleiter "Heute sind Schulferien" banner. Two `@db.Date`
// columns model an inclusive range → overlap is start <= rangeEnd && end >= rangeStart.
export async function listEntriesForPlanIds(
  planIds: string[],
  rangeStart: Date,
  rangeEnd: Date,
) {
  if (planIds.length === 0) return [];
  return prisma.holidayPlanEntry.findMany({
    where: {
      planId: { in: planIds },
      startDate: { lte: rangeEnd },
      endDate: { gte: rangeStart },
    },
    orderBy: HOLIDAY_ORDER,
  });
}
