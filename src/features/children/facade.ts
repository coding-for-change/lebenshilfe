import "server-only";

import {
  AbsenceSchema,
  AssignmentSchema,
  CreateChildSchema,
  ENTRY_NOTE_TOO_LONG,
  ScheduleSchema,
  UpdateChildSchema,
  UpdateVertretungSchema,
  VertretungSchema,
  type AbsenceInput,
  type AssignmentInput,
  type CreateChildInput,
  type ScheduleInput,
  type UpdateChildInput,
  WorkEventSchema,
  UpdateWorkEventSchema,
  type UpdateVertretungInput,
  type VertretungInput,
  type WorkEventInput,
  type UpdateWorkEventInput,
  ExpectedRestoreWithdrawalsSchema,
  type ExpectedRestoreWithdrawals,
  CHILD_DELETION_CONFIRMATION_MISMATCH,
  CHILD_NOT_FOUND,
  DeleteChildSchema,
  matchesChildDeletionConfirmation,
  type ChildDeletionMonth,
  type ChildDeletionSummary,
  type DeleteChildInput,
  ChangeScopeSchema,
  CreateBlockSchema,
  SetDayCoverSchema,
  UpdateBlockSchema,
  type CreateBlockInput,
  type SetDayCoverInput,
  type UpdateBlockInput,
} from "./schemas";
import { logBusinessEvent, logger } from "@/lib/logger";
import type { AuditActor } from "@/lib/audit";
import { EventType, type Event } from "@/generated/prisma";
import {
  createAssignment,
  createChild,
  createSchedule,
  createVertretungBlocks,
  replaceVertretungBlocksOnWeekday,
  deleteAbsenceById,
  deleteAssignmentById,
  deleteChildById,
  findChildDeletionImpact,
  lockChildForDeletion,
  runInChildDeletionTransaction,
  deleteScheduleById,
  deleteVertretungByChildAndDate,
  updateVertretungSubstituteForDate,
  childExists,
  findAbsenceById,
  findAbsenceByIdAndCreator,
  findChildById,
  listAbsencesForChild,
  listAbsencesForChildrenInRange,
  listAssignmentsForChild,
  listAssignmentsForUser,
  listChildren,
  findScheduleById,
  listScheduleBlocksForChildWeekday,
  listSchedulesForChild,
  listSchedulesForChildren,
  listWorkEventsForChild,
  getEventDateBoundsForChild,
  listWorkEventsForChildInRange,
  runInScheduleTransaction,
  updateAssignment,
  updateChild,
  updateSchedule,
  createAbsenceIfNone,
  createWorkEventAsAdmin,
  updateWorkEventAsAdmin,
  deleteWorkEventAsAdmin,
  restoreWorkEventAsAdmin,
  findChildForDataExport,
  listEntriesForChildDataExport,
  countSignatureKeyReferences,
  deleteSignatureFile,
  recordReplacedSignatureDeleted,
  findEventById,
  listEntryVersions,
  findHolidayOfChild,
  findHolidayOfPool,
  findOverlappingEntries,
  listOpenCorrectionsOf,
  findHandedOverMonthOf,
  listOtherLiveVersions,
  runInChildTransaction,
  runInEntryTransaction,
  takeBackCorrectionRows,
  type CorrectionWithdrawal,
  type Db,
  findBlockChildId,
  findPlanBlock,
  findProfileIdOfUser,
  listChildrenForSubstitute,
  listPlanBlocksOfChildren,
  listPlanBlocksOfProfile,
  findProfileNames,
  listHandedOverUntil,
  listPlanBlocksForChild,
  recordPlanAudit,
  savePlanBlock,
} from "./services";
import {
  addIsoDays,
  blockOn,
  earliestChangeDate,
  existsFrom,
  involvedProfiles,
  isoWeekday,
  normalizeExceptions,
  planOn,
  removeFrom,
  setCoversFrom,
  setException,
  setTimesFrom,
  type ChangeScope,
  type DayBlock,
  type PlanBlock,
} from "@/lib/block-plan";

import { UserError } from "@/lib/action-result";
import { parseValidIsoDate } from "@/lib/iso-date";
import { formatDate, formatIsoDateUtc, formatMonthYearLong } from "@/lib/utils";
import { END_NOT_AFTER_START_ERROR, endsAfterStart } from "@/lib/time-schema";
import { SHORT_TEXT_MAX_LENGTH } from "@/lib/text-limits";
import type { RestoreWithdrawal } from "./restore-question";
import {
  overlapRefusal,
  placeOfSlot,
  type EntrySlot,
} from "@/lib/entry-overlap";
import { entryHolidayRefusal } from "@/lib/entry-holiday";
import {
  addDays,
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
    if ((await countSignatureKeyReferences(key)) > 0) return;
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
 * Only entries of a child can be taken back: the history that offers it is a
 * child's, and the rule above is about a child. Otherwise `refusal` says why
 * not, after `cannot` (the take-back's or the rejection's wording).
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

const SCHEDULE_NOT_FOUND =
  "Stundenplan-Eintrag nicht gefunden. Bitte die Ansicht neu laden.";

/**
 * Copies the child's Stundenplan of each of `weekdays` into its Vertretungen
 * on that weekday dated `from` or later (today in Berlin by default), for
 * every substitute of each date (#432). A weekday without a block left gives
 * them the whole-day block (vertretungTimeBlocks). Vertretungen before `from`
 * keep their times: they are what was planned for a day that has passed.
 * Runs in the transaction of the Stundenplan change, after the child's lock,
 * so the change and the copy commit together or not at all.
 */
async function copyStundenplanIntoVertretungen(
  tx: Db,
  childId: string,
  weekdays: number[],
  from: Date = todayBerlinUtcMidnight(),
) {
  for (const weekday of new Set(weekdays)) {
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
}

// ----- Stundenplan blocks with validity periods (#516, draft) ---------------
//
// Every change asks from when it applies (ChangeScope): "Ab [Datum]", "Für
// alle Wochen" or "Nur an diesem Tag". The history rules are in
// src/lib/block-plan.ts; the rules about who may be changed when are here.
// Each change runs in one transaction that locks the child first, like the
// old Stundenplan changes, and writes its audit record in it.

const BLOCK_NOT_FOUND = "Block nicht gefunden. Bitte die Ansicht neu laden.";
const BLOCK_NOT_ON_DAY = "An diesem Tag ist der Block nicht geplant.";
const BLOCK_ENDED = "Der Block gilt ab diesem Datum nicht mehr.";
const NO_BLOCK_ON_DAY =
  "Für diesen Tag ist im Stundenplan kein Block geplant. Bitte zuerst einen Block anlegen.";
const UNKNOWN_PERSON =
  "Eine der Schulbegleitungen gibt es nicht mehr. Bitte die Ansicht neu laden.";

/**
 * Refuses people that do not exist (a stale dialog), before the database's
 * foreign key would fail with a general error.
 */
async function assertProfilesExist(tx: Db, profileIds: string[]) {
  const names = await findProfileNames(profileIds, tx);
  if (profileIds.some((id) => !names.has(id))) {
    throw new UserError(UNKNOWN_PERSON);
  }
}

/**
 * The first date a change may reach (proposed default, to decide with the
 * team): never a month that one of the people it touches has already handed
 * over. "Für alle Wochen" stops at that month (returns the day after it, or
 * null for the whole history); a date given by the admin ("Ab", "Nur an
 * diesem Tag") in or before it is refused, naming the earliest date.
 */
async function changeStart(
  tx: Db,
  scope: ChangeScope,
  involved: string[],
): Promise<IsoDate | null> {
  const earliest = earliestChangeDate(
    involved,
    await listHandedOverUntil(involved, tx),
  );
  if (scope.kind === "always") return earliest?.date ?? null;
  if (earliest && scope.date < earliest.date) {
    const names = await findProfileNames([earliest.profileId], tx);
    const lastDay = addIsoDays(earliest.date, -1);
    throw new UserError(
      `${names.get(earliest.profileId) ?? "Eine Schulbegleitung"} hat ${formatMonthYearLong(lastDay)} bereits an die Lehrkraft übergeben. Bitte ein Datum ab dem ${formatDate(earliest.date)} wählen.`,
    );
  }
  return scope.date;
}

/** The audit details of a scope: its kind, and the date it applies from. */
function scopeDetails(scope: ChangeScope, from: IsoDate | null) {
  return scope.kind === "day"
    ? { scope: "day", date: scope.date }
    : { scope: scope.kind, from };
}

/**
 * The block's times and people on the first date a change reaches (for the
 * audit record's "before"): that date, or the block's first day.
 */
function blockAt(block: PlanBlock, scope: ChangeScope, from: IsoDate | null) {
  const date =
    scope.kind === "day"
      ? scope.date
      : (from ??
        block.versions.find((v) => v.validFrom !== null)?.validFrom ??
        null);
  const version =
    date === null
      ? block.versions[0]
      : (block.versions.find(
          (v) =>
            (v.validFrom === null || v.validFrom <= date) &&
            (v.validUntil === null || date <= v.validUntil),
        ) ?? block.versions[0]);
  const day = scope.kind === "day" ? blockOn(block, scope.date) : null;
  const people = day
    ? day.profileIds
    : [
        ...new Set(
          block.covers
            .filter(
              (c) =>
                date === null ||
                ((c.validFrom === null || c.validFrom <= date) &&
                  (c.validUntil === null || date <= c.validUntil)),
            )
            .map((c) => c.profileId),
        ),
      ].sort();
  return {
    startTime: day?.startTime ?? version?.startTime ?? null,
    endTime: day?.endTime ?? version?.endTime ?? null,
    profileIds: people,
  };
}

/**
 * Applies a change of times and/or people to one block, saves it and records
 * it. A "Nur an diesem Tag" change of people is a Vertretung: one person per
 * block and date, unless the regular plan has more that day (#433).
 */
async function changeBlock(
  tx: Db,
  actor: AuditActor,
  before: PlanBlock,
  change: {
    times?: { startTime: string; endTime: string };
    profileIds?: string[];
  },
  scope: ChangeScope,
) {
  const involved = involvedProfiles(before, scope, change.profileIds ?? []);
  let after: PlanBlock;
  let from: IsoDate | null = null;
  if (scope.kind === "day") {
    const day = blockOn(before, scope.date);
    if (!day) throw new UserError(BLOCK_NOT_ON_DAY);
    await changeStart(tx, scope, involved);
    if (
      change.profileIds &&
      change.profileIds.length > Math.max(1, day.regularProfileIds.length)
    ) {
      throw new UserError(
        "Eine Vertretung ist eine Person pro Block. Für eine zweite Person bitte den Block teilen oder den Plan ab einem Datum ändern.",
      );
    }
    after = setException(before, scope.date, {
      cancelled: false,
      ...(change.times && change.times),
      ...(change.profileIds && {
        coverOverride: true,
        profileIds: change.profileIds,
      }),
    });
  } else {
    from = await changeStart(tx, scope, involved);
    if (!existsFrom(before, from)) throw new UserError(BLOCK_ENDED);
    after = before;
    if (change.times) {
      after = {
        ...after,
        versions: setTimesFrom(after.versions, from, change.times),
      };
    }
    if (change.profileIds) {
      after = {
        ...after,
        covers: setCoversFrom(after.covers, from, change.profileIds),
      };
    }
    after = normalizeExceptions(after);
  }
  await savePlanBlock(tx, before, after);
  const was = blockAt(before, scope, from);
  const where = scopeDetails(scope, from);
  if (change.times) {
    await recordPlanAudit(tx, actor, "SCHEDULE_BLOCK_TIMES_CHANGED", before, {
      ...where,
      changes: {
        startTime: { from: was.startTime, to: change.times.startTime },
        endTime: { from: was.endTime, to: change.times.endTime },
      },
    });
  }
  if (change.profileIds) {
    await recordPlanAudit(tx, actor, "SCHEDULE_BLOCK_COVER_CHANGED", before, {
      ...where,
      changes: {
        profileIds: { from: was.profileIds, to: [...change.profileIds].sort() },
      },
    });
  }
}

export const ChildrenFacade = {
  // ----- Stundenplan blocks (#516) ------------------------------------------

  /** Every block of the child with its whole history (for the calendar). */
  async listPlanBlocks(childId: string) {
    return listPlanBlocksForChild(childId);
  },

  /**
   * The last day of each Schulbegleiter's latest handed-over month, by
   * profile, so the change dialog can say from when "Für alle Wochen"
   * applies before it is saved.
   */
  async listHandedOverUntil() {
    return listHandedOverUntil();
  },

  /**
   * A new block on a weekday, with its people (none: "nicht besetzt").
   * "Ab [Datum]": from that date on; "Für alle Wochen": since the beginning
   * (or from the first day after a handed-over month); "Nur an diesem Tag":
   * a block of that date only, which must lie on the weekday.
   */
  async createBlock(actor: AuditActor, input: CreateBlockInput) {
    const p = CreateBlockSchema.parse(input);
    if (p.scope.kind === "day" && isoWeekday(p.scope.date) !== p.weekday) {
      throw new UserError(
        "Das Datum liegt nicht auf dem Wochentag des Blocks.",
      );
    }
    if (!(await childExists(p.childId))) throw new UserError(CHILD_NOT_FOUND);
    return runInChildTransaction(p.childId, async (tx) => {
      await assertProfilesExist(tx, p.profileIds);
      const from = await changeStart(tx, p.scope, p.profileIds);
      const validity =
        p.scope.kind === "day"
          ? { validFrom: p.scope.date, validUntil: p.scope.date }
          : { validFrom: from, validUntil: null };
      const block: PlanBlock = {
        id: "",
        childId: p.childId,
        weekday: p.weekday,
        versions: [{ ...validity, startTime: p.startTime, endTime: p.endTime }],
        covers: p.profileIds.map((profileId) => ({ profileId, ...validity })),
        exceptions: [],
      };
      const id = (await savePlanBlock(tx, null, block))!;
      await recordPlanAudit(
        tx,
        actor,
        "SCHEDULE_BLOCK_CREATED",
        { id, childId: p.childId },
        {
          ...scopeDetails(p.scope, from),
          weekday: p.weekday,
          startTime: p.startTime,
          endTime: p.endTime,
          profileIds: [...p.profileIds].sort(),
        },
      );
      return { id };
    });
  },

  /**
   * Changes a block's times, its people, or both, with the scope the admin
   * chose. People "Nur an diesem Tag" is a Vertretung.
   */
  async updateBlock(
    actor: AuditActor,
    blockId: string,
    input: UpdateBlockInput,
  ) {
    const p = UpdateBlockSchema.parse(input);
    const childId = await findBlockChildId(blockId);
    if (!childId) throw new UserError(BLOCK_NOT_FOUND);
    await runInChildTransaction(childId, async (tx) => {
      const before = await findPlanBlock(blockId, tx);
      if (!before) throw new UserError(BLOCK_NOT_FOUND);
      if (p.profileIds) await assertProfilesExist(tx, p.profileIds);
      await changeBlock(
        tx,
        actor,
        before,
        { times: p.times, profileIds: p.profileIds },
        p.scope,
      );
    });
  },

  /**
   * Removes a block: from a date on (it ends the day before; its exceptions
   * from then on go), for all weeks (the whole block, or from the first day
   * after a handed-over month), or only on one day (cancelled that day).
   */
  async removeBlock(actor: AuditActor, blockId: string, scope: ChangeScope) {
    const parsedScope = ChangeScopeSchema.parse(scope);
    const childId = await findBlockChildId(blockId);
    if (!childId) throw new UserError(BLOCK_NOT_FOUND);
    await runInChildTransaction(childId, async (tx) => {
      const before = await findPlanBlock(blockId, tx);
      if (!before) throw new UserError(BLOCK_NOT_FOUND);
      const involved = involvedProfiles(before, parsedScope);
      let after: PlanBlock | null;
      let from: IsoDate | null = null;
      if (parsedScope.kind === "day") {
        if (!blockOn(before, parsedScope.date)) {
          throw new UserError(BLOCK_NOT_ON_DAY);
        }
        await changeStart(tx, parsedScope, involved);
        after = setException(before, parsedScope.date, { cancelled: true });
      } else {
        from = await changeStart(tx, parsedScope, involved);
        if (!existsFrom(before, from)) throw new UserError(BLOCK_ENDED);
        after = removeFrom(before, from);
        if (after.versions.length === 0) after = null;
      }
      await savePlanBlock(tx, before, after);
      await recordPlanAudit(tx, actor, "SCHEDULE_BLOCK_REMOVED", before, {
        ...scopeDetails(parsedScope, from),
        exceptionsRemoved:
          parsedScope.kind === "day"
            ? 0
            : before.exceptions.length - (after?.exceptions.length ?? 0),
      });
    });
  },

  /**
   * One set of people for every block of the child on `date` (the quick
   * week: "Sam, den ganzen Tag"), with the scope the admin chose. "Nur an
   * diesem Tag" makes it a Vertretung for that day.
   */
  async setDayCover(actor: AuditActor, input: SetDayCoverInput) {
    const p = SetDayCoverSchema.parse(input);
    if (!(await childExists(p.childId))) throw new UserError(CHILD_NOT_FOUND);
    await runInChildTransaction(p.childId, async (tx) => {
      await assertProfilesExist(tx, p.profileIds);
      const blocks = await listPlanBlocksForChild(p.childId, tx);
      const day = planOn(blocks, p.date);
      if (day.length === 0) throw new UserError(NO_BLOCK_ON_DAY);
      for (const { blockId } of day) {
        const before = blocks.find((b) => b.id === blockId)!;
        await changeBlock(
          tx,
          actor,
          before,
          { profileIds: p.profileIds },
          p.scope,
        );
      }
    });
  },

  // ----- Children -----------------------------------------------------------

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

  async create(input: CreateChildInput) {
    const parsed = CreateChildSchema.parse(input);
    const created = await createChild(childFieldsFromCreate(parsed));
    logBusinessEvent("CHILD_CREATED", {
      childId: created.id,
      schoolId: parsed.schoolId,
      leosOne: parsed.leosOne,
    });
    return created;
  },

  async update(id: string, input: UpdateChildInput) {
    const parsed = UpdateChildSchema.parse(input);
    const existing = await findChildById(id);
    if (!existing) throw new UserError("Kind nicht gefunden.");
    return updateChild(id, childFieldsFromUpdate(parsed));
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
    logBusinessEvent("CHILD_ASSIGNED", {
      childId: parsed.childId,
      profileId: parsed.profileId,
    });
    return createAssignment(parsed);
  },

  async updateAssignment(id: string, input: Partial<AssignmentInput>) {
    return updateAssignment(id, input);
  },

  async deleteAssignment(id: string) {
    await deleteAssignmentById(id);
  },

  async listSchedules(childId: string) {
    return listSchedulesForChild(childId);
  },

  async listSchedulesForChildren(childIds: string[]) {
    return listSchedulesForChildren(childIds);
  },

  // Each Stundenplan change is copied into the child's upcoming Vertretungen
  // on the weekdays it touches, in the same transaction
  // (copyStundenplanIntoVertretungen).
  async createSchedule(input: ScheduleInput) {
    const parsed = ScheduleSchema.parse(input);
    return runInChildTransaction(parsed.childId, async (tx) => {
      const created = await createSchedule(parsed, tx);
      await copyStundenplanIntoVertretungen(tx, created.childId, [
        created.weekday,
      ]);
      return created;
    });
  },

  async updateSchedule(
    id: string,
    input: Partial<Omit<ScheduleInput, "childId">>,
  ) {
    return runInScheduleTransaction(id, async (tx) => {
      const before = await findScheduleById(id, tx);
      if (!before) throw new UserError(SCHEDULE_NOT_FOUND);
      const updated = await updateSchedule(id, input, tx);
      // A block moved to another weekday leaves its old weekday, too.
      await copyStundenplanIntoVertretungen(tx, updated.childId, [
        before.weekday,
        updated.weekday,
      ]);
      return updated;
    });
  },

  async deleteSchedule(id: string) {
    await runInScheduleTransaction(id, async (tx) => {
      if (!(await findScheduleById(id, tx))) {
        throw new UserError(SCHEDULE_NOT_FOUND);
      }
      const deleted = await deleteScheduleById(id, tx);
      await copyStundenplanIntoVertretungen(tx, deleted.childId, [
        deleted.weekday,
      ]);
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
  async addAbsence(input: AbsenceInput, createdByUserId: string | null) {
    const parsed = AbsenceSchema.parse(input);
    return createAbsenceIfNone({
      childId: parsed.childId,
      date: new Date(`${parsed.date}T00:00:00.000Z`),
      note: parsed.note ?? null,
      createdByUserId,
    });
  },

  async getAbsenceById(id: string) {
    return findAbsenceById(id);
  },

  async getAbsenceByIdForCreator(id: string, createdByUserId: string) {
    return findAbsenceByIdAndCreator(id, createdByUserId);
  },

  async deleteAbsence(id: string) {
    await deleteAbsenceById(id);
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

    // Copy each Stundenplan block for this child+weekday exactly as-is.
    // The Schedule (Stundenplan) is the source of truth for WHEN the
    // Schulbegleiter works — the Zuweisung only records WHO.
    const dayBlocks = await listScheduleBlocksForChildWeekday(
      parsed.childId,
      weekday,
    );

    await createVertretungBlocks({
      childId: parsed.childId,
      substituteProfileId: parsed.substituteProfileId,
      date,
      timeBlocks: vertretungTimeBlocks(dayBlocks),
    });
  },

  async updateVertretung(
    childId: string,
    date: string,
    input: UpdateVertretungInput,
  ) {
    const parsed = UpdateVertretungSchema.parse(input);
    await updateVertretungSubstituteForDate(
      childId,
      parseValidIsoDate(date),
      parsed.substituteProfileId,
    );
  },

  async deleteVertretung(childId: string, date: string) {
    await deleteVertretungByChildAndDate(childId, parseValidIsoDate(date));
  },

  /**
   * The Schulbegleiter's Vertretungen from `from` (included) to `to`
   * (excluded), read from the Stundenplan blocks (#516): every block and
   * date an exception gives them while the regular plan names someone else.
   * One item per block and date, with that day's times; the substitute sees
   * only the child's name and quarter hours.
   */
  async listVertretungenForUserAsSubstitute(
    userId: string,
    from: Date,
    to: Date,
  ) {
    const profileId = await findProfileIdOfUser(userId);
    if (!profileId) return [];
    const last = addDays(to, -1);
    const blocks = await listPlanBlocksOfProfile(profileId, from, last);
    const days = blocks.flatMap((block) =>
      block.exceptions
        .map((e) => blockOn(block, e.date))
        .filter(
          (day): day is DayBlock =>
            !!day &&
            !day.cancelled &&
            day.profileIds.includes(profileId) &&
            !day.regularProfileIds.includes(profileId),
        ),
    );
    const children = new Map(
      (
        await listChildrenForSubstitute([
          ...new Set(days.map((d) => d.childId)),
        ])
      ).map((c) => [c.id, c]),
    );
    return days
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          a.startTime.localeCompare(b.startTime),
      )
      .map((day) => ({
        id: `${day.exceptionId ?? day.blockId}`,
        blockId: day.blockId,
        childId: day.childId,
        date: parseIsoDate(day.date),
        startTime: day.startTime,
        endTime: day.endTime,
        child: children.get(day.childId)!,
      }));
  },

  /**
   * Cross-feature access guard: verifies that the Schulbegleiter covers every
   * child in the list on `date`, in the Stundenplan valid that day (#516):
   * a block of the child in the regular plan, or a Vertretung that day. A
   * Schulbegleiter a Vertretung replaces that day still may (as with a
   * Zuweisung before). Throws if any child is uncovered.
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
    // Normalise to UTC midnight to match @db.Date semantics.
    const day = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
    const profileId = await findProfileIdOfUser(userId);
    const covered = new Set<string>();
    if (profileId) {
      const blocks = await listPlanBlocksOfChildren(childIds, day, day);
      for (const block of planOn(blocks, formatIsoDateUtc(day), {
        includeCancelled: true,
      })) {
        if (
          block.regularProfileIds.includes(profileId) ||
          block.profileIds.includes(profileId)
        ) {
          covered.add(block.childId);
        }
      }
    }
    if (childIds.some((id) => !covered.has(id))) {
      throw new UserError("Ein Kind ist diesem Konto nicht zugewiesen.");
    }
  },

  async createWorkEventAsAdmin(actor: AuditActor, input: WorkEventInput) {
    const parsed = WorkEventSchema.parse(input);
    const date = parseIsoDate(parsed.date);
    return runInChildTransaction(parsed.childId, async (tx) => {
      await assertNoSchoolHoliday(tx, parsed.childId, date);
      await assertNoOverlappingEntry(tx, {
        userId: parsed.userId,
        childId: parsed.childId,
        date,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
      });
      return createWorkEventAsAdmin(parsed, actor, tx);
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
   * corrected there. The transaction locks the child, or the pool, first
   * (runInEntryTransaction).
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
   */
  async updateWorkEventAsAdmin(
    actor: AuditActor,
    id: string,
    input: UpdateWorkEventInput,
  ) {
    const parsed = UpdateWorkEventSchema.parse(input);
    const updated = await runInEntryTransaction(id, async (tx) => {
      const existing = await findEventById(id, tx);
      if (!existing) throw new UserError("Eintrag nicht gefunden.");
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
  // work that would overlap another of their entries in the pool (decided
  // 2026-12-21). The entry's own other versions (rows linked through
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
