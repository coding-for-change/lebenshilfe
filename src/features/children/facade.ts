import "server-only";

import {
  AbsenceSchema,
  AssignmentSchema,
  CreateChildSchema,
  ENTRY_NOTE_TOO_LONG,
  ScheduleSchema,
  UpdateAssignmentSchema,
  UpdateChildSchema,
  UpdateScheduleSchema,
  UpdateVertretungSchema,
  VertretungSchema,
  type AbsenceInput,
  type AssignmentInput,
  type CreateChildInput,
  type ScheduleInput,
  type UpdateAssignmentInput,
  type UpdateChildInput,
  type UpdateScheduleInput,
  WorkEventSchema,
  UpdateWorkEventSchema,
  type UpdateVertretungInput,
  type VertretungInput,
  type WorkEventInput,
  type UpdateWorkEventInput,
  ExpectedRestoreWithdrawalsSchema,
  type ExpectedRestoreWithdrawals,
  SickDaySchema,
  UpdateSickDaySchema,
  type SickDayInput,
  type UpdateSickDayInput,
  CHILD_DELETION_CONFIRMATION_MISMATCH,
  CHILD_NOT_FOUND,
  DeleteChildSchema,
  matchesChildDeletionConfirmation,
  type ChildDeletionMonth,
  type ChildDeletionSummary,
  type DeleteChildInput,
  UpdateAbsenceNoteSchema,
  type UpdateAbsenceNoteInput,
} from "./schemas";
import { logBusinessEvent, logger } from "@/lib/logger";
import type { AuditActor } from "@/lib/audit";
import { EventType, type Event } from "@/generated/prisma";
import {
  assertSchoolAndCostBearerExist,
  createAssignment,
  createChild,
  createSchedule,
  createVertretungBlocks,
  replaceVertretungBlocksOnWeekday,
  deleteAbsenceById,
  deleteAssignmentById,
  deleteChildById,
  findChildDeletionImpact,
  lockChild,
  lockChildForDeletion,
  runInChildDeletionTransaction,
  runInChildSaveTransaction,
  deleteScheduleById,
  deleteVertretungByChildAndDate,
  updateVertretungSubstituteForDate,
  childExists,
  findAbsenceById,
  findAbsenceByIdAndCreator,
  findChildById,
  getAssignmentCoverage,
  getVertretungCoverage,
  lockAssignment,
  lockProfileForPlan,
  runInPlanTransaction,
  listAbsencesForChild,
  listAbsencesForChildrenInRange,
  listAssignmentsForChild,
  listAssignmentsForUser,
  listChildren,
  findScheduleById,
  listScheduleBlocksForChildWeekday,
  listSchedulesForChild,
  listSchedulesForChildren,
  listVertretungenForUserAsSubstitute,
  listWorkEventsForChild,
  getEventDateBoundsForChild,
  listWorkEventsForChildInRange,
  runInScheduleTransaction,
  updateAssignment,
  updateChild,
  updateSchedule,
  createAbsenceIfNone,
  runInAbsenceTransaction,
  updateAbsenceNote,
  createWorkEventAsAdmin,
  updateWorkEventAsAdmin,
  deleteWorkEventAsAdmin,
  restoreWorkEventAsAdmin,
  findChildForDataExport,
  listEntriesForChildDataExport,
  deleteSignatureFile,
  isSignatureKeyInUse,
  recordReplacedSignatureDeleted,
  findEventById,
  listEntryVersions,
  findHolidayOfChild,
  findHolidayOfPool,
  findOverlappingEntries,
  findOtherLiveSickDay,
  findSchoolAssistantUser,
  createSickDayAsAdmin,
  listSickDaysOfUser,
  listHandedOverMonthsOfUser,
  listOpenCorrectionsOf,
  findHandedOverMonthOf,
  listOtherLiveVersions,
  runInChildTransaction,
  runInEntryTransaction,
  runInSickDayTransaction,
  takeBackCorrectionRows,
  type CorrectionWithdrawal,
  type Db,
} from "./services";
import { UserError } from "@/lib/action-result";
import { parseValidIsoDate } from "@/lib/iso-date";
import { formatIsoDateUtc } from "@/lib/utils";
import { updatedAtOf } from "@/lib/entry-version";
import { END_NOT_AFTER_START_ERROR, endsAfterStart } from "@/lib/time-schema";
import { SHORT_TEXT_MAX_LENGTH } from "@/lib/text-limits";
import type { RestoreWithdrawal } from "./restore-question";
import {
  overlapRefusal,
  placeOfSlot,
  type EntrySlot,
} from "@/lib/entry-overlap";
import { entryHolidayRefusal } from "@/lib/entry-holiday";
import { sickDayTakenRefusal, type SickDaySlot } from "@/lib/own-sick-day";
import {
  parseIsoDate,
  todayBerlinUtcMidnight,
  type IsoDate,
} from "@/lib/dates";
import { billedMinutes, type BilledEntry } from "@/lib/billed-minutes";
import { isBilledEntryType } from "./billed-entries";

function childFieldsFromCreate(input: CreateChildInput) {
  return {
    firstName: input.firstName,
    lastName: input.lastName,
    leosOne: input.leosOne ?? false,
    bescheid: input.bescheid ?? null,
    sbIb: input.sbIb ?? null,
    approvedDirectHours: input.approvedDirectHours ?? null,
    approvedIndirectHours: input.approvedIndirectHours ?? null,
    vorviertelstunde: input.vorviertelstunde ?? false,
    nachviertelstunde: input.nachviertelstunde ?? false,
    ausflugSchullandheim: input.ausflugSchullandheim ?? false,
    schweigepflichtsentbindung: input.schweigepflichtsentbindung ?? false,
    bemerkung: input.bemerkung ?? null,
    kostentraegerId: input.kostentraegerId ?? null,
    schoolId: input.schoolId ?? null,
  };
}

function childFieldsFromUpdate(input: UpdateChildInput) {
  const out: Record<string, unknown> = {};
  if (input.firstName !== undefined) out.firstName = input.firstName;
  if (input.lastName !== undefined) out.lastName = input.lastName;
  if (input.leosOne !== undefined) out.leosOne = input.leosOne;
  if (input.bescheid !== undefined) out.bescheid = input.bescheid;
  if (input.sbIb !== undefined) out.sbIb = input.sbIb;
  if (input.approvedDirectHours !== undefined) {
    out.approvedDirectHours = input.approvedDirectHours;
  }
  if (input.approvedIndirectHours !== undefined) {
    out.approvedIndirectHours = input.approvedIndirectHours;
  }
  if (input.vorviertelstunde !== undefined) {
    out.vorviertelstunde = input.vorviertelstunde;
  }
  if (input.nachviertelstunde !== undefined) {
    out.nachviertelstunde = input.nachviertelstunde;
  }
  if (input.ausflugSchullandheim !== undefined) {
    out.ausflugSchullandheim = input.ausflugSchullandheim;
  }
  if (input.schweigepflichtsentbindung !== undefined) {
    out.schweigepflichtsentbindung = input.schweigepflichtsentbindung;
  }
  if (input.bemerkung !== undefined) out.bemerkung = input.bemerkung;
  if (input.kostentraegerId !== undefined) {
    out.kostentraegerId = input.kostentraegerId;
  }
  if (input.schoolId !== undefined) {
    out.schoolId = input.schoolId;
  }
  return out;
}

/**
 * A restore keeps only the latest signature it took off an entry
 * (`previousSignatureKey`, see restoreWorkEventAsAdmin). The image of the one
 * it replaced is deleted once no row points at it any more (review of #380,
 * Y5). Otherwise it would stay in storage with no row leading to it: the
 * data export, which finds a person's images through their rows, would miss
 * it, and under a request key of an earlier app version (outside the
 * person's storage folders) even the Schulbegleiter's deletion would. An
 * image another row still points at stays. Storage is not part of the
 * restore's transaction, so the restore stands either way; the deletion has
 * an audit record of its own (counts only), and a failure is logged without
 * the key.
 */
async function deleteReplacedSignatureImage(
  actor: AuditActor,
  entry: Event,
  key: string,
) {
  try {
    if (await isSignatureKeyInUse(key)) return;
    const { deleted, failed, firstError } = await deleteSignatureFile(key);
    if (failed.length > 0) {
      logger.error(
        { err: firstError, eventId: entry.id, failedFiles: failed.length },
        "[children] could not delete the signature image a restore replaced",
      );
    }
    await recordReplacedSignatureDeleted(actor, entry, {
      deleted,
      failed: failed.length,
    });
  } catch (err) {
    logger.error(
      { err, eventId: entry.id },
      "[children] could not delete the signature image a restore replaced",
    );
  }
}

/**
 * Refuses an admin's entry, correction or restore that would give the
 * Schulbegleiter a second live entry for the child at an overlapping time
 * (#412), or in the pool (decided 2026-12-21). Call it in the transaction
 * that writes, after the lock of the child or the pool.
 */
async function assertNoOverlappingEntry(tx: Db, slot: EntrySlot) {
  const [existing] = await findOverlappingEntries(slot, tx);
  if (existing) {
    throw new UserError(overlapRefusal(existing, "admin", placeOfSlot(slot)));
  }
}

/**
 * Where an entry takes its time, for the overlap check: its child, or for
 * pool work its pool. Null for an entry with neither (a sick day, or pool
 * work whose pool was deleted), which takes no one's time.
 */
function placeOfEntry(
  entry: Pick<Event, "childId" | "poolId">,
): { childId: string } | { poolId: string } | null {
  if (entry.childId) return { childId: entry.childId };
  if (entry.poolId) return { poolId: entry.poolId };
  return null;
}

/**
 * Refuses an admin's sick day, correction or restore that would give the
 * Schulbegleiter a second live sick day on the same day (decided
 * 2026-12-21, src/lib/own-sick-day.ts). Call it in the transaction that
 * writes, after the person's lock.
 */
async function assertNoOtherSickDay(tx: Db, slot: SickDaySlot) {
  const existing = await findOtherLiveSickDay(slot, tx);
  if (existing) throw new UserError(sickDayTakenRefusal("admin", existing));
}

/**
 * Refuses an admin's direct work for the child on a day the child's school is
 * off, a public or school holiday of its holiday plan (#424), naming the day.
 * Call it in the transaction that writes.
 */
async function assertNoSchoolHoliday(tx: Db, childId: string, date: Date) {
  const holiday = await findHolidayOfChild(childId, date, tx);
  if (holiday) throw new UserError(entryHolidayRefusal(date, holiday));
}

/**
 * Refuses pool work moved to a day the pool's school is off, like direct
 * work for a child (decided 2026-12-21), naming the day. Call it in the
 * transaction that writes.
 */
async function assertNoPoolSchoolHoliday(tx: Db, poolId: string, date: Date) {
  const holiday = await findHolidayOfPool(poolId, date, tx);
  if (holiday) throw new UserError(entryHolidayRefusal(date, holiday));
}

// ----- Withdrawing a correction ("Korrektur zurücknehmen", "Ablehnen") ------

const CANNOT_TAKE_BACK = "Die Korrektur kann nicht zurückgenommen werden:";
const CANNOT_REJECT = "Die Korrektur kann nicht abgelehnt werden:";
const SCHULBEGLEITUNG_STAYS =
  "Die Schulbegleitung eines Eintrags kann nicht geändert werden. Bitte den Eintrag löschen und für die richtige Person neu anlegen.";
const SCHOOL_ASSISTANT_NOT_FOUND =
  "Schulbegleitung nicht gefunden oder Einladung noch offen.";
const SICK_DAY_HAS_NO_TIMES = "Ein Krankheitstag hat keine Uhrzeiten.";

/**
 * Whether an admin's correction can be withdrawn (taken back by an admin or
 * rejected by the Schulbegleiter), and the signed entry it replaced.
 * Withdrawing it makes that signed entry count again with no new signature,
 * so it is allowed only while the Schulbegleiter has not confirmed the
 * correction and nothing else counts for that time:
 * - the correction is live and unsigned, and it replaced an entry that is
 *   deleted and still signed;
 * - no other version of that entry (rows linked through `replacesEventId`,
 *   both ways) is live;
 * - no other live work or indirect entry of the same Schulbegleiter for the
 *   same child overlaps the original's time on the original's day (the rule
 *   of #412). Such an entry is not linked to the original: the Schulbegleiter
 *   entered the time again, say after deleting the correction or after the
 *   correction moved the entry to another day. Bringing the signed original
 *   back next to it would bill the same hours twice (review of #380, T1).
 * Only entries of a child and own sick days can be taken back. For a sick
 * day, the last rule is the sick day's own (decided 2026-12-21): no other
 * live sick day of the person on the original's day, since the person is
 * ill on a day once. Pool work has no such history. Otherwise `refusal` says
 * why not, after `cannot` (the take-back's or the rejection's wording).
 */
async function checkCorrectionTakeBack(
  correction: Event | null,
  db?: Db,
  cannot: string = CANNOT_TAKE_BACK,
  forSchulbegleiter = false,
): Promise<{ predecessor: Event } | { refusal: string }> {
  if (!correction) return { refusal: "Eintrag nicht gefunden." };
  // The reasons speak to whoever withdraws: an admin is told what to clear up,
  // the Schulbegleiter whom to turn to ("Ablehnen", #414).
  const toAdmin = (why: string) => `${cannot} ${why}`;
  const refuse = (why: string) => ({
    refusal: toAdmin(
      forSchulbegleiter
        ? `${why} Bitte wenden Sie sich an die Verwaltung.`
        : why,
    ),
  });
  // For the Schulbegleiter first what the entry is: a signed or deleted entry
  // that is no correction is not "a correction already confirmed".
  if (forSchulbegleiter && !correction.replacesEventId) {
    return refuse("Dieser Eintrag ist keine Korrektur.");
  }
  if (correction.deleted) {
    return {
      refusal: toAdmin(
        // Whoever deleted it: the admin's take-back or their own rejection.
        forSchulbegleiter
          ? "Die Korrektur wurde bereits zurückgenommen."
          : "Sie ist gelöscht.",
      ),
    };
  }
  if (correction.signatureKey) {
    return {
      refusal: toAdmin(
        forSchulbegleiter
          ? "Sie haben die Korrektur bereits bestätigt."
          : "Die Schulbegleitung hat sie schon bestätigt.",
      ),
    };
  }
  const predecessor = correction.replacesEventId
    ? await findEventById(correction.replacesEventId, db)
    : null;
  if (!predecessor) return refuse("Dieser Eintrag ist keine Korrektur.");
  if (!predecessor.deleted) {
    return refuse("Der ursprüngliche Eintrag ist nicht gelöscht.");
  }
  if (!predecessor.signatureKey) {
    return refuse("Der ursprüngliche Eintrag ist nicht unterschrieben.");
  }
  const versions = await listEntryVersions(correction, db);
  if (versions.some((v) => v.id !== correction.id && !v.deleted)) {
    return refuse("Von diesem Eintrag gilt noch eine andere Version.");
  }
  // An own sick day (decided 2026-12-21): the person is ill on a day once,
  // so no other live sick day of theirs may be on the original's day.
  if (
    correction.type === EventType.SICK &&
    predecessor.type === EventType.SICK
  ) {
    const other = await findOtherLiveSickDay(
      {
        userId: predecessor.userId,
        date: predecessor.date,
        excludeIds: [correction.id, predecessor.id],
      },
      db,
    );
    if (other) {
      return {
        refusal: toAdmin(
          forSchulbegleiter
            ? "Für den Tag des ursprünglichen Krankheitstags sind Sie bereits krank gemeldet. Bitte wenden Sie sich an die Verwaltung."
            : "Für den Tag des ursprünglichen Krankheitstags ist die Schulbegleitung bereits krank gemeldet. Bitte zuerst klären.",
        ),
      };
    }
    return { predecessor };
  }
  if (!correction.childId) {
    return forSchulbegleiter
      ? refuse("Die Korrektur gehört zu keinem Kind.")
      : refuse("Sie gehört zu keinem Kind.");
  }
  const overlapping = await findOverlappingEntries(
    {
      userId: predecessor.userId,
      childId: correction.childId,
      date: predecessor.date,
      // Billed entries always have times; one without counts as the day.
      startTime: predecessor.startTime ?? "00:00",
      endTime: predecessor.endTime ?? "24:00",
      excludeIds: [correction.id, predecessor.id],
    },
    db,
  );
  if (overlapping.length > 0) {
    return {
      refusal: toAdmin(
        forSchulbegleiter
          ? "Für die Zeit des ursprünglichen Eintrags gibt es bereits einen anderen Eintrag. Bitte wenden Sie sich an die Verwaltung."
          : "Für die Zeit des ursprünglichen Eintrags gibt es bereits einen anderen Eintrag. Bitte zuerst klären.",
      ),
    };
  }
  return { predecessor };
}

/**
 * Withdraws a correction and brings back the signed entry it replaced, with
 * its signature (checkCorrectionTakeBack, takeBackCorrectionRows), in one
 * transaction that locks the entry's child first (runInEntryTransaction; for
 * pool work, which checkCorrectionTakeBack refuses, its pool): the checks
 * then see every entry of the child, also one being saved at that moment, and
 * an admin's restore or edit of the same entry waits instead of deadlocking.
 * With `schulbegleiterId` (a rejection) only that person's correction of
 * their own entry is withdrawn: the entry that comes back carries their
 * signature. Anyone else's entry counts as not found.
 */
async function withdrawCorrection(
  actor: AuditActor,
  id: string,
  how: {
    reason: CorrectionWithdrawal;
    cannot: string;
    schulbegleiterId?: string;
  },
) {
  const { reason, cannot, schulbegleiterId } = how;
  return runInEntryTransaction(id, async (tx) => {
    const correction = await findEventById(id, tx);
    if (
      schulbegleiterId !== undefined &&
      correction?.userId !== schulbegleiterId
    ) {
      throw new UserError("Eintrag nicht gefunden.");
    }
    const check = await checkCorrectionTakeBack(
      correction,
      tx,
      cannot,
      schulbegleiterId !== undefined,
    );
    if ("refusal" in check) throw new UserError(check.refusal);
    if (
      schulbegleiterId !== undefined &&
      check.predecessor.userId !== schulbegleiterId
    ) {
      throw new UserError(
        `${cannot} Sie hat einen Eintrag einer anderen Person geändert. Bitte wenden Sie sich an die Verwaltung.`,
      );
    }
    const done = await takeBackCorrectionRows(
      { correctionId: id, predecessor: check.predecessor, reason },
      actor,
      tx,
    );
    if (!done) {
      throw new UserError(`${cannot} Der Eintrag wurde inzwischen geändert.`);
    }
    return done.restored;
  });
}

type ChildDeletionImpact = NonNullable<
  Awaited<ReturnType<typeof findChildDeletionImpact>>
>;

/**
 * The deletion summary of a child (#422): its live entries' hours per month,
 * signed ones as the child's Einsatznachweis bills them (direct work with
 * the quarter hours, indirect work without, each Schulbegleiter's overlapping
 * entries of a day once; "auffüllen" is a choice of the export, not data),
 * unsigned ones as recorded; and how much else goes or loses the child.
 */
function toChildDeletionSummary(
  impact: ChildDeletionImpact,
): ChildDeletionSummary {
  type MonthEntries = Record<
    "signedWork" | "signedIndirect" | "unsignedWork" | "unsignedIndirect",
    BilledEntry[]
  >;
  const byMonth = new Map<IsoDate, MonthEntries>();
  let deleted = 0;
  for (const entry of impact.entries) {
    if (entry.deleted) {
      deleted += 1;
      continue;
    }
    // Only work and indirect entries belong to a child; anything else would
    // be billed by no export anyway.
    if (!isBilledEntryType(entry.type)) continue;
    const month = `${formatIsoDateUtc(entry.date).slice(0, 7)}-01` as IsoDate;
    let entries = byMonth.get(month);
    if (!entries) {
      entries = {
        signedWork: [],
        signedIndirect: [],
        unsignedWork: [],
        unsignedIndirect: [],
      };
      byMonth.set(month, entries);
    }
    const signed = entry.signatureKey ? "signed" : "unsigned";
    const kind = entry.type === "INDIRECT" ? "Indirect" : "Work";
    entries[`${signed}${kind}`].push(entry);
  }
  const months: ChildDeletionMonth[] = [...byMonth]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, entries]) => ({
      month,
      signedMinutes:
        billedMinutes(entries.signedWork, impact.quarterHours) +
        billedMinutes(entries.signedIndirect),
      unsignedMinutes:
        billedMinutes(entries.unsignedWork) +
        billedMinutes(entries.unsignedIndirect),
    }));
  const summary = {
    months,
    entries: { total: impact.entries.length, deleted },
    assignments: impact.assignments,
    scheduleEntries: impact.scheduleEntries,
    sickDays: impact.sickDays,
    vertretungen: impact.vertretungen,
    requests: impact.requests,
  };
  return {
    ...summary,
    requiresTypedConfirmation:
      summary.entries.total > 0 ||
      summary.assignments > 0 ||
      summary.scheduleEntries > 0 ||
      summary.sickDays > 0 ||
      summary.vertretungen > 0 ||
      summary.requests.total > 0,
  };
}

// ----- Stundenplan and Vertretungen -----------------------------------------

type TimeBlock = { startTime: string; endTime: string };

/**
 * The time blocks of a Vertretung: the child's Stundenplan blocks of its
 * weekday as they are, or, when the child has none that day, one block for
 * the whole day, so the substitute can still book work for the child.
 */
function vertretungTimeBlocks(dayBlocks: TimeBlock[]): TimeBlock[] {
  return dayBlocks.length > 0
    ? dayBlocks
    : [{ startTime: "00:00", endTime: "23:59" }];
}

const ABSENCE_NOT_FOUND =
  "Krankheitstag nicht gefunden. Bitte die Ansicht neu laden.";
// The same, in the Schulbegleiter's words: their screen calls it a
// Krankmeldung.
const SICK_REPORT_NOT_FOUND =
  "Krankmeldung nicht gefunden. Bitte die Ansicht neu laden.";
// The dialog showed an older version: the note was changed since.
const ABSENCE_NOTE_CHANGED_SINCE =
  "Die Notiz wurde inzwischen geändert. Bitte die Ansicht neu laden.";

const SCHEDULE_NOT_FOUND =
  "Stundenplan-Eintrag nicht gefunden. Bitte die Ansicht neu laden.";

const ASSIGNMENT_NOT_FOUND =
  "Zuweisung nicht gefunden. Bitte die Ansicht neu laden.";

// A change of a saved Zuweisung or Stundenplan block that names another
// weekday: the calendar never sends one, a block is deleted and created anew.
const WEEKDAY_STAYS =
  "Der Wochentag lässt sich nicht ändern. Bitte den Eintrag löschen und am neuen Tag neu anlegen.";

const VERTRETUNG_NOT_FOUND =
  "Vertretung nicht gefunden. Bitte die Ansicht neu laden.";

// The Schulbegleiter picked for a Zuweisung or Vertretung was deleted since
// the calendar was loaded (#449).
const PLANNED_PERSON_NOT_FOUND =
  "Der ausgewählte Schulbegleiter wurde nicht gefunden. Bitte die Ansicht neu laden.";

/**
 * Refuses a write for a child that is gone, for example deleted by another
 * admin while its page was open (#449). Call it after the child's lock
 * (runInChildTransaction): the child can then not be deleted before the
 * write commits, and a deletion that came first is seen here.
 */
async function assertChildStillExists(tx: Db, childId: string) {
  if (!(await childExists(childId, tx))) {
    throw new UserError(CHILD_NOT_FOUND);
  }
}

/**
 * Refuses a Zuweisung or Vertretung for a child or Schulbegleiter that is
 * gone, for example deleted by another admin while the calendar was open
 * (#449). Runs in the transaction that writes it, after the child's lock
 * (runInChildTransaction), and locks the person's row for reading
 * (lockProfileForPlan): neither can be deleted before the write commits.
 */
async function assertChildAndPersonExist(
  tx: Db,
  childId: string,
  profileId: string,
) {
  await assertChildStillExists(tx, childId);
  if (!(await lockProfileForPlan(profileId, tx))) {
    throw new UserError(PLANNED_PERSON_NOT_FOUND);
  }
}

/**
 * Refuses a change of a weekly block (a Zuweisung or a Stundenplan block)
 * that names a weekday other than the stored one. No screen changes a saved
 * Zuweisung, and the calendar sends a Stundenplan block's own weekday (a drag
 * stays in its day, the phone edits a block of the day shown); to move a
 * block, an admin deletes it and creates it on the other day. Callers check
 * it before the times: new times can't make a move possible. So a Stundenplan
 * change rewrites the Vertretungen of one weekday only
 * (copyStundenplanIntoVertretungen).
 */
function assertWeekdayStays(stored: number, sent: number | undefined) {
  if (sent !== undefined && sent !== stored) {
    throw new UserError(WEEKDAY_STAYS);
  }
}

/**
 * Refuses a change of a weekly block (a Zuweisung or a Stundenplan block)
 * that leaves it ending at or before its start (#580): the stored times with
 * the changed ones, as the change would store them. A block stored that way
 * before the rule must get new times with its next change.
 */
function assertBlockEndsAfterStart(
  stored: { startTime: string; endTime: string },
  change: { startTime?: string; endTime?: string },
) {
  const startTime = change.startTime ?? stored.startTime;
  const endTime = change.endTime ?? stored.endTime;
  if (!endsAfterStart(startTime, endTime)) {
    throw new UserError(END_NOT_AFTER_START_ERROR);
  }
}

/**
 * Copies the child's Stundenplan of `weekday` into its Vertretungen on that
 * weekday dated `from` or later (today in Berlin by default), for every
 * substitute of each date (#432). A weekday without a block left gives them
 * the whole-day block (vertretungTimeBlocks). Vertretungen before `from` keep
 * their times: they are what was planned for a day that has passed. Runs in
 * the transaction of the Stundenplan change, after the child's lock, so the
 * change and the copy commit together or not at all. A change touches one
 * weekday: a block keeps its weekday (assertWeekdayStays).
 */
async function copyStundenplanIntoVertretungen(
  tx: Db,
  childId: string,
  weekday: number,
  from: Date = todayBerlinUtcMidnight(),
) {
  const dayBlocks = await listScheduleBlocksForChildWeekday(
    childId,
    weekday,
    tx,
  );
  await replaceVertretungBlocksOnWeekday(
    { childId, weekday, from, timeBlocks: vertretungTimeBlocks(dayBlocks) },
    tx,
  );
}

export const ChildrenFacade = {
  async list() {
    return listChildren();
  },

  async getById(id: string) {
    return findChildById(id);
  },

  async assertChildExists(childId: string) {
    if (!(await childExists(childId))) {
      throw new UserError("Kind nicht gefunden.");
    }
  },

  /**
   * A new child. Its school and cost bearer must still exist: one deleted
   * since the form was opened, or at that moment, is refused with a message
   * (#589), and neither can be deleted until the child is saved.
   */
  async create(input: CreateChildInput) {
    const parsed = CreateChildSchema.parse(input);
    const created = await runInChildSaveTransaction(async (tx) => {
      await assertSchoolAndCostBearerExist(tx, parsed);
      return createChild(childFieldsFromCreate(parsed), tx);
    });
    logBusinessEvent("CHILD_CREATED", {
      childId: created.id,
      schoolId: parsed.schoolId,
      leosOne: parsed.leosOne,
    });
    return created;
  },

  /**
   * Changes the fields that are sent. Locks the child's row first, then a new
   * school or cost bearer, as a new child does (#589): a child deleted
   * meanwhile or at that moment answers "Kind nicht gefunden.", a school or
   * cost bearer with its own message, and nothing changes.
   */
  async update(id: string, input: UpdateChildInput) {
    const parsed = UpdateChildSchema.parse(input);
    return runInChildSaveTransaction(async (tx) => {
      if (!(await lockChild(id, tx))) throw new UserError(CHILD_NOT_FOUND);
      await assertSchoolAndCostBearerExist(tx, parsed);
      return updateChild(id, childFieldsFromUpdate(parsed), tx);
    });
  },

  /**
   * What deleting the child would delete or unlink (#422), for the delete
   * dialog. Null when there is no such child.
   */
  async getDeletionSummary(id: string): Promise<ChildDeletionSummary | null> {
    const impact = await findChildDeletionImpact(id);
    return impact ? toChildDeletionSummary(impact) : null;
  },

  /**
   * Deletes the child, with its Zuweisungen, Stundenplan, sick days and
   * Vertretungen. Its entries stay, with their signatures but without the
   * child, so no export bills them any more, and so do the requests assigned
   * to it (#422; erasing them is #74). A child with anything stored about it
   * goes only with the typed confirmation sentence in `input.confirmation`;
   * this is checked here so no caller can skip it.
   *
   * One transaction, with the child and its entries locked first, so what is
   * checked is exactly what the delete takes.
   */
  async delete(id: string, input: DeleteChildInput = {}) {
    const parsed = DeleteChildSchema.parse(input);
    const confirmed = matchesChildDeletionConfirmation(parsed.confirmation);
    await runInChildDeletionTransaction(async (tx) => {
      await lockChildForDeletion(id, tx);
      const impact = await findChildDeletionImpact(id, tx);
      if (!impact) throw new UserError(CHILD_NOT_FOUND);
      const summary = toChildDeletionSummary(impact);
      if (summary.requiresTypedConfirmation && !confirmed) {
        throw new UserError(CHILD_DELETION_CONFIRMATION_MISMATCH);
      }
      await deleteChildById(id, tx);
    });
  },

  async listAssignments(childId: string) {
    return listAssignmentsForChild(childId);
  },

  async listAssignmentsForUser(userId: string) {
    return listAssignmentsForUser(userId);
  },

  async createAssignment(input: AssignmentInput) {
    const parsed = AssignmentSchema.parse(input);
    const created = await runInChildTransaction(parsed.childId, async (tx) => {
      await assertChildAndPersonExist(tx, parsed.childId, parsed.profileId);
      return createAssignment(parsed, tx);
    });
    logBusinessEvent("CHILD_ASSIGNED", {
      childId: parsed.childId,
      profileId: parsed.profileId,
    });
    return created;
  },

  // A Zuweisung or a Schulbegleiter deleted meanwhile is refused (#449). The
  // person is locked before the Zuweisung, as their deletion locks them
  // before deleting their Zuweisungen. The change is checked like a new
  // Zuweisung, keeps the weekday, and the block it leaves must end after it
  // starts (#580).
  async updateAssignment(id: string, input: UpdateAssignmentInput) {
    const { weekday, ...change } = UpdateAssignmentSchema.parse(input);
    return runInPlanTransaction(async (tx) => {
      if (
        change.profileId !== undefined &&
        !(await lockProfileForPlan(change.profileId, tx))
      ) {
        throw new UserError(PLANNED_PERSON_NOT_FOUND);
      }
      const stored = await lockAssignment(id, tx);
      if (!stored) throw new UserError(ASSIGNMENT_NOT_FOUND);
      assertWeekdayStays(stored.weekday, weekday);
      assertBlockEndsAfterStart(stored, change);
      return updateAssignment(id, change, tx);
    });
  },

  async deleteAssignment(id: string) {
    if (!(await deleteAssignmentById(id))) {
      throw new UserError(ASSIGNMENT_NOT_FOUND);
    }
  },

  async listSchedules(childId: string) {
    return listSchedulesForChild(childId);
  },

  async listSchedulesForChildren(childIds: string[]) {
    return listSchedulesForChildren(childIds);
  },

  // Each Stundenplan change is copied into the child's upcoming Vertretungen
  // on the block's weekday, in the same transaction
  // (copyStundenplanIntoVertretungen).
  async createSchedule(input: ScheduleInput) {
    const parsed = ScheduleSchema.parse(input);
    return runInChildTransaction(parsed.childId, async (tx) => {
      await assertChildStillExists(tx, parsed.childId);
      const created = await createSchedule(parsed, tx);
      await copyStundenplanIntoVertretungen(
        tx,
        created.childId,
        created.weekday,
      );
      return created;
    });
  },

  // The change is checked like a new block, keeps the weekday, and the
  // block it leaves must end after it starts (#580).
  async updateSchedule(id: string, input: UpdateScheduleInput) {
    const { weekday, ...change } = UpdateScheduleSchema.parse(input);
    return runInScheduleTransaction(id, async (tx) => {
      const before = await findScheduleById(id, tx);
      if (!before) throw new UserError(SCHEDULE_NOT_FOUND);
      assertWeekdayStays(before.weekday, weekday);
      assertBlockEndsAfterStart(before, change);
      const updated = await updateSchedule(id, change, tx);
      await copyStundenplanIntoVertretungen(
        tx,
        updated.childId,
        updated.weekday,
      );
      return updated;
    });
  },

  async deleteSchedule(id: string) {
    await runInScheduleTransaction(id, async (tx) => {
      if (!(await findScheduleById(id, tx))) {
        throw new UserError(SCHEDULE_NOT_FOUND);
      }
      const deleted = await deleteScheduleById(id, tx);
      await copyStundenplanIntoVertretungen(
        tx,
        deleted.childId,
        deleted.weekday,
      );
    });
  },

  async listAbsences(childId: string) {
    return listAbsencesForChild(childId);
  },

  async listAbsencesForChildrenInRange(
    childIds: string[],
    from: Date,
    to: Date,
  ) {
    return listAbsencesForChildrenInRange(childIds, from, to);
  },

  // A child has at most one sick day per date. A second report for that date
  // is not stored, whoever made the first, an admin or a Schulbegleiter
  // (#416): it never changes the stored note or who made the report, so the
  // reporter can still withdraw it. Returns null then; the caller tells the
  // user, in their own words.
  //
  // A child deleted meanwhile is refused (#449), under the child's lock.
  async addAbsence(input: AbsenceInput, createdByUserId: string | null) {
    const parsed = AbsenceSchema.parse(input);
    return runInChildTransaction(parsed.childId, async (tx) => {
      await assertChildStillExists(tx, parsed.childId);
      return createAbsenceIfNone(
        {
          childId: parsed.childId,
          date: new Date(`${parsed.date}T00:00:00.000Z`),
          note: parsed.note ?? null,
          createdByUserId,
        },
        tx,
      );
    });
  },

  async getAbsenceById(id: string) {
    return findAbsenceById(id);
  },

  async getAbsenceByIdForCreator(id: string, createdByUserId: string) {
    return findAbsenceByIdAndCreator(id, createdByUserId);
  },

  async deleteAbsence(id: string) {
    if (!(await deleteAbsenceById(id))) {
      throw new UserError(ABSENCE_NOT_FOUND);
    }
  },

  /**
   * Deletes a sick report that the Schulbegleiter withdraws
   * (cancelChildSickAction, which checks first that it is theirs and not too
   * late). Gone meanwhile, for example deleted by an admin at that moment, it
   * is refused in the Schulbegleiter's words (#449).
   */
  async withdrawSickReport(id: string) {
    if (!(await deleteAbsenceById(id))) {
      throw new UserError(SICK_REPORT_NOT_FOUND);
    }
  },

  /**
   * An admin's change of a sick day's note ("Notiz bearbeiten", decided
   * 2026-12-21), for any sick day, whoever reported it; it keeps its reporter,
   * who can still withdraw it. The note is trimmed; an empty one clears it.
   * The note is saved only if the sick day is still the version the dialog
   * showed (`input.version`), so a dialog opened before another change can't
   * overwrite it. A note that stays as it is writes nothing and no audit
   * record, also one stored with spaces around it and sent back trimmed.
   * The change and its record are written together
   * (updateAbsenceNote).
   */
  async updateAbsenceNote(
    actor: AuditActor,
    id: string,
    input: UpdateAbsenceNoteInput,
  ) {
    const parsed = UpdateAbsenceNoteSchema.parse(input);
    return runInAbsenceTransaction(async (tx) => {
      const existing = await findAbsenceById(id, tx);
      if (!existing) throw new UserError(ABSENCE_NOT_FOUND);
      if ((existing.note?.trim() || null) === parsed.note) return existing;
      const updated = await updateAbsenceNote(
        existing,
        parsed.note,
        updatedAtOf(parsed.version),
        actor,
        tx,
      );
      if (!updated) throw new UserError(ABSENCE_NOTE_CHANGED_SINCE);
      return updated;
    });
  },

  async listWorkEventsForChild(
    childId: string,
    range?: { from: Date; to: Date },
    order: "asc" | "desc" = "desc",
  ) {
    return listWorkEventsForChild(childId, range, order);
  },

  async getEventDateBoundsForChild(childId: string) {
    return getEventDateBoundsForChild(childId);
  },

  async createVertretung(input: VertretungInput) {
    const parsed = VertretungSchema.parse(input);
    const date = new Date(`${parsed.date}T00:00:00.000Z`);
    // Mon=0..Sun=6, matching Schedule.weekday convention.
    const weekday = (date.getUTCDay() + 6) % 7;

    await runInChildTransaction(parsed.childId, async (tx) => {
      await assertChildAndPersonExist(
        tx,
        parsed.childId,
        parsed.substituteProfileId,
      );

      // Copy each Stundenplan block for this child+weekday exactly as-is.
      // The Schedule (Stundenplan) is the source of truth for WHEN the
      // Schulbegleiter works — the Zuweisung only records WHO.
      const dayBlocks = await listScheduleBlocksForChildWeekday(
        parsed.childId,
        weekday,
        tx,
      );

      await createVertretungBlocks(
        {
          childId: parsed.childId,
          substituteProfileId: parsed.substituteProfileId,
          date,
          timeBlocks: vertretungTimeBlocks(dayBlocks),
        },
        tx,
      );
    });
  },

  // A Vertretung or a substitute deleted meanwhile is refused (#449). Runs
  // under the child's lock, like a Stundenplan change, which rewrites the
  // child's Vertretungen from what it reads: so neither can undo the other.
  async updateVertretung(
    childId: string,
    date: string,
    input: UpdateVertretungInput,
  ) {
    const parsed = UpdateVertretungSchema.parse(input);
    const day = parseValidIsoDate(date);
    await runInChildTransaction(childId, async (tx) => {
      if (!(await lockProfileForPlan(parsed.substituteProfileId, tx))) {
        throw new UserError(PLANNED_PERSON_NOT_FOUND);
      }
      const updated = await updateVertretungSubstituteForDate(
        childId,
        day,
        parsed.substituteProfileId,
        tx,
      );
      if (!updated) throw new UserError(VERTRETUNG_NOT_FOUND);
    });
  },

  // Under the child's lock, like updateVertretung.
  async deleteVertretung(childId: string, date: string) {
    const day = parseValidIsoDate(date);
    await runInChildTransaction(childId, async (tx) => {
      const deleted = await deleteVertretungByChildAndDate(childId, day, tx);
      if (!deleted) throw new UserError(VERTRETUNG_NOT_FOUND);
    });
  },

  async listVertretungenForUserAsSubstitute(
    userId: string,
    from: Date,
    to: Date,
  ) {
    return listVertretungenForUserAsSubstitute(userId, from, to);
  },

  /**
   * Cross-feature access guard: verifies that every childId in the list is
   * either regularly assigned to userId on that weekday OR covered by a
   * Vertretung for that specific date. Throws if any child is uncovered.
   *
   * Called from the create-timesheet-event use case so that this validation
   * stays within the children domain and off the timesheet service layer.
   */
  async assertChildrenAccessForUser(
    userId: string,
    childIds: string[],
    date: Date,
  ) {
    if (childIds.length === 0) return;

    // Mon=0..Sun=6, matching Schedule.weekday convention.
    const weekday = (date.getUTCDay() + 6) % 7;
    const coveredByAssignment = await getAssignmentCoverage(
      userId,
      childIds,
      weekday,
    );

    const uncovered = childIds.filter((id) => !coveredByAssignment.has(id));
    if (uncovered.length === 0) return;

    // Normalise to UTC midnight to match @db.Date semantics.
    const dateOnly = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
    const coveredByVertretung = await getVertretungCoverage(
      userId,
      uncovered,
      dateOnly,
    );

    const stillUncovered = uncovered.filter(
      (id) => !coveredByVertretung.has(id),
    );
    if (stillUncovered.length > 0) {
      throw new UserError("Ein Kind ist diesem Konto nicht zugewiesen.");
    }
  },

  /**
   * An admin's new entry for a Schulbegleiter, named by their profile
   * (WorkEventSchema). It is stored for the profile's account, unsigned, and
   * waits for their confirmation. Refused with a message when the profile
   * has no account (its invitation is open) or the id is no profile's, for
   * example an account's id: nothing is saved. The person need not be
   * assigned to the child (decided 2026-12-22): unlike the Schulbegleiter's
   * own entry, no Zuweisung or Vertretung is checked.
   */
  async createWorkEventAsAdmin(actor: AuditActor, input: WorkEventInput) {
    const { profileId, ...parsed } = WorkEventSchema.parse(input);
    const userId = await findSchoolAssistantUser(profileId);
    if (!userId) throw new UserError(SCHOOL_ASSISTANT_NOT_FOUND);
    const date = parseIsoDate(parsed.date);
    return runInChildTransaction(parsed.childId, async (tx) => {
      await assertChildStillExists(tx, parsed.childId);
      await assertNoSchoolHoliday(tx, parsed.childId, date);
      await assertNoOverlappingEntry(tx, {
        userId,
        childId: parsed.childId,
        date,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
      });
      return createWorkEventAsAdmin({ ...parsed, userId }, actor, tx);
    });
  },

  /**
   * An admin's change of an entry (updateWorkEventAsAdmin). A change may send
   * only one of the two times, so whether the end still lies after the start
   * is checked against the stored entry (#399), in the transaction that
   * writes it. So is whether the changed entry would overlap another of the
   * Schulbegleiter's entries for the child (#412), or for pool work another
   * of their entries in the pool (decided 2026-12-21); the entry itself
   * doesn't count, since the change replaces it. Direct work moved to a day
   * the child's school is off is refused (#424), and so is pool work moved
   * to a day the pool's school is off (decided 2026-12-21); an entry that
   * already lies on such a day (stored before the rule) can still be
   * corrected there. An own sick day (decided 2026-12-21) changes only its
   * day and note: times are refused, and so is a day on which the person
   * already has another live sick day. The transaction locks the child or
   * the pool (a sick day has neither), then the person's profile and user
   * row, before it reads the entry (runInEntryTransaction, #587).
   * The change is saved only if the entry is still the version the edit
   * dialog showed (`input.version`). A new or changed note may be at most
   * SHORT_TEXT_MAX_LENGTH characters (#401); a longer note stored before that
   * limit stays as long as the change sends it back as it was.
   *
   * A change never gives the entry to another Schulbegleiter (decided
   * 2026-12-21): they would have to confirm work they did not do, and could
   * not reject it. A `userId` other than the entry's is refused and nothing
   * changes; a wrong person's entry is deleted and entered anew for the right
   * one. The entry's own `userId`, as an older dialog still sends it, passes.
   *
   * With `only`, an entry of another type counts as not found: the sick-day
   * dialog changes sick days only (updateSickDayAsAdmin).
   */
  async updateWorkEventAsAdmin(
    actor: AuditActor,
    id: string,
    input: UpdateWorkEventInput,
    only?: EventType,
  ) {
    const parsed = UpdateWorkEventSchema.parse(input);
    const updated = await runInEntryTransaction(id, async (tx) => {
      const existing = await findEventById(id, tx);
      if (!existing || (only && existing.type !== only)) {
        throw new UserError("Eintrag nicht gefunden.");
      }
      if (parsed.userId !== undefined && parsed.userId !== existing.userId) {
        throw new UserError(SCHULBEGLEITUNG_STAYS);
      }
      if (
        parsed.note &&
        parsed.note !== existing.note &&
        parsed.note.length > SHORT_TEXT_MAX_LENGTH
      ) {
        throw new UserError(ENTRY_NOTE_TOO_LONG);
      }
      const isSickDay = existing.type === EventType.SICK;
      if (
        isSickDay &&
        (parsed.startTime !== undefined || parsed.endTime !== undefined)
      ) {
        throw new UserError(SICK_DAY_HAS_NO_TIMES);
      }
      const startTime = parsed.startTime ?? existing.startTime;
      const endTime = parsed.endTime ?? existing.endTime;
      if (startTime && endTime && !endsAfterStart(startTime, endTime)) {
        throw new UserError(END_NOT_AFTER_START_ERROR);
      }
      const movedTo = parsed.date ? parseIsoDate(parsed.date) : null;
      if (
        movedTo &&
        movedTo.getTime() !== existing.date.getTime() &&
        !existing.deleted &&
        existing.type === EventType.WORK
      ) {
        if (existing.childId) {
          await assertNoSchoolHoliday(tx, existing.childId, movedTo);
        } else if (existing.poolId) {
          await assertNoPoolSchoolHoliday(tx, existing.poolId, movedTo);
        }
      }
      // A sick day on its own day stays correctable, also where an older one
      // shares it (stored before the rule).
      if (
        movedTo &&
        movedTo.getTime() !== existing.date.getTime() &&
        !existing.deleted &&
        isSickDay
      ) {
        await assertNoOtherSickDay(tx, {
          userId: existing.userId,
          date: movedTo,
          excludeIds: [existing.id],
        });
      }
      // A withdrawn entry is never edited (updateWorkEventAsAdmin refuses it).
      const place = placeOfEntry(existing);
      if (!existing.deleted && place && isBilledEntryType(existing.type)) {
        await assertNoOverlappingEntry(tx, {
          ...place,
          userId: existing.userId,
          date: movedTo ?? existing.date,
          // Billed entries always have times; one without counts as the day.
          startTime: startTime ?? "00:00",
          endTime: endTime ?? "24:00",
          excludeIds: [existing.id],
        });
      }
      return updateWorkEventAsAdmin(existing, parsed, actor, tx);
    });
    // The dialog showed an older version of the entry: the Schulbegleiter
    // withdrew or confirmed it since, or someone else changed it
    // (updateWorkEventAsAdmin).
    if (!updated) {
      throw new UserError(
        "Der Eintrag wurde inzwischen zurückgezogen oder geändert. Bitte die Ansicht neu laden.",
      );
    }
    return updated;
  },

  /**
   * The live own sick days of the Schulbegleiter with the profile
   * `profileId` in `year`, for the admin's list on the Schulbegleiter's page,
   * with the corrections the admin can take back now
   * (findCorrectionsToTakeBack), and the months the Schulbegleiter has
   * handed over: a sick day entered or moved into one is not in the month
   * sum the teacher signed, so the dialog warns (a warning only, like the
   * restore's, #518). Null when the profile has no account (its invitation is
   * open), so it can have no entries.
   */
  async listSickDaysOfSchoolAssistant(profileId: string, year: number) {
    const userId = await findSchoolAssistantUser(profileId);
    if (!userId) return null;
    const [events, handedOverMonths] = await Promise.all([
      listSickDaysOfUser(
        userId,
        new Date(Date.UTC(year, 0, 1)),
        new Date(Date.UTC(year + 1, 0, 1)),
      ),
      listHandedOverMonthsOfUser(userId),
    ]);
    const { corrections } =
      await ChildrenFacade.findCorrectionsToTakeBack(events);
    return { events, corrections, handedOverMonths };
  },

  /**
   * An admin enters a Schulbegleiter's own sick day (decided 2026-12-21). It
   * is stored unsigned and waits in the Schulbegleiter's "Änderungen
   * bestätigen"; it counts as a sick day, and the month can be handed over,
   * only once they sign it. Refused when the person already has a live sick
   * day that day, checked under the person's lock. A day ahead is allowed:
   * sick reports are announcements. Audited without the note.
   */
  async createSickDayAsAdmin(actor: AuditActor, input: SickDayInput) {
    const parsed = SickDaySchema.parse(input);
    const userId = await findSchoolAssistantUser(parsed.profileId);
    if (!userId) throw new UserError(SCHOOL_ASSISTANT_NOT_FOUND);
    const date = parseIsoDate(parsed.date);
    return runInSickDayTransaction(userId, async (tx) => {
      await assertNoOtherSickDay(tx, { userId, date });
      return createSickDayAsAdmin(
        { userId, date, note: parsed.note ?? null },
        actor,
        tx,
      );
    });
  },

  /**
   * An admin changes a Schulbegleiter's own sick day: its day and note
   * (decided 2026-12-21). A signed sick day gets an unsigned correction that
   * the Schulbegleiter confirms or rejects, exactly like a work entry; an
   * unsigned one changes in place (updateWorkEventAsAdmin). Only sick days.
   */
  async updateSickDayAsAdmin(
    actor: AuditActor,
    id: string,
    input: UpdateSickDayInput,
  ) {
    return ChildrenFacade.updateWorkEventAsAdmin(
      actor,
      id,
      UpdateSickDaySchema.parse(input),
      EventType.SICK,
    );
  },

  async deleteWorkEventAsAdmin(actor: AuditActor, id: string) {
    return deleteWorkEventAsAdmin(id, actor);
  },

  // A restored work or indirect entry comes back without a signature: the
  // Schulbegleiter confirms it again before it is billed. The signature image
  // is kept, and a sick day keeps its signature (see restoreWorkEventAsAdmin).
  // The image of an older signature the row no longer remembers is deleted
  // once nothing points at it (deleteReplacedSignatureImage).
  //
  // Every other live version of the entry is withdrawn (#396).
  // `expectedWithdrawals` is what previewRestoreWorkEventAsAdmin told the
  // admin; when given and no longer true, nothing is restored.
  // A restore that would give the Schulbegleiter a second live entry for the
  // child at an overlapping time is refused (#412), and so is one of pool
  // work that would overlap another of their entries in the pool, and one
  // that would give them a second live sick day on the same day (both
  // decided 2026-12-21). The entry's own other versions (rows linked through
  // `replacesEventId`, both ways, a confirmed correction included) don't
  // count: a restore withdraws them (decided for #396, option A), so they
  // never stand next to it.
  async restoreWorkEventAsAdmin(
    actor: AuditActor,
    id: string,
    expectedWithdrawals?: ExpectedRestoreWithdrawals,
  ) {
    const expected =
      expectedWithdrawals === undefined
        ? undefined
        : ExpectedRestoreWithdrawalsSchema.parse(expectedWithdrawals).map(
            (w) => ({ id: w.id, signed: w.confirmed }),
          );
    const { restored, replacedSignatureKey } = await runInEntryTransaction(
      id,
      async (tx) => {
        const target = await findEventById(id, tx);
        const place = target && placeOfEntry(target);
        if (target?.deleted && place && isBilledEntryType(target.type)) {
          const versions = await listEntryVersions(target, tx);
          await assertNoOverlappingEntry(tx, {
            ...place,
            userId: target.userId,
            date: target.date,
            startTime: target.startTime ?? "00:00",
            endTime: target.endTime ?? "24:00",
            excludeIds: versions.map((version) => version.id),
          });
        }
        if (target?.deleted && target.type === EventType.SICK) {
          const versions = await listEntryVersions(target, tx);
          await assertNoOtherSickDay(tx, {
            userId: target.userId,
            date: target.date,
            excludeIds: versions.map((version) => version.id),
          });
        }
        return restoreWorkEventAsAdmin(id, actor, tx, expected);
      },
    );
    if (replacedSignatureKey) {
      await deleteReplacedSignatureImage(actor, restored, replacedSignatureKey);
    }
    return restored;
  },

  /**
   * What a restore of `id` would withdraw (#396): the other live versions of
   * the entry, with who they belong to, their day and times, whether they are
   * signed (confirmed) and whether they are a correction. The admin's restore
   * question names them; an empty list leaves it as it is. Also the month of
   * the restored entry when its Schulbegleiter has already handed it over to
   * the teacher: the restored entry is not in the month sum they signed, so
   * the question says so (a warning only, the restore stays allowed).
   */
  async previewRestoreWorkEventAsAdmin(id: string) {
    const versions = await listOtherLiveVersions(id);
    const entry = await findEventById(id);
    const handedOverMonth =
      entry && isBilledEntryType(entry.type)
        ? await findHandedOverMonthOf(entry.userId, entry.date)
        : null;
    return {
      withdrawals: versions.map(
        (v): RestoreWithdrawal => ({
          id: v.id,
          userName: v.user.name,
          date: formatIsoDateUtc(v.date),
          startTime: v.startTime,
          endTime: v.endTime,
          confirmed: v.signatureKey !== null,
          isCorrection: v.replacesEventId !== null,
        }),
      ),
      handedOverMonth,
    };
  },

  /**
   * "Korrektur zurücknehmen": an admin takes back a correction the
   * Schulbegleiter has not confirmed yet (see checkCorrectionTakeBack). In one
   * transaction the correction is soft-deleted and the entry it replaced
   * comes back with its signature unchanged, so nobody has to sign again and
   * the export bills it as signed. One call takes back one correction, the
   * latest: if the predecessor was itself a correction the Schulbegleiter
   * confirmed, that one counts again. The transaction locks the child first
   * (withdrawCorrection). Allowed also in a month the Schulbegleiter handed
   * over: the month lock is for their own changes.
   */
  async takeBackCorrectionAsAdmin(actor: AuditActor, id: string) {
    return withdrawCorrection(actor, id, {
      reason: "correction-taken-back",
      cannot: CANNOT_TAKE_BACK,
    });
  },

  /**
   * "Ablehnen" (#414): the Schulbegleiter rejects an admin's correction of
   * their own signed entry that they have not confirmed yet. Like the admin's
   * take-back, the correction is withdrawn and their entry comes back with
   * its signature, so the work stays on the bill, under the same rules and
   * the same lock (withdrawCorrection). Only the Schulbegleiter whose entry
   * it is may reject it. Allowed also in a month they handed over, as
   * confirming is: otherwise a correction made after the hand-over could
   * never be undone by them. Recorded with `reason: "correction-rejected"`,
   * so the admin can find it.
   */
  async rejectCorrection(actor: AuditActor, id: string) {
    return withdrawCorrection(actor, id, {
      reason: "correction-rejected",
      cannot: CANNOT_REJECT,
      schulbegleiterId: actor.userId,
    });
  },

  /**
   * The corrections an admin can take back now (checkCorrectionTakeBack), for
   * the rows of a history: the IDs of the corrections, and of the signed
   * originals a take-back would bring back with their signature, each with
   * the date of its correction. An admin can move a correction to another
   * month, so the open correction of a deleted, signed row is looked up too,
   * even when it is not among `events`. Only live, unsigned corrections are
   * checked, so a history without deleted, signed entries or open
   * corrections costs no query.
   */
  async findCorrectionsToTakeBack(events: Event[]) {
    const candidates = new Map<string, Event>();
    for (const event of events) {
      if (!event.deleted && !event.signatureKey && event.replacesEventId) {
        candidates.set(event.id, event);
      }
    }
    const signedOriginalIds = events
      .filter((e) => e.deleted && e.signatureKey)
      .map((e) => e.id);
    if (signedOriginalIds.length > 0) {
      for (const s of await listOpenCorrectionsOf(signedOriginalIds)) {
        candidates.set(s.id, s);
      }
    }

    const corrections = new Set<string>();
    const originals = new Map<string, Date>();
    for (const candidate of candidates.values()) {
      const check = await checkCorrectionTakeBack(candidate);
      if ("predecessor" in check) {
        corrections.add(candidate.id);
        originals.set(check.predecessor.id, candidate.date);
      }
    }
    return { corrections, originals };
  },

  async listWorkEventsForChildInRange(childId: string, from: Date, to: Date) {
    return listWorkEventsForChildInRange(childId, from, to);
  },

  /**
   * The child record with its Stundenplan, absences, assignments and
   * Vertretungen, for a data-subject export. Null if there is no such child.
   */
  async getChildForDataExport(childId: string) {
    return findChildForDataExport(childId);
  },

  /** Every entry recorded for the child, soft-deleted ones included. */
  async listEntriesForDataExport(childId: string) {
    return listEntriesForChildDataExport(childId);
  },
};
