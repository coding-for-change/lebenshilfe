import { describe } from "vitest";
import { prisma } from "@/lib/prisma";

// Origin: describeDb and resetDatabase from tests/db/helpers.ts on
// feat/data-subject-export (#381). The fixtures there (createUser,
// createChild, createEntry, auditRecords, ...) and ok()/asText() belong to the
// feature PRs whose tests use them.

/** Runs only with a test database (TEST_DATABASE_URL, see tests/setup.ts). */
export const describeDb = describe.skipIf(!process.env.TEST_DATABASE_URL);

/**
 * Empties every table except Prisma's migration history. It asks the database
 * for the tables, so tables added by later migrations are emptied too.
 */
export async function resetDatabase() {
  const tables = await prisma.$queryRawUnsafe<{ name: string }[]>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> '_prisma_migrations'",
  );
  // One connection for all statements, so FOREIGN_KEY_CHECKS applies to them.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
    for (const { name } of tables) {
      await tx.$executeRawUnsafe(`DELETE FROM \`${name}\``);
    }
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
  });
}
