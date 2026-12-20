import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { coverageExclude, coverageInclude } from "./scripts/coverage-scope.mjs";
import TestModesReporter from "./scripts/test-modes-reporter.mjs";

// One test setup for the whole project. Run with `npm test`, or
// `npm run test:coverage` for the coverage report in coverage/.
// - src/**/*.test.ts, scripts/**/*.test.*: unit tests next to the code; they
//   never touch a database.
// - src/**/*.test.tsx: React component tests, run in jsdom; tests/**/*.test.tsx
//   for the DOM test setup itself.
// - tests/unit: unit tests that span features.
// - tests/db: tests against a real MySQL, in the project "db". In CI the test
//   job sets TEST_DATABASE_URL (see tests/test-database.ts). Locally, without
//   it, the project's global setup (tests/db/global-setup.ts) starts a
//   throwaway MySQL in Docker for the run, and only when the run has files
//   below tests/db/; without Docker the run fails. They never skip.
// A file named like a test that no project below runs fails the run
// (tests/unit/test-files.test.ts).
//
// Origin: alias, setupFiles and fileParallelism come from vitest.config.mts on
// feat/data-subject-export (#381). The node/jsdom projects and the coverage
// section are new here.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // Server code starts with `import "server-only"`. That package throws
      // on import unless the `react-server` export condition is set, which
      // plain Node never sets. Setting that condition here instead would also
      // load React's server build and break the component tests, so the
      // import resolves to an empty stub. Next.js still enforces the marker in
      // `next build`; tests/lint/server-only.test.ts checks it is in place.
      "server-only": fileURLToPath(
        new URL("./tests/stubs/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    setupFiles: ["./tests/setup.ts"],
    // Vitest's default reporters, plus a JSON report of every test and the
    // mode of every test (coverage/test-modes.json). In CI,
    // scripts/check-quality-gates.mjs reads both to fail the build when a test
    // was skipped, or is marked `fails`, skipped, focused or to do in any
    // spelling.
    reporters: [...configDefaults.reporters, "json", new TestModesReporter()],
    outputFile: { json: "./coverage/test-report.json" },
    // The database tests share one database and empty it before each test,
    // so test files run one after another.
    fileParallelism: false,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: [
            "src/**/*.test.ts",
            "tests/**/*.test.ts",
            "scripts/**/*.test.{ts,mjs}",
            ".claude/hooks/**/*.test.{ts,mjs}",
          ],
          // The database tests run in the project "db" below.
          exclude: [...configDefaults.exclude, "tests/db/**"],
        },
      },
      {
        extends: true,
        test: {
          name: "db",
          environment: "node",
          include: ["tests/db/**/*.test.ts"],
          // Starts a throwaway MySQL when TEST_DATABASE_URL is not set. Vitest
          // runs a project's global setup only when the run has files of that
          // project, so a run of other test files starts nothing.
          globalSetup: ["./tests/db/global-setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["src/**/*.test.tsx", "tests/**/*.test.tsx"],
          setupFiles: ["./tests/setup-dom.ts"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      // The scope is shared with scripts/check-changed-coverage.mjs. Setting
      // `include` also reports files that no test imports, with 0%.
      include: coverageInclude,
      exclude: coverageExclude,
      reporter: ["text-summary", "json", "json-summary", "lcov"],
      reportsDirectory: "./coverage",
      // A floor for the whole codebase. These may only be raised, never
      // lowered. Raise them when coverage grows. New code is held to 80% of
      // its changed lines by scripts/check-changed-coverage.mjs, which keeps
      // the totals going up. Every run includes the database tests, locally
      // too (the project "db" starts its own MySQL), so the floor is the
      // coverage of a full run, rounded down to whole percent.
      // Last measured on test/local-test-db, from test/raise-coverage-floor
      // at 36b585a: statements 73.58%, branches 70.09%, functions 67.3%,
      // lines 73.99%.
      thresholds: {
        statements: 77,
        branches: 74,
        functions: 72,
        lines: 78,
      },
    },
  },
});
