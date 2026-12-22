import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pino from "pino";
import { Prisma } from "@/generated/prisma/client";

// Sign-in events are written after Better Auth's own writes. When the audit
// record cannot be written, the sign-in (or sign-out, or password reset) must
// still go through: the server log gets the record instead, with the error's
// name and code but never the error itself.
const db = vi.hoisted(() => ({
  findUnique: vi.fn(),
  createMany: vi.fn(),
}));
// The database client src/lib/auth.ts passes in.
const client = {
  user: { findUnique: db.findUnique },
  auditLog: { createMany: db.createMany },
} as unknown as AuthAuditDb;
vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logger")>()),
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { logger } from "@/lib/logger";
import {
  recordPasswordReset,
  recordSignOut,
  type AuthAuditDb,
} from "@/lib/auth-audit";

const ORIGIN = { ipAddress: "203.0.113.20", userAgent: "Test-Browser" };
const NOW = new Date("2026-12-21T08:15:00.000Z");
const FALLBACK = "[audit-fallback] could not record a sign-in event";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db.findUnique.mockResolvedValue({ role: "SCHOOL_ASSISTANT" });
  db.createMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * The line the real server logger writes for a logger.error call, after its
 * redaction and its serializers (which would write an `err` with message and
 * stack). tests/setup.ts sets the level to "silent", so it is raised here.
 */
async function serverLogLine(call: unknown[]): Promise<string> {
  const { logger: real } =
    await vi.importActual<typeof import("@/lib/logger")>("@/lib/logger");
  const stream = (real as unknown as Record<symbol, NodeJS.WritableStream>)[
    pino.symbols.streamSym
  ];
  const lines: string[] = [];
  const write = vi
    .spyOn(stream, "write")
    .mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
  const level = real.level;
  real.level = "info";
  try {
    real.error(call[0] as object, call[1] as string);
  } finally {
    real.level = level;
    write.mockRestore();
  }
  expect(lines).toHaveLength(1);
  return lines[0];
}

describe("sign-in events", () => {
  it("records a sign-out with the user's current role and the origin", async () => {
    await recordSignOut(client, { id: "session-1", userId: "user-1" }, ORIGIN);

    expect(db.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          actorUserId: "user-1",
          actorRole: "SCHOOL_ASSISTANT",
          action: "SIGN_OUT",
          objectType: "Session",
          objectId: "session-1",
          subjectUserId: "user-1",
          ipAddress: "203.0.113.20",
          userAgent: "Test-Browser",
        }),
      ],
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("logs a sign-out it cannot record as one line with the record's fields and the error's name and code", async () => {
    db.createMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError(
        "Timed out fetching a connection",
        {
          code: "P2024",
          clientVersion: "6",
        },
      ),
    );

    await expect(
      recordSignOut(client, { id: "session-1", userId: "user-1" }, ORIGIN),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      {
        createdAt: NOW,
        actorUserId: "user-1",
        actorRole: "SCHOOL_ASSISTANT",
        action: "SIGN_OUT",
        objectType: "Session",
        objectId: "session-1",
        childId: null,
        subjectUserId: "user-1",
        ipAddress: "203.0.113.20",
        userAgent: "Test-Browser",
        details: undefined,
        errorName: "PrismaClientKnownRequestError",
        errorCode: "P2024",
      },
      FALLBACK,
    );
  });

  it("logs IP address and browser clipped like the record", async () => {
    db.createMany.mockRejectedValue(new Error("database down"));
    const longBrowser = "B".repeat(600);
    const longIp = "1".repeat(80);

    await recordPasswordReset(
      client,
      { id: "user-1", role: "ADMIN" },
      { ipAddress: longIp, userAgent: longBrowser },
    );

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "PASSWORD_RESET_COMPLETED",
        actorUserId: "user-1",
        actorRole: "ADMIN",
        ipAddress: "1".repeat(64),
        userAgent: "B".repeat(512),
        errorName: "Error",
        errorCode: null,
      }),
      FALLBACK,
    );
  });

  // A PrismaClientValidationError prints the arguments of the call, here the
  // record with IP address and browser. The log has its own fields for those;
  // the message must not reach it.
  it("never writes the error's message to the server log", async () => {
    const marker = "MARKER-7f3a-message-content";
    db.createMany.mockRejectedValue(
      new Prisma.PrismaClientValidationError(
        `Invalid \`prisma.auditLog.createMany()\` invocation: { ipAddress: "${marker}" }`,
        { clientVersion: "6" },
      ),
    );

    await expect(
      recordPasswordReset(client, { id: "user-1", role: "ADMIN" }, ORIGIN),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledTimes(1);
    const call = vi.mocked(logger.error).mock.calls[0];
    expect(call[0]).not.toHaveProperty("err");
    expect(call[0]).not.toHaveProperty("message");
    const line = await serverLogLine(call);
    expect(line).not.toContain(marker);
    expect(line).not.toContain("prisma.auditLog");
    // What the line holds, after the server logger's redaction: IP address
    // and browser are kept.
    expect(JSON.parse(line)).toMatchObject({
      level: "error",
      msg: FALLBACK,
      createdAt: NOW.toISOString(),
      action: "PASSWORD_RESET_COMPLETED",
      actorUserId: "user-1",
      actorRole: "ADMIN",
      objectType: "User",
      objectId: "user-1",
      subjectUserId: "user-1",
      ipAddress: "203.0.113.20",
      userAgent: "Test-Browser",
      errorName: "PrismaClientValidationError",
      errorCode: null,
    });
  });

  it("logs the code of a Prisma initialization error (database not reachable)", async () => {
    db.createMany.mockRejectedValue(
      new Prisma.PrismaClientInitializationError(
        "Can't reach database server",
        "6",
        "P1001",
      ),
    );

    await recordSignOut(client, { id: "session-1", userId: "user-1" }, ORIGIN);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "SIGN_OUT",
        errorName: "PrismaClientInitializationError",
        errorCode: "P1001",
      }),
      FALLBACK,
    );
  });

  it("still goes through, and logs the record, when the error cannot be read", async () => {
    db.createMany.mockRejectedValue(
      new Proxy(new Error("database down"), {
        get() {
          throw new Error("unreadable error");
        },
      }),
    );

    await expect(
      recordSignOut(client, { id: "session-1", userId: "user-1" }, ORIGIN),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "SIGN_OUT",
        actorUserId: "user-1",
        ipAddress: "203.0.113.20",
        errorName: "unreadable",
        errorCode: null,
      }),
      FALLBACK,
    );
  });
});
