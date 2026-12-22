import { describe, expect, it } from "vitest";
import {
  SPEED_SETTINGS,
  createWorkerDatabases,
  dropDatabase,
  speedUpServer,
  type Connection,
  type Open,
} from "../test-database-server";

const SERVER = "mysql://root:secret@127.0.0.1:3306";
const TEST_DATABASE = `${SERVER}/lebenshilfe_test`;

/**
 * A MySQL server in memory, for createWorkerDatabases(): every statement
 * goes into `log` as "<database>: <sql>". Schema queries answer the same for
 * every database unless `schema` (or `columns`, for the columns) says
 * otherwise.
 */
function fakeServer({
  tables = ["_prisma_migrations", "child"],
  objects = 0,
  schema = () => "the schema",
  columns,
}: {
  tables?: string[];
  objects?: number;
  schema?: (database: string) => string;
  columns?: (database: string) => Record<string, unknown>[];
} = {}) {
  const log: string[] = [];
  const open: Open = (url) => {
    const database = new URL(url).pathname.slice(1);
    const connection: Connection = {
      execute: async (sql) => log.push(`${database}: ${sql}`),
      query: async (sql) => {
        if (sql.includes("TABLE_TYPE = 'BASE TABLE'")) {
          return tables.map((name) => ({ name }));
        }
        if (sql.includes(" AS objects")) return [{ objects: BigInt(objects) }];
        if (sql.includes("information_schema.SCHEMATA")) {
          return [{ charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci" }];
        }
        const show = /^SHOW CREATE TABLE `(\w+)`$/.exec(sql);
        if (show) {
          return [{ f0: show[1], f1: `CREATE TABLE \`${show[1]}\` (…)` }];
        }
        if (columns && sql.includes("information_schema.COLUMNS")) {
          return columns(database);
        }
        return [{ schema: schema(database), sql }];
      },
      session: async (work) => {
        log.push(`${database}: (one session)`);
        await work(connection);
      },
    };
    return {
      connection,
      close: async () => {
        log.push(`${database}: (closed)`);
      },
    };
  };
  return { open, log };
}

describe("createWorkerDatabases", () => {
  it("copies the test database's tables and migration history into each worker's database", async () => {
    const { open, log } = fakeServer();

    const urls = await createWorkerDatabases(TEST_DATABASE, 2, open);

    expect(urls).toEqual([
      `${SERVER}/lebenshilfe_w1_test`,
      `${SERVER}/lebenshilfe_w2_test`,
    ]);
    for (const worker of ["lebenshilfe_w1_test", "lebenshilfe_w2_test"]) {
      // Made anew on the test database's connection, with its charset.
      const made = [
        `lebenshilfe_test: DROP DATABASE IF EXISTS \`${worker}\``,
        `lebenshilfe_test: CREATE DATABASE \`${worker}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
      ];
      expect(log.filter((line) => made.includes(line))).toEqual(made);
      // Its tables in one session, with foreign key checks off meanwhile.
      expect(log.filter((line) => line.startsWith(`${worker}:`))).toEqual([
        `${worker}: (one session)`,
        `${worker}: SET FOREIGN_KEY_CHECKS = 0`,
        `${worker}: CREATE TABLE \`_prisma_migrations\` (…)`,
        `${worker}: CREATE TABLE \`child\` (…)`,
        `${worker}: INSERT INTO _prisma_migrations SELECT * FROM \`lebenshilfe_test\`._prisma_migrations`,
        `${worker}: SET FOREIGN_KEY_CHECKS = 1`,
        `${worker}: (closed)`,
      ]);
    }
    expect(log.at(-1)).toBe("lebenshilfe_test: (closed)");
  });

  it("fails when a copy differs from the test database", async () => {
    const { open, log } = fakeServer({
      schema: (database) =>
        database === "lebenshilfe_w2_test" ? "another schema" : "the schema",
    });

    await expect(createWorkerDatabases(TEST_DATABASE, 2, open)).rejects.toThrow(
      "The copy lebenshilfe_w2_test of the test database lebenshilfe_test differs from it (information_schema.TABLES).",
    );
    expect(log).toContain("lebenshilfe_w2_test: (closed)");
    expect(log.at(-1)).toBe("lebenshilfe_test: (closed)");
  });

  // The migrated database marks child.updatedAt DEFAULT_GENERATED although it
  // has no default; the copy cannot (withoutLeftoverDefaultMark()).
  const column = (table: string, name: string, extra: string) => ({
    TABLE_NAME: table,
    COLUMN_NAME: name,
    COLUMN_DEFAULT: null,
    COLUMN_TYPE: "datetime(3)",
    EXTRA: extra,
  });
  const markedOnlyInTheTestDatabase =
    (table: string, name: string) => (database: string) => [
      column(
        table,
        name,
        database === "lebenshilfe_test" ? "DEFAULT_GENERATED" : "",
      ),
    ];

  it("accepts a copy without the leftover DEFAULT_GENERATED mark of child.updatedAt", async () => {
    const { open } = fakeServer({
      columns: markedOnlyInTheTestDatabase("child", "updatedAt"),
    });

    await expect(
      createWorkerDatabases(TEST_DATABASE, 2, open),
    ).resolves.toEqual([
      `${SERVER}/lebenshilfe_w1_test`,
      `${SERVER}/lebenshilfe_w2_test`,
    ]);
  });

  it.each([
    ["event", "updatedAt"],
    ["child", "createdAt"],
    ["session", "updatedAt"],
  ])(
    "fails when the copy lacks the DEFAULT_GENERATED mark of %s.%s",
    async (table, name) => {
      const { open } = fakeServer({
        columns: markedOnlyInTheTestDatabase(table, name),
      });

      await expect(
        createWorkerDatabases(TEST_DATABASE, 1, open),
      ).rejects.toThrow(
        "The copy lebenshilfe_w1_test of the test database lebenshilfe_test differs from it (information_schema.COLUMNS).",
      );
    },
  );

  it("fails when the copy lacks the mark of child.updatedAt while it has a default", async () => {
    const { open } = fakeServer({
      columns: (database) => [
        {
          ...column(
            "child",
            "updatedAt",
            database === "lebenshilfe_test" ? "DEFAULT_GENERATED" : "",
          ),
          COLUMN_DEFAULT: "CURRENT_TIMESTAMP(3)",
        },
      ],
    });

    await expect(createWorkerDatabases(TEST_DATABASE, 1, open)).rejects.toThrow(
      "differs from it (information_schema.COLUMNS).",
    );
  });

  it("refuses a test database without migrations", async () => {
    const { open, log } = fakeServer({ tables: ["child"] });

    await expect(createWorkerDatabases(TEST_DATABASE, 2, open)).rejects.toThrow(
      "The test database lebenshilfe_test has no migrations.",
    );
    expect(log).toEqual(["lebenshilfe_test: (closed)"]);
  });

  it("refuses a test database with views, triggers, routines or events, which it would not copy", async () => {
    const { open, log } = fakeServer({ objects: 1 });

    await expect(createWorkerDatabases(TEST_DATABASE, 2, open)).rejects.toThrow(
      "The test database lebenshilfe_test has views, triggers, routines or events",
    );
    expect(log).toEqual(["lebenshilfe_test: (closed)"]);
  });
});

describe("dropDatabase", () => {
  it("drops a test database", async () => {
    const statements: string[] = [];
    await dropDatabase(`${SERVER}/lebenshilfe_w1_test`, async (sql) =>
      statements.push(sql),
    );
    expect(statements).toEqual([
      "DROP DATABASE IF EXISTS `lebenshilfe_w1_test`",
    ]);
  });

  it.each(["lebenshilfe", "lebenshilfe_dev", "x`_test"])(
    "refuses to drop %s",
    async (name) => {
      const statements: string[] = [];
      await expect(
        dropDatabase(`${SERVER}/${name}`, async (sql) => statements.push(sql)),
      ).rejects.toThrow("is not the name of a test database");
      expect(statements).toEqual([]);
    },
  );
});

describe("speedUpServer", () => {
  it("switches off the flushes that only matter after a crash", async () => {
    const statements: string[] = [];
    const logged: string[] = [];

    const applied = await speedUpServer(
      async (sql) => statements.push(sql),
      (message) => logged.push(message),
    );

    expect(applied).toBe(true);
    expect(statements).toEqual([
      "SET GLOBAL innodb_flush_log_at_trx_commit = 0, sync_binlog = 0",
    ]);
    expect(logged).toEqual([]);
  });

  it("says so in one line and goes on when the user may not change them", async () => {
    const logged: string[] = [];

    // What Prisma says when MySQL refuses SET GLOBAL to a user without the
    // privilege.
    const applied = await speedUpServer(
      async () => {
        throw new Error(
          "\nInvalid `prisma.$executeRawUnsafe()` invocation:\n\n\nServer has closed the connection.",
        );
      },
      (message) => logged.push(message),
    );

    expect(applied).toBe(false);
    expect(logged).toEqual([
      `The test database's server keeps its settings: "${SPEED_SETTINGS}" failed (Server has closed the connection.), it needs the SYSTEM_VARIABLES_ADMIN privilege. The tests run, only slower.`,
    ]);
  });
});
