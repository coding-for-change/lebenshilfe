import { defineConfig, devices } from "@playwright/test";
import { appEnv, baseURL } from "./e2e/env";
import { E2E_PROJECT_DIRS, E2E_TEST_MATCH } from "./playwright.projects";

// End-to-end smoke tests: a few core flows in a real browser against a
// production build of the app. Run with `npm run test:e2e` (see README).
// Anything a unit or database test can check belongs in tests/ (Vitest).
//
// - The app is built and started by the webServer below, with the E2E
//   environment from e2e/env.ts (test values, local services only).
// - e2e/global-setup.ts starts MySQL and S3 (locally), applies the migrations
//   and creates the bucket. Every test then seeds its own data
//   (e2e/fixtures.ts).

// The seed runs in the test workers and uses the app's own modules (auth,
// prisma), which read this environment. Workers inherit process.env.
Object.assign(process.env, appEnv);

const isCI = !!process.env.CI;

export default defineConfig({
  // The seed imports the app's server modules (src/lib/prisma.ts,
  // src/lib/auth.ts), which start with `import "server-only"`. That package
  // throws outside Next.js; tsconfig.scripts.json maps it to an empty stub, as
  // for the tsx scripts.
  tsconfig: "./tsconfig.scripts.json",
  outputDir: "./test-results",
  // One database for the whole run, emptied by every test.
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  // In CI a failed test runs again, at most twice. A test that passes only on
  // a retry is flaky: it does not fail the job, but the summary reporter
  // below flags it (a warning and its own section in the job summary), so it
  // gets fixed rather than hidden. Locally a failure shows at once.
  retries: isCI ? 2 : 0,
  // Each test takes a few seconds. The limits are generous for a slow CI
  // machine, and short enough that a hanging step fails with its own message
  // (actionTimeout, navigationTimeout) instead of eating the test's minute.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // The whole run in CI, with the build and the retries: the E2E job has 15
  // minutes and its test step 10. Locally the first run also pulls the
  // Docker images, so there is no limit.
  globalTimeout: isCI ? 9 * 60_000 : 0,
  reporter: [
    [isCI ? "github" : "list"],
    ["html", { outputFolder: "playwright-report", open: "never" }],
    ...(isCI ? [["./scripts/e2e-summary-reporter.mjs"] as const] : []),
  ],
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL,
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    // Kept for every failed attempt, also of a test that then passed on a
    // retry. CI uploads them as the playwright-report artifact.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  // Each project runs the specs in its own folder (playwright.projects.ts).
  projects: [
    {
      name: "desktop-admin",
      testDir: `./${E2E_PROJECT_DIRS.admin}`,
      testMatch: E2E_TEST_MATCH,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      // A phone with a touch screen, as the Schulbegleiter use the app.
      name: "phone-schulbegleiter",
      testDir: `./${E2E_PROJECT_DIRS.schulbegleiter}`,
      testMatch: E2E_TEST_MATCH,
      use: { ...devices["Pixel 7"] },
    },
  ],
  // The production build, served the way the Docker image serves it: the
  // standalone server (next.config.ts sets output: "standalone", which
  // `next start` does not support) with the static files copied next to it.
  webServer: {
    command: [
      "npm run build",
      "cp -R public .next/standalone/",
      "cp -R .next/static .next/standalone/.next/",
      // The build copies .env and .env.production next to the server, which
      // would load them for any variable not set in its environment.
      "rm -f .next/standalone/.env*",
      "node .next/standalone/server.js",
    ].join(" && "),
    // The login page renders without the database, which global setup only
    // creates once the app is up.
    url: `${baseURL}/login`,
    env: appEnv,
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
