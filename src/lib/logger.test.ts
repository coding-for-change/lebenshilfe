import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureServerLog } from "../../tests/server-log";
import { Prisma } from "@/generated/prisma";
import {
  BETTER_AUTH_MESSAGE_WITHHELD,
  ERROR_WITHOUT_MESSAGE,
  errorFields,
  logBetterAuth,
  logger,
  type BetterAuthLogLevel,
} from "@/lib/logger";

// The real server logger: its output is caught where it is written, after
// redaction and the serializers.

let log: ReturnType<typeof captureServerLog>;
let lines: string[];

beforeEach(() => {
  log = captureServerLog(logger);
  lines = log.lines;
});

afterEach(() => {
  log.stop();
});

function logged() {
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]) as Record<string, unknown>;
}

describe("logger redaction", () => {
  it("removes signature storage keys, at the top level and one level down", () => {
    logger.error(
      {
        profileId: "profile-1",
        signatureKey: "signatures/events/user-1/a.png",
        supervisorSignatureKey: "signatures/monthly/user-1/2026-11.png",
        failedObjectKeys: ["signatures/events/user-1/b.png"],
        entry: {
          signatureKey: "signatures/events/user-1/c.png",
          supervisorSignatureKey: "signatures/monthly/user-1/2026-10.png",
          failedObjectKeys: ["signatures/events/user-1/d.png"],
        },
      },
      "something failed",
    );

    const line = logged();
    expect(lines[0]).not.toContain("signatures/");
    expect(line).toMatchObject({
      profileId: "profile-1",
      entry: {},
      msg: "something failed",
    });
  });

  it("keeps fields that are not on the list", () => {
    logger.info({ profileId: "profile-1", failedFiles: 2 }, "counts only");

    expect(logged()).toMatchObject({ profileId: "profile-1", failedFiles: 2 });
  });
});

// Made-up personal data that an error can carry. None of it may reach a line.
const PERSONAL = ["sam@example.test", "sam@", "example.test", "Beispiel"];

function expectNoPersonalData(line: string) {
  for (const part of PERSONAL) expect(line).not.toContain(part);
}

/**
 * An error as a line holds it: name and code, and the frames of its stack
 * down to this test file, where the error was made.
 */
function withFrames(fields: { type: string; code: string | null }) {
  return {
    ...fields,
    stack: expect.stringMatching(/^\s*at .*logger\.test\.ts:\d+:\d+/),
  };
}

/** Every line of a stack the log writes is a frame. */
function expectFramesOnly(stack: unknown) {
  expect(typeof stack).toBe("string");
  for (const line of (stack as string).split("\n")) {
    expect(line).toMatch(/^\s*at \S/);
  }
}

describe("errors in the server log", () => {
  const prismaUniqueError = () =>
    new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed: Duplicate entry 'sam@example.test' for key 'User_email_key'",
      {
        code: "P2002",
        clientVersion: "test",
        meta: {
          modelName: "User",
          driverAdapterError: {
            cause: {
              originalMessage:
                "Duplicate entry 'sam@example.test' for key 'User_email_key'",
            },
          },
        },
      },
    );
  const prismaValidationError = () =>
    new Prisma.PrismaClientValidationError(
      'Invalid `prisma.user.create()` invocation:\n\n{\n  data: {\n    email: "sam@example.test",\n    name: "Sam Beispiel"\n  }\n}\n\nArgument `id` is missing.',
      { clientVersion: "test" },
    );
  // nodemailer's error when the mail server refuses the recipient.
  const smtpRefusal = () =>
    Object.assign(
      new Error(
        "Can't send mail - all recipients were rejected: 550 5.1.1 <sam@example.test>: Recipient address rejected",
      ),
      {
        code: "EENVELOPE",
        response: "550 5.1.1 <sam@example.test>: Recipient address rejected",
        responseCode: 550,
        command: "RCPT TO",
        rejected: ["sam@example.test"],
        rejectedErrors: [new Error("550 5.1.1 <sam@example.test>")],
      },
    );
  // What sendMail throws for a mail Resend refused (src/lib/mail.ts).
  const resendRefusal = () =>
    Object.assign(
      new Error(
        "Resend Error: Invalid `to` field. sam@example.test is not a valid address.",
      ),
      { code: "validation_error" },
    );
  const plainError = () =>
    new Error("could not load sam@example.test", {
      cause: new Error("Sam Beispiel"),
    });

  it.each([
    [
      "a Prisma error with the database's details",
      prismaUniqueError,
      { type: "PrismaClientKnownRequestError", code: "P2002" },
    ],
    [
      "a Prisma validation error, which prints the call's arguments",
      prismaValidationError,
      { type: "PrismaClientValidationError", code: null },
    ],
    [
      "a mail server's refusal of the recipient",
      smtpRefusal,
      { type: "Error", code: "EENVELOPE" },
    ],
    [
      "a mail Resend refused",
      resendRefusal,
      { type: "Error", code: "validation_error" },
    ],
    ["a plain error with a cause", plainError, { type: "Error", code: null }],
  ])(
    "writes %s under err or error as its name, code and frames only",
    (_, makeError, expected) => {
      logger.error({ err: makeError(), userId: "user-1" }, "it failed");
      logger.warn({ error: makeError() }, "it failed again");

      expect(lines).toHaveLength(2);
      for (const line of lines) expectNoPersonalData(line);
      const [first, second] = log.parsed();
      expect(first).toMatchObject({ userId: "user-1", msg: "it failed" });
      expect(first.err).toEqual(withFrames(expected));
      expect(second.error).toEqual(withFrames(expected));
      expectFramesOnly((first.err as { stack: unknown }).stack);
    },
  );

  it("writes a thrown value that is not an object as its type only", () => {
    logger.error({ err: "sam@example.test not found" }, "it failed");

    expectNoPersonalData(lines[0]);
    expect(logged().err).toEqual({ type: "string", code: null });
  });

  it("writes an error without a stack, or whose fields cannot be read, without one", () => {
    const unreadable = new Proxy(
      {},
      {
        get() {
          throw new Error("proxy");
        },
      },
    );
    logger.error({ err: { name: "SqlError", code: 1205 } }, "it failed");
    logger.error({ err: { name: "Weird", stack: "sam@example.test" } }, "x");
    logger.error({ err: unreadable }, "it failed again");

    expect(lines).toHaveLength(3);
    for (const line of lines) expectNoPersonalData(line);
    expect(log.parsed().map((line) => line.err)).toEqual([
      { type: "SqlError", code: "1205" },
      { type: "Weird", code: null },
      { type: "unreadable", code: null },
    ]);
  });

  // A PrismaClientValidationError prints the call's arguments, and its stack
  // starts with that message. A line of it can even start like a frame.
  it("keeps a stack's frames and drops the lines of a message that spans several", () => {
    const error = new Prisma.PrismaClientValidationError(
      [
        "Invalid `prisma.user.create()` invocation:",
        "{",
        "  data: {",
        '    email: "testperson@example.org",',
        '    note: "at the school gate with Sam Beispiel",',
        "  }",
        "}",
        "    at the school gate with Sam Beispiel",
        "    at testperson@example.org (sign-up.ts:1:2)",
        `    at ${"x".repeat(600)} (sign-up.ts:1:2)`,
        "Argument `id` is missing.",
      ].join("\n"),
      { clientVersion: "test" },
    );

    logger.error({ err: error }, "it failed");

    const line = lines[0];
    for (const part of ["testperson", "example.org", "Beispiel", "xxxx"]) {
      expect(line).not.toContain(part);
    }
    const { err } = logged() as { err: { stack: string } };
    expect(err).toEqual(
      withFrames({ type: "PrismaClientValidationError", code: null }),
    );
    expectFramesOnly(err.stack);
  });

  it("drops the message line at the top of a stack, and keeps at most 20 frames", () => {
    const error = new Error(
      "could not send the mail to testperson@example.org",
    );
    const frames = Array.from(
      { length: 30 },
      (_, i) => `    at step${i} (/app/src/lib/mail.ts:${i + 1}:7)`,
    );
    const deep = Object.assign(new Error("for testperson@example.org"), {
      stack: ["Error: for testperson@example.org", ...frames].join("\n"),
    });

    logger.error({ err: error }, "it failed");
    logger.error({ err: deep }, "it failed deep down");

    for (const line of lines) {
      expect(line).not.toContain("testperson");
      expect(line).not.toContain("example.org");
    }
    const [shallow, deepLine] = log.parsed() as { err: { stack: string } }[];
    expect(shallow.err).toEqual(withFrames({ type: "Error", code: null }));
    expectFramesOnly(shallow.err.stack);
    expect(deepLine.err.stack).toBe(frames.slice(0, 20).join("\n"));
  });

  it("gives a line its own message when the call has none, never the error's", () => {
    logger.error(smtpRefusal());
    logger.error({ err: plainError() });
    logger.error(resendRefusal(), "the reset mail failed");

    expect(lines).toHaveLength(3);
    for (const line of lines) expectNoPersonalData(line);
    expect(log.parsed()).toEqual([
      expect.objectContaining({
        msg: ERROR_WITHOUT_MESSAGE,
        err: withFrames({ type: "Error", code: "EENVELOPE" }),
      }),
      expect.objectContaining({
        msg: ERROR_WITHOUT_MESSAGE,
        err: withFrames({ type: "Error", code: null }),
      }),
      expect.objectContaining({
        msg: "the reset mail failed",
        err: withFrames({ type: "Error", code: "validation_error" }),
      }),
    ]);
  });

  it("leaves a line without an error as it is", () => {
    logger.info({ msg: "counts only", failedFiles: 2 });
    logger.info("plain text");

    expect(log.parsed()).toEqual([
      expect.objectContaining({ msg: "counts only", failedFiles: 2 }),
      expect.objectContaining({ msg: "plain text" }),
    ]);
  });
});

describe("Better Auth's log lines", () => {
  // Better Auth logs a failed sign-up like this: its message, then the error.
  it("writes the level, a message that is words only and the error's name, code and frames", () => {
    const error = Object.assign(
      new Error("Duplicate entry 'testperson@example.org' for key 'email'"),
      { name: "PrismaClientKnownRequestError", code: "P2002" },
    );

    logBetterAuth("error", "Failed to create user", error);
    logBetterAuth("warn", "Reset Password: User not found");
    // Better Auth's warning at start-up when BETTER_AUTH_URL is missing.
    logBetterAuth(
      "warn",
      "[better-auth] Base URL is not set. Set the baseURL option or BETTER_AUTH_URL env, or use a dynamic baseURL with allowedHosts for multi-host setups. Without it the origin is derived from the incoming request, and callbacks and redirects may not work correctly.",
    );

    for (const line of lines) {
      expect(line).not.toContain("testperson");
      expect(line).not.toContain("example.org");
    }
    expect(log.parsed()).toEqual([
      expect.objectContaining({
        level: "error",
        msg: "[better-auth] Failed to create user",
        err: withFrames({
          type: "PrismaClientKnownRequestError",
          code: "P2002",
        }),
      }),
      expect.objectContaining({
        level: "warn",
        msg: "[better-auth] Reset Password: User not found",
      }),
      expect.objectContaining({
        level: "warn",
        msg: expect.stringMatching(/^\[better-auth\] Base URL is not set\. /),
      }),
    ]);
    expect(log.parsed()[1]).not.toHaveProperty("err");
  });

  it("withholds a message that is not words only, and never writes the other arguments", () => {
    logBetterAuth(
      "info",
      "Sign-up attempt for existing email: testperson@example.org",
    );
    logBetterAuth(
      "error",
      "Invalid redirect URL: https://example.org/?email=testperson%40example.org",
      { email: "testperson@example.org" },
      "testperson@example.org",
    );
    logBetterAuth("warn", "Rate limited for 203.0.113.7");
    logBetterAuth("warn", 'Field "email" was refused');
    logBetterAuth("warn", "x".repeat(301));
    logBetterAuth("warn", undefined as unknown as string);

    const parsed = log.parsed();
    expect(parsed.map((line) => [line.level, line.msg])).toEqual([
      ["info", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["error", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["warn", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["warn", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["warn", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["warn", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
    ]);
    for (const line of lines) {
      expect(line).not.toContain("testperson");
      expect(line).not.toContain("example.org");
      expect(line).not.toContain("203.0.113.7");
    }
    for (const line of parsed) expect(line).not.toHaveProperty("err");
  });

  it("finds the error among the arguments, and writes a level it does not know as info", () => {
    logger.level = "debug";
    logBetterAuth(
      "error",
      "Failed to create user",
      { provider: "credential" },
      new Error("for testperson@example.org"),
    );
    logBetterAuth("debug", "Checking the session");
    logBetterAuth("success" as BetterAuthLogLevel, "Signed in");

    for (const line of lines) expect(line).not.toContain("testperson");
    expect(log.parsed()).toEqual([
      expect.objectContaining({
        level: "error",
        err: withFrames({ type: "Error", code: null }),
      }),
      expect.objectContaining({
        level: "debug",
        msg: "[better-auth] Checking the session",
      }),
      expect.objectContaining({
        level: "info",
        msg: "[better-auth] Signed in",
      }),
    ]);
    expect(log.parsed()[0]).not.toHaveProperty("provider");
  });
});

describe("errorFields", () => {
  it("gives the error's name and code, never its message", () => {
    const error = Object.assign(
      new Error("connect ECONNREFUSED, user sam@example.test"),
      { code: "ECONNREFUSED", meta: { email: "sam@example.test" } },
    );

    expect(errorFields(error)).toEqual({
      errorName: "Error",
      errorCode: "ECONNREFUSED",
    });
  });

  it("takes a Prisma initialization error's errorCode, and a numeric code as text", () => {
    expect(
      errorFields({
        name: "PrismaClientInitializationError",
        errorCode: "P1001",
      }),
    ).toEqual({
      errorName: "PrismaClientInitializationError",
      errorCode: "P1001",
    });
    expect(errorFields({ name: "SqlError", code: 1205 })).toEqual({
      errorName: "SqlError",
      errorCode: "1205",
    });
  });

  it("gives only the type of a thrown value that is not an object", () => {
    expect(errorFields("sam@example.test not found")).toEqual({
      errorName: "string",
      errorCode: null,
    });
    expect(errorFields(null)).toEqual({ errorName: "object", errorCode: null });
    expect(errorFields(undefined)).toEqual({
      errorName: "undefined",
      errorCode: null,
    });
  });

  it("does not trust a name or code that is not text", () => {
    expect(errorFields({ name: { email: "sam@example.test" } })).toEqual({
      errorName: "unknown",
      errorCode: null,
    });
  });

  it("logs a name or code that does not look like an identifier as unexpected", () => {
    expect(
      errorFields({
        name: "sam@example.test failed",
        code: "user sam@example.test",
      }),
    ).toEqual({ errorName: "unexpected", errorCode: "unexpected" });
    expect(errorFields({ name: "N".repeat(65), code: "C".repeat(65) })).toEqual(
      { errorName: "unexpected", errorCode: "unexpected" },
    );
    expect(
      errorFields({ name: "N".repeat(64), code: "ER_LOCK_WAIT_TIMEOUT" }),
    ).toEqual({ errorName: "N".repeat(64), errorCode: "ER_LOCK_WAIT_TIMEOUT" });
  });

  // It runs in catch blocks that must go on, e.g. a sign-in whose audit
  // record could not be written.
  it("never throws, also for an error whose fields throw when read", () => {
    const throwingGetter = {
      get name(): string {
        throw new Error("getter");
      },
    };
    const throwingProxy = new Proxy(
      {},
      {
        get() {
          throw new Error("proxy");
        },
      },
    );
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();

    for (const error of [throwingGetter, throwingProxy, revoked.proxy]) {
      expect(errorFields(error)).toEqual({
        errorName: "unreadable",
        errorCode: null,
      });
    }
  });
});
