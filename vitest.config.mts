import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// One test setup for the whole project. Run with `npm test`.
// - src/**/*.test.ts: unit tests next to the code; they mock the services
//   they need and never touch a database.
// - tests/unit: unit tests that span features (e.g. the audit log helpers).
// - tests/db: tests against a real MySQL, only when TEST_DATABASE_URL points
//   at a test database (see tests/setup.ts); skipped otherwise.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    setupFiles: ["./tests/setup.ts"],
    // The database tests share one database and empty it before each test,
    // so test files run one after another.
    fileParallelism: false,
  },
});
