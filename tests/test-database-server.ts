// Settings on the MySQL server of the database tests, made by their global
// setup (tests/db/global-setup.ts) before the first test runs.
//
// The CI test job's MySQL service takes no server options (the job is frozen,
// see AGENTS.md section 7), so the global setup sets at run time what a
// throwaway test server does not need: flushing the log to disk on every
// commit, and syncing the binary log. Both only matter when the server
// crashes, and the server is thrown away after the run. The local throwaway
// container starts with these settings and more (SPEED_FLAGS in
// tests/test-database-container.ts).
import { PrismaClient } from "@/generated/prisma";

/** Runs one SQL statement on the test database's server. */
export type Execute = (sql: string) => Promise<unknown>;

export const SPEED_SETTINGS =
  "SET GLOBAL innodb_flush_log_at_trx_commit = 0, sync_binlog = 0";

/**
 * Applies SPEED_SETTINGS. They only make the tests faster, so when the user
 * of TEST_DATABASE_URL may not change them (SET GLOBAL needs the
 * SYSTEM_VARIABLES_ADMIN privilege), or the statement fails for any other
 * reason, it logs one line and the run goes on. Tells whether they were
 * applied. (Prisma reports a refused SET GLOBAL as "Server has closed the
 * connection.")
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

/** Runs `work` with a connection to the database at `url`, then closes it. */
export async function onServer<T>(
  url: string,
  work: (execute: Execute) => Promise<T>,
): Promise<T> {
  const client = new PrismaClient({ datasourceUrl: url });
  try {
    return await work((sql) => client.$executeRawUnsafe(sql));
  } finally {
    await client.$disconnect();
  }
}
