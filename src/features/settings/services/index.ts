import "server-only";
import { prisma } from "@/lib/prisma";

/** Returns all rows of the Setting table (key and raw text value). */
export function listSettings() {
  return prisma.setting.findMany({
    select: { key: true, value: true },
    orderBy: { key: "asc" },
  });
}
