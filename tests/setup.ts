import { vi } from "vitest";
import { loadTestSettings } from "./settings";
import { testDatabaseUrl, workerDatabaseUrl } from "./test-database";

// Runs before every test file (both projects in vitest.config.mts).
//
// Origin: the generic parts of tests/setup.ts on feat/data-subject-export
// (#381): the test-database check, the env defaults and the next/cache and
// storage mocks. The mail mock and the auth-guard mock with actAs()
// (tests/session.ts) come with the audit log tests (#380).

// Database tests run only against a database named for tests
// (TEST_DATABASE_URL, e.g. mysql://root:lebenshilfe@127.0.0.1:3306/lebenshilfe_test;
// see tests/test-database.ts). They empty every table, so they must never
// reach a development or production database: DATABASE_URL is ignored here on
// purpose. In CI a missing TEST_DATABASE_URL stops the run.
// Only the database tests connect the Prisma client. When TEST_DATABASE_URL is
// not set, their global setup starts a throwaway MySQL and sets it
// (tests/db/global-setup.ts); without one they fail (describeDb in
// tests/db/helpers.ts).
// Test files run in parallel, one per Vitest worker at a time, and each
// worker uses a database of its own on that server (workerDatabaseUrl), which
// the global setup creates: no two test files empty the same tables.
const testDatabase = testDatabaseUrl(process.env);
process.env.DATABASE_URL = testDatabase
  ? workerDatabaseUrl(testDatabase, Number(process.env.VITEST_POOL_ID ?? 1))
  : "mysql://unused@127.0.0.1:1/unused_test";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-0123";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
process.env.LOG_PRETTY = "false";
process.env.NEXT_PUBLIC_LOG_LEVEL ??= "silent";

// The instance settings, as the server loads them at start
// (src/instrumentation.ts): the made-up values of scripts/seed-test.json.
loadTestSettings();

// Next.js request APIs are not available outside a request.
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

// No object storage in tests.
vi.mock("@/lib/storage", () => ({
  getBucketName: () => "test-bucket",
  uploadSignaturePng: vi.fn(async () => undefined),
  downloadObject: vi.fn(async () => Buffer.from("")),
  listObjectKeys: vi.fn(async () => [] as string[]),
  listObjects: vi.fn(
    async () => [] as { key: string; lastModified: Date | null }[],
  ),
  deleteObjects: vi.fn(async (keys: string[]) => ({
    deleted: new Set(keys).size,
    failed: [] as string[],
  })),
}));

// No mail in tests.
vi.mock("@/lib/mail", () => ({
  sendMail: vi.fn(async () => undefined),
}));

// Server Actions read the session through these guards; tests choose the
// signed-in user with actAs() (tests/session.ts).
vi.mock("@/lib/auth-guards", async () => {
  const { testSession } = await import("./session");
  const refuse = (why: string): never => {
    throw new Error(`test auth guard: ${why}`);
  };
  const isAdmin = (role: string) => role === "ADMIN" || role === "OWNER";
  return {
    getSession: async () =>
      testSession.user ? { user: testSession.user } : null,
    hasPendingTwoFactor: async () => false,
    requireAuth: async () => testSession.user ?? refuse("not signed in"),
    requireAdmin: async () => {
      const user = testSession.user ?? refuse("not signed in");
      return isAdmin(user.role) ? user : refuse("not an admin");
    },
    requireOwner: async () => {
      const user = testSession.user ?? refuse("not signed in");
      return user.role === "OWNER" ? user : refuse("not an owner");
    },
  };
});
