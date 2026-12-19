import { describe } from "vitest";
import type { PrismaClient } from "@/generated/prisma";
import { prisma } from "@/lib/prisma";
import { isTestDatabaseName } from "../test-database";

// Origin: describeDb and resetDatabase from tests/db/helpers.ts on
// feat/data-subject-export (#381). The fixtures there (createUser,
// createChild, createEntry, auditRecords, ...) and ok()/asText() belong to the
// feature PRs whose tests use them.

/** Runs only with a test database (TEST_DATABASE_URL, see tests/setup.ts). */
export const describeDb = describe.skipIf(!process.env.TEST_DATABASE_URL);

/**
 * Empties every table except Prisma's migration history. It asks the database
 * for the tables, so tables added by later migrations are emptied too.
 * It refuses to run on a database without a test name (tests/test-database.ts),
 * whoever calls it. `client` is for the tests of this function.
 */
export async function resetDatabase(client: PrismaClient = prisma) {
  // One connection for all statements, so the database checked is the one
  // emptied, and FOREIGN_KEY_CHECKS applies to the deletes.
  await client.$transaction(async (tx) => {
    const [{ name }] = await tx.$queryRawUnsafe<{ name: string | null }[]>(
      "SELECT DATABASE() AS name",
    );
    if (!name || !isTestDatabaseName(name)) {
      throw new Error(
        `resetDatabase() empties only a test database (its name must end in "_test" or start with "test_"), but is connected to "${name}".`,
      );
    }
    const tables = await tx.$queryRawUnsafe<{ name: string }[]>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> '_prisma_migrations' ORDER BY table_name",
    );
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
    // A failed DELETE rolls the transaction back, but not this session
    // setting: without the finally the pooled connection would keep foreign
    // key checks off for the tests that use it next.
    try {
      for (const { name } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM \`${name}\``);
      }
    } finally {
      await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
    }
  });
}
