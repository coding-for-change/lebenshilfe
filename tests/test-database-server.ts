// The MySQL server of the database tests, as their global setup
// (tests/db/global-setup.ts) prepares it before the first test runs: the
// databases of the Vitest workers, and the server's settings.
//
// The CI test job's MySQL service takes no server options (the job is frozen,
// see AGENTS.md section 7), so the global setup sets at run time what a
// throwaway test server does not need: flushing the log to disk on every
// commit, and syncing the binary log. Both only matter when the server
// crashes, and the server is thrown away after the run. The local throwaway
// container starts with these settings and more (SPEED_FLAGS in
// tests/test-database-container.ts).
import type { Prisma } from "@/generated/prisma/client";
import { createPrismaClient } from "@/lib/prisma";
import { isTestDatabaseName, workerDatabaseUrl } from "./test-database";

/** Runs one SQL statement on the test database's server. */
export type Execute = (sql: string) => Promise<unknown>;

export const SPEED_SETTINGS =
  "SET GLOBAL innodb_flush_log_at_trx_commit = 0, sync_binlog = 0";

/**
 * Applies SPEED_SETTINGS. They only make the tests faster, so when the user
 * of TEST_DATABASE_URL may not change them (SET GLOBAL needs the
 * SYSTEM_VARIABLES_ADMIN privilege), or the statement fails for any other
 * reason, it logs one line and the run goes on. Tells whether they were
 * applied. (Prisma 6 reported a refused SET GLOBAL as "Server has closed the
 * connection." With Prisma 7, the MariaDB driver 3.5.4 that its adapter pins
 * ends the whole process instead when the server refuses this statement for
 * lack of the privilege; mariadb 3.5.6 fixes that. CI signs in as root, which
 * has the privilege.)
 */
export async function speedUpServer(
  execute: Execute,
  log: (message: string) => void,
): Promise<boolean> {
  try {
    await execute(SPEED_SETTINGS);
    return true;
  } catch (error) {
    const reason = `${(error as Error).message}`.trim().split("\n").at(-1);
    log(
      `The test database's server keeps its settings: "${SPEED_SETTINGS}" failed (${reason}), it needs the SYSTEM_VARIABLES_ADMIN privilege. The tests run, only slower.`,
    );
    return false;
  }
}

/** Statements and queries on one database. */
export interface Connection {
  execute: Execute;
  query: (sql: string) => Promise<Record<string, unknown>[]>;
  /** Runs `work` on one connection, so session settings hold for it. */
  session: (work: (connection: Connection) => Promise<void>) => Promise<void>;
}

/** Opens a Connection to the database at a URL; tests replace it. */
export type Open = (url: string) => {
  connection: Connection;
  close: () => Promise<void>;
};

/**
 * The parts of a database's schema that the copy of createWorkerDatabases()
 * must match, as information_schema describes them, with the migration
 * history.
 */
const SCHEMA = [
  "SELECT TABLE_NAME, TABLE_TYPE, ENGINE, TABLE_COLLATION, CREATE_OPTIONS FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY 1",
  "SELECT TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION, COLUMN_DEFAULT, IS_NULLABLE, COLUMN_TYPE, CHARACTER_SET_NAME, COLLATION_NAME, EXTRA, GENERATION_EXPRESSION FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY 1, 3",
  "SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME, SUB_PART, INDEX_TYPE, IS_VISIBLE, EXPRESSION FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() ORDER BY 1, 2, 4",
  "SELECT r.TABLE_NAME, r.CONSTRAINT_NAME, r.REFERENCED_TABLE_NAME, r.UPDATE_RULE, r.DELETE_RULE, k.COLUMN_NAME, k.REFERENCED_COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA = DATABASE() AS INSIDE FROM information_schema.REFERENTIAL_CONSTRAINTS r JOIN information_schema.KEY_COLUMN_USAGE k ON k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME = r.CONSTRAINT_NAME AND k.TABLE_NAME = r.TABLE_NAME WHERE r.CONSTRAINT_SCHEMA = DATABASE() ORDER BY 1, 2, k.ORDINAL_POSITION",
  "SELECT t.TABLE_NAME, c.CONSTRAINT_NAME, c.CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS c JOIN information_schema.TABLE_CONSTRAINTS t ON t.CONSTRAINT_SCHEMA = c.CONSTRAINT_SCHEMA AND t.CONSTRAINT_NAME = c.CONSTRAINT_NAME WHERE c.CONSTRAINT_SCHEMA = DATABASE() ORDER BY 1, 2",
  "SELECT id, checksum, migration_name, finished_at, rolled_back_at, applied_steps_count FROM _prisma_migrations ORDER BY migration_name, id",
];

/** What the copy cannot take along: a migration that adds one needs a change here. */
const NOT_COPIED =
  "SELECT (SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA = DATABASE()) + (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()) + (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE()) + (SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE()) AS objects";

/**
 * The one difference the copy is allowed: child.updatedAt has no default,
 * but MySQL still marks it DEFAULT_GENERATED in the migrated database,
 * because a migration dropped its default expression
 * (20260521202642_add_child_approved_hours and three later ones), and
 * SHOW CREATE TABLE cannot express that mark. In strict SQL mode, which the
 * app and Prisma use, it changes nothing: both databases refuse an insert
 * without updatedAt. Without strict mode they differ: the migrated database
 * fills in the current time, the copy a zero date. The mark on any other
 * column, or on this one with a default, fails the comparison.
 */
export function withoutLeftoverDefaultMark(
  column: Record<string, unknown>,
): Record<string, unknown> {
  if (
    column.TABLE_NAME !== "child" ||
    column.COLUMN_NAME !== "updatedAt" ||
    column.COLUMN_DEFAULT !== null
  ) {
    return column;
  }
  const extra = String(column.EXTRA).replace("DEFAULT_GENERATED", "").trim();
  return { ...column, EXTRA: extra };
}

/** The schema of the connected database as one text, to compare (SCHEMA). */
async function schemaOf(connection: Connection): Promise<string[]> {
  const parts: string[] = [];
  for (const sql of SCHEMA) {
    let rows = await connection.query(sql);
    if (sql.includes("information_schema.COLUMNS")) {
      rows = rows.map(withoutLeftoverDefaultMark);
    }
    parts.push(
      JSON.stringify(rows, (_key, value) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    );
  }
  return parts;
}

/**
 * Creates the databases of Vitest workers 1 to `workers`
 * (workerDatabaseUrl()) on the server of the test database `url`, as copies
 * of its tables and migration history, all at once. Each is dropped first if
 * an earlier run left it. Returns their URLs.
 *
 * The copy runs SHOW CREATE TABLE of every table of the test database in the
 * new one (with foreign key checks off, so the order does not matter: the
 * foreign keys point into the new database), then copies the rows of
 * _prisma_migrations. That takes a fraction of a second, where `prisma
 * migrate deploy` for each worker took 2 to 13 seconds. Then it compares
 * each copy with the test database (SCHEMA) and fails on any difference but
 * one (withoutLeftoverDefaultMark()), and it refuses a test database with
 * views, triggers, routines or events, which SHOW CREATE TABLE leaves out.
 */
export async function createWorkerDatabases(
  url: string,
  workers: number,
  open: Open,
): Promise<string[]> {
  const base = open(url);
  try {
    const db = base.connection;
    const name = databaseName(url);
    const tables = (
      await db.query(
        "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY 1",
      )
    ).map((row) => String(row.name));
    if (!tables.includes("_prisma_migrations")) {
      throw new Error(
        `The test database ${name} has no migrations. Apply them first: DATABASE_URL=$TEST_DATABASE_URL npx prisma migrate deploy`,
      );
    }
    const [{ objects }] = await db.query(NOT_COPIED);
    if (Number(objects) > 0) {
      throw new Error(
        `The test database ${name} has views, triggers, routines or events, which the workers' copies would not have. Copy them in createWorkerDatabases() (tests/test-database-server.ts).`,
      );
    }
    const [{ charset, collation }] = await db.query(
      "SELECT DEFAULT_CHARACTER_SET_NAME AS charset, DEFAULT_COLLATION_NAME AS collation FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE()",
    );
    const statements: string[] = [];
    for (const table of tables) {
      const [row] = await db.query(`SHOW CREATE TABLE \`${table}\``);
      // The columns are the table's name and its CREATE TABLE statement.
      statements.push(String(Object.values(row)[1]));
    }
    const schema = await schemaOf(db);

    const urls = Array.from({ length: workers }, (_, index) =>
      workerDatabaseUrl(url, index + 1),
    );
    await Promise.all(
      urls.map(async (workerUrl) => {
        const worker = databaseName(workerUrl);
        await dropDatabase(workerUrl, db.execute);
        await db.execute(
          `CREATE DATABASE \`${worker}\` CHARACTER SET ${word(charset)} COLLATE ${word(collation)}`,
        );
        const copy = open(workerUrl);
        try {
          await copy.connection.session(async (session) => {
            await session.execute("SET FOREIGN_KEY_CHECKS = 0");
            try {
              for (const statement of statements) {
                await session.execute(statement);
              }
              await session.execute(
                `INSERT INTO _prisma_migrations SELECT * FROM \`${name}\`._prisma_migrations`,
              );
            } finally {
              await session.execute("SET FOREIGN_KEY_CHECKS = 1");
            }
          });
          const copied = await schemaOf(copy.connection);
          const differs = copied.findIndex((part, i) => part !== schema[i]);
          if (differs !== -1) {
            throw new Error(
              `The copy ${worker} of the test database ${name} differs from it (${SCHEMA[differs].split(" FROM ")[1].split(" ")[0]}).`,
            );
          }
        } finally {
          await copy.close();
        }
      }),
    );
    return urls;
  } finally {
    await base.close();
  }
}

/** A charset or collation name, checked before it goes into SQL. */
function word(value: unknown): string {
  const text = String(value);
  if (!/^\w+$/.test(text)) throw new Error(`Unexpected name: ${text}`);
  return text;
}

/** The test database of `url`; refuses one without a test name. */
function databaseName(url: string): string {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!isTestDatabaseName(name) || name.includes("`")) {
    throw new Error(`"${name}" is not the name of a test database.`);
  }
  return name;
}

/** Drops the test database at `url`; refuses one without a test name. */
export async function dropDatabase(url: string, execute: Execute) {
  await execute(`DROP DATABASE IF EXISTS \`${databaseName(url)}\``);
}

/**
 * Opens a Prisma client for the database at `url` (Open), with the app's
 * connection settings (createPrismaClient() in src/lib/prisma.ts).
 */
export const openDatabase: Open = (url) => {
  const client = createPrismaClient(url);
  const connection = (db: Prisma.TransactionClient): Connection => ({
    execute: (sql) => db.$executeRawUnsafe(sql),
    query: (sql) => db.$queryRawUnsafe<Record<string, unknown>[]>(sql),
    session: (work) => work(connection(db)),
  });
  return {
    connection: {
      ...connection(client),
      session: (work) =>
        client.$transaction((tx) => work(connection(tx)), { timeout: 60_000 }),
    },
    close: () => client.$disconnect(),
  };
};

/** Runs `work` with a connection to the database at `url`, then closes it. */
export async function onServer<T>(
  url: string,
  work: (execute: Execute) => Promise<T>,
): Promise<T> {
  const { connection, close } = openDatabase(url);
  try {
    return await work(connection.execute);
  } finally {
    await close();
  }
}
