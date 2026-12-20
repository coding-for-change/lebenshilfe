import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pino from "pino";
import { errorFields, logger } from "@/lib/logger";

// The real server logger: its output is caught where it is written, after
// redaction. tests/setup.ts sets the level to "silent", so the tests raise it.

let lines: string[];
let previousLevel: string;

beforeEach(() => {
  lines = [];
  previousLevel = logger.level;
  logger.level = "info";
  const stream = (logger as unknown as Record<symbol, NodeJS.WritableStream>)[
    pino.symbols.streamSym
  ];
  vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  logger.level = previousLevel;
  vi.restoreAllMocks();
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

  it("does not trust a name or code that is not short text", () => {
    expect(errorFields({ name: { email: "sam@example.test" } })).toEqual({
      errorName: "unknown",
      errorCode: null,
    });
    expect(
      errorFields({ name: "N".repeat(100), code: "C".repeat(100) }),
    ).toEqual({ errorName: "N".repeat(64), errorCode: "C".repeat(64) });
  });
});
