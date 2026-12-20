// Which files Playwright runs, in one place. playwright.config.ts builds its
// projects from this, and tests/unit/test-files.test.ts counts these files as
// run. That test cannot load playwright.config.ts itself, because the config
// sets up the E2E environment (ports, database URL) in process.env. So this
// file must stay free of side effects.
//
// It lives here and not in e2e/: .dockerignore keeps e2e/ out of the Docker
// build, but `next build` type-checks tests/ there, including the test that
// imports this file.

/**
 * Each project's folder (its testDir), relative to the repository root. A
 * project runs the specs in its own folder and nowhere else.
 */
export const E2E_PROJECT_DIRS = {
  admin: "e2e/admin",
  schulbegleiter: "e2e/schulbegleiter",
} as const;

/**
 * Which files in a project's folder are specs (every project's testMatch).
 * File names only: the folder comes from testDir. Playwright matches a
 * testMatch glob against the absolute path, so a folder in it ("admin/**")
 * would also match a checkout under /Users/admin/.
 */
export const E2E_TEST_MATCH = "**/*.spec.ts";
