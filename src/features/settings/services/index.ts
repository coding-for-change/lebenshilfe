import "server-only";
import { prisma } from "@/lib/prisma";

/** Returns all rows of the Setting table (key and raw text value). */
export function listSettings() {
  return prisma.setting.findMany({
    select: { key: true, value: true },
    orderBy: { key: "asc" },
  });
}

/**
 * Replaces the whole Setting table with the given rows, in one transaction: either all
 * old rows are gone and all new ones are written, or nothing changes.
 */
export async function replaceSettings(rows: { key: string; value: string }[]) {
  await prisma.$transaction(async (tx) => {
    await tx.setting.deleteMany();
    await tx.setting.createMany({ data: rows });
  });
}
