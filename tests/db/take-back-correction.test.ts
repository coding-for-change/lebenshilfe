import type { ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects } from "@/lib/storage";
import { Role } from "@/generated/prisma";
import {
  confirmWorkEventsAction,
  createEventAction,
} from "@/features/timesheet/actions";
import type { SchoolAssistantApp } from "@/features/timesheet";
import LandingPage from "@/app/page";
import {
  createWorkEventAsAdminAction,
  listWorkEventsForChildAction,
  restoreWorkEventAsAdminAction,
  takeBackCorrectionAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { generateCostBearerExportAction } from "@/features/kostentraeger-export/actions";
import { actAs, testSession, type TestUser } from "../session";
import {
  SIGNATURE,
  asText,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// "Korrektur zurücknehmen": an admin takes back a correction the
// Schulbegleiter has not confirmed yet. The signed entry it replaced counts
// again with its signature, so nobody has to sign again. Before, the only way
// back was the restore, which brings the original back unsigned.

// A Monday in a month that is already over.
const MONDAY = "2026-11-02";
const NOVEMBER = { year: 2026, month: 11 };
const OCTOBER = { year: 2026, month: 10 };
const CANNOT = "Die Korrektur kann nicht zurückgenommen werden:";

describeDb("taking back a correction", () => {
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
    actAs(admin);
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

  /** The hours ("Std.") the CSV bills for the November Monday. */
  function billedOnMonday(file: { base64: string }) {
    const row = Buffer.from(file.base64, "base64")
      .toString("utf8")
      .split("\r\n")
      .find((line) => line.startsWith("Mo;02.11.26;"));
    expect(row, "the Monday's row in the CSV").toBeDefined();
    return row!.split(";")[3];
  }

  /** The Schulbegleiter's "Änderungen bestätigen" list, from the start page. */
  async function awaitingConfirmation() {
    const signedIn = testSession.user;
    actAs(sb);
    try {
      const page = await LandingPage();
      return (page.props as ComponentProps<typeof SchoolAssistantApp>)
        .awaitingConfirmation;
    } finally {
      actAs(signedIn);
    }
  }

  /** The child's history of one month, as the admin's history tab loads it. */
  async function historyOf(month: { year: number; month: number }) {
    actAs(admin);
    return ok(
      await listWorkEventsForChildAction(childId, { ...month, order: "asc" }),
    ).events;
  }

  async function novemberHistory() {
    return historyOf(NOVEMBER);
  }

  /**
   * What the history offers on each row: take-back, and the marked original
   * with the month of its correction.
   */
  function takeBackFlags(events: Awaited<ReturnType<typeof historyOf>>) {
    return Object.fromEntries(
      events.map((e) => [
        e.id,
        [
          e.canTakeBackCorrection,
          e.hasCorrectionToTakeBack,
          e.correctionToTakeBackMonth,
        ],
      ]),
    );
  }

  /** The Schulbegleiter records and signs 08:00–12:00 on the Monday. */
  async function signedEntry() {
    actAs(sb);
    ok(
      await createEventAction({
        type: "WORK",
        date: MONDAY,
        childIds: [childId],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      }),
    );
    return prisma.event.findFirstOrThrow({ where: { userId: sb.id } });
  }

  /** An admin corrects an entry; returns the new, unsigned version. */
  async function correct(id: string, endTime: string) {
    actAs(admin);
    ok(await updateWorkEventAsAdminAction(id, { endTime }));
    return prisma.event.findFirstOrThrow({ where: { replacesEventId: id } });
  }

  /** The Schulbegleiter confirms an entry in "Änderungen bestätigen". */
  async function confirm(id: string) {
    actAs(sb);
    ok(
      await confirmWorkEventsAction({
        eventIds: [id],
        signaturePngBase64: SIGNATURE,
      }),
    );
  }

  async function row(id: string) {
    return prisma.event.findUniqueOrThrow({ where: { id } });
  }

  it("brings the signed original back with its signature, billed with no confirmation", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    // The correction waits for the Schulbegleiter and stops the export.
    expect((await awaitingConfirmation()).map((e) => e.id)).toEqual([
      correction.id,
    ]);
    expect((await exportNovember()).unsigned).toMatchObject([
      { endTime: "13:00", isCorrection: true },
    ]);
    // The history offers to take back the correction, and only that. It
    // marks the original that would come back, so it offers no restore there,
    // with the correction's month: the same, so the UI shows no hint.
    expect(takeBackFlags(await novemberHistory())).toEqual({
      [original.id]: [false, true, NOVEMBER],
      [correction.id]: [true, false, null],
    });
    const replaced = await row(original.id);
    expect(replaced.deleted).toBe(true);
    const before = (await auditRecords()).at(-1)!.id;

    ok(await takeBackCorrectionAsAdminAction(correction.id));

    // On record, in this order: the correction went, the original came back
    // with its signature. No storage key in the records.
    const records = await auditRecords({ id: { gt: before } });
    expect(records).toMatchObject([
      {
        action: "ENTRY_DELETED",
        actorUserId: admin.id,
        objectId: correction.id,
        details: {
          mode: "soft",
          reason: "correction-taken-back",
          originalEventId: original.id,
        },
      },
      {
        action: "ENTRY_RESTORED",
        actorUserId: admin.id,
        objectId: original.id,
        details: {
          signatureRemoved: false,
          reason: "correction-taken-back",
          correctionEventId: correction.id,
          entry: { signed: true, endTime: "12:00" },
        },
      },
    ]);
    expect(records).toHaveLength(2);
    expect(asText(records)).not.toContain("signatures/");
    // The original is live with its own signature; only `deleted` changed on
    // it, every other field (a request link, too) is as it was.
    const restored = await row(original.id);
    expect({ ...restored, updatedAt: replaced.updatedAt }).toEqual({
      ...replaced,
      deleted: false,
    });
    expect(restored.signatureKey).toBe(original.signatureKey);
    expect(await row(correction.id)).toMatchObject({
      deleted: true,
      signatureKey: null,
    });
    // Nothing to confirm; the export bills the original's four hours.
    expect(await awaitingConfirmation()).toEqual([]);
    const after = await exportNovember();
    expect(after.unsigned).toEqual([]);
    expect(billedOnMonday(after.files[0])).toBe("4,00");
    // The history no longer offers it.
    expect(
      (await novemberHistory()).map((e) => [
        e.id,
        e.deleted,
        e.signed,
        e.canTakeBackCorrection,
        e.hasCorrectionToTakeBack,
        e.correctionToTakeBackMonth,
      ]),
    ).toEqual([
      [original.id, false, true, false, false, null],
      [correction.id, true, false, false, false, null],
    ]);
    expect(deleteObjects).not.toHaveBeenCalled();
  });

  it("takes back only the latest correction of a chain: the confirmed one counts again", async () => {
    // correct → confirm → correct
    const original = await signedEntry();
    const first = await correct(original.id, "13:00");
    await confirm(first.id);
    const confirmed = await row(first.id);
    const second = await correct(first.id, "14:00");
    // The take-back brings back the confirmed correction, so the history
    // marks that one, not the very first version (its restore stays).
    expect(takeBackFlags(await novemberHistory())).toEqual({
      [original.id]: [false, false, null],
      [first.id]: [false, true, NOVEMBER],
      [second.id]: [true, false, null],
    });

    ok(await takeBackCorrectionAsAdminAction(second.id));

    const rows = await prisma.event.findMany();
    expect(
      Object.fromEntries(
        rows.map((r) => [r.id, [r.deleted, r.signatureKey, r.endTime]]),
      ),
    ).toEqual({
      [original.id]: [true, original.signatureKey, "12:00"],
      [first.id]: [false, confirmed.signatureKey, "13:00"],
      [second.id]: [true, null, "14:00"],
    });
    expect(await awaitingConfirmation()).toEqual([]);
    expect(billedOnMonday((await exportNovember()).files[0])).toBe("5,00");
    // The first correction was confirmed, so it cannot be taken back in turn.
    actAs(admin);
    expect(await takeBackCorrectionAsAdminAction(first.id)).toEqual({
      ok: false,
      error: `${CANNOT} Die Schulbegleitung hat sie schon bestätigt.`,
    });
  });

  it("marks the original also when its correction is in another month, with that month, until the correction is confirmed", async () => {
    // The admin moves the entry to October: the correction is not in the
    // November history, but its original still must not offer the restore,
    // and it says where the correction is taken back: in October.
    const original = await signedEntry();
    actAs(admin);
    ok(await updateWorkEventAsAdminAction(original.id, { date: "2026-10-05" }));
    const correction = await prisma.event.findFirstOrThrow({
      where: { replacesEventId: original.id },
    });

    expect(takeBackFlags(await novemberHistory())).toEqual({
      [original.id]: [false, true, OCTOBER],
    });
    expect(takeBackFlags(await historyOf(OCTOBER))).toEqual({
      [correction.id]: [true, false, null],
    });

    // Once the Schulbegleiter confirms the correction, nothing can be taken
    // back and the original offers its restore again.
    await confirm(correction.id);
    expect(takeBackFlags(await novemberHistory())).toEqual({
      [original.id]: [false, false, null],
    });
    expect(takeBackFlags(await historyOf(OCTOBER))).toEqual({
      [correction.id]: [false, false, null],
    });
  });

  it("takes a correction back once when two requests arrive at the same time", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    const before = (await auditRecords()).at(-1)!.id;

    const results = await Promise.all([
      takeBackCorrectionAsAdminAction(correction.id),
      takeBackCorrectionAsAdminAction(correction.id),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({
      ok: false,
      error: expect.stringContaining(CANNOT),
    });
    expect(
      (await auditRecords({ id: { gt: before } })).map((r) => r.action),
    ).toEqual(["ENTRY_DELETED", "ENTRY_RESTORED"]);
    expect((await row(original.id)).deleted).toBe(false);
  });

  // Each refusal leaves every table as it was, and the history does not offer
  // to take the entry back, nor mark an original that would come back.
  async function expectRefused(id: string, error: string) {
    expect(
      (await novemberHistory()).filter(
        (e) =>
          e.canTakeBackCorrection ||
          e.hasCorrectionToTakeBack ||
          e.correctionToTakeBackMonth,
      ),
    ).toEqual([]);
    const before = await databaseSnapshot();
    actAs(admin);
    expect(await takeBackCorrectionAsAdminAction(id)).toEqual({
      ok: false,
      error,
    });
    expect(await databaseSnapshot()).toEqual(before);
  }

  it("refuses a correction the Schulbegleiter already confirmed", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    await confirm(correction.id);

    await expectRefused(
      correction.id,
      `${CANNOT} Die Schulbegleitung hat sie schon bestätigt.`,
    );
  });

  it("refuses an entry that replaced nothing", async () => {
    actAs(admin);
    ok(
      await createWorkEventAsAdminAction({
        childId,
        userId: sb.id,
        date: MONDAY,
        startTime: "08:00",
        endTime: "12:00",
      }),
    );
    const adminEntry = await prisma.event.findFirstOrThrow();

    await expectRefused(
      adminEntry.id,
      `${CANNOT} Dieser Eintrag ist keine Korrektur.`,
    );
  });

  it("refuses when the original is live", async () => {
    const original = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: "signatures/events/sb/original.png",
    });
    const correction = await createEntry({
      userId: sb.id,
      childId,
      endTime: "13:00",
      replacesEventId: original.id,
    });

    await expectRefused(
      correction.id,
      `${CANNOT} Der ursprüngliche Eintrag ist nicht gelöscht.`,
    );
  });

  it("refuses when another version of the entry is live", async () => {
    // correct → confirm → correct, then the admin restores the very first
    // version (unsigned): it is live next to the open correction.
    const original = await signedEntry();
    const first = await correct(original.id, "13:00");
    await confirm(first.id);
    const second = await correct(first.id, "14:00");
    ok(await restoreWorkEventAsAdminAction(original.id));
    expect((await row(second.id)).deleted).toBe(false);

    await expectRefused(
      second.id,
      `${CANNOT} Von diesem Eintrag gilt noch eine andere Version.`,
    );
  });

  it("refuses when another correction of the same original is live", async () => {
    // Two versions replace the same signed original; both are live.
    const original = await createEntry({
      userId: sb.id,
      childId,
      signatureKey: "signatures/events/sb/original.png",
      deleted: true,
    });
    const correction = await createEntry({
      userId: sb.id,
      childId,
      endTime: "13:00",
      replacesEventId: original.id,
    });
    await createEntry({
      userId: sb.id,
      childId,
      endTime: "14:00",
      signatureKey: "signatures/events/sb/other.png",
      replacesEventId: original.id,
    });

    await expectRefused(
      correction.id,
      `${CANNOT} Von diesem Eintrag gilt noch eine andere Version.`,
    );
  });

  it("refuses when the original lost its signature", async () => {
    // The admin undoes the correction (the original comes back unsigned),
    // then restores the correction again: the original is deleted, unsigned.
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    ok(await restoreWorkEventAsAdminAction(original.id));
    ok(await restoreWorkEventAsAdminAction(correction.id));
    expect(await row(original.id)).toMatchObject({
      deleted: true,
      signatureKey: null,
    });

    await expectRefused(
      correction.id,
      `${CANNOT} Der ursprüngliche Eintrag ist nicht unterschrieben.`,
    );
  });

  it("refuses a correction that is deleted, and an unknown entry", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    ok(await takeBackCorrectionAsAdminAction(correction.id));

    await expectRefused(correction.id, `${CANNOT} Sie ist gelöscht.`);
    await expectRefused("no-such-entry", "Eintrag nicht gefunden.");
  });

  it("refuses Schulbegleiter and anonymous callers", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    const before = await databaseSnapshot();

    actAs(sb);
    await expect(
      takeBackCorrectionAsAdminAction(correction.id),
    ).rejects.toThrow("not an admin");
    actAs(null);
    await expect(
      takeBackCorrectionAsAdminAction(correction.id),
    ).rejects.toThrow("not signed in");

    expect(await databaseSnapshot()).toEqual(before);
  });
});
