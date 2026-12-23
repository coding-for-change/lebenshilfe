import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureServerLog } from "../../tests/server-log";
import { Prisma } from "@/generated/prisma";
import {
  BETTER_AUTH_MESSAGE_WITHHELD,
  ERROR_WITHOUT_MESSAGE,
  errorFields,
  logBetterAuth,
  logBusinessEvent,
  logger,
  type BetterAuthLogLevel,
} from "@/lib/logger";
import { SafeMessageError } from "@/lib/safe-errors";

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
function withFrames(fields: {
  type: string;
  code: string | null;
  [field: string]: unknown;
}) {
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
      { type: "Error", code: "EENVELOPE", responseCode: 550 },
    ],
    [
      "a mail Resend refused",
      resendRefusal,
      { type: "Error", code: "validation_error" },
    ],
    [
      "a plain error with a cause",
      plainError,
      { type: "Error", code: null, cause: { type: "Error", code: null } },
    ],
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
        err: withFrames({
          type: "Error",
          code: "EENVELOPE",
          responseCode: 550,
        }),
      }),
      expect.objectContaining({
        msg: ERROR_WITHOUT_MESSAGE,
        err: withFrames({
          type: "Error",
          code: null,
          cause: { type: "Error", code: null },
        }),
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

describe("errors anywhere in a line", () => {
  // nodemailer's refusal: its message and own fields name the recipient.
  const refusal = () =>
    Object.assign(new Error("550 5.1.1 <sam@example.test>: rejected"), {
      code: "EENVELOPE",
      response: "550 5.1.1 <sam@example.test>: rejected",
      responseCode: 550,
      rejected: ["sam@example.test"],
    });
  const SAFE_REFUSAL = withFrames({
    type: "Error",
    code: "EENVELOPE",
    responseCode: 550,
  });

  it("writes an error under any key, nested, in an array and in child bindings like one under err", () => {
    const withToJson = Object.assign(refusal(), {
      toJSON: () => ({ to: "sam@example.test" }),
    });

    logger.warn({ e: refusal() });
    logger.info({ cause: refusal() }, "m");
    logger.error({ data: { err: refusal() } }, "m");
    logger.error({ errors: [refusal(), { inner: refusal() }] }, "m");
    logger.child({ e: refusal() }).error("m");
    logBusinessEvent("USER_INVITED", { cause: refusal() });
    logger.error({ e: withToJson }, "m");

    expect(lines).toHaveLength(7);
    for (const line of lines) expectNoPersonalData(line);
    const [e, cause, nested, inArray, child, business, toJson] = log.parsed();
    expect(e.e).toEqual(SAFE_REFUSAL);
    expect(cause.cause).toEqual(SAFE_REFUSAL);
    expect(nested.data).toEqual({ err: SAFE_REFUSAL });
    expect(inArray.errors).toEqual([SAFE_REFUSAL, { inner: SAFE_REFUSAL }]);
    expect(child.e).toEqual(SAFE_REFUSAL);
    expect(business).toMatchObject({ event: "USER_INVITED" });
    expect(business.cause).toEqual(SAFE_REFUSAL);
    expect(toJson.e).toEqual(SAFE_REFUSAL);
  });

  it("finds an error at any depth pino writes, and survives a cycle", () => {
    for (let depth = 1; depth <= 14; depth++) {
      let nested: Record<string, unknown> = { err: refusal() };
      for (let level = 1; level < depth; level++) nested = { level: nested };
      logger.error(nested, `depth ${depth}`);
    }
    const cyclic: Record<string, unknown> = { e: refusal() };
    cyclic.self = cyclic;
    logger.error({ cyclic }, "cycle");

    expect(lines).toHaveLength(15);
    for (const line of lines) expectNoPersonalData(line);
    expect(log.parsed().at(-1)).toMatchObject({
      cyclic: { e: SAFE_REFUSAL, self: "[Circular]" },
    });
  });

  it("keeps values that are not errors, and an object whose field cannot be read becomes unreadable", () => {
    const unreadable = {
      get secret(): string {
        throw new Error("getter");
      },
    };
    logger.info(
      {
        at: new Date("2026-12-22T10:00:00.000Z"),
        counts: [1, 2],
        nested: { ok: true },
        broken: { inner: unreadable },
      },
      "m",
    );

    expect(logged()).toMatchObject({
      at: "2026-12-22T10:00:00.000Z",
      counts: [1, 2],
      nested: { ok: true },
      broken: { inner: "[unreadable]" },
    });
  });

  it("finds an error held by a class instance, a Map or a Set", () => {
    class Holder {
      constructor(readonly inner: unknown) {}
    }

    logger.error({ holder: new Holder(refusal()) }, "class");
    logger.error({ holders: [new Holder({ deeper: refusal() })] }, "nested");
    logger.error({ byKey: new Map([["k", refusal()]]) }, "map");
    logger.error({ all: new Set([refusal()]) }, "set");

    expect(lines).toHaveLength(4);
    for (const line of lines) expectNoPersonalData(line);
    const [holder, nested] = log.parsed();
    expect(holder.holder).toEqual({ inner: SAFE_REFUSAL });
    expect(nested.holders).toEqual([{ inner: { deeper: SAFE_REFUSAL } }]);
  });

  // A library object that writes itself: toJSON leaves out a field.
  class Hidden {
    constructor(
      readonly err: unknown,
      readonly secretNote = "Diagnose: Sam Beispiel",
    ) {}
    toJSON(): unknown {
      return { id: 1 };
    }
  }
  class Shown extends Hidden {
    toJSON() {
      return { id: 2, err: this.err };
    }
  }
  class Broken extends Hidden {
    toJSON(): never {
      throw new Error("sam@example.test");
    }
  }
  // An object that writes itself as the object it wraps.
  class Outer {
    constructor(readonly inner: unknown) {}
    toJSON() {
      return this.inner;
    }
  }

  it("writes what an object's toJSON returns, with the error in it made safe, never the fields it hides", () => {
    logger.error({ h: new Hidden(refusal()) }, "hidden");
    logger.error({ h: new Shown(refusal()) }, "shown");
    logger.error({ h: new Broken(refusal()) }, "broken");

    for (const line of lines) {
      expectNoPersonalData(line);
      expect(line).not.toContain("Diagnose");
    }
    expect(log.parsed().map((line) => line.h)).toEqual([
      { id: 1 },
      { id: 2, err: SAFE_REFUSAL },
      "[unreadable]",
    ]);
  });

  it("reads what toJSON returns as JSON does, without calling its own toJSON again", () => {
    // What Outer's toJSON returns is written as it is: for a Hidden, its own
    // fields, the error and the note (here no personal data). A value inside
    // it is written by its own toJSON again: a Hidden in an array as
    // { id: 1 }.
    const outer = new Outer(new Hidden(refusal(), "note"));
    const inArray = new Outer([new Hidden(refusal(), "note")]);
    const twice = new Outer([new Outer(new Hidden(refusal(), "note"))]);
    const asJson = (value: unknown) =>
      JSON.parse(JSON.stringify(value)) as unknown;
    expect(asJson(outer)).toMatchObject({ secretNote: "note" });
    expect(asJson(inArray)).toEqual([{ id: 1 }]);

    logger.error({ h: outer }, "outer");
    logger.error({ h: inArray }, "in an array");
    logger.error({ h: twice }, "twice");

    for (const line of lines) expectNoPersonalData(line);
    const written = { err: SAFE_REFUSAL, secretNote: "note" };
    expect(log.parsed().map((line) => line.h)).toEqual([
      written,
      [{ id: 1 }],
      [written],
    ]);
  });

  it("reads a field named __proto__ as pino's redaction writes it", () => {
    // The redaction copies each field of a line by assignment: the copy of
    // `data` gets the Outer as its prototype, and with it Outer's toJSON.
    class Hides {
      toJSON() {
        return { id: 1 };
      }
    }
    const data = new Hides();
    Object.defineProperty(data, "__proto__", {
      value: new Outer({ inner: refusal() }),
      enumerable: true,
    });

    logger.error({ data }, "proto");

    expectNoPersonalData(lines[0]);
    expect(logged().data).toEqual({ inner: SAFE_REFUSAL });
  });

  it("keeps a field named __proto__ in a copy, as JSON writes it", () => {
    const parsed = JSON.parse(`{ "__proto__": { "kept": true } }`) as Record<
      string,
      unknown
    >;
    parsed.e = refusal();

    logger.error({ data: { toJSON: () => parsed } }, "parsed");

    expectNoPersonalData(lines[0]);
    expect(lines[0]).toContain(`"data":{"__proto__":{"kept":true},"e":{`);
  });

  it("writes the fields set on a Map or Set as JSON does, never their entries", () => {
    const map = Object.assign(new Map([["k", refusal()]]), {
      extra: refusal(),
    });
    const set = Object.assign(new Set([refusal()]), { extra: refusal() });

    logger.error({ map, set }, "fields");

    expectNoPersonalData(lines[0]);
    expect(logged()).toMatchObject({
      map: { extra: SAFE_REFUSAL },
      set: { extra: SAFE_REFUSAL },
    });
  });

  it("keeps the message of a line that starts with null or undefined", () => {
    logger.error(null, "with null");
    logger.error(undefined, "with undefined");

    expect(log.parsed().map((line) => line.msg)).toEqual([
      "with null",
      "with undefined",
    ]);
  });

  it("never writes the values of a message's placeholders", () => {
    logger.error("text %s", refusal());
    logger.error("text %o", refusal());
    logger.error("text %j", refusal());
    logger.error(refusal(), "m %s", "sam@example.test");
    logger.info({ count: 2 }, "counted %d", 2);

    for (const line of lines) expectNoPersonalData(line);
    expect(log.parsed().map((line) => line.msg)).toEqual([
      "text %s",
      "text %o",
      "text %j",
      "m %s",
      "counted %d",
    ]);
  });
});

describe("the safe form of an error", () => {
  it("adds the class it was made with, status numbers and its causes, never their messages", () => {
    class SomeLibError extends Error {}
    const s3 = Object.assign(new Error("No such key signatures/u-1/a.png"), {
      name: "NoSuchKey",
      $metadata: { httpStatusCode: 404, requestId: "sam@example.test" },
    });
    const http = Object.assign(new SomeLibError("for sam@example.test"), {
      statusCode: 422,
      cause: Object.assign(new Error("Sam Beispiel"), {
        code: "ESOCKET",
        cause: { name: "SqlError", code: 1205, message: "sam@example.test" },
      }),
    });

    logger.error({ err: s3 }, "storage");
    logger.error({ err: http }, "http");

    for (const line of lines) {
      expectNoPersonalData(line);
      expect(line).not.toContain("signatures/");
    }
    const [storage, library] = log.parsed();
    expect(storage.err).toEqual(
      withFrames({
        type: "NoSuchKey",
        code: null,
        httpStatusCode: 404,
      }),
    );
    expect(library.err).toEqual(
      withFrames({
        type: "Error",
        code: null,
        class: "SomeLibError",
        statusCode: 422,
        cause: {
          type: "Error",
          code: "ESOCKET",
          cause: { type: "SqlError", code: "1205" },
        },
      }),
    );
  });

  it("follows a cause chain three causes deep, also when it runs in a circle", () => {
    const first = new Error("first sam@example.test") as Error & {
      cause?: unknown;
    };
    const second = new Error("second", { cause: first });
    first.cause = second;

    logger.error({ err: first }, "circle");

    expectNoPersonalData(lines[0]);
    const plain = { type: "Error", code: null };
    expect(logged().err).toEqual(
      withFrames({
        ...plain,
        cause: { ...plain, cause: { ...plain, cause: plain } },
      }),
    );
  });

  it("keeps Next.js's digest, and the message of a fixed text only", () => {
    const pageError = Object.assign(new Error("no user sam@example.test"), {
      digest: "2866506665",
    });
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/kinder/sam@example.test;307;",
    });

    logger.error({ err: pageError }, "page");
    logger.error({ err: redirect }, "redirect");
    logger.error({ err: new SafeMessageError("S3_BUCKET is not set.") }, "cfg");

    for (const line of lines) expectNoPersonalData(line);
    const [page, redirected, config] = log.parsed();
    expect(page.err).toEqual(
      withFrames({ type: "Error", code: null, digest: "2866506665" }),
    );
    expect(redirected.err).toEqual(withFrames({ type: "Error", code: null }));
    expect(config.err).toEqual(
      withFrames({
        type: "Error",
        code: null,
        class: "SafeMessageError",
        message: "S3_BUCKET is not set.",
      }),
    );
  });

  it("keeps only whole numbers up to three digits as status numbers", () => {
    logger.error(
      {
        err: Object.assign(new Error("x"), {
          responseCode: "550 sam@example.test",
          statusCode: 4.5,
          $metadata: { httpStatusCode: 12345 },
        }),
      },
      "m",
    );

    expectNoPersonalData(lines[0]);
    expect(logged().err).toEqual(withFrames({ type: "Error", code: null }));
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
    logBetterAuth("warn", "Rate limited for 2001:db8::7");
    logBetterAuth("warn", 'Field "email" was refused');
    // MySQL quotes the refused value in single quotes.
    logBetterAuth("error", "Unknown column 'Sam' in where clause");
    logBetterAuth("warn", "x".repeat(301));
    logBetterAuth("warn", undefined as unknown as string);

    const parsed = log.parsed();
    expect(parsed.map((line) => [line.level, line.msg])).toEqual([
      ["info", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["error", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["warn", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["warn", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["warn", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["error", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["warn", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
      ["warn", `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`],
    ]);
    for (const line of lines) {
      expect(line).not.toContain("testperson");
      expect(line).not.toContain("example.org");
      expect(line).not.toContain("203.0.113.7");
      expect(line).not.toContain("2001:db8");
      expect(line).not.toContain("Sam");
    }
    for (const line of parsed) expect(line).not.toHaveProperty("err");
  });

  it("keeps a fixed text with digits or line breaks, and leaves out commands in backticks", () => {
    // Better Auth's start-up warnings (create-context.mjs, secret-utils.mjs).
    logBetterAuth(
      "warn",
      "[better-auth] Warning: your BETTER_AUTH_SECRET should be at least 32 characters long for adequate security. Generate one with `npx auth secret` or `openssl rand -base64 32`.",
    );
    logBetterAuth(
      "warn",
      "[better-auth] Warning: the current secret (version 2) should be at least 32 characters long for adequate security.",
    );
    logBetterAuth(
      "error",
      "Better auth was unable to query your database.\nError: ",
      new Error("connect ECONNREFUSED for sam@example.test"),
    );

    for (const line of lines) expectNoPersonalData(line);
    expect(log.parsed().map((line) => line.msg)).toEqual([
      "[better-auth] Warning: your BETTER_AUTH_SECRET should be at least 32 characters long for adequate security. Generate one with … or ….",
      "[better-auth] Warning: the current secret (version 2) should be at least 32 characters long for adequate security.",
      "[better-auth] Better auth was unable to query your database. Error:",
    ]);
    expect(log.parsed()[2].err).toEqual(
      withFrames({ type: "Error", code: null }),
    );
  });

  it("writes an error passed as the message as the line's error", () => {
    // api/routes/session.mjs: ctx.context.logger.error(e)
    logBetterAuth(
      "error",
      Object.assign(new Error("session for sam@example.test"), {
        code: "P2025",
      }) as unknown as string,
    );

    expectNoPersonalData(lines[0]);
    expect(logged()).toMatchObject({
      level: "error",
      msg: `[better-auth] ${BETTER_AUTH_MESSAGE_WITHHELD}`,
      err: withFrames({ type: "Error", code: "P2025" }),
    });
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
