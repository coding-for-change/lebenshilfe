import "server-only";

import { prisma } from "@/lib/prisma";

/**
 * Asks the database the most trivial question there is, through the app's own
 * client and connection pool. Resolves when it answers, throws its error
 * otherwise. Reads no table, so it says nothing about the data.
 */
export async function pingDatabase(): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
}
