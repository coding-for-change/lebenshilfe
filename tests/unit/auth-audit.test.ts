import { beforeEach, describe, expect, it, vi } from "vitest";

// Sign-in events are written after Better Auth's own writes. When the audit
// record cannot be written, the sign-in (or sign-out, or password reset) must
// still go through: the failure is logged instead.
const db = vi.hoisted(() => ({
  findUnique: vi.fn(),
  createMany: vi.fn(),
}));
// The database client src/lib/auth.ts passes in.
const client = {
  user: { findUnique: db.findUnique },
  auditLog: { createMany: db.createMany },
} as unknown as AuthAuditDb;
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { logger } from "@/lib/logger";
import {
  recordPasswordReset,
  recordSignOut,
  type AuthAuditDb,
} from "@/lib/auth-audit";

const ORIGIN = { ipAddress: "203.0.113.20", userAgent: "Test-Browser" };

beforeEach(() => {
  vi.clearAllMocks();
  db.findUnique.mockResolvedValue({ role: "SCHOOL_ASSISTANT" });
  db.createMany.mockResolvedValue({ count: 1 });
});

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

  it("logs a sign-out it cannot record instead of failing it", async () => {
    const failure = new Error("audit table locked");
    db.createMany.mockRejectedValue(failure);

    await expect(
      recordSignOut(client, { id: "session-1", userId: "user-1" }, ORIGIN),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      { err: failure, action: "SIGN_OUT" },
      "[audit] could not record a sign-in event",
    );
  });

  it("logs a password reset it cannot record instead of failing it", async () => {
    db.createMany.mockRejectedValue(new Error("database down"));

    await expect(
      recordPasswordReset(client, { id: "user-1", role: "ADMIN" }, ORIGIN),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: "PASSWORD_RESET_COMPLETED" }),
      expect.any(String),
    );
  });
});
