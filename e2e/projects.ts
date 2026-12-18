// Which files Playwright runs, in one place. playwright.config.ts builds its
// testDir and projects from this, and tests/unit/test-files.test.ts counts
// these files as run. That test cannot load playwright.config.ts itself,
// because the config sets up the E2E environment (ports, database URL) in
// process.env. So this file must stay free of side effects.

/** Playwright's testDir, relative to the repository root. */
export const E2E_TEST_DIR = "e2e";

/** Each project's testMatch, relative to E2E_TEST_DIR. */
export const E2E_TEST_MATCH = {
  admin: "admin/**/*.spec.ts",
  schulbegleiter: "schulbegleiter/**/*.spec.ts",
} as const;
