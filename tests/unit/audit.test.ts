import { describe, expect, it, vi } from "vitest";
import {
  auditActor,
  auditChanges,
  entryAudit,
  entryChanges,
  entrySnapshot,
  recordAudit,
  type AuditDb,
  type AuditedEvent,
} from "@/lib/audit";
import { requestOrigin } from "@/lib/auth-audit";

const NOTE = "Kind hatte heute einen Anfall, Medikament gegeben";

function event(overrides: Partial<AuditedEvent> = {}): AuditedEvent {
  return {
    id: "evt_1",
    type: "WORK",
    date: new Date("2026-11-02T00:00:00.000Z"),
    startTime: "08:00",
    endTime: "12:00",
    childId: "child_1",
    poolId: null,
    userId: "user_sb",
    signatureKey: "signatures/events/user_sb/x.png",
    note: NOTE,
    replacesEventId: null,
    ...overrides,
  };
}

function fakeDb() {
  const createMany = vi.fn(async () => ({ count: 0 }));
  return { db: { auditLog: { createMany } } as unknown as AuditDb, createMany };
}

describe("auditActor", () => {
  it("takes the id and the current role of the session user", () => {
    expect(auditActor({ id: "u1", role: "ADMIN" })).toEqual({
      userId: "u1",
      role: "ADMIN",
    });
    expect(auditActor({ id: "u2" })).toEqual({ userId: "u2", role: null });
  });
});

describe("auditChanges", () => {
  it("stores old and new values of structured fields", () => {
    const result = auditChanges(
      { date: "2026-11-02", startTime: "08:00", endTime: "12:00" },
      { date: "2026-11-03", startTime: "08:00", endTime: "13:00" },
    );
    expect(result).toEqual({
      changes: {
        date: { from: "2026-11-02", to: "2026-11-03" },
        endTime: { from: "12:00", to: "13:00" },
      },
      changedWithoutContent: [],
    });
  });

  it("records free-text fields only as changed, without their content", () => {
    const result = auditChanges(
      { startTime: "08:00", note: "alt" as string | null },
      { startTime: "08:00", note: "neu" as string | null },
      ["note"],
    );
    expect(result).toEqual({ changes: {}, changedWithoutContent: ["note"] });
    expect(JSON.stringify(result)).not.toMatch(/alt|neu/);
  });
});

describe("entries", () => {
  it("snapshots the structured content and only whether there is a note", () => {
    const snapshot = entrySnapshot(event());
    expect(snapshot).toEqual({
      type: "WORK",
      date: "2026-11-02",
      startTime: "08:00",
      endTime: "12:00",
      childId: "child_1",
      poolId: null,
      userId: "user_sb",
      hasNote: true,
      signed: true,
      replacesEventId: null,
    });
    expect(JSON.stringify(snapshot)).not.toContain(NOTE);
  });

  it("diffs an edit old → new and keeps the note content out", () => {
    const changes = entryChanges(
      event(),
      event({ startTime: "09:00", note: "ganz anderer Text" }),
    );
    expect(changes).toEqual({
      changes: { startTime: { from: "08:00", to: "09:00" } },
      changedWithoutContent: ["note"],
    });
    expect(JSON.stringify(changes)).not.toMatch(/Anfall|anderer/);
  });

  it("builds a record about the entry, its child and its owner", () => {
    const record = entryAudit(
      "ENTRY_DELETED",
      { userId: "admin", role: "ADMIN" },
      event(),
      { mode: "soft" },
    );
    expect(record).toMatchObject({
      action: "ENTRY_DELETED",
      objectType: "Event",
      objectId: "evt_1",
      childId: "child_1",
      subjectUserId: "user_sb",
      details: { mode: "soft", entry: { hasNote: true } },
    });
    expect(JSON.stringify(record)).not.toContain(NOTE);
  });
});

describe("recordAudit", () => {
  it("writes the records with the given client, in order and in UTC", async () => {
    const { db, createMany } = fakeDb();
    await recordAudit(db, [
      { actor: { userId: "u1", role: "ADMIN" }, action: "ENTRY_CREATED" },
      { actor: null, action: "SIGN_IN_FAILED", ipAddress: "203.0.113.9" },
    ]);
    expect(createMany).toHaveBeenCalledTimes(1);
    const [{ data }] = createMany.mock.calls[0] as unknown as [
      { data: Record<string, unknown>[] },
    ];
    expect(data.map((row) => row.action)).toEqual([
      "ENTRY_CREATED",
      "SIGN_IN_FAILED",
    ]);
    expect(data[0]).toMatchObject({ actorUserId: "u1", actorRole: "ADMIN" });
    expect(data[1]).toMatchObject({
      actorUserId: null,
      actorRole: null,
      ipAddress: "203.0.113.9",
    });
    expect(data[0].createdAt).toBeInstanceOf(Date);
  });

  it("cuts an overlong browser string to the column size", async () => {
    const { db, createMany } = fakeDb();
    await recordAudit(db, {
      actor: null,
      action: "SIGN_IN_FAILED",
      userAgent: "x".repeat(2000),
    });
    const [{ data }] = createMany.mock.calls[0] as unknown as [
      { data: { userAgent: string }[] },
    ];
    expect(data[0].userAgent).toHaveLength(512);
  });

  it("writes nothing for an empty list", async () => {
    const { db, createMany } = fakeDb();
    await recordAudit(db, []);
    expect(createMany).not.toHaveBeenCalled();
  });
});

describe("requestOrigin", () => {
  it("reads the client IP from X-Forwarded-For and the browser", () => {
    const headers = new Headers({
      "x-forwarded-for": "203.0.113.7",
      "user-agent": "Mozilla/5.0 Test",
    });
    expect(requestOrigin({ headers }, undefined)).toEqual({
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 Test",
    });
  });

  it("keeps an IPv6 address whole", () => {
    const headers = new Headers({ "x-forwarded-for": "2001:db8::1234" });
    expect(requestOrigin({ headers }, undefined).ipAddress).toBe(
      "2001:0db8:0000:0000:0000:0000:0000:1234",
    );
  });

  it("is empty without a request", () => {
    expect(requestOrigin(null, undefined)).toEqual({
      ipAddress: null,
      userAgent: null,
    });
  });
});
