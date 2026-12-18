import { vi } from "vitest";
import { testDatabaseUrl } from "./test-database";

// Runs before every test file (both projects in vitest.config.mts).
//
// Origin: the generic parts of tests/setup.ts on feat/data-subject-export
// (#381): the test-database check, the env defaults and the next/cache and
// storage mocks. The mail mock and the auth-guard mock with actAs()
// (tests/session.ts) stay in the feature PRs that need them.

// Database tests run only against a database named for tests
// (TEST_DATABASE_URL, e.g. mysql://root:lebenshilfe@127.0.0.1:3306/lebenshilfe_test;
// see tests/test-database.ts). They empty every table, so they must never
// reach a development or production database: DATABASE_URL is ignored here on
// purpose. In CI a missing TEST_DATABASE_URL stops the run.
// Without a test database the Prisma client is never connected; the database
// tests are skipped (see tests/db/helpers.ts).
process.env.DATABASE_URL =
  testDatabaseUrl(process.env) ?? "mysql://unused@127.0.0.1:1/unused_test";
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
  listObjectKeys: vi.fn(async () => [] as string[]),
  deleteObjects: vi.fn(async (keys: string[]) => ({
    deleted: new Set(keys).size,
    failed: [] as string[],
  })),
}));
