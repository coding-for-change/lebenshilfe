import "server-only";

import { prisma, type Db } from "@/lib/prisma";

export async function listWorkshops() {
  return prisma.workshop.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export async function findWorkshopById(id: string) {
  return prisma.workshop.findUnique({ where: { id } });
}

export async function insertWorkshop(name: string, description: string | null) {
  return prisma.workshop.create({ data: { name, description } });
}

export async function updateWorkshopPartial(
  id: string,
  patch: { name?: string; description?: string | null },
) {
  return prisma.workshop.update({ where: { id }, data: patch });
}

export async function countAttendancesForWorkshop(workshopId: string) {
  return prisma.workshopAttendance.count({ where: { workshopId } });
}

/** Runs `fn` in one database transaction (see `WorkshopsFacade.delete`). */
export function runInTransaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
  return prisma.$transaction(fn);
}

/**
 * The workshop `id` as it is now, locked until the transaction ends (SELECT …
 * FOR UPDATE), or null when there is none. So a workshop found here can't be
 * deleted by anyone else before the transaction ends.
 */
export async function findWorkshopForUpdate(id: string, tx: Db) {
  await tx.$queryRaw`SELECT id FROM workshop WHERE id = ${id} FOR UPDATE`;
  return tx.workshop.findUnique({ where: { id } });
}

/**
 * Whether `error` is the database refusing to delete a workshop that rows
 * still point at: Prisma's code P2003. Only attendances point at a workshop,
 * and their foreign key is ON DELETE RESTRICT (#445). Read from the code, not
 * with `instanceof`: in `next dev` the error can come from another copy of
 * the generated client (see children/services/absences.ts).
 */
function isStillReferenced(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === "P2003";
}

/**
 * Deletes the workshop `id` and returns true, or returns false and deletes
 * nothing when someone attended it: the database refuses then, also for an
 * attendance saved a moment ago (#445).
 */
export async function deleteWorkshopUnlessAttended(id: string, tx: Db) {
  try {
    await tx.workshop.delete({ where: { id } });
    return true;
  } catch (error) {
    if (isStillReferenced(error)) return false;
    throw error;
  }
}
