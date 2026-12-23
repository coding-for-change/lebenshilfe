import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects, uploadSignaturePng } from "@/lib/storage";
import { EventType, Role, type Prisma } from "@/generated/prisma";
import {
  confirmWorkEventsAction,
  createEventAction,
  deleteEventAction,
  rejectCorrectionAction,
  submitMonthlyReportAction,
} from "@/features/timesheet/actions";
import type { SchoolAssistantApp } from "@/features/timesheet";
import {
  CONFIRMATION_OUTDATED,
  entriesAwaitingConfirmationMessage,
} from "@/features/timesheet/entries-awaiting-confirmation";
import LandingPage from "@/app/page";
import {
  createSickDayAsAdminAction,
  deleteWorkEventAsAdminAction,
  listSickDaysForSchoolAssistantAction,
  restoreWorkEventAsAdminAction,
  takeBackCorrectionAsAdminAction,
  updateSickDayAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { lockOwnSickDays } from "@/lib/own-sick-day";
import { actAs, testSession, type TestUser } from "../session";
import {
  SIGNATURE,
  asText,
  auditRecords,
  createChild,
  createEntry,
  createInvitedSchoolAssistant,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  shownEntries,
  shownVersion,
  signedEntry,
  whileHeld,
  asShown,
} from "./helpers";

// An admin enters or corrects a Schulbegleiter's own sick day, and the
// Schulbegleiter signs it (decided 2026-12-21). It reuses the correction
// flow of work entries: an admin's sick day is stored unsigned and waits in
// "Änderungen bestätigen"; the month can't be handed over until it is
// signed; a change of a signed sick day soft-deletes it and creates an
// unsigned correction, which the Schulbegleiter confirms or rejects and the
// admin can take back. One live own sick day per person and day, on every
// way one is made or brought back. The audit log has the day, never the note.

// Generated test data only: every name and note is made up.
const MONDAY = "2026-11-02";
const TUESDAY = "2026-11-03";
const WEDNESDAY = "2026-11-04";
const NOTE = "Fieber, Attest folgt";
const OTHER_NOTE = "Grippe";

const ADMIN_TAKEN =
  "Die Schulbegleitung ist für diesen Tag bereits krank gemeldet. Der vorhandene Krankheitstag bleibt unverändert.";
const SB_TAKEN =
  "Sie sind für diesen Tag bereits krank gemeldet. Sie müssen es nicht noch einmal melden.";
/** The Schulbegleiter's report on a day with an admin's unsigned sick day. */
const SB_TAKEN_BY_ADMIN =
  "Die Verwaltung hat für diesen Tag bereits einen Krankheitstag eingetragen. Bitte bestätigen Sie ihn unter „Änderungen bestätigen“.";
const NOT_FOUND = "Eintrag nicht gefunden.";
const EDIT_CHANGED =
  "Der Eintrag wurde inzwischen zurückgezogen oder geändert. Bitte die Ansicht neu laden.";
const NOTE_TOO_LONG = "Der Hinweis ist zu lang (höchstens 191 Zeichen).";

const november = {
  year: 2026,
  month: 11,
  supervisorName: "Lehrkraft",
  signaturePngBase64: SIGNATURE,
};

describeDb("an admin's sick day for a Schulbegleiter", () => {
  let admin: TestUser;
  let sb: TestUser;
  let profileId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    profileId = assistant.profile.id;
  });

  /** The Schulbegleiter's "Änderungen bestätigen" list, from the start page. */
  async function awaitingConfirmation(user: TestUser = sb) {
    const signedIn = testSession.user;
    actAs(user);
    try {
      const page = await LandingPage();
      return (page.props as ComponentProps<typeof SchoolAssistantApp>)
        .awaitingConfirmation;
    } finally {
      actAs(signedIn);
    }
  }

  /** The admin enters a sick day; returns the stored row. */
  async function enterSickDay(date = MONDAY, note: string | null = NOTE) {
    actAs(admin);
    ok(await createSickDayAsAdminAction({ profileId, date, note }));
    return prisma.event.findFirstOrThrow({
      where: { userId: sb.id, date: dateOnly(date), deleted: false },
    });
  }

  /** The Schulbegleiter's own, signed sick day. */
  async function ownSickDay(date = MONDAY, note: string | null = NOTE) {
    return signedEntry({
      userId: sb.id,
      type: EventType.SICK,
      date,
      startTime: null,
      endTime: null,
      note,
    });
  }

  /** The admin changes a sick day; returns the live version afterwards. */
  async function changeSickDay(
    id: string,
    change: { date?: string; note?: string | null },
  ) {
    actAs(admin);
    ok(
      await updateSickDayAsAdminAction(id, {
        version: await shownVersion(id),
        ...change,
      }),
    );
    return prisma.event.findFirstOrThrow({
      where: { userId: sb.id, type: EventType.SICK, deleted: false },
    });
  }

  /** The Schulbegleiter confirms entries in "Änderungen bestätigen". */
  async function confirm(ids: string[]) {
    actAs(sb);
    return confirmWorkEventsAction({
      entries: await shownEntries(ids),
      signaturePngBase64: SIGNATURE,
    });
  }

  async function row(id: string) {
    return prisma.event.findUniqueOrThrow({ where: { id } });
  }

  describe("entering a sick day", () => {
    it("stores it unsigned, waiting for the Schulbegleiter, audited without the note", async () => {
      const sickDay = await enterSickDay();

      expect(sickDay).toMatchObject({
        type: EventType.SICK,
        userId: sb.id,
        childId: null,
        poolId: null,
        startTime: null,
        endTime: null,
        note: NOTE,
        signatureKey: null,
        replacesEventId: null,
      });
      expect((await awaitingConfirmation()).map((e) => e.id)).toEqual([
        sickDay.id,
      ]);
      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "ENTRY_CREATED",
          actorUserId: admin.id,
          actorRole: Role.ADMIN,
          objectType: "Event",
          objectId: sickDay.id,
          childId: null,
          subjectUserId: sb.id,
          details: {
            entry: expect.objectContaining({
              type: "SICK",
              date: MONDAY,
              userId: sb.id,
              hasNote: true,
              signed: false,
            }),
          },
        }),
      ]);
      expect(asText(records)).not.toContain("Fieber");
    });

    it("keeps the hand-over of the month waiting until the Schulbegleiter signs it", async () => {
      const sickDay = await enterSickDay();
      actAs(sb);

      expect(
        await submitMonthlyReportAction(await asShown(sb.id, november)),
      ).toEqual({
        ok: false,
        error: entriesAwaitingConfirmationMessage(1),
      });
      expect(await prisma.monthlyReport.count()).toBe(0);

      const confirmed = ok(await confirm([sickDay.id]));
      expect(confirmed).toEqual({ confirmedCount: 1 });
      expect((await row(sickDay.id)).signatureKey).toMatch(
        new RegExp(`^signatures/events/${sb.id}/confirm-.+\\.png$`),
      );
      expect(await awaitingConfirmation()).toEqual([]);
      expect((await auditRecords()).at(-1)).toMatchObject({
        action: "ENTRY_SIGNED",
        actorUserId: sb.id,
        objectId: sickDay.id,
        details: { entry: { type: "SICK", date: MONDAY, signed: true } },
      });

      actAs(sb);
      ok(await submitMonthlyReportAction(await asShown(sb.id, november)));
      expect(await prisma.monthlyReport.count()).toBe(1);
    });

    it("may lie ahead, as sick reports are announcements", async () => {
      const sickDay = await enterSickDay("2027-03-01", null);

      expect(sickDay).toMatchObject({ note: null, signatureKey: null });
      expect((await auditRecords()).at(-1)?.details).toMatchObject({
        entry: { date: "2027-03-01", hasNote: false },
      });
    });

    it("is refused on a day the Schulbegleiter is already sick, and changes nothing", async () => {
      await ownSickDay();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await createSickDayAsAdminAction({ profileId, date: MONDAY }),
      ).toEqual({ ok: false, error: ADMIN_TAKEN });
      expect(await databaseSnapshot()).toEqual(before);
    });

    it("is refused once more for a day an admin already entered, signed or not", async () => {
      await enterSickDay();

      expect(
        await createSickDayAsAdminAction({ profileId, date: MONDAY }),
      ).toEqual({ ok: false, error: ADMIN_TAKEN });
      expect(await prisma.event.count()).toBe(1);
    });

    it("is allowed on a day whose earlier sick day was deleted", async () => {
      await createEntry({
        userId: sb.id,
        type: EventType.SICK,
        startTime: null,
        endTime: null,
        deleted: true,
      });

      await enterSickDay();

      expect(await prisma.event.count({ where: { deleted: false } })).toBe(1);
    });

    // Waiting alone doesn't prove the lock: the insert's foreign-key check on
    // the user row would wait too. "Two writes at once" below does.
    it("waits for a hand-over of the month that holds the person's lock", async () => {
      const { outcome, result } = await whileHeld(
        // The lock a hand-over of the Schulbegleiter takes first.
        (tx) => lockOwnSickDays(tx, sb.id),
        () => {
          actAs(admin);
          return createSickDayAsAdminAction({ profileId, date: MONDAY });
        },
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: true, data: { success: true } });
    });

    it("refuses a note over the limit", async () => {
      actAs(admin);

      expect(
        await createSickDayAsAdminAction({
          profileId,
          date: MONDAY,
          note: "x".repeat(192),
        }),
      ).toEqual({ ok: false, error: NOTE_TOO_LONG });
      expect(await prisma.event.count()).toBe(0);
    });

    it("is refused for a Schulbegleiter whose invitation is still open", async () => {
      const { profile } = await createInvitedSchoolAssistant();
      actAs(admin);

      expect(
        await createSickDayAsAdminAction({
          profileId: profile.id,
          date: MONDAY,
        }),
      ).toEqual({
        ok: false,
        error: "Schulbegleitung nicht gefunden oder Einladung noch offen.",
      });
      expect(await prisma.event.count()).toBe(0);
    });
  });

  describe("the Schulbegleiter's own report", () => {
    it("is refused on a day an admin already entered, pointing to its confirmation, before the signature is stored", async () => {
      await enterSickDay();
      actAs(sb);

      expect(
        await createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({ ok: false, error: SB_TAKEN_BY_ADMIN });
      expect(await prisma.event.count()).toBe(1);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("is refused a second time for the same day", async () => {
      actAs(sb);
      const report = {
        type: "SICK" as const,
        date: MONDAY,
        childIds: [],
        signaturePngBase64: SIGNATURE,
      };
      ok(await createEventAction(report));

      expect(await createEventAction(report)).toEqual({
        ok: false,
        error: SB_TAKEN,
      });
      expect(await prisma.event.count()).toBe(1);
    });

    it("deletes the uploaded signature when the day is taken while it uploads", async () => {
      vi.mocked(uploadSignaturePng).mockImplementationOnce(async (key) => {
        // An admin enters the same day at that moment.
        await enterSickDay();
        actAs(sb);
        return key;
      });
      actAs(sb);

      expect(
        await createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({ ok: false, error: SB_TAKEN_BY_ADMIN });
      const [[uploaded]] = vi.mocked(uploadSignaturePng).mock.calls;
      expect(vi.mocked(deleteObjects)).toHaveBeenCalledWith([uploaded]);
      expect(
        await prisma.event.count({ where: { signatureKey: { not: null } } }),
      ).toBe(0);
    });
  });

  // Each way in checks for another sick day under the person's lock (their
  // user row, src/lib/own-sick-day.ts). Another transaction holds that lock
  // and writes a sick day for the same day meanwhile: the waiting write must
  // see it once the lock is free, and be refused. Without the lock its check
  // would read before the other commits, and the person would end up with
  // two sick days that day.
  describe("two writes at once", () => {
    /** Holds the person's lock and writes their sick day on `date` meanwhile. */
    function holdAndWrite(date: string) {
      return async (tx: Prisma.TransactionClient) => {
        await lockOwnSickDays(tx, sb.id);
        await tx.event.create({
          data: {
            userId: sb.id,
            type: EventType.SICK,
            date: dateOnly(date),
            signatureKey: `signatures/events/${sb.id}/held.png`,
          },
        });
      };
    }

    const liveSickDaysOn = (date: string) =>
      prisma.event.count({
        where: { type: EventType.SICK, date: dateOnly(date), deleted: false },
      });

    it("admin create: refuses a sick day committed while it waited", async () => {
      const { outcome, result } = await whileHeld(holdAndWrite(MONDAY), () => {
        actAs(admin);
        return createSickDayAsAdminAction({ profileId, date: MONDAY });
      });

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error: ADMIN_TAKEN });
      expect(await liveSickDaysOn(MONDAY)).toBe(1);
    });

    it("admin move (entry transaction): refuses a sick day committed while it waited", async () => {
      const sickDay = await enterSickDay(MONDAY);
      const version = await shownVersion(sickDay.id);

      const { outcome, result } = await whileHeld(holdAndWrite(TUESDAY), () => {
        actAs(admin);
        return updateSickDayAsAdminAction(sickDay.id, {
          version,
          date: TUESDAY,
        });
      });

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error: ADMIN_TAKEN });
      expect(await liveSickDaysOn(TUESDAY)).toBe(1);
      expect((await row(sickDay.id)).date).toEqual(dateOnly(MONDAY));
    });

    it("Schulbegleiter's own report: refuses a sick day committed while it waited", async () => {
      const { outcome, result } = await whileHeld(holdAndWrite(MONDAY), () => {
        actAs(sb);
        return createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        });
      });

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error: SB_TAKEN });
      expect(await liveSickDaysOn(MONDAY)).toBe(1);
      // The image it uploaded signs nothing, so it went again.
      const [[uploaded]] = vi.mocked(uploadSignaturePng).mock.calls;
      expect(vi.mocked(deleteObjects)).toHaveBeenCalledWith([uploaded]);
    });
  });

  describe("changing a sick day", () => {
    it("replaces a signed sick day with an unsigned correction; the original stays until confirmed", async () => {
      const original = await ownSickDay();

      const correction = await changeSickDay(original.id, {
        date: TUESDAY,
        note: OTHER_NOTE,
      });

      expect(correction).toMatchObject({
        type: EventType.SICK,
        userId: sb.id,
        date: dateOnly(TUESDAY),
        note: OTHER_NOTE,
        signatureKey: null,
        replacesEventId: original.id,
      });
      // The original keeps its row and its signature, out of the views.
      expect(await row(original.id)).toMatchObject({
        deleted: true,
        signatureKey: original.signatureKey,
        date: dateOnly(MONDAY),
        note: NOTE,
      });
      const [waiting] = await awaitingConfirmation();
      expect(waiting).toMatchObject({ id: correction.id, type: "SICK" });
      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "ENTRY_UPDATED",
          actorUserId: admin.id,
          objectId: original.id,
          subjectUserId: sb.id,
          details: {
            mode: "replaced",
            replacementEventId: correction.id,
            changes: { date: { from: MONDAY, to: TUESDAY } },
            changedWithoutContent: ["note"],
          },
        }),
        expect.objectContaining({
          action: "ENTRY_CREATED",
          objectId: correction.id,
          details: {
            entry: expect.objectContaining({
              type: "SICK",
              date: TUESDAY,
              hasNote: true,
              signed: false,
              replacesEventId: original.id,
            }),
          },
        }),
      ]);
      expect(asText(records)).not.toMatch(/Fieber|Grippe/);

      // Confirmed, the correction counts, and the original stays withdrawn.
      ok(await confirm([correction.id]));
      expect((await row(correction.id)).signatureKey).not.toBeNull();
      expect((await row(original.id)).deleted).toBe(true);
    });

    it("changes an unsigned sick day in place, still waiting for the Schulbegleiter", async () => {
      const sickDay = await enterSickDay();

      const changed = await changeSickDay(sickDay.id, { note: OTHER_NOTE });

      expect(changed).toMatchObject({
        id: sickDay.id,
        note: OTHER_NOTE,
        signatureKey: null,
        replacesEventId: null,
      });
      expect((await auditRecords()).at(-1)).toMatchObject({
        action: "ENTRY_UPDATED",
        objectId: sickDay.id,
        details: {
          mode: "in-place",
          changes: {},
          changedWithoutContent: ["note"],
        },
      });
      expect((await awaitingConfirmation()).map((e) => e.id)).toEqual([
        sickDay.id,
      ]);
    });

    it("clears the note when the dialog sends it empty", async () => {
      const sickDay = await enterSickDay();

      const changed = await changeSickDay(sickDay.id, { note: "" });

      expect(changed.note).toBeNull();
    });

    it("refuses to move it to a day the Schulbegleiter is already sick, and changes nothing", async () => {
      const monday = await ownSickDay(MONDAY);
      await ownSickDay(TUESDAY);
      actAs(admin);
      const version = await shownVersion(monday.id);
      const before = await databaseSnapshot();

      expect(
        await updateSickDayAsAdminAction(monday.id, { version, date: TUESDAY }),
      ).toEqual({ ok: false, error: ADMIN_TAKEN });
      expect(await databaseSnapshot()).toEqual(before);
    });

    it("keeps an older, longer note that is sent back unchanged, and refuses a new one over the limit", async () => {
      const longNote = "x".repeat(300);
      const original = await ownSickDay(MONDAY, longNote);

      const correction = await changeSickDay(original.id, {
        date: WEDNESDAY,
        note: longNote,
      });
      expect(correction.note).toBe(longNote);

      actAs(admin);
      expect(
        await updateSickDayAsAdminAction(correction.id, {
          version: await shownVersion(correction.id),
          note: "y".repeat(192),
        }),
      ).toEqual({ ok: false, error: NOTE_TOO_LONG });
    });

    it("is refused when the sick day changed since the dialog showed it", async () => {
      const sickDay = await enterSickDay();
      actAs(admin);
      const shown = await shownVersion(sickDay.id);
      ok(await confirm([sickDay.id]));
      actAs(admin);

      expect(
        await updateSickDayAsAdminAction(sickDay.id, {
          version: shown,
          date: TUESDAY,
        }),
      ).toEqual({ ok: false, error: EDIT_CHANGED });
      expect(await prisma.event.count()).toBe(1);
    });

    it("changes sick days only", async () => {
      const work = await createEntry({
        userId: sb.id,
        childId: (await createChild()).id,
      });
      actAs(admin);
      const version = await shownVersion(work.id);
      const before = await databaseSnapshot();

      expect(
        await updateSickDayAsAdminAction(work.id, { version, date: TUESDAY }),
      ).toEqual({ ok: false, error: NOT_FOUND });
      expect(await databaseSnapshot()).toEqual(before);
    });

    it("refuses times on a sick day, also through the entry dialog's action", async () => {
      const sickDay = await enterSickDay();
      actAs(admin);

      expect(
        await updateWorkEventAsAdminAction(sickDay.id, {
          version: await shownVersion(sickDay.id),
          startTime: "08:00",
          endTime: "12:00",
        }),
      ).toEqual({ ok: false, error: "Ein Krankheitstag hat keine Uhrzeiten." });
      expect(await row(sickDay.id)).toMatchObject({
        startTime: null,
        endTime: null,
      });
    });

    it("applies the sick day's rules through the entry dialog's action too", async () => {
      const monday = await ownSickDay(MONDAY);
      await ownSickDay(TUESDAY);
      actAs(admin);

      expect(
        await updateWorkEventAsAdminAction(monday.id, {
          version: await shownVersion(monday.id),
          date: TUESDAY,
        }),
      ).toEqual({ ok: false, error: ADMIN_TAKEN });
    });
  });

  describe("the Schulbegleiter rejects a correction", () => {
    it("brings back the signed sick day, on its own day", async () => {
      const original = await ownSickDay();
      const correction = await changeSickDay(original.id, { date: TUESDAY });
      actAs(sb);

      ok(await rejectCorrectionAction(correction.id));

      expect(await row(original.id)).toMatchObject({
        deleted: false,
        signatureKey: original.signatureKey,
        date: dateOnly(MONDAY),
      });
      expect((await row(correction.id)).deleted).toBe(true);
      expect(await awaitingConfirmation()).toEqual([]);
      expect(
        (await auditRecords()).slice(-2).map((r) => [r.action, r.details]),
      ).toEqual([
        [
          "ENTRY_DELETED",
          expect.objectContaining({ reason: "correction-rejected" }),
        ],
        [
          "ENTRY_RESTORED",
          expect.objectContaining({ reason: "correction-rejected" }),
        ],
      ]);
    });

    it("can't delete the correction instead", async () => {
      const original = await ownSickDay();
      const correction = await changeSickDay(original.id, { date: TUESDAY });
      actAs(sb);

      expect(await deleteEventAction(correction.id)).toEqual({
        ok: false,
        error:
          "Eine Korrektur der Verwaltung können Sie nicht löschen. Bitte bestätigen oder ablehnen.",
      });
      expect((await row(correction.id)).deleted).toBe(false);
    });

    it("is refused while the original's day has another sick day, and changes nothing", async () => {
      const original = await ownSickDay(MONDAY);
      const correction = await changeSickDay(original.id, { date: TUESDAY });
      // The Monday is free now, so the Schulbegleiter reports it again.
      actAs(sb);
      ok(
        await createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        }),
      );
      const before = await databaseSnapshot();

      expect(await rejectCorrectionAction(correction.id)).toEqual({
        ok: false,
        error:
          "Die Korrektur kann nicht abgelehnt werden: Für den Tag des ursprünglichen Krankheitstags sind Sie bereits krank gemeldet. Bitte wenden Sie sich an die Verwaltung.",
      });
      expect(await databaseSnapshot()).toEqual(before);
    });

    it("is told in their own words when they already confirmed the correction", async () => {
      const original = await ownSickDay();
      const correction = await changeSickDay(original.id, { date: TUESDAY });
      ok(await confirm([correction.id]));

      expect(await rejectCorrectionAction(correction.id)).toEqual({
        ok: false,
        error:
          "Die Korrektur kann nicht abgelehnt werden: Sie haben die Korrektur bereits bestätigt.",
      });
    });
  });

  describe("another person", () => {
    it("can neither confirm nor reject someone else's sick day", async () => {
      const original = await ownSickDay();
      const correction = await changeSickDay(original.id, { date: TUESDAY });
      const other = (await createSchoolAssistant()).user;
      actAs(other);
      const entries = await shownEntries([correction.id]);
      const before = await databaseSnapshot();

      expect(
        await confirmWorkEventsAction({
          entries,
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({ ok: false, error: CONFIRMATION_OUTDATED });
      expect(await rejectCorrectionAction(correction.id)).toEqual({
        ok: false,
        error: NOT_FOUND,
      });
      expect(await databaseSnapshot()).toEqual(before);
      expect(await awaitingConfirmation(other)).toEqual([]);
    });
  });

  describe("confirming", () => {
    it("signs nothing when the admin changed the sick day after it was shown", async () => {
      const sickDay = await enterSickDay();
      actAs(sb);
      const shown = await shownEntries([sickDay.id]);
      await changeSickDay(sickDay.id, { date: TUESDAY });
      actAs(sb);

      expect(
        await confirmWorkEventsAction({
          entries: shown,
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({ ok: false, error: CONFIRMATION_OUTDATED });
      expect((await row(sickDay.id)).signatureKey).toBeNull();
      // The image never went up: the version was checked before.
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("signs a sick day together with a work entry in one confirmation", async () => {
      const sickDay = await enterSickDay();
      const child = await createChild();
      const work = await createEntry({
        userId: sb.id,
        childId: child.id,
        date: WEDNESDAY,
      });

      expect(ok(await confirm([sickDay.id, work.id]))).toEqual({
        confirmedCount: 2,
      });
      const signed = await prisma.event.findMany({
        select: { signatureKey: true },
      });
      expect(new Set(signed.map((e) => e.signatureKey)).size).toBe(1);
    });
  });

  describe("taking back a correction", () => {
    it("brings back the signed sick day, which needs no new signature", async () => {
      const original = await ownSickDay();
      const correction = await changeSickDay(original.id, {
        date: TUESDAY,
        note: OTHER_NOTE,
      });
      actAs(admin);

      ok(await takeBackCorrectionAsAdminAction(correction.id));

      expect(await row(original.id)).toMatchObject({
        deleted: false,
        signatureKey: original.signatureKey,
        note: NOTE,
      });
      expect((await row(correction.id)).deleted).toBe(true);
      expect(await awaitingConfirmation()).toEqual([]);
      expect(
        (await auditRecords()).slice(-2).map((r) => [r.action, r.details]),
      ).toEqual([
        [
          "ENTRY_DELETED",
          expect.objectContaining({ reason: "correction-taken-back" }),
        ],
        [
          "ENTRY_RESTORED",
          expect.objectContaining({ reason: "correction-taken-back" }),
        ],
      ]);
    });

    it("is refused once the Schulbegleiter confirmed the correction", async () => {
      const original = await ownSickDay();
      const correction = await changeSickDay(original.id, { date: TUESDAY });
      ok(await confirm([correction.id]));
      actAs(admin);

      expect(await takeBackCorrectionAsAdminAction(correction.id)).toEqual({
        ok: false,
        error:
          "Die Korrektur kann nicht zurückgenommen werden: Die Schulbegleitung hat sie schon bestätigt.",
      });
    });

    it("is refused while the original's day has another sick day, in the admin's words", async () => {
      const original = await ownSickDay(MONDAY);
      const correction = await changeSickDay(original.id, { date: TUESDAY });
      actAs(sb);
      ok(
        await createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        }),
      );
      actAs(admin);
      const before = await databaseSnapshot();

      expect(await takeBackCorrectionAsAdminAction(correction.id)).toEqual({
        ok: false,
        error:
          "Die Korrektur kann nicht zurückgenommen werden: Für den Tag des ursprünglichen Krankheitstags ist die Schulbegleitung bereits krank gemeldet. Bitte zuerst klären.",
      });
      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  describe("restoring a deleted sick day", () => {
    it("is refused on a day that has another sick day, and changes nothing", async () => {
      const first = await enterSickDay();
      actAs(admin);
      ok(await deleteWorkEventAsAdminAction(first.id));
      await enterSickDay();
      const before = await databaseSnapshot();

      expect(await restoreWorkEventAsAdminAction(first.id, [])).toEqual({
        ok: false,
        error: ADMIN_TAKEN,
      });
      expect(await databaseSnapshot()).toEqual(before);
    });

    it("brings an admin's unsigned sick day back to the Schulbegleiter's confirmation", async () => {
      const sickDay = await enterSickDay();
      actAs(admin);
      ok(await deleteWorkEventAsAdminAction(sickDay.id));
      expect(await awaitingConfirmation()).toEqual([]);

      actAs(admin);
      ok(await restoreWorkEventAsAdminAction(sickDay.id, []));

      expect((await awaitingConfirmation()).map((e) => e.id)).toEqual([
        sickDay.id,
      ]);
    });
  });

  describe("the admin's list", () => {
    it("lists the year's live sick days, with the correction that can be taken back", async () => {
      const original = await ownSickDay(MONDAY);
      const correction = await changeSickDay(original.id, { date: TUESDAY });
      const entered = await enterSickDay(WEDNESDAY, null);
      await ownSickDay("2027-01-04");
      await createEntry({ userId: sb.id, childId: (await createChild()).id });
      actAs(admin);

      const listed = ok(
        await listSickDaysForSchoolAssistantAction(profileId, 2026),
      );

      expect(listed).toEqual({
        sickDays: [
          {
            id: correction.id,
            version: (await row(correction.id)).updatedAt.toISOString(),
            date: TUESDAY,
            note: NOTE,
            signed: false,
            isCorrection: true,
            canTakeBackCorrection: true,
          },
          {
            id: entered.id,
            version: entered.updatedAt.toISOString(),
            date: WEDNESDAY,
            note: null,
            signed: false,
            isCorrection: false,
            canTakeBackCorrection: false,
          },
        ],
        handedOverMonths: [],
      });
    });

    it("marks a correction that can't be taken back as a correction still", async () => {
      const original = await ownSickDay(MONDAY);
      const correction = await changeSickDay(original.id, { date: TUESDAY });
      // The Schulbegleiter reports the original's Monday themselves since.
      actAs(sb);
      ok(
        await createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        }),
      );
      actAs(admin);

      const { sickDays } = ok(
        await listSickDaysForSchoolAssistantAction(profileId, 2026),
      )!;

      expect(
        sickDays.map((d) => [
          d.date,
          d.signed,
          d.isCorrection,
          d.canTakeBackCorrection,
        ]),
      ).toEqual([
        [MONDAY, true, false, false],
        [TUESDAY, false, true, false],
      ]);
      // Deleting it is allowed; the signed original stays withdrawn (the
      // dialog says so), and the Monday the Schulbegleiter reported counts.
      ok(await deleteWorkEventAsAdminAction(correction.id));
      expect((await row(original.id)).deleted).toBe(true);
      expect(await prisma.event.count({ where: { deleted: false } })).toBe(1);
    });

    it("names the months the Schulbegleiter has handed over, for the dialog's warning", async () => {
      for (const month of [10, 11]) {
        await prisma.monthlyReport.create({
          data: {
            userId: sb.id,
            year: 2026,
            month,
            supervisorName: "Lehrkraft",
            supervisorSignatureKey: `signatures/monthly/${sb.id}/2026-${month}.png`,
          },
        });
      }
      actAs(admin);

      expect(
        ok(await listSickDaysForSchoolAssistantAction(profileId, 2027)),
      ).toEqual({
        sickDays: [],
        handedOverMonths: [
          { year: 2026, month: 10 },
          { year: 2026, month: 11 },
        ],
      });
      // A warning only: entering a sick day there is still allowed.
      ok(await createSickDayAsAdminAction({ profileId, date: MONDAY }));
    });

    it("is empty for a Schulbegleiter whose invitation is still open", async () => {
      const { profile } = await createInvitedSchoolAssistant();
      actAs(admin);

      expect(
        ok(await listSickDaysForSchoolAssistantAction(profile.id, 2026)),
      ).toBeNull();
    });
  });

  describe("who may call the admin's actions", () => {
    const calls: Record<
      string,
      (profile: string, id: string, version: string) => Promise<unknown>
    > = {
      listSickDaysForSchoolAssistantAction: (profile) =>
        listSickDaysForSchoolAssistantAction(profile, 2026),
      createSickDayAsAdminAction: (profile) =>
        createSickDayAsAdminAction({ profileId: profile, date: MONDAY }),
      updateSickDayAsAdminAction: (_profile, id, version) =>
        updateSickDayAsAdminAction(id, { version, date: TUESDAY }),
    };

    for (const [name, call] of Object.entries(calls)) {
      for (const [who, user] of [
        ["a Schulbegleiter", () => sb],
        ["no one signed in", () => null],
      ] as const) {
        it(`refuses ${name} for ${who}, and changes nothing`, async () => {
          const sickDay = await ownSickDay();
          const version = await shownVersion(sickDay.id);
          actAs(user());
          const before = await databaseSnapshot();

          await expect(call(profileId, sickDay.id, version)).rejects.toThrow(
            user() ? "not an admin" : "not signed in",
          );
          expect(await databaseSnapshot()).toEqual(before);
        });
      }
    }

    it("lets the Hauptadmin list, enter and change sick days", async () => {
      const owner = await createUser(Role.OWNER);
      const signed = await ownSickDay(MONDAY);
      actAs(owner);

      ok(await createSickDayAsAdminAction({ profileId, date: WEDNESDAY }));
      ok(
        await updateSickDayAsAdminAction(signed.id, {
          version: await shownVersion(signed.id),
          date: TUESDAY,
        }),
      );
      const { sickDays } = ok(
        await listSickDaysForSchoolAssistantAction(profileId, 2026),
      )!;

      expect(sickDays.map((d) => [d.date, d.isCorrection])).toEqual([
        [TUESDAY, true],
        [WEDNESDAY, false],
      ]);
      expect(
        (await auditRecords({ actorUserId: owner.id })).map((r) => [
          r.action,
          r.actorRole,
        ]),
      ).toEqual([
        ["ENTRY_CREATED", Role.OWNER],
        ["ENTRY_UPDATED", Role.OWNER],
        ["ENTRY_CREATED", Role.OWNER],
      ]);
    });
  });
});
