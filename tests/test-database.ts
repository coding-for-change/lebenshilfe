// Which database the tests may use. Used by tests/setup.ts before any test
// runs, and by resetDatabase() (tests/db/helpers.ts) before it empties tables.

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
 * - Not set or empty: undefined, and the database tests are skipped. In CI
 *   (CI is set) it throws instead, so the database tests cannot switch
 *   themselves off unnoticed.
 * - Set to a database without a test name: throws.
 */
export function testDatabaseUrl(
  env: Record<string, string | undefined>,
): string | undefined {
  const url = env.TEST_DATABASE_URL;
  if (!url) {
    if (env.CI) {
      throw new Error(
        "TEST_DATABASE_URL is not set, but CI is: the database tests would be skipped. Set TEST_DATABASE_URL in the CI job that runs the tests.",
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
