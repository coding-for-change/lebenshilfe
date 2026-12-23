import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";
import { recordAudit, type AuditActor, type AuditEntry } from "@/lib/audit";
import { HOLIDAY_ORDER } from "@/lib/list-order";

// The pools by name only: the schools page names them when it refuses to
// delete a school (#417).
const schoolInclude = {
  holidayPlan: { include: { holidays: { orderBy: HOLIDAY_ORDER } } },
  pools: {
    select: { name: true },
    orderBy: [{ name: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  },
  _count: { select: { children: true } },
} satisfies Prisma.SchoolInclude;

export type SchoolWithRelations = Prisma.SchoolGetPayload<{
  include: typeof schoolInclude;
}>;

export async function listSchools(): Promise<SchoolWithRelations[]> {
  return prisma.school.findMany({
    include: schoolInclude,
    orderBy: [{ name: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
}

export async function findSchoolById(id: string) {
  return prisma.school.findUnique({ where: { id }, include: schoolInclude });
}

export type SchoolData = {
  name: string;
  address: string | null;
  placeId: string | null;
  lat: number | null;
  lng: number | null;
  holidayPlanId: string | null;
};

// ----- Audit of the holiday plan (decided 2026-12-21) ----------------------
// The plan decides on which days direct work for the school's children, and
// pool work for its pools, can be recorded and billed. So every change of a
// school's plan (assigned, switched to another plan, removed) is recorded in
// the transaction of the change: who and when, and the plan's ID before and
// after (null for none), never its name (free text, src/lib/audit.ts). A
// change that keeps the plan is not recorded.

type PlanChange = {
  schoolId: string;
  from: string | null;
  to: string | null;
};

function holidayPlanAudits(
  actor: AuditActor,
  changes: PlanChange[],
): AuditEntry[] {
  return changes
    .filter(({ from, to }) => from !== to)
    .map(
      ({ schoolId, from, to }): AuditEntry => ({
        actor,
        action: "SCHOOL_HOLIDAY_PLAN_CHANGED",
        objectType: "School",
        objectId: schoolId,
        details: { changes: { holidayPlanId: { from, to } } },
      }),
    );
}

/**
 * Locks the rows of the listed schools until the transaction ends (SELECT …
 * FOR UPDATE), one by one in a fixed order, and returns the plan each has
 * now, by school id. A school that doesn't exist is left out. So two changes
 * of one school at the same moment run one after the other, and each records
 * the plan it changed from.
 */
async function lockSchoolPlans(schoolIds: string[], tx: Db) {
  const plans = new Map<string, string | null>();
  for (const id of [...new Set(schoolIds)].sort()) {
    const [row] = await tx.$queryRaw<
      { id: string; holidayPlanId: string | null }[]
    >`SELECT id, holidayPlanId FROM school WHERE id = ${id} FOR UPDATE`;
    if (row) plans.set(row.id, row.holidayPlanId);
  }
  return plans;
}

/** A new school; a plan it starts with is recorded as assigned. */
export async function createSchool(data: SchoolData, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
    const school = await tx.school.create({ data });
    await recordAudit(
      tx,
      holidayPlanAudits(actor, [
        { schoolId: school.id, from: null, to: school.holidayPlanId },
      ]),
    );
    return school;
  });
}

/** Changes a school; a change of its plan is recorded. */
export async function updateSchool(
  id: string,
  data: Partial<SchoolData>,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const before = await lockSchoolPlans([id], tx);
    const school = await tx.school.update({ where: { id }, data });
    await recordAudit(
      tx,
      holidayPlanAudits(actor, [
        {
          schoolId: id,
          from: before.get(id) ?? null,
          to: school.holidayPlanId,
        },
      ]),
    );
    return school;
  });
}

/** Runs `fn` in one database transaction, see `SchoolsFacade.delete`. */
export function runInSchoolTransaction<T>(
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(fn);
}

/**
 * The school `id` with what still uses it (its children counted, its pools
 * by name), or null when there is no such school. Locks the school's row
 * first, until the transaction ends (SELECT … FOR UPDATE): a child or pool
 * given the school at that moment waits for it (its foreign-key check reads
 * the row), so what is read here stays true until the transaction ends. Run
 * it first in the transaction.
 */
export async function findSchoolForDeletion(id: string, tx: Db) {
  await tx.$queryRaw`SELECT id FROM school WHERE id = ${id} FOR UPDATE`;
  return tx.school.findUnique({
    where: { id },
    select: {
      id: true,
      pools: { select: { name: true }, orderBy: { name: "asc" } },
      _count: { select: { children: true } },
    },
  });
}

export async function deleteSchoolById(id: string, tx: Db) {
  await tx.school.delete({ where: { id } });
}

/**
 * Gives the listed schools the plan `holidayPlanId` (null: none), and records
 * each school whose plan changed, in the order the schools were given.
 */
export async function assignHolidayPlan(
  schoolIds: string[],
  holidayPlanId: string | null,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const before = await lockSchoolPlans(schoolIds, tx);
    const result = await tx.school.updateMany({
      where: { id: { in: schoolIds } },
      data: { holidayPlanId },
    });
    await recordAudit(
      tx,
      holidayPlanAudits(
        actor,
        [...new Set(schoolIds)]
          .filter((schoolId) => before.has(schoolId))
          .map((schoolId) => ({
            schoolId,
            from: before.get(schoolId) ?? null,
            to: holidayPlanId,
          })),
      ),
    );
    return result;
  });
}
