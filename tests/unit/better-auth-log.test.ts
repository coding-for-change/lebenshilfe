import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { auth } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { captureServerLog } from "../server-log";

// Better Auth logs some failures itself, for example a sign-up whose user
// could not be created, with the error as an argument. Its own logger would
// print to the console with that error's message, which can quote the email.
// src/lib/auth.ts routes its log lines through the server logger instead
// (logBetterAuth in src/lib/logger.ts). The test calls the logger Better Auth
// was configured with, as its sign-up does.

const ADDRESS = "testperson@example.org";

let log: ReturnType<typeof captureServerLog>;

beforeEach(() => {
  log = captureServerLog(logger);
});

afterEach(() => {
  log.stop();
  vi.restoreAllMocks();
});

it("writes Better Auth's error lines through the server logger, without the address", async () => {
  const consoleCalls = (["error", "warn", "info", "log"] as const).map(
    (method) => vi.spyOn(console, method).mockImplementation(() => {}),
  );
  // What Prisma throws when a second sign-up with the same email races the
  // first one.
  const error = Object.assign(
    new Error(
      `Unique constraint failed: Duplicate entry '${ADDRESS}' for key 'user_email_key'`,
    ),
    { name: "PrismaClientKnownRequestError", code: "P2002" },
  );

  const { logger: betterAuthLogger } = await auth.$context;
  betterAuthLogger.error("Failed to create user", error);

  for (const spy of consoleCalls) expect(spy).not.toHaveBeenCalled();
  const written = log.lines.join("\n");
  expect(written).not.toContain("testperson");
  expect(written).not.toContain("example.org");
  expect(log.parsed()).toEqual([
    expect.objectContaining({
      level: "error",
      msg: "[better-auth] Failed to create user",
      err: expect.objectContaining({
        type: "PrismaClientKnownRequestError",
        code: "P2002",
      }),
    }),
  ]);
});
