import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";

export type CostBearerRecord = Prisma.KostentraegerGetPayload<object>;

export async function listKostentraeger() {
  return prisma.kostentraeger.findMany({
    orderBy: [{ name: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
}

export async function findKostentraegerById(id: string) {
  return prisma.kostentraeger.findUnique({ where: { id } });
}

export async function createKostentraeger(data: {
  name: string;
  email: string | null;
  address: string | null;
}) {
  return prisma.kostentraeger.create({ data });
}

export async function updateKostentraeger(
  id: string,
  data: { name: string; email: string | null; address: string | null },
) {
  return prisma.kostentraeger.update({ where: { id }, data });
}

/** Runs `fn` in one database transaction, see `CostBearersFacade.delete`. */
export function runInCostBearerTransaction<T>(
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(fn);
}

/**
 * The cost bearer `id` with what still uses it (its children counted, its
 * pools by name), or null when there is no such cost bearer. Locks its row
 * first, until the transaction ends (SELECT … FOR UPDATE): a child or pool
 * given the cost bearer at that moment waits for it (its foreign-key check
 * reads the row), so what is read here stays true until the transaction
 * ends. Run it first in the transaction.
 */
export async function findKostentraegerForDeletion(id: string, tx: Db) {
  await tx.$queryRaw`SELECT id FROM kostentraeger WHERE id = ${id} FOR UPDATE`;
  return tx.kostentraeger.findUnique({
    where: { id },
    select: {
      id: true,
      pools: { select: { name: true }, orderBy: { name: "asc" } },
      _count: { select: { children: true } },
    },
  });
}

export async function deleteKostentraegerById(id: string, tx: Db) {
  await tx.kostentraeger.delete({ where: { id } });
}
