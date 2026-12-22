import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { describeDb, resetDatabase } from "./helpers";

// Checks the database test setup itself: migrations applied, and
// resetDatabase() empties every table, including tables whose foreign keys
// forbid deleting a referenced row.

/** The row count of every table except Prisma's migration history. */
async function rowCounts() {
  const tables = await prisma.$queryRawUnsafe<{ name: string }[]>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> '_prisma_migrations' ORDER BY table_name",
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const [{ rows }] = await prisma.$queryRawUnsafe<{ rows: bigint }[]>(
      `SELECT COUNT(*) AS \`rows\` FROM \`${name}\``,
    );
    counts[name] = Number(rows);
  }
  return counts;
}

/**
 * Puts at least one row into every table.
 * - A pool with its school and Kostenträger: pool's foreign keys to both are
 *   ON DELETE RESTRICT, so with foreign key checks on, deleting the
 *   Kostenträger (which comes first by name) fails.
 * - A user with a session (ON DELETE CASCADE).
 * - One row in every other table, so that tables added by later migrations
 *   get one too. Without strict SQL mode MySQL fills required columns with
 *   their type's implicit default ('', 0, a zero date, the first enum value),
 *   and without foreign key checks the rows may reference nothing.
 */
async function seedEveryTable() {
  await prisma.user.create({
    data: {
      id: "reset-user",
      name: "Reset Test",
      email: "reset@example.test",
      sessions: {
        create: {
          id: "reset-session",
          token: "reset-token",
          expiresAt: new Date("2030-01-01T00:00:00.000Z"),
        },
      },
    },
  });
  await prisma.pool.create({
    data: {
      id: "reset-pool",
      name: "Reset Pool",
      school: { create: { id: "reset-school", name: "Reset School" } },
      kostentraeger: {
        create: { id: "reset-kostentraeger", name: "Reset Kostenträger" },
      },
    },
  });
  const empty = Object.entries(await rowCounts())
    .filter(([, rows]) => rows === 0)
    .map(([name]) => name);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET @seed_sql_mode = @@SESSION.sql_mode");
    await tx.$executeRawUnsafe(
      "SET SESSION sql_mode = '', FOREIGN_KEY_CHECKS = 0",
    );
    try {
      for (const name of empty) {
        await tx.$executeRawUnsafe(`INSERT INTO \`${name}\` () VALUES ()`);
      }
    } finally {
      await tx.$executeRawUnsafe(
        "SET SESSION sql_mode = @seed_sql_mode, FOREIGN_KEY_CHECKS = 1",
      );
    }
  });
}

/** Open connections to this database that have foreign key checks off. */
async function connectionsWithoutForeignKeyChecks() {
  return prisma.$queryRawUnsafe<{ id: bigint }[]>(
    "SELECT t.PROCESSLIST_ID AS id FROM performance_schema.variables_by_thread v JOIN performance_schema.threads t USING (THREAD_ID) WHERE v.VARIABLE_NAME = 'foreign_key_checks' AND v.VARIABLE_VALUE = 'OFF' AND t.PROCESSLIST_DB = DATABASE()",
  );
}

describeDb("resetDatabase", () => {
  // Other test files may leave rows behind; start from an empty database.
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("empties every table, keeping the migration history", async () => {
    await seedEveryTable();
    const before = await rowCounts();
    expect(Object.keys(before).length).toBeGreaterThan(20);
    expect(Object.keys(before).filter((name) => before[name] === 0)).toEqual(
      [],
    );

    await resetDatabase();

    const after = await rowCounts();
    expect(Object.keys(after).filter((name) => after[name] > 0)).toEqual([]);
    const [{ migrations }] = await prisma.$queryRawUnsafe<
      { migrations: bigint }[]
    >("SELECT COUNT(*) AS migrations FROM _prisma_migrations");
    expect(Number(migrations)).toBeGreaterThan(0);
  });

  it("turns foreign key checks back on", async () => {
    await seedEveryTable();
    await resetDatabase();
    expect(await connectionsWithoutForeignKeyChecks()).toEqual([]);
  });

  it("turns foreign key checks back on when a delete fails", async () => {
    // resetDatabase() empties what information_schema.tables lists, views
    // included. DELETE fails on a view that cannot be updated.
    await prisma.$executeRawUnsafe(
      "CREATE VIEW reset_test_view AS SELECT COUNT(*) AS n FROM `user`",
    );
    try {
      await expect(resetDatabase()).rejects.toThrow(
        "The target table reset_test_view of the DELETE is not updatable",
      );
    } finally {
      await prisma.$executeRawUnsafe("DROP VIEW IF EXISTS reset_test_view");
    }
    expect(await connectionsWithoutForeignKeyChecks()).toEqual([]);
  });
});

describe("resetDatabase when a delete fails", () => {
  it("turns foreign key checks back on and passes the error on", async () => {
    const statements: string[] = [];
    const tx = {
      $queryRawUnsafe: async (sql: string) =>
        sql === "SELECT DATABASE() AS name"
          ? [{ name: "lebenshilfe_test" }]
          : [{ name: "child" }, { name: "user" }],
      $executeRawUnsafe: async (sql: string) => {
        statements.push(sql);
        if (sql === "DELETE FROM `child`") throw new Error("delete failed");
        return 0;
      },
    };
    const client = {
      $transaction: async (run: (t: typeof tx) => Promise<void>) => run(tx),
    } as unknown as PrismaClient;

    await expect(resetDatabase(client)).rejects.toThrow("delete failed");
    expect(statements).toEqual([
      "SET FOREIGN_KEY_CHECKS = 0",
      "DELETE FROM `child`",
      "SET FOREIGN_KEY_CHECKS = 1",
    ]);
  });
});

describe("resetDatabase on another database", () => {
  it.each(["lebenshilfe", "lebenshilfe_latest", null])(
    "refuses %j without deleting anything",
    async (name) => {
      const statements: string[] = [];
      const tx = {
        $queryRawUnsafe: async (sql: string) =>
          sql === "SELECT DATABASE() AS name" ? [{ name }] : [{ name: "user" }],
        $executeRawUnsafe: async (sql: string) => {
          statements.push(sql);
          return 0;
        },
      };
      const client = {
        $transaction: async (run: (t: typeof tx) => Promise<void>) => run(tx),
      } as unknown as PrismaClient;

      await expect(resetDatabase(client)).rejects.toThrow(
        `resetDatabase() empties only a test database (its name must end in "_test" or start with "test_"), but is connected to "${name}".`,
      );
      expect(statements).toEqual([]);
    },
  );
});
