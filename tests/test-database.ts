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
