import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects } from "@/lib/storage";
import { EventType, Role } from "@/generated/prisma";
import {
  confirmWorkEventsAction,
  createEventAction,
  deleteEventAction,
} from "@/features/timesheet/actions";
import { TimesheetFacade } from "@/features/timesheet/facade";
import { entriesAwaitingConfirmation } from "@/features/timesheet/pending-confirmations";
import {
  deleteWorkEventAsAdminAction,
  listWorkEventsForChildAction,
  restoreWorkEventAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { generateCostBearerExportAction } from "@/features/kostentraeger-export/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// An admin restores a deleted entry from the child's history. It comes back
// without a signature, so it is billed only after the Schulbegleiter confirms
// it again (review of #380, R1). Before, it came back signed: an entry the
// Schulbegleiter had withdrawn and entered again was billed twice.

// A Monday in a month that is already over.
const MONDAY = "2026-11-02";
const NOVEMBER = { year: 2026, month: 11 };

describeDb("restoring a deleted entry", () => {
  let admin: TestUser;
  let sb: TestUser;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    childId = (await createChild()).id;
    await assign(childId, assistant.profile.id, 0);
  });

  /** The child's November cost-bearer export as CSV. */
  async function exportNovember(exportWithoutUnsigned = false) {
    return ok(
      await generateCostBearerExportAction({
        childId,
        format: "csv",
        scope: "combined",
        from: NOVEMBER,
        to: NOVEMBER,
        fillWithIndirect: false,
        embedSignatures: false,
        exportWithoutUnsigned,
      }),
    );
  }

  /** The hours ("Std.") the CSV bills for the Monday. */
  function billedOnMonday(file: { base64: string }) {
    const lines = Buffer.from(file.base64, "base64")
      .toString("utf8")
      .split("\r\n");
    const row = lines.find((line) => line.startsWith("Mo;02.11.26;"));
    expect(row, "the Monday's row in the CSV").toBeDefined();
    return row!.split(";")[3];
  }

  /** The Schulbegleiter's "Änderungen bestätigen" list, as the app builds it. */
  async function awaitingConfirmation() {
    const events = await TimesheetFacade.getEventsInRange(
      sb.id,
      new Date("2026-11-01T00:00:00.000Z"),
      new Date("2026-12-01T00:00:00.000Z"),
    );
    return entriesAwaitingConfirmation(events);
  }

  it("bills an entry the Schulbegleiter withdrew only once they confirm it again", async () => {
    // 1. The Schulbegleiter records 08:00–12:00, withdraws it and records
    //    08:00–11:00 instead.
    actAs(sb);
    const entry = (times: { startTime: string; endTime: string }) =>
      createEventAction({
        type: "WORK",
        date: MONDAY,
        childIds: [childId],
        ...times,
        signaturePngBase64: SIGNATURE,
      });
    ok(await entry({ startTime: "08:00", endTime: "12:00" }));
    const withdrawn = await prisma.event.findFirstOrThrow({
      where: { userId: sb.id },
    });
    ok(await deleteEventAction(withdrawn.id));
    ok(await entry({ startTime: "08:00", endTime: "11:00" }));

    // 2. An admin finds the withdrawn entry in the child's history and
    //    restores it.
    actAs(admin);
    const history = ok(
      await listWorkEventsForChildAction(childId, {
        year: 2026,
        month: 11,
        order: "asc",
      }),
    );
    expect(history.events.find((e) => e.id === withdrawn.id)).toMatchObject({
      startTime: "08:00",
      endTime: "12:00",
      deleted: true,
      signed: true,
    });
    ok(await restoreWorkEventAsAdminAction(withdrawn.id));

    // 3. It is back without a signature: the export bills only the 3 hours
    //    that are signed, and stops at it like at an admin's correction.
    const before = await exportNovember(true);
    expect(billedOnMonday(before.files[0])).toBe("3,00");
    const gate = await exportNovember();
    expect(gate.files).toEqual([]);
    expect(gate.unsigned).toEqual([
      {
        date: MONDAY,
        schulbegleiterName: sb.name,
        startTime: "08:00",
        endTime: "12:00",
        type: "WORK",
        isCorrection: false,
      },
    ]);

    // 4. The Schulbegleiter finds it among the entries to confirm and signs it.
    actAs(sb);
    expect((await awaitingConfirmation()).map((e) => e.id)).toEqual([
      withdrawn.id,
    ]);
    ok(
      await confirmWorkEventsAction({
        eventIds: [withdrawn.id],
        signaturePngBase64: SIGNATURE,
      }),
    );
    expect(await awaitingConfirmation()).toEqual([]);

    // 5. Now both entries are signed, so both are billed: the Schulbegleiter
    //    confirmed two pieces of work on that day.
    actAs(admin);
    const after = await exportNovember();
    expect(after.unsigned).toEqual([]);
    expect(billedOnMonday(after.files[0])).toBe("7,00");
  });

  it("brings an entry an admin deleted back unsigned, to be confirmed by the Schulbegleiter", async () => {
    const entry = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: "signatures/events/sb/restored.png",
    });
    actAs(admin);
    ok(await deleteWorkEventAsAdminAction(entry.id));
    const deletedAt = (await auditRecords()).at(-1)!.id;

    ok(await restoreWorkEventAsAdminAction(entry.id));

    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
    ).toMatchObject({ deleted: false, signatureKey: null });
    // Not billed: the export names it among the unsigned entries.
    const { files, unsigned } = await exportNovember();
    expect(files).toEqual([]);
    expect(unsigned).toMatchObject([
      { date: MONDAY, startTime: "08:00", endTime: "12:00" },
    ]);
    // The Schulbegleiter is asked to confirm it.
    expect((await awaitingConfirmation()).map((e) => e.id)).toEqual([entry.id]);
    // The restore is on record, with the signature it lost.
    const records = await auditRecords({ id: { gt: deletedAt } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "ENTRY_RESTORED",
      actorUserId: admin.id,
      objectId: entry.id,
      details: { signatureRemoved: true, entry: { signed: false } },
    });
  });

  it("brings back the original of a correction unsigned when an admin undoes the correction", async () => {
    const original = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: "signatures/events/sb/original.png",
    });
    actAs(admin);
    ok(await updateWorkEventAsAdminAction(original.id, { endTime: "13:00" }));

    ok(await restoreWorkEventAsAdminAction(original.id));

    const rows = await prisma.event.findMany({ orderBy: { createdAt: "asc" } });
    expect(
      rows.map((r) => [r.id === original.id, r.deleted, r.signatureKey]),
    ).toEqual([
      [true, false, null],
      [false, true, null],
    ]);
    expect((await awaitingConfirmation()).map((e) => e.id)).toEqual([
      original.id,
    ]);
  });

  it("deletes the signature image once no entry points at it any more", async () => {
    const key = "signatures/events/sb/only-this-entry.png";
    const entry = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: key,
      deleted: true,
    });
    actAs(admin);

    ok(await restoreWorkEventAsAdminAction(entry.id));

    expect(deleteObjects).toHaveBeenCalledTimes(1);
    expect(deleteObjects).toHaveBeenCalledWith([key]);
  });

  it("keeps the restore when the signature image cannot be deleted", async () => {
    const restoreWith = async (key: string) => {
      const entry = await createEntry({
        userId: sb.id,
        childId,
        signatureKey: key,
        deleted: true,
      });
      ok(await restoreWorkEventAsAdminAction(entry.id));
      return prisma.event.findUniqueOrThrow({ where: { id: entry.id } });
    };
    actAs(admin);

    // Storage reports the file as not deleted …
    vi.mocked(deleteObjects).mockResolvedValueOnce({
      deleted: 0,
      failed: ["signatures/events/sb/a.png"],
      firstError: new Error("storage unavailable"),
    });
    expect(await restoreWith("signatures/events/sb/a.png")).toMatchObject({
      deleted: false,
      signatureKey: null,
    });
    // … or fails outright.
    vi.mocked(deleteObjects).mockRejectedValueOnce(new Error("no storage"));
    expect(await restoreWith("signatures/events/sb/b.png")).toMatchObject({
      deleted: false,
      signatureKey: null,
    });
    expect(
      (await auditRecords()).map((r) => [r.action, r.details]),
    ).toMatchObject([
      ["ENTRY_RESTORED", { signatureRemoved: true }],
      ["ENTRY_RESTORED", { signatureRemoved: true }],
    ]);
  });

  it("keeps a signature image that still signs other entries or a request", async () => {
    // One signature for two children's entries, and one shared by a resolved
    // Vertretung request and its entry.
    const shared = "signatures/events/sb/two-children.png";
    const otherChild = await createChild();
    const restoredA = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: shared,
      deleted: true,
    });
    await createEntry({
      userId: sb.id,
      childId: otherChild.id,
      signatureKey: shared,
    });
    const requestKey = "signatures/vertretung-requests/request.png";
    await prisma.pendingVertretungRequest.create({
      data: {
        substituteUserId: sb.id,
        childNameText: "Freitext",
        date: new Date(`${MONDAY}T00:00:00.000Z`),
        startTime: "13:00",
        endTime: "14:00",
        signatureKey: requestKey,
        status: "RESOLVED",
      },
    });
    const restoredB = await createEntry({
      userId: sb.id,
      childId,
      startTime: "13:00",
      endTime: "14:00",
      signatureKey: requestKey,
      deleted: true,
    });
    actAs(admin);

    ok(await restoreWorkEventAsAdminAction(restoredA.id));
    ok(await restoreWorkEventAsAdminAction(restoredB.id));

    expect(deleteObjects).not.toHaveBeenCalled();
  });

  it("refuses to restore an entry that is not deleted, and keeps its signature", async () => {
    const entry = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: "signatures/events/sb/live.png",
    });
    actAs(admin);

    const result = await restoreWorkEventAsAdminAction(entry.id);

    expect(result).toEqual({
      ok: false,
      error: "Dieser Eintrag ist nicht gelöscht.",
    });
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
    ).toMatchObject({
      deleted: false,
      signatureKey: "signatures/events/sb/live.png",
    });
    expect(await auditRecords()).toEqual([]);
    expect(deleteObjects).not.toHaveBeenCalled();
  });

  it("restores an entry once when two restores arrive at the same time", async () => {
    const entry = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: "signatures/events/sb/twice.png",
      deleted: true,
    });
    actAs(admin);

    const results = await Promise.all([
      restoreWorkEventAsAdminAction(entry.id),
      restoreWorkEventAsAdminAction(entry.id),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, error: "Dieser Eintrag ist nicht gelöscht." },
    ]);
    expect((await auditRecords()).map((r) => r.action)).toEqual([
      "ENTRY_RESTORED",
    ]);
  });

  it("restores a sick day with its signature, since sick days are never billed", async () => {
    const key = "signatures/events/sb/sick.png";
    const sickDay = await createEntry({
      userId: sb.id,
      type: EventType.SICK,
      startTime: null,
      endTime: null,
      signatureKey: key,
      deleted: true,
    });
    actAs(admin);

    ok(await restoreWorkEventAsAdminAction(sickDay.id));

    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: sickDay.id } }),
    ).toMatchObject({ deleted: false, signatureKey: key });
    // The image stays, and the Schulbegleiter is not asked to confirm.
    expect(deleteObjects).not.toHaveBeenCalled();
    expect(await awaitingConfirmation()).toEqual([]);
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "ENTRY_RESTORED",
      objectId: sickDay.id,
      details: {
        signatureRemoved: false,
        entry: { type: "SICK", signed: true },
      },
    });
  });

  it("brings a signed indirect entry back unsigned", async () => {
    const indirect = await createEntry({
      userId: sb.id,
      childId,
      type: EventType.INDIRECT,
      startTime: "13:00",
      endTime: "14:00",
      note: "Elterngespräch",
      signatureKey: "signatures/events/sb/indirect.png",
      deleted: true,
    });
    actAs(admin);

    ok(await restoreWorkEventAsAdminAction(indirect.id));

    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: indirect.id } }),
    ).toMatchObject({ deleted: false, signatureKey: null });
    expect((await awaitingConfirmation()).map((e) => e.id)).toEqual([
      indirect.id,
    ]);
    expect(deleteObjects).toHaveBeenCalledWith([
      "signatures/events/sb/indirect.png",
    ]);
  });

  it("never brings back an entry of any type that the export bills without a new confirmation", async () => {
    // One signed, deleted entry of every type, on the child's Monday.
    const types = Object.values(EventType);
    for (const type of types) {
      const entry = await createEntry({
        userId: sb.id,
        childId,
        type,
        note: "Notiz",
        signatureKey: `signatures/events/sb/${type}.png`,
        deleted: true,
      });
      actAs(admin);
      ok(await restoreWorkEventAsAdminAction(entry.id));
    }

    // Nothing restored is billed: the export bills no entry at all.
    const { files } = await exportNovember(true);
    expect(files).toHaveLength(1);
    const exported = (await auditRecords()).find(
      (r) => r.action === "COST_BEARER_EXPORT_GENERATED",
    );
    expect(exported?.details).toMatchObject({ entryCount: 0 });
    // Billed types lost their signature; the others kept it.
    const rows = await prisma.event.findMany({ orderBy: { type: "asc" } });
    expect(
      Object.fromEntries(rows.map((r) => [r.type, r.signatureKey !== null])),
    ).toEqual({ WORK: false, SICK: true, INDIRECT: false });
  });
});
