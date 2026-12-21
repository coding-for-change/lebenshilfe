import "server-only";

import { randomUUID } from "crypto";
import {
  ConfirmWorkEventsSchema,
  CreateEventSchema,
  CreatePoolWorkEventSchema,
  SubmitMonthlyReportSchema,
  type ConfirmWorkEventsInput,
  type CreateEventInput,
  type CreatePoolWorkEventInput,
  type SubmitMonthlyReportInput,
} from "./schemas";
import { logBusinessEvent } from "@/lib/logger";
import { writeSignedOrDeleteSignature } from "@/lib/signature-cleanup";
import type { AuditActor } from "@/lib/audit";
import {
  countEntriesAwaitingConfirmation,
  countEntriesAwaitingConfirmationInMonth,
  findEventById,
  findMonthlyReport,
  getAssignedChildren,
  getAssignmentsByWeekday,
  getEntriesAwaitingConfirmation,
  getEventsForUserInMonth,
  getEventsForUserInRange,
  getSchedulesForChildren,
  getUserPoolId,
  insertIndirectEvent,
  insertMonthlyReport,
  insertPoolWorkEvent,
  insertSickEvent,
  insertWorkEvents,
  findHolidayOfChild,
  findHolidayOfPool,
  findOverlappingEntries,
  listAllEntriesForDataExport,
  listMonthlyReportsForDataExport,
  listRemovedSignaturesForDataExport,
  listMonthlyReportsForUser,
  listPoolSchoolHolidays,
  runInChildTransaction,
  runInPoolTransaction,
  signWorkEvents,
  type Db,
  softDeleteEventById,
  uploadSignature,
} from "./services";
import { isMonthOverInBerlin, parseIsoDate } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import { UserError } from "@/lib/action-result";
import { assertNotFutureDate } from "@/lib/future-date";
import { assertMonthNotLocked } from "@/lib/month-lock";
import { isOpenCorrection } from "./open-correction";
import {
  CONFIRMATION_OUTDATED,
  entriesAwaitingConfirmationMessage,
} from "./entries-awaiting-confirmation";
import {
  overlapRefusal,
  placeOfSlot,
  type EntrySlot,
} from "@/lib/entry-overlap";
import { entryHolidayRefusal } from "@/lib/entry-holiday";

/**
 * Refuses a new entry when the Schulbegleiter already has an entry for one
 * of the children at an overlapping time (#412), or pool work in the pool
 * (decided 2026-12-21), naming its time. Checked once before the signature
 * is stored, so a refused entry stores nothing, and again in the transaction
 * that writes, after the lock of the children or the pool, so two saves at
 * the same moment can't both pass.
 */
async function assertNoOverlappingEntry(slots: EntrySlot[], db?: Db) {
  for (const slot of slots) {
    const [existing] = await findOverlappingEntries(slot, db);
    if (existing) {
      throw new UserError(
        overlapRefusal(existing, "schulbegleiter", placeOfSlot(slot)),
      );
    }
  }
}

/**
 * Refuses direct work for a child on a day the child's school is off, a
 * public or school holiday of its holiday plan (#424), naming the day.
 * Checked with the month lock, before the signature is stored, so a refused
 * entry stores nothing. Indirect service and sick days stay allowed.
 */
async function assertNoSchoolHoliday(childIds: string[], date: Date) {
  for (const childId of childIds) {
    const holiday = await findHolidayOfChild(childId, date);
    if (holiday) throw new UserError(entryHolidayRefusal(date, holiday));
  }
}

/**
 * Refuses pool work on a day the pool's school is off, a public or school
 * holiday of its holiday plan, like direct work for a child (decided
 * 2026-12-21), naming the day. Checked with the month lock, before the
 * signature is stored, so a refused entry stores nothing.
 */
async function assertNoPoolSchoolHoliday(poolId: string, date: Date) {
  const holiday = await findHolidayOfPool(poolId, date);
  if (holiday) throw new UserError(entryHolidayRefusal(date, holiday));
}

function checkIsMonthFinished(year: number, month: number) {
  if (!isMonthOverInBerlin(year, month)) {
    throw new UserError(
      "Der Monat ist noch nicht abgeschlossen und kann erst nach Monatsende übergeben werden.",
    );
  }
}

export const TimesheetFacade = {
  async listAssignedChildren(userId: string) {
    return getAssignedChildren(userId);
  },

  async getAssignmentsByWeekday(userId: string) {
    return getAssignmentsByWeekday(userId);
  },

  async getSchedulesForChildren(childIds: string[]) {
    return getSchedulesForChildren(childIds);
  },

  /**
   * The holidays of the plan of the school of the Schulbegleiter's pool, with
   * their days as YYYY-MM-DD: on them the entry form takes no pool work.
   * None for someone in no pool, or a pool whose school has no plan.
   */
  async listPoolSchoolHolidays(userId: string) {
    const holidays = await listPoolSchoolHolidays(userId);
    return holidays.map((h) => ({
      name: h.name,
      startDate: formatIsoDateUtc(h.startDate),
      endDate: formatIsoDateUtc(h.endDate),
    }));
  },

  async getEventsForWeek(userId: string, mondayUtc: Date) {
    const end = new Date(mondayUtc);
    end.setUTCDate(end.getUTCDate() + 7);
    return getEventsForUserInRange(userId, mondayUtc, end);
  },

  async getEventsInRange(userId: string, start: Date, endExclusive: Date) {
    return getEventsForUserInRange(userId, start, endExclusive);
  },

  // The entries the "Änderungen bestätigen" dialog asks the Schulbegleiter to
  // confirm. Of any date, not only of the range the start page loads: see
  // getEntriesAwaitingConfirmation.
  async listEntriesAwaitingConfirmation(userId: string) {
    return getEntriesAwaitingConfirmation(userId);
  },

  async getEventsForMonth(userId: string, year: number, month: number) {
    return getEventsForUserInMonth(userId, year, month);
  },

  async isMonthLocked(userId: string, year: number, month: number) {
    return Boolean(await findMonthlyReport(userId, year, month));
  },

  async listLockedMonthKeys(userId: string): Promise<string[]> {
    const reports = await listMonthlyReportsForUser(userId);
    return reports.map((r) => `${r.year}-${r.month}`);
  },

  async getMonthlyReport(userId: string, year: number, month: number) {
    return findMonthlyReport(userId, year, month);
  },

  /** All entries of a user, soft-deleted ones included (data-subject export). */
  async listAllEntriesForDataExport(userId: string) {
    return listAllEntriesForDataExport(userId);
  },

  /**
   * A user's monthly reports with the supervisor's name, without the
   * supervisor's signature (data-subject export).
   */
  async listMonthlyReportsForDataExport(userId: string) {
    return listMonthlyReportsForDataExport(userId);
  },

  /**
   * The kept image of the signature a restore took off each of the given
   * entries, whoever they belong to now (data-subject export of the signer).
   */
  async listRemovedSignaturesForDataExport(eventIds: string[]) {
    return listRemovedSignaturesForDataExport(eventIds);
  },

  // The actor is the Schulbegleiter writing their own entry.
  async createEvent(actor: AuditActor, input: CreateEventInput) {
    const { userId } = actor;
    logBusinessEvent("TIMESHEET_CREATED", { userId, type: input.type });
    const parsed = CreateEventSchema.parse(input);
    // Work and indirect entries record what happened; only an own sick note
    // may be filed ahead.
    if (parsed.type !== "SICK") assertNotFutureDate(parsed.date);
    const date = parseIsoDate(parsed.date);

    const report = await findMonthlyReport(
      userId,
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
    );
    assertMonthNotLocked(report);

    // Work and indirect entries: one slot per child, refused if one of them
    // is taken (#412).
    const slots = parsed.childIds.map((childId) => ({
      userId,
      childId,
      date,
      startTime: parsed.startTime!,
      endTime: parsed.endTime!,
    }));

    if (parsed.type === "WORK") {
      await assertNoSchoolHoliday(parsed.childIds, date);
      await assertNoOverlappingEntry(slots);
      const batchId = randomUUID();
      const signatureKey = `signatures/events/${userId}/${batchId}.png`;
      await uploadSignature(signatureKey, parsed.signaturePngBase64);
      const events = await writeSignedOrDeleteSignature(
        signatureKey,
        userId,
        () =>
          runInChildTransaction(parsed.childIds, async (tx) => {
            await assertNoOverlappingEntry(slots, tx);
            return insertWorkEvents(
              {
                userId,
                childIds: parsed.childIds,
                date,
                startTime: parsed.startTime!,
                endTime: parsed.endTime!,
                note: parsed.note ?? null,
                signatureKey,
              },
              actor,
              tx,
            );
          }),
      );
      return { createdCount: events.length, signatureKey };
    }

    if (parsed.type === "INDIRECT") {
      const childId = parsed.childIds[0];
      await assertNoOverlappingEntry(slots);
      const eventId = randomUUID();
      const signatureKey = `signatures/events/${userId}/${eventId}.png`;
      await uploadSignature(signatureKey, parsed.signaturePngBase64);
      await writeSignedOrDeleteSignature(signatureKey, userId, () =>
        runInChildTransaction([childId], async (tx) => {
          await assertNoOverlappingEntry(slots, tx);
          await insertIndirectEvent(
            {
              userId,
              childId,
              date,
              startTime: parsed.startTime!,
              endTime: parsed.endTime!,
              note: parsed.note!,
              signatureKey,
            },
            actor,
            tx,
          );
        }),
      );
      return { createdCount: 1, signatureKey };
    }

    const eventId = randomUUID();
    const signatureKey = `signatures/events/${userId}/${eventId}.png`;
    await uploadSignature(signatureKey, parsed.signaturePngBase64);
    await insertSickEvent(
      {
        userId,
        date,
        note: parsed.note ?? null,
        signatureKey,
      },
      actor,
    );
    return { createdCount: 1, signatureKey };
  },

  async createPoolWorkEvent(
    actor: AuditActor,
    input: CreatePoolWorkEventInput,
  ) {
    const { userId } = actor;
    const parsed = CreatePoolWorkEventSchema.parse(input);
    assertNotFutureDate(parsed.date);
    const poolId = await getUserPoolId(userId);
    if (!poolId) {
      throw new UserError("Sie sind keinem Pool zugewiesen.");
    }
    const date = parseIsoDate(parsed.date);

    const report = await findMonthlyReport(
      userId,
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
    );
    assertMonthNotLocked(report);
    await assertNoPoolSchoolHoliday(poolId, date);

    // One entry per person and pool at any time (decided 2026-12-21).
    const slots: EntrySlot[] = [
      {
        userId,
        poolId,
        date,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
      },
    ];
    await assertNoOverlappingEntry(slots);
    const eventId = randomUUID();
    const signatureKey = `signatures/events/${userId}/${eventId}.png`;
    await uploadSignature(signatureKey, parsed.signaturePngBase64);
    await writeSignedOrDeleteSignature(signatureKey, userId, () =>
      runInPoolTransaction(poolId, async (tx) => {
        await assertNoOverlappingEntry(slots, tx);
        await insertPoolWorkEvent(
          {
            userId,
            poolId,
            date,
            startTime: parsed.startTime,
            endTime: parsed.endTime,
            note: parsed.note ?? null,
            signatureKey,
          },
          actor,
          tx,
        );
      }),
    );
    return { createdCount: 1, signatureKey };
  },

  // A signed entry is never changed in place: it is the record the person
  // signed. Corrections by an admin soft-delete the original and create an
  // unsigned replacement that the Schulbegleiter confirms with a new signature
  // (confirmWorkEvents). The Schulbegleiter can withdraw their own entry until
  // the month is handed over, but not touch an original an admin has already
  // replaced (deleted: true): that row is the trail of the correction.
  // Withdrawing is a soft delete: the entry leaves the Schulbegleiter's views
  // and the export, but stays on record for the audit log (issue #81).
  // An admin's correction they have not confirmed yet is not theirs to
  // delete: the original it replaced would stay deleted, and the work would
  // drop out of the bill. They confirm it, or reject it ("Ablehnen", #414),
  // which brings their signed original back.
  async deleteEvent(actor: AuditActor, eventId: string) {
    const { userId } = actor;
    const event = await findEventById(eventId);
    if (!event || event.userId !== userId || event.deleted) {
      throw new UserError("Eintrag nicht gefunden.");
    }
    if (isOpenCorrection(event)) {
      throw new UserError(
        "Eine Korrektur der Verwaltung können Sie nicht löschen. Bitte bestätigen oder ablehnen.",
      );
    }
    const report = await findMonthlyReport(
      userId,
      event.date.getUTCFullYear(),
      event.date.getUTCMonth() + 1,
    );
    assertMonthNotLocked(report);
    // Claimed with the signature as read. A confirmed correction an admin
    // deleted and restored in between comes back unsigned, open again, and
    // is then left alone.
    await softDeleteEventById(eventId, actor, event.signatureKey);
  },

  async submitMonthlyReport(
    actor: AuditActor,
    input: SubmitMonthlyReportInput,
  ) {
    const { userId } = actor;
    const parsed = SubmitMonthlyReportSchema.parse(input);

    checkIsMonthFinished(parsed.year, parsed.month);

    const existing = await findMonthlyReport(userId, parsed.year, parsed.month);
    if (existing) {
      throw new UserError("Monat bereits freigegeben.");
    }
    // The teacher signs the month's total. An admin's correction, or an entry
    // an admin added or restored, is billed only once the Schulbegleiter
    // confirms it, so the hand-over waits for every such entry of the month
    // (#466), and refuses before the signature is uploaded.
    const awaitingConfirmationCount =
      await countEntriesAwaitingConfirmationInMonth(
        userId,
        parsed.year,
        parsed.month,
      );
    if (awaitingConfirmationCount > 0) {
      throw new UserError(
        entriesAwaitingConfirmationMessage(awaitingConfirmationCount),
      );
    }
    const key = `signatures/monthly/${userId}/${parsed.year}-${String(
      parsed.month,
    ).padStart(2, "0")}.png`;
    await uploadSignature(key, parsed.signaturePngBase64);
    logBusinessEvent("MONTHLY_REPORT_SUBMITTED", {
      userId,
      year: parsed.year,
      month: parsed.month,
    });
    return insertMonthlyReport(
      {
        userId,
        year: parsed.year,
        month: parsed.month,
        supervisorName: parsed.supervisorName,
        supervisorSignatureKey: key,
      },
      actor,
    );
  },

  // The Schulbegleiter confirms admin-created/edited entries with a fresh
  // signature. One signature is stored and attached to every confirmed entry.
  // It signs the entries only as the dialog showed them (#491): each comes
  // with its version, and if one of them is no longer the caller's entry
  // awaiting confirmation in that version (an admin changed, deleted or took
  // it back, or it was confirmed elsewhere), nothing is confirmed. A
  // signature is personal data, so no image is kept that signs nothing
  // (#414): none is uploaded when the check fails before, and it is deleted
  // again when an entry changed while it uploaded.
  async confirmWorkEvents(actor: AuditActor, input: ConfirmWorkEventsInput) {
    const { userId } = actor;
    const parsed = ConfirmWorkEventsSchema.parse(input);
    if (
      (await countEntriesAwaitingConfirmation(userId, parsed.entries)) !==
      parsed.entries.length
    ) {
      throw new UserError(CONFIRMATION_OUTDATED);
    }
    const signatureKey = `signatures/events/${userId}/confirm-${randomUUID()}.png`;
    await uploadSignature(signatureKey, parsed.signaturePngBase64);
    const { count } = await writeSignedOrDeleteSignature(
      signatureKey,
      userId,
      () => signWorkEvents(userId, parsed.entries, signatureKey, actor),
    );
    return { confirmedCount: count };
  },
};
