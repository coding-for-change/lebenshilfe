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
//   at a test database (see tests/setup.ts); skipped otherwise.
//
// Origin: alias, setupFiles and fileParallelism come from vitest.config.mts on
// feat/data-subject-export (#381). The node/jsdom projects and the coverage
// section are new here.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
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
    },
  },
});
