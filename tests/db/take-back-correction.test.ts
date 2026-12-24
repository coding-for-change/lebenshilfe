import type { ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects } from "@/lib/storage";
import { OPEN_CORRECTION } from "@/lib/open-correction";
import { parseIsoDate } from "@/lib/dates";
import { EventType, Role, type Prisma } from "@/generated/prisma";
import {
  confirmWorkEventsAction,
  createEventAction,
  deleteEventAction,
  rejectCorrectionAction,
} from "@/features/timesheet/actions";
import type { SchoolAssistantApp } from "@/features/timesheet";
import LandingPage from "@/app/page";
import {
  createWorkEventAsAdminAction,
  deleteWorkEventAsAdminAction,
  listWorkEventsForChildAction,
  previewRestoreWorkEventAsAdminAction,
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
  createMonthlyReport,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  legacyMoveToAnotherPerson,
  ok,
  resetDatabase,
  shownVersion,
  shownEntries,
  whileHeld,
} from "./helpers";

// "Korrektur zurücknehmen": an admin takes back a correction the
// Schulbegleiter has not confirmed yet. The signed entry it replaced counts
// again with its signature, so nobody has to sign again. Before, the only way
// back was the restore, which brings the original back unsigned.

// A Monday in a month that is already over.
const MONDAY = "2026-11-02";
const TUESDAY = "2026-11-03";
const WEDNESDAY = "2026-11-04";
const THURSDAY = "2026-11-05";
const FRIDAY = "2026-11-06";
const NOVEMBER = { year: 2026, month: 11 };
const OCTOBER = { year: 2026, month: 10 };
const CANNOT = "Die Korrektur kann nicht zurückgenommen werden:";
const OVERLAP = `${CANNOT} Für die Zeit des ursprünglichen Eintrags gibt es bereits einen anderen Eintrag. Bitte zuerst klären.`;
/** An admin's restore over a time the Schulbegleiter has for the child (#412). */
const takenForAdmin = (span: string) =>
  `Für diese Zeit hat die Schulbegleitung bei diesem Kind bereits einen Eintrag (${span}).`;
const CHANGED =
  "Der Eintrag wurde inzwischen zurückgezogen oder geändert. Bitte die Ansicht neu laden.";
/** A restore whose versions changed since the admin was told (#396). */
const RESTORE_CHANGED =
  "Der Eintrag wurde inzwischen geändert. Bitte die Ansicht neu laden.";

describeDb("taking back a correction", () => {
  let admin: TestUser;
  let sb: TestUser;
  let sbProfileId: string;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    sbProfileId = assistant.profile.id;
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

  /**
   * The Schulbegleiter records and signs 08:00–12:00 on the Monday (again);
   * returns the new entry.
   */
  async function recordMorning() {
    const known = (await prisma.event.findMany({ select: { id: true } })).map(
      (e) => e.id,
    );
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
    return prisma.event.findFirstOrThrow({
      where: { userId: sb.id, id: { notIn: known } },
    });
  }

  /**
   * The Monday morning counts once: `entryId` is the only live, signed entry,
   * and the export, leaving out unsigned entries, bills its four hours.
   */
  async function expectBilledOnce(entryId: string) {
    expect(
      await prisma.event.findMany({
        where: { deleted: false, signatureKey: { not: null } },
        select: { id: true },
      }),
    ).toEqual([{ id: entryId }]);
    expect(billedOnMonday((await exportNovember(true)).files[0])).toBe("4,00");
  }

  /** Locks the child's row, as an admin's restore or take-back does first. */
  function lockChild(tx: Prisma.TransactionClient) {
    return tx.$queryRaw`SELECT id FROM child WHERE id = ${childId} FOR UPDATE`;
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
    ok(
      await updateWorkEventAsAdminAction(id, {
        version: await shownVersion(id),
        endTime,
      }),
    );
    return prisma.event.findFirstOrThrow({ where: { replacesEventId: id } });
  }

  /** The Schulbegleiter confirms an entry in "Änderungen bestätigen". */
  async function confirm(id: string) {
    actAs(sb);
    ok(
      await confirmWorkEventsAction({
        entries: await shownEntries([id]),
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
    // Only the correction is an open one: its delete question warns that
    // the original stays withdrawn.
    expect(
      Object.fromEntries(
        (await novemberHistory()).map((e) => [e.id, e.isOpenCorrection]),
      ),
    ).toEqual({ [original.id]: false, [correction.id]: true });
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

  it("counts only a correction that waits for the Schulbegleiter as open, in the history and in the database (isOpenCorrection)", async () => {
    /** The Schulbegleiter records and signs 08:00–12:00 on `date`. */
    async function signedOn(date: string) {
      const known = (await prisma.event.findMany({ select: { id: true } })).map(
        (e) => e.id,
      );
      actAs(sb);
      ok(
        await createEventAction({
          type: "WORK",
          date,
          childIds: [childId],
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
      );
      return prisma.event.findFirstOrThrow({ where: { id: { notIn: known } } });
    }

    // The child is theirs on Monday (beforeEach); the rest of the week too.
    for (const weekday of [1, 2, 3, 4]) {
      await assign(childId, sbProfileId, weekday);
    }

    // Tuesday: a correction they confirmed (first: "Änderungen bestätigen"
    // signs only the whole list they were shown).
    const confirmed = await correct((await signedOn(TUESDAY)).id, "13:00");
    await confirm(confirmed.id);
    // Monday: one that waits for the Schulbegleiter.
    const open = await correct((await signedOn(MONDAY)).id, "13:00");
    // Wednesday: one an admin took back.
    const takenBack = await correct((await signedOn(WEDNESDAY)).id, "13:00");
    actAs(admin);
    ok(await takeBackCorrectionAsAdminAction(takenBack.id));
    // Thursday: one they rejected.
    const rejected = await correct((await signedOn(THURSDAY)).id, "13:00");
    actAs(sb);
    ok(await rejectCorrectionAction(rejected.id));
    // Friday: an entry an admin made, never signed.
    actAs(admin);
    ok(
      await createWorkEventAsAdminAction({
        childId,
        profileId: sbProfileId,
        date: FRIDAY,
        startTime: "08:00",
        endTime: "12:00",
      }),
    );
    const adminEntry = await prisma.event.findFirstOrThrow({
      where: { date: parseIsoDate(FRIDAY) },
    });

    // The states the flows left, so the table below covers each case.
    const state = async (id: string) => {
      const e = await row(id);
      return [e.deleted, e.signatureKey !== null, e.replacesEventId !== null];
    };
    expect(await state(open.id)).toEqual([false, false, true]);
    expect(await state(open.replacesEventId!)).toEqual([true, true, false]);
    expect(await state(confirmed.id)).toEqual([false, true, true]);
    expect(await state(takenBack.id)).toEqual([true, false, true]);
    expect(await state(rejected.id)).toEqual([true, false, true]);
    expect(await state(adminEntry.id)).toEqual([false, false, false]);

    // The history marks only the waiting correction: its delete question
    // warns that the original stays withdrawn.
    expect(
      Object.fromEntries(
        (await novemberHistory()).map((e) => [e.id, e.isOpenCorrection]),
      ),
    ).toEqual({
      [open.replacesEventId!]: false,
      [open.id]: true,
      [confirmed.replacesEventId!]: false,
      [confirmed.id]: false,
      [takenBack.replacesEventId!]: false,
      [takenBack.id]: false,
      [rejected.replacesEventId!]: false,
      [rejected.id]: false,
      [adminEntry.id]: false,
    });
    // The database condition finds the same one entry.
    expect(
      await prisma.event.findMany({
        where: OPEN_CORRECTION,
        select: { id: true },
      }),
    ).toEqual([{ id: open.id }]);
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
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        date: "2026-10-05",
      }),
    );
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
        profileId: sbProfileId,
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
    // correct → confirm → correct, and the very first version live again
    // (unsigned) next to the open correction. A restore of the original left
    // that state before #396; it now withdraws the open correction
    // (correction-billing.test.ts), but such rows may still be stored.
    const original = await signedEntry();
    const first = await correct(original.id, "13:00");
    await confirm(first.id);
    const second = await correct(first.id, "14:00");
    await prisma.event.update({
      where: { id: original.id },
      data: {
        deleted: false,
        signatureKey: null,
        previousSignatureKey: original.signatureKey,
      },
    });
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

  // Review of #380, T1: the take-back brings a signed entry back with no new
  // signature. When the Schulbegleiter has entered that time again, in an
  // entry not linked to the original, bringing it back bills the same hours
  // twice. Each way below is offered by the UI; before the fix each ended
  // with two live, signed entries and 8,00 h for the 4-hour morning.

  // Since #414 the Schulbegleiter rejects a correction instead of deleting
  // it. A correction an admin deleted, or one the Schulbegleiter deleted
  // before #414, is left in the same state: it and the original deleted.
  it("refuses when the correction was deleted and the Schulbegleiter entered the time again (V1)", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    // The correction is deleted, so the Monday looks empty in the app, and
    // the Schulbegleiter records the morning again.
    ok(await deleteWorkEventAsAdminAction(correction.id));
    const again = await recordMorning();
    // Later an admin restores the correction from the history. Since #412
    // the restore is refused: the morning is entered again. Data stored
    // before can still hold both, so the correction is brought back as the
    // restore did (it is unsigned), to check that the take-back refuses too.
    actAs(admin);
    expect(await restoreWorkEventAsAdminAction(correction.id)).toEqual({
      ok: false,
      error: takenForAdmin("08:00–12:00"),
    });
    await prisma.event.update({
      where: { id: correction.id },
      data: { deleted: false },
    });

    await expectRefused(correction.id, OVERLAP);
    await expectBilledOnce(again.id);
  });

  it("refuses when, after a first take-back, the Schulbegleiter withdrew the original and entered the time again (V2)", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    ok(await takeBackCorrectionAsAdminAction(correction.id));
    actAs(sb);
    ok(await deleteEventAction(original.id));
    const again = await recordMorning();
    // Refused since #412, as in V1; brought back directly as stored data.
    actAs(admin);
    expect(await restoreWorkEventAsAdminAction(correction.id)).toEqual({
      ok: false,
      error: takenForAdmin("08:00–12:00"),
    });
    await prisma.event.update({
      where: { id: correction.id },
      data: { deleted: false },
    });

    await expectRefused(correction.id, OVERLAP);
    await expectBilledOnce(again.id);
  });

  it("refuses when the correction moved the entry to another day and the Schulbegleiter recorded the first day again (V4)", async () => {
    const original = await signedEntry();
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        date: TUESDAY,
      }),
    );
    const correction = await prisma.event.findFirstOrThrow({
      where: { replacesEventId: original.id },
    });
    // Monday looks empty in the app now, so the Schulbegleiter records it
    // again; nobody deleted anything.
    const again = await recordMorning();

    await expectRefused(correction.id, OVERLAP);
    await expectBilledOnce(again.id);
  });

  it("refuses when the correction moved the entry to another Schulbegleiter and the first one recorded the time again", async () => {
    // The rule is about the original's Schulbegleiter, whose signature comes
    // back, not the correction's: an admin's correction could give the entry
    // to someone else (review of #380, D2). Refused since 2026-12-21, but old
    // corrections may still do so.
    const other = await createSchoolAssistant();
    await assign(childId, other.profile.id, 0);
    const original = await signedEntry();
    const correction = await legacyMoveToAnotherPerson(
      original.id,
      other.user.id,
      admin,
    );
    // The morning is gone from the first Schulbegleiter's app, so they
    // record it again.
    const again = await recordMorning();

    await expectRefused(correction.id, OVERLAP);
    await expectBilledOnce(again.id);
  });

  it.each([
    {
      what: "an indirect entry",
      entry: {
        type: EventType.INDIRECT,
        startTime: "11:30",
        endTime: "12:30",
        signatureKey: "signatures/events/sb/indirect.png",
      },
    },
    {
      what: "an unsigned entry",
      entry: { startTime: "07:00", endTime: "08:30" },
    },
    {
      what: "an entry without times",
      entry: {
        startTime: null,
        endTime: null,
        signatureKey: "signatures/events/sb/no-times.png",
      },
    },
  ])(
    "refuses when $what of the Schulbegleiter for the child overlaps the original",
    async ({ entry }) => {
      const original = await signedEntry();
      const correction = await correct(original.id, "13:00");
      await createEntry({ userId: sb.id, childId, ...entry });

      await expectRefused(correction.id, OVERLAP);
    },
  );

  it("counts an original without times as the whole day", async () => {
    const original = await createEntry({
      userId: sb.id,
      childId,
      startTime: null,
      endTime: null,
      signatureKey: "signatures/events/sb/original.png",
      deleted: true,
    });
    const correction = await createEntry({
      userId: sb.id,
      childId,
      replacesEventId: original.id,
    });
    await createEntry({
      userId: sb.id,
      childId,
      startTime: "15:00",
      endTime: "16:00",
      signatureKey: "signatures/events/sb/afternoon.png",
    });

    await expectRefused(correction.id, OVERLAP);
  });

  it("does not count entries at another time or day, for another child, of another Schulbegleiter, or deleted", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    const otherChild = await createChild();
    const other = await createSchoolAssistant();
    const signed = (name: string) => ({
      signatureKey: `signatures/events/sb/${name}.png`,
    });
    // Right before and right after the original's 08:00–12:00.
    await createEntry({
      userId: sb.id,
      childId,
      startTime: "07:00",
      endTime: "08:00",
      ...signed("before"),
    });
    await createEntry({
      userId: sb.id,
      childId,
      startTime: "12:00",
      endTime: "14:00",
      ...signed("after"),
    });
    // The same time on Tuesday, for another child, or deleted.
    await createEntry({
      userId: sb.id,
      childId,
      date: new Date(`${TUESDAY}T00:00:00.000Z`),
      ...signed("tuesday"),
    });
    await createEntry({
      userId: sb.id,
      childId: otherChild.id,
      ...signed("other-child"),
    });
    await createEntry({
      userId: sb.id,
      childId,
      deleted: true,
      ...signed("deleted"),
    });
    // Another Schulbegleiter at the same time: #412 leaves two people on one
    // slot open (tandem), so it does not stop the take-back.
    await createEntry({
      userId: other.user.id,
      childId,
      signatureKey: "signatures/events/other/same-time.png",
    });
    expect(takeBackFlags(await novemberHistory())).toMatchObject({
      [original.id]: [false, true, NOVEMBER],
      [correction.id]: [true, false, null],
    });

    ok(await takeBackCorrectionAsAdminAction(correction.id));
    expect(await row(original.id)).toMatchObject({ deleted: false });
  });

  it("refuses a correction of an entry that belongs to no child", async () => {
    // Pool work has no child; the history that offers the take-back is a
    // child's.
    const original = await createEntry({
      userId: sb.id,
      signatureKey: "signatures/events/sb/pool.png",
      deleted: true,
    });
    const correction = await createEntry({
      userId: sb.id,
      endTime: "13:00",
      replacesEventId: original.id,
    });

    await expectRefused(correction.id, `${CANNOT} Sie gehört zu keinem Kind.`);
  });

  // Decided default (review of #380, Y1): a deleted correction may still be
  // restored by an admin and then taken back. The original carries the
  // Schulbegleiter's own signature, and as nothing else covers that time, it
  // is billed once. Since #414 the Schulbegleiter rejects instead of
  // deleting; a correction an admin deleted, or one the Schulbegleiter
  // deleted before #414, is in this state.
  it("takes back a deleted correction, once an admin restored it", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    ok(await deleteWorkEventAsAdminAction(correction.id));
    ok(await restoreWorkEventAsAdminAction(correction.id));
    expect(takeBackFlags(await novemberHistory())).toEqual({
      [original.id]: [false, true, NOVEMBER],
      [correction.id]: [true, false, null],
    });

    ok(await takeBackCorrectionAsAdminAction(correction.id));

    expect(await row(original.id)).toMatchObject({
      deleted: false,
      signatureKey: original.signatureKey,
    });
    expect(await awaitingConfirmation()).toEqual([]);
    const after = await exportNovember();
    expect(after.unsigned).toEqual([]);
    expect(billedOnMonday(after.files[0])).toBe("4,00");
  });

  // Decided default (review of #380, Y2): the month lock of #387 is for the
  // Schulbegleiter's own changes, not for an admin's.
  it("takes back a correction in a month the Schulbegleiter already handed over", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    await prisma.monthlyReport.create({
      data: {
        userId: sb.id,
        ...NOVEMBER,
        supervisorName: "Lehrkraft",
        supervisorSignatureKey: `signatures/monthly/${sb.id}/2026-11.png`,
      },
    });

    ok(await takeBackCorrectionAsAdminAction(correction.id));

    expect(await row(original.id)).toMatchObject({ deleted: false });
    expect(await row(correction.id)).toMatchObject({ deleted: true });
    expect(billedOnMonday((await exportNovember()).files[0])).toBe("4,00");
  });

  // Review of #380, Y3: the races of a take-back, held open on purpose.

  it("leaves a correction alone that the Schulbegleiter confirms while it is taken back", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    const key = `signatures/events/${sb.id}/confirm-at-once.png`;

    // The confirmation has signed the correction but not committed yet when
    // the take-back checks it: the take-back still sees it unsigned, then
    // waits for its row, and must not take back what is now confirmed.
    const { outcome, result } = await whileHeld(
      (tx) =>
        tx.event.update({
          where: { id: correction.id },
          data: { signatureKey: key },
        }),
      () => takeBackCorrectionAsAdminAction(correction.id),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({
      ok: false,
      error: `${CANNOT} Der Eintrag wurde inzwischen geändert.`,
    });
    expect(await row(correction.id)).toMatchObject({
      deleted: false,
      signatureKey: key,
    });
    expect(await row(original.id)).toMatchObject({ deleted: true });
  });

  it("waits for an entry being saved for the child, and refuses when it covers the same time", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");

    // The Schulbegleiter's new entry for the morning is written but not
    // committed yet when the admin takes the correction back.
    const { outcome, result } = await whileHeld(
      (tx) =>
        tx.event.create({
          data: {
            userId: sb.id,
            childId,
            type: EventType.WORK,
            date: new Date(`${MONDAY}T00:00:00.000Z`),
            startTime: "08:00",
            endTime: "12:00",
            signatureKey: `signatures/events/${sb.id}/again.png`,
          },
        }),
      () => takeBackCorrectionAsAdminAction(correction.id),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({ ok: false, error: OVERLAP });
    const again = await prisma.event.findFirstOrThrow({
      where: { signatureKey: `signatures/events/${sb.id}/again.png` },
    });
    await expectBilledOnce(again.id);
  });

  it.each([
    {
      what: "a restore of the original",
      act: (ids: { original: string; correction: string }) =>
        restoreWorkEventAsAdminAction(ids.original),
    },
    {
      what: "a take-back of the correction",
      act: (ids: { original: string; correction: string }) =>
        takeBackCorrectionAsAdminAction(ids.correction),
    },
    {
      what: "an admin's edit of the original's correction",
      act: async (ids: { original: string; correction: string }) =>
        updateWorkEventAsAdminAction(ids.correction, {
          version: await shownVersion(ids.correction),
          endTime: "14:00",
        }),
    },
    {
      what: "the Schulbegleiter's rejection of the correction (#414)",
      act: (ids: { original: string; correction: string }) => {
        actAs(sb);
        return rejectCorrectionAction(ids.correction);
      },
    },
  ])(
    "makes $what wait for the child's lock before it changes anything",
    async ({ act }) => {
      const original = await signedEntry();
      const correction = await correct(original.id, "13:00");
      const ids = { original: original.id, correction: correction.id };
      const before = await databaseSnapshot();

      const { outcome, result } = await whileHeld(
        lockChild,
        async () => act(ids),
        {
          // Nothing has changed while it waits.
          whileWaiting: async () =>
            expect(await databaseSnapshot()).toEqual(before),
        },
      );

      expect(outcome).toBe("waiting");
      expect(result).toMatchObject({ ok: true });
    },
  );

  // #396: a restore makes its version the only live one. Two restores of
  // different versions of one entry at once must not both stay live: the
  // child's lock makes the second see what the first brought back.
  it("keeps one version live when two versions of an entry are restored at the same time (#396)", async () => {
    // correct → confirm → correct: the original and the first correction are
    // deleted, the second correction is live.
    const original = await signedEntry();
    const first = await correct(original.id, "13:00");
    await confirm(first.id);
    const second = await correct(first.id, "14:00");

    // The second correction is held, so each restore that gets as far as
    // withdrawing it waits there. Without the child's lock both would have
    // read the other's version as deleted by then, and both would stay live.
    // The row is released only once both restores are stuck: one at the
    // held row, the other at the child's lock the first one took (or, without
    // that lock, at the held row too).
    actAs(admin);
    const { outcome, result: results } = await whileHeld(
      (tx) =>
        tx.$queryRaw`SELECT id FROM event WHERE id = ${second.id} FOR UPDATE`,
      () =>
        Promise.all([
          restoreWorkEventAsAdminAction(original.id),
          restoreWorkEventAsAdminAction(first.id),
        ]),
      { waiters: 2 },
    );

    expect(outcome).toBe("waiting");
    expect(results).toEqual([
      { ok: true, data: { success: true } },
      { ok: true, data: { success: true } },
    ]);
    const live = await prisma.event.findMany({
      where: { deleted: false },
      select: { id: true },
    });
    expect(live).toHaveLength(1);
    expect([original.id, first.id]).toContain(live[0].id);
  });

  // The restore question warns when the entry's month is already handed over
  // (decided 2026-12-21): the restored entry is not in the signed month sum.
  it("tells the admin which month is handed over when the restored entry's month is", async () => {
    const original = await signedEntry();
    actAs(admin);
    ok(await deleteWorkEventAsAdminAction(original.id));

    expect(ok(await previewRestoreWorkEventAsAdminAction(original.id))).toEqual(
      { withdrawals: [], handedOverMonth: null },
    );

    // Only the month of the entry counts, and only the entry's own person.
    await createMonthlyReport(sb.id, OCTOBER);
    await createMonthlyReport(
      (await createUser(Role.SCHOOL_ASSISTANT)).id,
      NOVEMBER,
    );
    expect(
      ok(await previewRestoreWorkEventAsAdminAction(original.id))
        .handedOverMonth,
    ).toBeNull();

    await createMonthlyReport(sb.id, NOVEMBER);
    expect(ok(await previewRestoreWorkEventAsAdminAction(original.id))).toEqual(
      { withdrawals: [], handedOverMonth: NOVEMBER },
    );
  });

  // #396: the restore withdraws only what the admin was told. The
  // Schulbegleiter's confirmation takes no child lock, so it can sign the
  // correction between the restore's read and its write. The restore claims
  // each version on the state it read, and refuses when one changed.
  it("refuses a restore when the Schulbegleiter confirms the correction it withdraws at that moment (#396)", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    actAs(admin);
    const told = ok(await previewRestoreWorkEventAsAdminAction(original.id));
    expect(told.withdrawals).toEqual([
      expect.objectContaining({ id: correction.id, confirmed: false }),
    ]);
    const key = `signatures/events/${sb.id}/confirm-at-once.png`;
    const before = (await auditRecords()).length;

    // The confirmation has signed the correction but not committed yet when
    // the restore reads it: the restore still sees it unsigned, as the admin
    // was told, then waits for its row.
    const { outcome, result } = await whileHeld(
      (tx) =>
        tx.event.update({
          where: { id: correction.id },
          data: { signatureKey: key },
        }),
      () => restoreWorkEventAsAdminAction(original.id, told.withdrawals),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({ ok: false, error: RESTORE_CHANGED });
    // Nothing was restored: the confirmed correction stays the live version,
    // the original stays withdrawn with its signature, and nothing is recorded.
    expect(await row(correction.id)).toMatchObject({
      deleted: false,
      signatureKey: key,
    });
    expect(await row(original.id)).toMatchObject({
      deleted: true,
      signatureKey: original.signatureKey,
    });
    expect(await auditRecords()).toHaveLength(before);
  });

  it("runs a restore and a take-back of the same entry one after the other, without a deadlock", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");

    const results = await Promise.all([
      restoreWorkEventAsAdminAction(original.id),
      takeBackCorrectionAsAdminAction(correction.id),
    ]);

    // Whichever came first went through; the other one found the entry
    // changed and was refused.
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      {
        ok: false,
        error: expect.stringMatching(
          /^(Dieser Eintrag ist nicht gelöscht\.|Die Korrektur kann nicht zurückgenommen werden: Sie ist gelöscht\.)$/,
        ),
      },
    ]);
    expect(await prisma.event.count({ where: { deleted: false } })).toBe(1);
  });

  it("takes back only one of two corrections that each pass alone when both run at once, so the Monday is billed once", async () => {
    // The admin moves the signed Monday morning to Tuesday (C1). Monday looks
    // empty, so the Schulbegleiter records it again, and the admin moves that
    // entry to Wednesday (C2). Each take-back alone passes: nothing else
    // covers the Monday. Both together would bring back two signed Monday
    // mornings (review of #380, D2).
    const first = await signedEntry();
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(first.id, {
        version: await shownVersion(first.id),
        date: TUESDAY,
      }),
    );
    const c1 = await prisma.event.findFirstOrThrow({
      where: { replacesEventId: first.id },
    });
    const again = await recordMorning();
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(again.id, {
        version: await shownVersion(again.id),
        date: WEDNESDAY,
      }),
    );
    const c2 = await prisma.event.findFirstOrThrow({
      where: { replacesEventId: again.id },
    });
    expect(takeBackFlags(await novemberHistory())).toMatchObject({
      [c1.id]: [true, false, null],
      [c2.id]: [true, false, null],
    });

    // Both corrections are held, so a take-back that has checked waits just
    // before it writes. Without the child's lock the other one would check
    // in that moment too, find the Monday empty, and both would go through.
    // With it, the other one waits for the lock and checks after the first
    // one committed. The corrections are released only once both take-backs
    // are stuck, so either way both have got as far as they can.
    const { outcome, result: results } = await whileHeld(
      (tx) =>
        tx.$queryRaw`SELECT id FROM event WHERE id IN (${c1.id}, ${c2.id}) FOR UPDATE`,
      () =>
        Promise.all([
          takeBackCorrectionAsAdminAction(c1.id),
          takeBackCorrectionAsAdminAction(c2.id),
        ]),
      { waiters: 2 },
    );

    expect(outcome).toBe("waiting");
    expect(billedOnMonday((await exportNovember(true)).files[0])).toBe("4,00");
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, error: OVERLAP },
    ]);
    await expectBilledOnce(results[0].ok ? first.id : again.id);
  });

  // Review of #380, D1: an admin's edit dialog stays open while the
  // Schulbegleiter withdraws the entry. Before the fix, the save turned the
  // withdrawn, signed entry into a "correction", and taking that back billed
  // the withdrawn hours with the old signature, with nothing for the
  // Schulbegleiter to confirm.

  it.each([
    {
      what: "a signed entry the Schulbegleiter withdrew",
      withdraw: async (original: { id: string }) => {
        // The Schulbegleiter withdraws it ("I was not there") in the app.
        actAs(sb);
        ok(await deleteEventAction(original.id));
        return original.id;
      },
    },
    {
      // Since #414 the Schulbegleiter rejects a correction instead of
      // deleting it (the test below); another admin may still delete it.
      what: "a correction another admin deleted",
      withdraw: async (original: { id: string }) => {
        const { id } = await correct(original.id, "13:00");
        actAs(await createUser(Role.ADMIN));
        ok(await deleteWorkEventAsAdminAction(id));
        return id;
      },
    },
  ])(
    "refuses an admin's edit, opened before, of $what, so nothing comes back",
    async ({ withdraw }) => {
      const original = await signedEntry();
      // The admin opens the edit dialog. Meanwhile the entry is withdrawn.
      const id = await withdraw(original);
      const before = await databaseSnapshot();

      // Then the admin saves the dialog. It sends the version of the entry
      // as it is now, withdrawn: a withdrawn entry is never edited, whatever
      // version the save carries.
      actAs(admin);
      expect(
        await updateWorkEventAsAdminAction(id, {
          version: await shownVersion(id),
          endTime: "14:00",
        }),
      ).toEqual({ ok: false, error: CHANGED });

      // Nothing changed and nothing is live: no correction to take back or
      // confirm, and the export bills nothing for the Monday.
      expect(await databaseSnapshot()).toEqual(before);
      expect(await prisma.event.count({ where: { deleted: false } })).toBe(0);
      expect(
        (await novemberHistory()).filter(
          (e) => e.canTakeBackCorrection || e.hasCorrectionToTakeBack,
        ),
      ).toEqual([]);
      expect(await awaitingConfirmation()).toEqual([]);
      const exported = await exportNovember();
      expect(exported.unsigned).toEqual([]);
      expect(billedOnMonday(exported.files[0])).toBe("");
    },
  );

  // "Ablehnen" (#414): the Schulbegleiter's own way back to their signed
  // entry. It is the take-back under another name, so it follows the same
  // rules: the overlap check, the child's lock, one withdrawal at a time.

  it("refuses the Schulbegleiter's rejection when they recorded the time of the original again (#414)", async () => {
    const original = await signedEntry();
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        date: TUESDAY,
      }),
    );
    const correction = await prisma.event.findFirstOrThrow({
      where: { replacesEventId: original.id },
    });
    // The Monday looks empty in the app, so the Schulbegleiter records it
    // again before they notice the correction.
    const again = await recordMorning();
    const before = await databaseSnapshot();

    actAs(sb);
    expect(await rejectCorrectionAction(correction.id)).toEqual({
      ok: false,
      error:
        "Die Korrektur kann nicht abgelehnt werden: Für die Zeit des ursprünglichen Eintrags gibt es bereits einen anderen Eintrag. Bitte wenden Sie sich an die Verwaltung.",
    });
    expect(await databaseSnapshot()).toEqual(before);
    await expectBilledOnce(again.id);
  });

  it("withdraws a correction once when the Schulbegleiter rejects it and an admin takes it back at the same time (#414)", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    const before = (await auditRecords()).at(-1)!.id;

    actAs(sb);
    const rejecting = rejectCorrectionAction(correction.id);
    actAs(admin);
    const results = await Promise.all([
      rejecting,
      takeBackCorrectionAsAdminAction(correction.id),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({
      ok: false,
      error: expect.stringMatching(
        /^(Die Korrektur kann nicht abgelehnt werden: Die Korrektur wurde bereits zurückgenommen\.|Die Korrektur kann nicht zurückgenommen werden: Sie ist gelöscht\.)$/,
      ),
    });
    expect(
      (await auditRecords({ id: { gt: before } })).map((r) => r.action),
    ).toEqual(["ENTRY_DELETED", "ENTRY_RESTORED"]);
    await expectBilledOnce(original.id);
  });

  it("refuses an admin's edit, opened before, of a correction the Schulbegleiter rejected, so the signed original stays the only version (#414)", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    // The admin opens the edit dialog of the correction. Meanwhile the
    // Schulbegleiter rejects it in the app.
    const version = await shownVersion(correction.id);
    actAs(sb);
    ok(await rejectCorrectionAction(correction.id));
    const before = await databaseSnapshot();

    actAs(admin);
    expect(
      await updateWorkEventAsAdminAction(correction.id, {
        version,
        endTime: "14:00",
      }),
    ).toEqual({ ok: false, error: CHANGED });

    expect(await databaseSnapshot()).toEqual(before);
    expect(await awaitingConfirmation()).toEqual([]);
    await expectBilledOnce(original.id);
  });

  // #414: the Schulbegleiter may withdraw a correction they confirmed, but
  // never an open one. The soft delete claims the row with the signature it
  // was checked with, so a confirmed correction that turns open again at that
  // moment (an admin deleted and restored it) is left alone.
  it("leaves a confirmed correction alone that turns open again while the Schulbegleiter deletes it (#414)", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    await confirm(correction.id);
    const confirmed = await row(correction.id);

    // The restore's write, made but not committed when the delete checks the
    // row: the delete still sees it confirmed, then waits for the row.
    actAs(sb);
    const { outcome, result } = await whileHeld(
      (tx) =>
        tx.event.update({
          where: { id: correction.id },
          data: {
            signatureKey: null,
            previousSignatureKey: confirmed.signatureKey,
          },
        }),
      () => deleteEventAction(correction.id),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({ ok: false, error: "Eintrag nicht gefunden." });
    expect(await row(correction.id)).toMatchObject({
      deleted: false,
      signatureKey: null,
    });
    expect(await awaitingConfirmation()).toEqual([
      expect.objectContaining({ id: correction.id }),
    ]);
  });

  it("refuses an admin's edit when the Schulbegleiter withdraws the entry at that moment", async () => {
    const original = await signedEntry();
    actAs(admin);
    const version = await shownVersion(original.id);

    // The withdrawal has written but not committed when the admin's save
    // reads the entry: the save still sees it live, then waits for its row
    // and must not turn what is now withdrawn into a correction.
    const { outcome, result } = await whileHeld(
      (tx) =>
        tx.event.update({
          where: { id: original.id },
          data: { deleted: true },
        }),
      () =>
        updateWorkEventAsAdminAction(original.id, {
          version,
          endTime: "13:00",
        }),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({ ok: false, error: CHANGED });
    expect(
      await prisma.event.findMany({ select: { id: true, deleted: true } }),
    ).toEqual([{ id: original.id, deleted: true }]);
  });

  it("refuses an admin's edit of a correction the Schulbegleiter confirms at that moment", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    const key = `signatures/events/${sb.id}/confirm-at-once.png`;
    const version = await shownVersion(correction.id);

    // The confirmation has signed the correction but not committed yet when
    // the admin's save reads it: the save still sees it unsigned, then waits
    // for its row and must not change in place what is now signed.
    const { outcome, result } = await whileHeld(
      (tx) =>
        tx.event.update({
          where: { id: correction.id },
          data: { signatureKey: key },
        }),
      () =>
        updateWorkEventAsAdminAction(correction.id, {
          version,
          endTime: "14:00",
        }),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({ ok: false, error: CHANGED });
    // It stays as the Schulbegleiter signed it.
    expect(await row(correction.id)).toMatchObject({
      deleted: false,
      signatureKey: key,
      endTime: "13:00",
    });
    expect(
      await prisma.event.count({ where: { replacesEventId: correction.id } }),
    ).toBe(0);
  });

  // Two writes in the same millisecond share a version (entryVersion). The
  // claim also keeps the signature as read, so even then a signed entry is
  // never changed in place. Here the confirmation keeps the correction's
  // version, as one in the same millisecond would.
  it("never changes in place a correction confirmed at that moment, even when the version stays the same", async () => {
    const original = await signedEntry();
    const correction = await correct(original.id, "13:00");
    const key = `signatures/events/${sb.id}/confirm-same-millisecond.png`;
    const version = await shownVersion(correction.id);

    const { outcome, result } = await whileHeld(
      (tx) =>
        tx.event.update({
          where: { id: correction.id },
          data: { signatureKey: key, updatedAt: new Date(version) },
        }),
      () =>
        updateWorkEventAsAdminAction(correction.id, {
          version,
          endTime: "14:00",
        }),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({ ok: false, error: CHANGED });
    expect(await row(correction.id)).toMatchObject({
      deleted: false,
      signatureKey: key,
      endTime: "13:00",
    });
  });
});
