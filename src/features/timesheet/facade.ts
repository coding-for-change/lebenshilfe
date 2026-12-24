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
  countEntriesAwaitingConfirmationInMonth,
  countOpenRequestsInMonth,
  findEventById,
  findMonthlyReport,
  getEntriesAwaitingConfirmation,
  getEventsForUserInMonth,
  getEventsForUserInRange,
  listSickDaysForUsers,
  listSickUserIdsOnDate,
  getUserPoolId,
  insertIndirectEvent,
  insertMonthlyReport,
  insertSharedNameCheck,
  insertPoolWorkEvent,
  insertSickEvent,
  insertWorkEvents,
  findHolidayOfChild,
  findOtherLiveSickDay,
  findHolidayOfPool,
  findOverlappingEntries,
  listAllEntriesForDataExport,
  listEntryVersionsAwaitingConfirmation,
  listEntryVersionsInMonth,
  listMonthlyReportsForDataExport,
  listRemovedSignaturesForDataExport,
  listMonthlyReportsForUser,
  listPoolSchoolHolidays,
  runInHandOverTransaction,
  runInOwnEntryTransaction,
  signWorkEvents,
  type Db,
  type OwnEntryPlace,
  softDeleteEventById,
  uploadSignature,
} from "./services";
import {
  isMonthOverInBerlin,
  parseIsoDate,
  todayBerlinUtcMidnight,
} from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import { UserError } from "@/lib/action-result";
import { assertNotFutureDate } from "@/lib/future-date";
import { assertMonthNotLocked } from "@/lib/month-lock";
import { isOpenCorrection } from "./open-correction";
import {
  CONFIRMATION_OUTDATED,
  entriesAwaitingConfirmationMessage,
} from "./entries-awaiting-confirmation";
import { openRequestsMessage } from "./open-requests";
import {
  HANDOVER_OUTDATED,
  HANDOVER_TOO_FAR_BACK,
  type ShownMonthEntry,
} from "./handover-as-shown";
import { isExactlyAsShown } from "@/lib/entry-version";
import { isMonthBeforeLoaded, loadedRange } from "./loaded-range";
import {
  overlapRefusal,
  placeOfSlot,
  type EntrySlot,
} from "@/lib/entry-overlap";
import { entryHolidayRefusal } from "@/lib/entry-holiday";
import { sickDayTakenRefusal } from "@/lib/own-sick-day";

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
 * Refuses a second own sick day for the same day (decided by the user on
 * 2026-12-21), whoever entered the first: the Schulbegleiter, or an admin
 * whose sick day still waits for their signature, which the refusal then
 * points to. Checked once before the signature is stored, so a refused report
 * stores nothing, and again in the transaction that writes, after the
 * person's lock (src/lib/own-sick-day.ts).
 */
async function assertNoOtherSickDay(userId: string, date: Date, db?: Db) {
  const existing = await findOtherLiveSickDay({ userId, date }, db);
  if (existing) {
    throw new UserError(sickDayTakenRefusal("schulbegleiter", existing));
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

const MONTH_ALREADY_HANDED_OVER = "Monat bereits freigegeben.";

/**
 * Refuses an own entry, new or withdrawn, on a day of a month the
 * Schulbegleiter has handed over to the teacher. Checked once before the
 * signature is stored, so a refused entry usually stores nothing, and again
 * in the transaction that writes, under the hand-over lock
 * (runInOwnEntryTransaction, #526): a hand-over at the same moment either
 * counts the entry, or was first, and the entry is refused.
 */
async function assertOwnMonthOpen(userId: string, date: Date, db?: Db) {
  assertMonthNotLocked(
    await findMonthlyReport(
      userId,
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      db,
    ),
  );
}

/**
 * Refuses the hand-over while something of the month still waits, naming
 * all of it: entries awaiting the Schulbegleiter's confirmation (#466), and
 * requests the admins have still to decide (F11). The teacher signs the
 * month's total, and neither is in it yet.
 */
async function assertNothingOpenInMonth(
  userId: string,
  year: number,
  month: number,
  db?: Db,
) {
  const awaitingConfirmation = await countEntriesAwaitingConfirmationInMonth(
    userId,
    year,
    month,
    db,
  );
  const openRequests = await countOpenRequestsInMonth(userId, year, month, db);
  const reasons: string[] = [];
  if (awaitingConfirmation > 0) {
    reasons.push(entriesAwaitingConfirmationMessage(awaitingConfirmation));
  }
  if (openRequests > 0) reasons.push(openRequestsMessage(openRequests));
  if (reasons.length > 0) throw new UserError(reasons.join(" "));
}

/**
 * Refuses the hand-over when the month's live entries are no longer the ones
 * the dialog counted, each in the version it showed (#524): one was added,
 * withdrawn, deleted or changed since. The teacher signs only the month as
 * it was shown, even when a change leaves the total as it was. For a month
 * before the range the start page loads, the dialog can't have shown its
 * entries, and the refusal says so instead.
 */
async function assertMonthAsShown(
  userId: string,
  year: number,
  month: number,
  shown: ShownMonthEntry[],
  db?: Db,
) {
  const stored = await listEntryVersionsInMonth(userId, year, month, db);
  if (!isExactlyAsShown(stored, shown)) {
    const { start } = loadedRange(todayBerlinUtcMidnight());
    throw new UserError(
      isMonthBeforeLoaded(year, month, start)
        ? HANDOVER_TOO_FAR_BACK
        : HANDOVER_OUTDATED,
    );
  }
}

/**
 * What a withdrawal of the entry locks before the hand-over lock: its child,
 * as every change of a child's entries does, or its pool for pool work.
 */
function placeOfEntry(entry: {
  childId: string | null;
  poolId: string | null;
}): OwnEntryPlace {
  if (entry.childId) return { childIds: [entry.childId] };
  if (entry.poolId) return { poolId: entry.poolId };
  return { nowhere: true };
}

function checkIsMonthFinished(year: number, month: number) {
  if (!isMonthOverInBerlin(year, month)) {
    throw new UserError(
      "Der Monat ist noch nicht abgeschlossen und kann erst nach Monatsende übergeben werden.",
    );
  }
}

export const TimesheetFacade = {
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

  /** The days several Schulbegleiter reported sick in a range (inclusive). */
  async listSickDays(userIds: string[], from: Date, to: Date) {
    return listSickDaysForUsers(userIds, from, to);
  },

  /** The accounts reported sick on a date (UTC midnight): ids only. */
  async listSickUserIdsOn(date: Date): Promise<string[]> {
    return listSickUserIdsOnDate(date);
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
  /**
   * The Schulbegleiter's own entry. `sharedName`, for indirect service typed
   * by a child's name that another child has too (createIndirectEventByName),
   * notes the entry for the admins' list in Handlungsbedarf in the same
   * transaction; the entry is saved as any other.
   */
  async createEvent(
    actor: AuditActor,
    input: CreateEventInput,
    { sharedName = false }: { sharedName?: boolean } = {},
  ) {
    const { userId } = actor;
    logBusinessEvent("TIMESHEET_CREATED", { userId });
    const parsed = CreateEventSchema.parse(input);
    // Work and indirect entries record what happened; only an own sick note
    // may be filed ahead.
    if (parsed.type !== "SICK") assertNotFutureDate(parsed.date);
    const date = parseIsoDate(parsed.date);
    await assertOwnMonthOpen(userId, date);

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
        "Event",
        () =>
          runInOwnEntryTransaction(
            userId,
            { childIds: parsed.childIds },
            async (tx) => {
              await assertOwnMonthOpen(userId, date, tx);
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
            },
          ),
      );
      return { createdCount: events.length, signatureKey };
    }

    if (parsed.type === "INDIRECT") {
      const childId = parsed.childIds[0];
      await assertNoOverlappingEntry(slots);
      const eventId = randomUUID();
      const signatureKey = `signatures/events/${userId}/${eventId}.png`;
      await uploadSignature(signatureKey, parsed.signaturePngBase64);
      await writeSignedOrDeleteSignature(signatureKey, "Event", () =>
        runInOwnEntryTransaction(
          userId,
          { childIds: [childId] },
          async (tx) => {
            await assertOwnMonthOpen(userId, date, tx);
            await assertNoOverlappingEntry(slots, tx);
            const event = await insertIndirectEvent(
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
            if (sharedName) await insertSharedNameCheck(event.id, tx);
          },
        ),
      );
      return { createdCount: 1, signatureKey };
    }

    await assertNoOtherSickDay(userId, date);
    const eventId = randomUUID();
    const signatureKey = `signatures/events/${userId}/${eventId}.png`;
    await uploadSignature(signatureKey, parsed.signaturePngBase64);
    await writeSignedOrDeleteSignature(signatureKey, "Event", () =>
      // An own sick day has no child or pool: the hand-over lock is its own
      // lock too (src/lib/own-sick-day.ts).
      runInOwnEntryTransaction(userId, { nowhere: true }, async (tx) => {
        await assertOwnMonthOpen(userId, date, tx);
        await assertNoOtherSickDay(userId, date, tx);
        await insertSickEvent(
          {
            userId,
            date,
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

    await assertOwnMonthOpen(userId, date);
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
    await writeSignedOrDeleteSignature(signatureKey, "Event", () =>
      runInOwnEntryTransaction(userId, { poolId }, async (tx) => {
        await assertOwnMonthOpen(userId, date, tx);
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
    await assertOwnMonthOpen(userId, event.date);
    // Checked again under the hand-over lock, after the lock of the entry's
    // child or pool, as for a new entry (#526). Claimed with the signature as
    // read. A confirmed correction an admin deleted and restored in between
    // comes back unsigned, open again, and is then left alone.
    await runInOwnEntryTransaction(userId, placeOfEntry(event), async (tx) => {
      await assertOwnMonthOpen(userId, event.date, tx);
      await softDeleteEventById(eventId, actor, event.signatureKey, tx);
    });
  },

  async submitMonthlyReport(
    actor: AuditActor,
    input: SubmitMonthlyReportInput,
  ) {
    const { userId } = actor;
    const parsed = SubmitMonthlyReportSchema.parse(input);

    const { year, month } = parsed;
    checkIsMonthFinished(year, month);

    // The teacher signs the month's total. An admin's correction, or an entry
    // an admin added or restored, is billed only once the Schulbegleiter
    // confirms it (#466), and a request becomes an entry only once an admin
    // assigns it (F11). So the hand-over waits for both. And the total must
    // be the one the dialog showed (#524). Checked before the signature is
    // uploaded, so a refused hand-over stores nothing.
    if (await findMonthlyReport(userId, year, month)) {
      throw new UserError(MONTH_ALREADY_HANDED_OVER);
    }
    await assertNothingOpenInMonth(userId, year, month);
    await assertMonthAsShown(userId, year, month, parsed.entries);
    // Every attempt gets a key of its own. Two hand-overs sent at once both
    // upload before either takes the lock: with one key per month, the image
    // of the one refused below would be the saved report's, and the later
    // upload would overwrite the drawing that report was signed with.
    const mm = String(month).padStart(2, "0");
    const key = `signatures/monthly/${userId}/${year}-${mm}-${randomUUID()}.png`;
    await uploadSignature(key, parsed.signaturePngBase64);
    logBusinessEvent("MONTHLY_REPORT_SUBMITTED", { userId, year, month });
    // Checked again under the Schulbegleiter's hand-over lock, which every
    // submission of a request and every own entry takes too
    // (src/lib/month-handover.ts): a request or an own entry sent at this
    // moment is either in what is checked here, or is refused because the
    // month is handed over. Refused there, the image signs nothing and is
    // deleted again, after the transaction, so no storage call holds the
    // lock; after any other error it is kept.
    return writeSignedOrDeleteSignature(key, "MonthlyReport", () =>
      runInHandOverTransaction(userId, async (tx) => {
        // Another hand-over of the month got there first (sent twice).
        if (await findMonthlyReport(userId, year, month, tx)) {
          throw new UserError(MONTH_ALREADY_HANDED_OVER);
        }
        await assertNothingOpenInMonth(userId, year, month, tx);
        await assertMonthAsShown(userId, year, month, parsed.entries, tx);
        return insertMonthlyReport(
          {
            userId,
            year,
            month,
            supervisorName: parsed.supervisorName,
            supervisorSignatureKey: key,
          },
          actor,
          tx,
        );
      }),
    );
  },

  // The Schulbegleiter confirms admin-created/edited entries with a fresh
  // signature. One signature is stored and attached to every confirmed entry.
  // It signs the entries only as the dialog showed them (#491): each comes
  // with its version, and the dialog lists every entry awaiting the caller's
  // confirmation. If the entries awaiting it are no longer exactly those, in
  // those versions (an admin added one, changed, deleted or took one back,
  // or it was confirmed elsewhere), nothing is confirmed, and the dialog
  // shows the new list to sign. So an entry that came in while the signature
  // pad was open is never signed unseen. A signature is personal data, so no
  // image is kept that signs nothing (#414): none is uploaded when the check
  // fails before, and it is deleted again when an entry changed or came in
  // while it uploaded.
  async confirmWorkEvents(actor: AuditActor, input: ConfirmWorkEventsInput) {
    const { userId } = actor;
    const parsed = ConfirmWorkEventsSchema.parse(input);
    if (
      !isExactlyAsShown(
        await listEntryVersionsAwaitingConfirmation(userId),
        parsed.entries,
      )
    ) {
      throw new UserError(CONFIRMATION_OUTDATED);
    }
    const signatureKey = `signatures/events/${userId}/confirm-${randomUUID()}.png`;
    await uploadSignature(signatureKey, parsed.signaturePngBase64);
    const { count } = await writeSignedOrDeleteSignature(
      signatureKey,
      "Event",
      () => signWorkEvents(userId, parsed.entries, signatureKey, actor),
    );
    return { confirmedCount: count };
  },
};
