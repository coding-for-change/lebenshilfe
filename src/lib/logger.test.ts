import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureServerLog } from "../../tests/server-log";
import { Prisma } from "@/generated/prisma";
import { ERROR_WITHOUT_MESSAGE, errorFields, logger } from "@/lib/logger";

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
    "writes %s under err or error as its name and code only",
    (_, makeError, expected) => {
      logger.error({ err: makeError(), userId: "user-1" }, "it failed");
      logger.warn({ error: makeError() }, "it failed again");

      expect(lines).toHaveLength(2);
      for (const line of lines) expectNoPersonalData(line);
      const [first, second] = log.parsed();
      expect(first).toMatchObject({ userId: "user-1", msg: "it failed" });
      expect(first.err).toEqual(expected);
      expect(second.error).toEqual(expected);
    },
  );

  it("writes a thrown value that is not an object as its type only", () => {
    logger.error({ err: "sam@example.test not found" }, "it failed");

    expectNoPersonalData(lines[0]);
    expect(logged().err).toEqual({ type: "string", code: null });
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
        err: { type: "Error", code: "EENVELOPE" },
      }),
      expect.objectContaining({
        msg: ERROR_WITHOUT_MESSAGE,
        err: { type: "Error", code: null },
      }),
      expect.objectContaining({
        msg: "the reset mail failed",
        err: { type: "Error", code: "validation_error" },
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
