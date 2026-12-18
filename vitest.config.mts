import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { coverageExclude, coverageInclude } from "./scripts/coverage-scope.mjs";

// One test setup for the whole project. Run with `npm test`, or
// `npm run test:coverage` for the coverage report in coverage/.
// - src/**/*.test.ts, scripts/**/*.test.*: unit tests next to the code; they
//   never touch a database.
// - src/**/*.test.tsx: React component tests, run in jsdom.
// - tests/unit: unit tests that span features.
// - tests/db: tests against a real MySQL, only when TEST_DATABASE_URL points
//   at a test database (see tests/test-database.ts); skipped otherwise, but in
//   CI the run fails without it.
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
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["src/**/*.test.tsx"],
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
      // A floor for the whole codebase: the coverage measured when it was set,
      // rounded down to whole percent. These may only be raised, never
      // lowered. Raise them when coverage grows. New code is held to 80% of
      // its changed lines by scripts/check-changed-coverage.mjs, which keeps
      // the totals going up.
      // Measured on test/infrastructure: statements 3.38%, branches 3.14%,
      // functions 1.78%, lines 3.19%.
      thresholds: {
        statements: 3,
        branches: 3,
        functions: 1,
        lines: 3,
      },
    },
  },
});
