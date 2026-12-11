import { vi } from "vitest";

// Runs before every test file (both projects in vitest.config.mts).
//
// Origin: the generic parts of tests/setup.ts on feat/data-subject-export
// (#381): the test-database check, the env defaults and the next/cache and
// storage mocks. The mail mock and the auth-guard mock with actAs()
// (tests/session.ts) come with the audit log tests (#380).

// Database tests run only against a database named for tests
// (TEST_DATABASE_URL, e.g. mysql://root:lebenshilfe@127.0.0.1:3306/lebenshilfe_test).
// They empty every table, so they must never reach a development or production
// database: DATABASE_URL is ignored here on purpose.
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const name = new URL(testDatabaseUrl).pathname.replace(/^\//, "");
  if (!/test/i.test(name)) {
    throw new Error(
      `TEST_DATABASE_URL must point at a test database (its name must contain "test"), got "${name}".`,
    );
  }
  process.env.DATABASE_URL = testDatabaseUrl;
} else {
  // Without a test database the Prisma client is never connected; the
  // database tests are skipped (see tests/db/helpers.ts).
  process.env.DATABASE_URL = "mysql://unused@127.0.0.1:1/unused_test";
}
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-0123";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
process.env.LOG_PRETTY = "false";
process.env.NEXT_PUBLIC_LOG_LEVEL ??= "silent";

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
