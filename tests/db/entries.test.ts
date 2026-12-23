import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  confirmWorkEventsAction,
  createEventAction,
  createIndirectEventByNameAction,
  deleteEventAction,
  submitMonthlyReportAction,
} from "@/features/timesheet/actions";
import {
  createWorkEventAsAdminAction,
  deleteWorkEventAsAdminAction,
  restoreWorkEventAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import {
  createVertretungRequestAction,
  rejectIndirectRequestAction,
  rejectVertretungRequestAction,
  resolveVertretungRequestAction,
} from "@/features/vertretung-requests/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  asText,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
  shownVersion,
  shownEntries,
  asShown,
} from "./helpers";

const NOTE = "Kind war heute sehr unruhig";
// A Monday in a month that is already over (monthly reports need that).
const MONDAY = "2026-11-02";

describeDb("audit log: entries", () => {
  let admin: TestUser;
  let sb: TestUser;
  let profileId: string;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    profileId = assistant.profile.id;
    childId = (await createChild()).id;
    await assign(childId, profileId, 0);
  });

  it("records a Schulbegleiter's new entry, without the note's text", async () => {
    actAs(sb);
    ok(
      await createEventAction({
        type: "WORK",
        date: MONDAY,
        childIds: [childId],
        startTime: "08:00",
        endTime: "12:00",
        note: NOTE,
        signaturePngBase64: SIGNATURE,
      }),
    );

    const entry = await prisma.event.findFirstOrThrow({
      where: { userId: sb.id },
    });
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "ENTRY_CREATED",
      actorUserId: sb.id,
      actorRole: "SCHOOL_ASSISTANT",
      objectType: "Event",
      objectId: entry.id,
      childId,
      subjectUserId: sb.id,
      details: {
        entry: {
          type: "WORK",
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          hasNote: true,
          signed: true,
        },
      },
    });
    expect(asText(record.details)).not.toContain(NOTE);
  });

  it("keeps an entry the Schulbegleiter deletes, as a soft delete", async () => {
    const entry = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: "sig.png",
    });
    actAs(sb);
    ok(await deleteEventAction(entry.id));

    const row = await prisma.event.findUniqueOrThrow({
      where: { id: entry.id },
    });
    expect(row.deleted).toBe(true);
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "ENTRY_DELETED",
      actorUserId: sb.id,
      objectId: entry.id,
      details: { mode: "soft", entry: { signed: true } },
    });
  });

  it("records an admin's edit of an unsigned entry old → new", async () => {
    actAs(admin);
    ok(
      await createWorkEventAsAdminAction({
        childId,
        profileId,
        date: MONDAY,
        startTime: "08:00",
        endTime: "12:00",
        note: NOTE,
      }),
    );
    const entry = await prisma.event.findFirstOrThrow({ where: { childId } });
    ok(
      await updateWorkEventAsAdminAction(entry.id, {
        version: await shownVersion(entry.id),
        startTime: "09:00",
        note: "Neuer Hinweis",
      }),
    );

    const records = await auditRecords();
    expect(records.map((r) => r.action)).toEqual([
      "ENTRY_CREATED",
      "ENTRY_UPDATED",
    ]);
    expect(records[1]).toMatchObject({
      actorUserId: admin.id,
      actorRole: "ADMIN",
      objectId: entry.id,
      subjectUserId: sb.id,
      details: {
        mode: "in-place",
        changes: { startTime: { from: "08:00", to: "09:00" } },
        changedWithoutContent: ["note"],
      },
    });
    expect(asText(records)).not.toMatch(/unruhig|Neuer Hinweis/);
  });

  it("records an admin's correction of a signed entry and keeps the original", async () => {
    const original = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: "sig.png",
    });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );

    const replacement = await prisma.event.findFirstOrThrow({
      where: { replacesEventId: original.id },
    });
    const records = await auditRecords();
    expect(records.map((r) => [r.action, r.objectId])).toEqual([
      ["ENTRY_UPDATED", original.id],
      ["ENTRY_CREATED", replacement.id],
    ]);
    expect(records[0].details).toMatchObject({
      mode: "replaced",
      replacementEventId: replacement.id,
      changes: { endTime: { from: "12:00", to: "13:00" } },
    });

    // Undoing the correction restores the original and retires the replacement.
    ok(await restoreWorkEventAsAdminAction(original.id));
    const after = await auditRecords({ id: { gt: records[1].id } });
    expect(after.map((r) => [r.action, r.objectId])).toEqual([
      ["ENTRY_RESTORED", original.id],
      ["ENTRY_DELETED", replacement.id],
    ]);
    expect(
      (await prisma.event.findUniqueOrThrow({ where: { id: replacement.id } }))
        .deleted,
    ).toBe(true);
  });

  it("re-applies a correction when an admin restores the replacement", async () => {
    const original = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: "sig.png",
    });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    const replacement = await prisma.event.findFirstOrThrow({
      where: { replacesEventId: original.id },
    });
    // Undo the correction, then change the mind again.
    ok(await restoreWorkEventAsAdminAction(original.id));
    const before = (await auditRecords()).at(-1)!.id;

    ok(await restoreWorkEventAsAdminAction(replacement.id));

    const rows = await prisma.event.findMany({
      where: { id: { in: [original.id, replacement.id] } },
    });
    expect(Object.fromEntries(rows.map((r) => [r.id, r.deleted]))).toEqual({
      [original.id]: true,
      [replacement.id]: false,
    });
    const records = await auditRecords({ id: { gt: before } });
    expect(records.map((r) => [r.action, r.objectId])).toEqual([
      ["ENTRY_RESTORED", replacement.id],
      ["ENTRY_DELETED", original.id],
    ]);
    expect(records[1]).toMatchObject({
      actorUserId: admin.id,
      details: {
        mode: "soft",
        reason: "replacement-restored",
        replacementEventId: replacement.id,
      },
    });
  });

  it("records an admin's delete once, even when it is sent twice", async () => {
    const entry = await createEntry({ userId: sb.id, childId });
    actAs(admin);

    ok(await deleteWorkEventAsAdminAction(entry.id));
    ok(await deleteWorkEventAsAdminAction(entry.id));

    expect((await auditRecords()).map((r) => r.action)).toEqual([
      "ENTRY_DELETED",
    ]);
    expect(
      (await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }))
        .deleted,
    ).toBe(true);
  });

  it("refuses the admin entry actions to Schulbegleiter and anonymous callers", async () => {
    const entry = await createEntry({ userId: sb.id, childId });
    const deleted = await createEntry({
      userId: sb.id,
      childId,
      deleted: true,
    });
    const attempts = [
      () =>
        createWorkEventAsAdminAction({
          childId,
          profileId,
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
        }),
      async () =>
        updateWorkEventAsAdminAction(entry.id, {
          version: await shownVersion(entry.id),
          startTime: "09:00",
        }),
      () => deleteWorkEventAsAdminAction(entry.id),
      () => restoreWorkEventAsAdminAction(deleted.id),
    ];

    actAs(sb);
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toThrow("not an admin");
    }
    actAs(null);
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toThrow("not signed in");
    }

    expect(await prisma.event.count()).toBe(2);
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
    ).toMatchObject({ startTime: "08:00", deleted: false });
    expect(
      (await prisma.event.findUniqueOrThrow({ where: { id: deleted.id } }))
        .deleted,
    ).toBe(true);
    expect(await auditRecords()).toEqual([]);
  });

  it("soft-deletes an unsigned entry an admin deletes", async () => {
    const entry = await createEntry({ userId: sb.id, childId, note: NOTE });
    actAs(admin);
    ok(await deleteWorkEventAsAdminAction(entry.id));

    const row = await prisma.event.findUniqueOrThrow({
      where: { id: entry.id },
    });
    expect(row).toMatchObject({ deleted: true, note: NOTE });
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "ENTRY_DELETED",
      actorUserId: admin.id,
      details: { mode: "soft", entry: { signed: false, hasNote: true } },
    });
  });

  it("records the Schulbegleiter confirming an admin's entry", async () => {
    const entry = await createEntry({ userId: sb.id, childId });
    actAs(sb);
    ok(
      await confirmWorkEventsAction({
        entries: await shownEntries([entry.id]),
        signaturePngBase64: SIGNATURE,
      }),
    );
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "ENTRY_SIGNED",
      actorUserId: sb.id,
      objectId: entry.id,
      details: { entry: { signed: true } },
    });
  });

  it("records the monthly report", async () => {
    actAs(sb);
    ok(
      await submitMonthlyReportAction(
        await asShown(sb.id, {
          year: 2026,
          month: 11,
          supervisorName: "Frau Lehrerin",
          signaturePngBase64: SIGNATURE,
        }),
      ),
    );
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "MONTHLY_REPORT_SUBMITTED",
      actorUserId: sb.id,
      objectType: "MonthlyReport",
      subjectUserId: sb.id,
      details: { year: 2026, month: 11 },
    });
    expect(asText(record.details)).not.toContain("Lehrerin");
  });

  it("records Vertretung requests created, resolved and rejected", async () => {
    actAs(sb);
    for (const startTime of ["08:00", "10:00"]) {
      ok(
        await createVertretungRequestAction({
          childNameText: "Unbekanntes Kind",
          date: MONDAY,
          startTime,
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
      );
    }
    const [first, second] = await prisma.pendingVertretungRequest.findMany({
      orderBy: { startTime: "asc" },
    });

    actAs(admin);
    ok(await resolveVertretungRequestAction(first.id, { childId }));
    ok(await rejectVertretungRequestAction(second.id));

    const records = await auditRecords();
    expect(records.map((r) => r.action)).toEqual([
      "VERTRETUNG_REQUEST_CREATED",
      "VERTRETUNG_REQUEST_CREATED",
      "VERTRETUNG_REQUEST_RESOLVED",
      "ENTRY_CREATED",
      "VERTRETUNG_REQUEST_REJECTED",
    ]);
    expect(records[2]).toMatchObject({
      actorUserId: admin.id,
      objectId: first.id,
      childId,
      subjectUserId: sb.id,
      details: { request: { status: "RESOLVED", resolvedChildId: childId } },
    });
    expect(records[3]).toMatchObject({
      actorUserId: admin.id,
      subjectUserId: sb.id,
      details: { requestId: first.id },
    });
    // The typed child name is free text and stays out of the log.
    expect(asText(records)).not.toContain("Unbekanntes Kind");

    // A request can be decided only once.
    const again = await rejectVertretungRequestAction(first.id);
    expect(again.ok).toBe(false);
    expect(await auditRecords()).toHaveLength(5);
  });

  it("records an indirect request created and rejected", async () => {
    actAs(sb);
    const created = ok(
      await createIndirectEventByNameAction({
        childNameText: "Niemand Bekanntes",
        date: MONDAY,
        startTime: "13:00",
        endTime: "14:00",
        note: NOTE,
        signaturePngBase64: SIGNATURE,
      }),
    );
    expect(created.status).toBe("QUEUED");
    const request = await prisma.pendingVertretungRequest.findFirstOrThrow();

    actAs(admin);
    ok(await rejectIndirectRequestAction(request.id));

    const records = await auditRecords();
    expect(records.map((r) => r.action)).toEqual([
      "INDIRECT_REQUEST_CREATED",
      "INDIRECT_REQUEST_REJECTED",
    ]);
    expect(records[0].details).toMatchObject({
      request: { kind: "INDIRECT", hasNote: true },
    });
    expect(asText(records)).not.toMatch(/unruhig|Niemand/);
  });
});
