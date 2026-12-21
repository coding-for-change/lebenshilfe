// Which database the tests may use. Used by tests/setup.ts before any test
// runs, by the global setup of the database tests (tests/db/global-setup.ts),
// by describeDb() and by resetDatabase() (tests/db/helpers.ts) before it
// empties tables.

/**
 * Whether a database name clearly belongs to a test database: it ends in
 * "_test" or starts with "test_" (CI uses lebenshilfe_test). A name that
 * merely contains "test", such as lebenshilfe_latest, does not count.
 */
export function isTestDatabaseName(name: string): boolean {
  return /^test_|_test$/i.test(name);
}

/**
 * The database URL for the database tests, from TEST_DATABASE_URL.
 * - Not set or empty: undefined. Only the database tests need one, and when
 *   they are part of a run, their global setup (tests/db/global-setup.ts)
 *   starts a throwaway MySQL and sets it. In CI (CI is set) it throws
 *   instead: there the test job provides the database.
 * - Set to a database without a test name: throws.
 */
export function testDatabaseUrl(
  env: Record<string, string | undefined>,
): string | undefined {
  const url = env.TEST_DATABASE_URL;
  if (!url) {
    if (env.CI) {
      throw new Error(
        "TEST_DATABASE_URL is not set, but CI is: in CI the test job provides the test database, and no container is started. Set TEST_DATABASE_URL in the CI job that runs the tests.",
      );
    }
    return undefined;
  }
  const name = new URL(url).pathname.replace(/^\//, "");
  if (!isTestDatabaseName(name)) {
    throw new Error(
      `TEST_DATABASE_URL must point at a test database (its name must end in "_test" or start with "test_"), got "${name}".`,
    );
  }
  return url;
}

/**
 * The database of Vitest worker `poolId` (VITEST_POOL_ID, 1 to the number
 * of workers) on the server of the test database `url`: "_w<poolId>" goes
 * before the name's "_test" (lebenshilfe_test → lebenshilfe_w3_test), or at
 * the end of a name that starts with "test_" (test_app → test_app_w3). Each
 * worker empties only its own database, so test files run in parallel; the
 * global setup of the database tests creates these databases
 * (tests/db/global-setup.ts).
 */
export function workerDatabaseUrl(url: string, poolId: number): string {
  const worker = new URL(url);
  const name = worker.pathname.replace(/^\//, "");
  worker.pathname = `/${
    /_test$/i.test(name)
      ? name.replace(/_test$/i, (suffix) => `_w${poolId}${suffix}`)
      : `${name}_w${poolId}`
  }`;
  return worker.toString();
}

/** Why the database tests cannot run, and what to do about it. */
export const NO_TEST_DATABASE =
  'The database tests (tests/db/) need a MySQL test database, and they never skip. Start Docker, so that the test run can start a throwaway MySQL by itself, or set TEST_DATABASE_URL to a test database (its name must end in "_test" or start with "test_"). Die Datenbanktests brauchen eine MySQL-Testdatenbank: Docker starten oder TEST_DATABASE_URL setzen.';

/**
 * The test database's URL (testDatabaseUrl()); throws NO_TEST_DATABASE
 * without one, so a database test fails instead of skipping.
 */
export function requireTestDatabaseUrl(
  env: Record<string, string | undefined>,
): string {
  const url = testDatabaseUrl(env);
  if (!url) throw new Error(NO_TEST_DATABASE);
  return url;
}
