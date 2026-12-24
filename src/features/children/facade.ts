import "server-only";

import {
  AbsenceSchema,
  AssignmentChangeSchema,
  PlanningDateSchema,
  SchoolAssistantWeeklyPlanSchema,
  AssignmentDateSchema,
  CreateChildSchema,
  WeeklyPlanSchema,
  DayScheduleSchema,
  ENTRY_NOTE_TOO_LONG,
  UpdateChildSchema,
  UpdateVertretungSchema,
  VertretungSchema,
  NEEDS_STUNDENPLAN,
  type AbsenceInput,
  type AssignmentChangeInput,
  type SchoolAssistantWeeklyPlanInput,
  type CreateChildInput,
  type WeeklyPlanInput,
  type DayScheduleInput,
  type UpdateChildInput,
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
  CHILD_NOT_ASSIGNED,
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
  createChild,
  deleteAbsenceById,
  deleteChildById,
  findChildDeletionImpact,
  lockChild,
  lockChildForDeletion,
  runInChildDeletionTransaction,
  runInChildSaveTransaction,
  childExists,
  findAbsenceById,
  findAbsenceByIdAndCreator,
  findChildById,
  loadAssignmentSources,
  listChildrenForSchoolAssistantApp,
  createVertretung,
  deleteVertretung,
  findVertretung,
  getVertretungCoverage,
  listVertretungenOfChild,
  updateVertretung,
  listReportedVertretungen,
  lockHandedOverMonths,
  lockProfileForPlan,
  listAbsencesForChild,
  listAbsencesForChildrenInRange,
  listChildren,
  listVertretungenForUserAsSubstitute,
  listWorkEventsForChild,
  getEventDateBoundsForChild,
  loadScheduleSources,
  savePlanVersion,
  listPlanVersionsFrom,
  listAssignmentPlanVersionsFrom,
  saveAssignmentPlanVersion,
  insertAssignmentPlanVersion,
  listLaterAssignmentVersions,
  listChildrenForPlanning,
  listChildNames,
  listChildrenOffOnDate,
  listVertretungenOnDate,
  setAssignmentDay,
  deleteAssignmentDay,
  setScheduleDay,
  deleteScheduleDay,
  findChildDayStatus,
  listCalendarEntriesForChildInRange,
  listChildCovererAccounts,
  listChildrenPlanForProfile,
  listSchoolHolidaysOfChildren,
  updateChild,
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
  runInPlanTransaction,
  runInEntryTransaction,
  runInSickDayTransaction,
  takeBackCorrectionRows,
  type CorrectionWithdrawal,
  type Db,
} from "./services";
import {
  serializeVertretung,
  type BusyTime,
  type PlanningChildren,
  type SerializedChildDay,
} from "./serialize";
import { assignmentsOn, weeklyAssignmentsOn } from "./assignments-on";
import { formLessons, weeklyBlocksOn } from "./day-lessons";
import type {
  EmptiedVertretung,
  PlanChangeUnconfirmed,
} from "./emptied-vertretungen";
import {
  changedHandedOverMonths,
  handedOverRefusal,
  reachesPastMonth,
} from "./handed-over-plan";
import { UserError } from "@/lib/action-result";
import { formatIsoDateUtc } from "@/lib/utils";
import { updatedAtOf } from "@/lib/entry-version";
import { isOpenCorrection } from "@/lib/open-correction";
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
  WEEKDAYS_LONG,
  parseIsoDate,
  todayIsoBerlin,
  type IsoDate,
  addDays,
  weekdayIndex,
} from "@/lib/dates";
import { billedMinutes, type BilledEntry } from "@/lib/billed-minutes";
import { isBilledEntryType } from "./billed-entries";
import {
  hasStundenplan,
  hasVersionOn,
  versionInEffect,
  resolveDay,
  resolveRange,
  eachIsoDate,
  sameBlocks,
  weekdayOfIso,
} from "@/lib/schedule";
import {
  coverageOn,
  effectiveTime,
  scheduleCovering,
  timeBeyond,
  resolveAssignmentRange,
  resolveAssignmentsOn,
  scheduleOf,
  splitByBlocks,
  timeOfPerson,
  toCoverVertretung,
  toWindow,
  weeklyTimeLeftOut,
  windowsOverlap,
  type AssignmentSource,
} from "@/lib/assignments";
import { subtractSpans, type Span } from "@/lib/calendar-fill";

const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const VERTRETUNG_NOT_FOUND =
  "Vertretung nicht gefunden. Bitte die Ansicht neu laden.";

const spanText = (spans: Span[]) =>
  spans.map((s) => `${s.start}–${s.end}`).join(", ");

/**
 * Whether a Vertretung can be saved: the replaced Schulbegleiter is assigned
 * to the child that date, the time lies within theirs, and nobody else
 * covers it for them (touching times are fine: two substitutes may share a
 * day). `id` is the Vertretung being changed. Runs after the child's lock,
 * so two admins saving at once can't both pass.
 */
async function assertVertretungFits(
  tx: Db,
  v: {
    id?: string;
    childId: string;
    date: string;
    replacedProfileId: string;
    startTime: string | null;
    endTime: string | null;
  },
) {
  const { childId, date, replacedProfileId } = v;
  const day = { from: isoToDate(date), to: isoToDate(date) };
  const [[source], assignments, stored] = await Promise.all([
    loadScheduleSources([childId], day, tx),
    loadAssignmentSources(
      { childIds: [childId], profileId: replacedProfileId },
      day,
      tx,
    ),
    listVertretungenOfChild(childId, { date }, tx),
  ]);
  const windows = resolveAssignmentsOn(assignments, date);
  if (windows.length === 0) {
    throw new UserError(
      "Diese Schulbegleitung ist dem Kind an diesem Tag nicht zugewiesen.",
    );
  }
  const planned = effectiveTime(
    windows,
    scheduleOf(resolveDay(source.versions, source.days, date)),
  );
  if (planned.spans.length === 0 && !planned.unknown) {
    throw new UserError(
      "Laut Stundenplan gibt es an diesem Tag nichts zu vertreten.",
    );
  }
  if (v.startTime !== null && v.endTime !== null && !planned.unknown) {
    const beyond = subtractSpans(
      [{ start: v.startTime, end: v.endTime }],
      planned.spans,
    );
    if (beyond.length > 0) {
      throw new UserError(
        `Die Zeit ${v.startTime}–${v.endTime} liegt nicht ganz in der Zeit der vertretenen Schulbegleitung (${spanText(planned.spans)}).`,
      );
    }
  }
  const taken = stored.find(
    (other) =>
      other.id !== v.id &&
      other.replacedProfileId === replacedProfileId &&
      windowsOverlap(toWindow(other), toWindow(v)),
  );
  if (taken) {
    throw new UserError(
      taken.startTime !== null && taken.endTime !== null
        ? `Für diese Schulbegleitung gibt es an diesem Tag schon eine Vertretung von ${taken.startTime} bis ${taken.endTime}.`
        : "Für diese Schulbegleitung gibt es an diesem Tag schon eine Vertretung.",
    );
  }
}

/**
 * Refuses Zuweisung windows where the child has no Stundenplan (decided
 * 2026-12-23): no Stundenplan at all, no school then ("Ganzer Tag"
 * included), or time outside it, a break between two blocks included
 * (decided 2026-12-24: nothing is cut silently any more). "day" checks the
 * Stundenplan of the date, "from" that of `weekday` (the date's by default)
 * in the weekly plan in effect then. A change that only removes windows
 * passes, so an older one that no longer fits doesn't block it.
 *
 * With `extendSchedule` the Stundenplan is extended instead, in the same
 * scope, so that the windows lie inside (`scheduleCovering`): "day" gives
 * the date a Stundenplan of its own (refused on a day the child is sick, as
 * `setDaySchedule`), "from" saves a new version of the weekday from the date
 * on, which replaces the later versions of that weekday like
 * `saveWeeklyPlan`. With `withDate` ("Ab diesem Datum" from the calendar,
 * whose Zuweisung change replaces the date's own) a Stundenplan of the
 * date's own with lessons is extended too, so the date gets the time as
 * well; not on the child's sick day, when nothing is planned. A child
 * without any Stundenplan is refused all the same.
 * Runs after the child's lock, in the transaction of the Zuweisung, so both
 * are saved or neither; the caller's `changePlan` checks both against the
 * handed-over months and the Vertretungen.
 */
async function assertWindowsFit(
  tx: Db,
  change: {
    childId: string;
    profileId: string;
    date: string;
    weekday?: number;
    scope: "day" | "from";
    blocks: { startTime: string | null; endTime: string | null }[];
    extendSchedule?: true;
    /** "from": the date's own Stundenplan is extended too (see above). */
    withDate?: true;
  },
): Promise<{ scheduleExtended: boolean }> {
  const { childId, profileId, date, scope } = change;
  const weekday = change.weekday ?? weekdayOfIso(date);
  const day = { from: isoToDate(date), to: isoToDate(date) };
  const [[schedule], [stored]] = await Promise.all([
    loadScheduleSources([childId], day, tx),
    loadAssignmentSources({ childIds: [childId], profileId }, day, tx),
  ]);
  let reference: { blocks: Span[] } | null;
  let current: { startTime: string | null; endTime: string | null }[];
  if (scope === "day") {
    reference = scheduleOf(resolveDay(schedule.versions, schedule.days, date));
    current = stored
      ? resolveDay(stored.versions, stored.days, date).blocks
      : [];
  } else {
    const version = versionInEffect(schedule.versions, weekday, date);
    reference = hasVersionOn(schedule.versions, date)
      ? {
          blocks: (version?.blocks ?? []).map((b) => ({
            start: b.startTime,
            end: b.endTime,
          })),
        }
      : null;
    current = stored
      ? (versionInEffect(stored.versions, weekday, date)?.blocks ?? [])
      : [];
  }
  const removesOnly =
    change.blocks.length < current.length &&
    change.blocks.every((b) =>
      current.some(
        (c) => c.startTime === b.startTime && c.endTime === b.endTime,
      ),
    );
  if (removesOnly || change.blocks.length === 0) {
    return { scheduleExtended: false };
  }
  const where = scope === "day" ? "an diesem Tag" : "an diesem Wochentag";
  if (!reference) {
    throw new UserError(
      `Für dieses Kind gibt es zu diesem Datum noch keinen Stundenplan. ${NEEDS_STUNDENPLAN} Bitte zuerst den Wochenstundenplan des Kindes eintragen.`,
    );
  }
  const windows = change.blocks.map(toWindow);
  let scheduleExtended = false;
  if (
    change.extendSchedule &&
    timeBeyond(windows, reference.blocks).length > 0
  ) {
    const blocks = scheduleCovering(reference.blocks, windows);
    await extendStundenplan(tx, { childId, date, weekday, scope }, blocks);
    reference = { blocks };
    scheduleExtended = true;
  }
  if (change.extendSchedule && scope === "from" && change.withDate) {
    const own = schedule.days.find((d) => d.date === date);
    const lessons = (own?.blocks ?? []).map((b) => ({
      start: b.startTime,
      end: b.endTime,
    }));
    if (
      lessons.length > 0 &&
      timeBeyond(windows, lessons).length > 0 &&
      !(await findChildDayStatus(childId, date, tx)).absent
    ) {
      const extended = scheduleCovering(lessons, windows);
      await setScheduleDay(
        {
          childId,
          date,
          blocks: extended.map((b) => ({ startTime: b.start, endTime: b.end })),
        },
        tx,
      );
      scheduleExtended = true;
    }
  }
  const beyond = timeBeyond(windows, reference.blocks);
  if (beyond.length > 0) {
    const plan = reference.blocks.length
      ? `(Stundenplan ${spanText(reference.blocks)})`
      : "– laut Stundenplan ist dann kein Unterricht";
    throw new UserError(
      `Die Zeit ${spanText(beyond)} liegt außerhalb des Stundenplans ${where} ${plan}. Bitte die Zeit kürzen oder den Stundenplan mit ändern.`,
    );
  }
  if (reference.blocks.length === 0) {
    throw new UserError(
      `Laut Stundenplan hat das Kind ${where} keinen Unterricht.`,
    );
  }
  return { scheduleExtended };
}

/**
 * Writes the extended Stundenplan of `assertWindowsFit`: the date's own for
 * "day", a version of the weekday from the date on for "from".
 */
async function extendStundenplan(
  tx: Db,
  at: { childId: string; date: string; weekday: number; scope: "day" | "from" },
  spans: Span[],
) {
  const { childId, date, weekday, scope } = at;
  const blocks = spans.map((s) => ({ startTime: s.start, endTime: s.end }));
  if (scope === "from") {
    await savePlanVersion({ childId, weekday, validFrom: date, blocks }, tx);
    return;
  }
  // Nothing is planned on a day the child is sick (setDaySchedule). Read in
  // the transaction, which holds the child's lock: no second connection.
  if ((await findChildDayStatus(childId, date, tx)).absent) {
    throw new UserError(
      "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar.",
    );
  }
  await setScheduleDay({ childId, date, blocks }, tx);
}

/** The child's plan in `range`, with `stored`, its Vertretungen there. */
async function loadPlan(
  tx: Db,
  childId: string,
  range: { from: Date; to: Date },
  stored: Awaited<ReturnType<typeof listVertretungenOfChild>>,
) {
  const [[schedule], assignments] = await Promise.all([
    loadScheduleSources([childId], range, tx),
    loadAssignmentSources({ childIds: [childId] }, range, tx),
  ]);
  return {
    schedule,
    assignments,
    vertretungen: stored.map((v) => ({
      ...toCoverVertretung(v),
      date: formatIsoDateUtc(v.date),
    })),
  };
}

/**
 * Runs `write`, a change of the child's plan in `scope`, and refuses it when
 * it changes what someone was planned to do with the child in a month they
 * have handed over to the teacher. `people`
 * are those the change names; whoever else is planned with the child is found
 * here. Runs in the transaction of the change, after the child's lock, so the
 * refusal rolls it back.
 */
async function keepingHandedOverMonths(
  tx: Db,
  childIds: string[],
  scope: { date: string } | { from: string },
  people: string[],
  write: () => Promise<void>,
) {
  const today = todayIsoBerlin();
  if (!reachesPastMonth(scope, today)) return write();
  const range =
    "date" in scope
      ? { from: isoToDate(scope.date), to: isoToDate(scope.date) }
      : { from: isoToDate(scope.from), to: isoToDate(today) };
  const load = () =>
    Promise.all(
      childIds.map(async (childId) =>
        loadPlan(
          tx,
          childId,
          range,
          await listVertretungenOfChild(childId, scope, tx),
        ),
      ),
    );

  const before = await load();
  // Everyone's locks at once, in their fixed order, also for several children.
  const months = await lockHandedOverMonths(
    [
      ...people,
      ...before.flatMap((plan) => [
        ...plan.assignments.map((a) => a.profileId),
        ...plan.vertretungen.map((v) => v.substituteProfileId),
      ]),
    ],
    range.from,
    tx,
  );
  await write();
  if (months.length === 0) return;
  const after = await load();
  const changed = new Set(
    before.flatMap((plan, i) =>
      changedHandedOverMonths(months, scope, plan, after[i]),
    ),
  );
  if (changed.size > 0) {
    throw new UserError(handedOverRefusal([...changed], scope));
  }
}

/** The child's Vertretungen in `scope` that cover nothing under its plan. */
async function emptyVertretungen(
  tx: Db,
  childId: string,
  scope: { date: string } | { from: string },
) {
  const stored = await listVertretungenOfChild(childId, scope, tx);
  if (stored.length === 0) return [];
  const range = { from: stored[0].date, to: stored[stored.length - 1].date };
  const plan = await loadPlan(tx, childId, range, stored);
  const empty = new Set(
    [...new Set(plan.vertretungen.map((v) => v.date))].flatMap((date) =>
      coverageOn(plan, date).coverers.flatMap((c) =>
        c.empty && c.vertretung ? [c.vertretung.id] : [],
      ),
    ),
  );
  return stored.filter((v) => empty.has(v.id));
}

/** Rolls a plan change back that empties Vertretungen; see `changePlan`. */
class EmptiesVertretungen extends Error {
  constructor(readonly emptied: EmptiedVertretung[]) {
    super("The plan change empties Vertretungen");
  }
}

/**
 * Writes a change of a child's Stundenplan or Zuweisung under the child's
 * lock (of several children: under all of theirs, so it is saved for all or
 * none). If it leaves Vertretungen in `scope` with nothing to cover that had
 * something before, nothing is saved unless the admin confirmed it, and the
 * answer names them. Refused when it changes a handed-over month
 * (keepingHandedOverMonths). A child deleted meanwhile is refused, and so is
 * each Schulbegleiter whose Zuweisung changes (`profileIds`: one, or two when
 * one replaces the other).
 */
async function changePlan(
  { childIds, profileIds = [] }: { childIds: string[]; profileIds?: string[] },
  scope: { date: string } | { from: string },
  confirmed: true | undefined,
  write: (tx: Db) => Promise<void>,
): Promise<{ success: true } | PlanChangeUnconfirmed> {
  try {
    await runInPlanTransaction(childIds, async (tx) => {
      for (const id of childIds) await assertChildStillExists(tx, id);
      if (profileIds.length > 0) await assertPeopleStillExist(tx, profileIds);
      const save = () =>
        keepingHandedOverMonths(tx, childIds, scope, profileIds, () =>
          write(tx),
        );
      if (confirmed) return save();
      const empty = async () => {
        const perChild = [];
        for (const id of childIds) {
          perChild.push(await emptyVertretungen(tx, id, scope));
        }
        return perChild.flat();
      };
      const before = new Set((await empty()).map((v) => v.id));
      await save();
      const emptied = (await empty()).filter((v) => !before.has(v.id));
      if (emptied.length > 0) {
        throw new EmptiesVertretungen(
          emptied.map((v) => ({
            date: formatIsoDateUtc(v.date),
            replacedName: v.replacedProfile.name,
            substituteName: v.substituteProfile.name,
          })),
        );
      }
    });
    return { success: true };
  } catch (error) {
    if (!(error instanceof EmptiesVertretungen)) throw error;
    return { success: false, emptied: error.emptied };
  }
}

const SELF_REPLACED = "Eine Schulbegleitung kann sich nicht selbst vertreten.";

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

// ----- Sick days -------------------------------------------------------------

const ABSENCE_NOT_FOUND =
  "Krankheitstag nicht gefunden. Bitte die Ansicht neu laden.";
// The same, in the Schulbegleiter's words: their screen calls it a
// Krankmeldung.
const SICK_REPORT_NOT_FOUND =
  "Krankmeldung nicht gefunden. Bitte die Ansicht neu laden.";
// The dialog showed an older version: the note was changed since.
const ABSENCE_NOTE_CHANGED_SINCE =
  "Die Notiz wurde inzwischen geändert. Bitte die Ansicht neu laden.";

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
 * Refuses a Zuweisung or Vertretung that names a Schulbegleiter who is gone,
 * for example deleted by another admin while the calendar was open (#449).
 * Call it in the transaction that writes it, after the child's lock and
 * before the plan's rows are touched: it locks each person's row for reading
 * (lockProfileForPlan), in a fixed order, so none can be deleted before the
 * write commits.
 */
async function assertPeopleStillExist(tx: Db, profileIds: string[]) {
  for (const profileId of [...new Set(profileIds)].sort()) {
    if (!(await lockProfileForPlan(profileId, tx))) {
      throw new UserError(PLANNED_PERSON_NOT_FOUND);
    }
  }
}

/**
 * The time a Schulbegleiter's weekly Zuweisung gives with a child on a date
 * that the date's own change of their Zuweisung leaves out (within the
 * date's Stundenplan). None when their Zuweisung is not changed that day.
 */
function regularTimeMissing(
  plan: { assignments: AssignmentSource[] },
  profileId: string,
  date: string,
  schedule: { blocks: Span[] } | null,
): Span[] {
  const sources = plan.assignments.filter((a) => a.profileId === profileId);
  const changed = sources.some((a) => a.days.some((d) => d.date === date));
  return weeklyTimeLeftOut(
    resolveAssignmentsOn(
      sources.map((a) => ({ ...a, days: [] })),
      date,
    ),
    changed ? resolveAssignmentsOn(sources, date) : null,
    schedule,
  );
}

export const ChildrenFacade = {
  async list() {
    return listChildren();
  },

  async getById(id: string) {
    return findChildById(id);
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

  /**
   * Sets one Schulbegleiter's Zuweisung with a child on a date: all their
   * windows of that date (none = not there).
   * - "day": that date only; other dates and the weekly versions stay.
   * - "from": that weekday in every week from the date on. The version in
   *   effect then keeps its other weekdays; later versions are replaced
   *   (`listAssignmentVersionsFrom` lists them first). The date may lie in
   *   the past, like that of the weekly Stundenplan, as long as nobody's
   *   handed-over month changes.
   * Dates changed for one day keep their own Zuweisung, except the date
   * itself.
   *
   * Only possible within the child's Stundenplan (assertWindowsFit); with
   * `extendSchedule` the Stundenplan is extended in the same scope and saved
   * together with the Zuweisung (`scheduleExtended` says whether it was).
   *
   * With `replace` ("Lea ersetzen"), another Schulbegleiter's windows in the
   * same scope are saved in the same transaction, after the same checks
   * (without extending the Stundenplan): both or neither, under both
   * profiles' locks, and the handed-over months and the emptied-Vertretung
   * question cover both. From a date, the replaced person's windows run
   * until their next version, which stays (insertAssignmentPlanVersion).
   */
  async changeAssignment(
    input: AssignmentChangeInput,
  ): Promise<
    { success: true; scheduleExtended: boolean } | PlanChangeUnconfirmed
  > {
    const parsed = AssignmentChangeSchema.parse(input);
    const { childId, profileId, date, replace } = parsed;
    // The Schulbegleiter whose windows change: the one assigned, and the one
    // they replace ("Ersetzen"), whose windows come shortened.
    const changes = [
      { profileId, blocks: parsed.blocks },
      ...(replace ? [replace] : []),
    ].map((c) => ({
      profileId: c.profileId,
      blocks: c.blocks.map(({ startTime, endTime }) => ({
        startTime,
        endTime,
      })),
    }));
    for (const c of changes) {
      logBusinessEvent("CHILD_ASSIGNED", {
        childId,
        profileId: c.profileId,
        date,
        scope: parsed.scope,
        windows: c.blocks.length,
      });
    }
    // Nothing is planned in the school holidays: no Zuweisung either.
    if ((await findChildDayStatus(childId, date)).holidays.length > 0) {
      throw new UserError(
        "Ferien – an diesem Tag ist keine Zuweisung möglich.",
      );
    }

    let scheduleExtended = false;
    const scope = parsed.scope === "day" ? { date } : { from: date };
    const change = await changePlan(
      { childIds: [childId], profileIds: changes.map((c) => c.profileId) },
      scope,
      parsed.confirmed,
      async (tx) => {
        for (const [i, { profileId, blocks }] of changes.entries()) {
          // Only the one assigned may extend the Stundenplan; the replaced
          // person's windows must fit the (possibly extended) Stundenplan.
          const primary = i === 0;
          const fit = await assertWindowsFit(tx, {
            childId,
            profileId,
            date,
            scope: parsed.scope,
            blocks,
            extendSchedule: primary ? parsed.extendSchedule : undefined,
            withDate: primary ? true : undefined,
          });
          if (primary) scheduleExtended = fit.scheduleExtended;
          if (parsed.scope === "day") {
            await setAssignmentDay({ childId, profileId, date, blocks }, tx);
            continue;
          }
          // The one assigned replaces their later versions; the one they
          // replace keeps theirs (a version runs until the next one).
          const save = primary
            ? saveAssignmentPlanVersion
            : insertAssignmentPlanVersion;
          await save(
            {
              childId,
              profileId,
              weekday: weekdayOfIso(date),
              validFrom: date,
              blocks,
            },
            tx,
          );
          // The change is made from this date: its own change goes with it.
          await deleteAssignmentDay(childId, profileId, date, tx);
        }
      },
    );
    if (!change.success) return change;
    return { success: true, scheduleExtended };
  },

  /** Drops a date's own Zuweisung: the weekly version applies again. */
  async resetAssignmentDay(
    childId: string,
    profileId: string,
    date: string,
    confirmed?: true,
  ) {
    const parsed = AssignmentDateSchema.parse({ childId, profileId, date });
    const scope = { date: parsed.date };
    return changePlan(
      { childIds: [parsed.childId], profileIds: [parsed.profileId] },
      scope,
      confirmed,
      async (tx) => {
        await deleteAssignmentDay(
          parsed.childId,
          parsed.profileId,
          parsed.date,
          tx,
        );
      },
    );
  },

  /**
   * What the Schulbegleiter's calendar needs to assign them from `date` on or
   * on that day: each child with a Stundenplan then, or with a Zuweisung of
   * theirs, with its lessons and their windows, per weekday of the weekly
   * plans in effect and for the date itself; the other children they could
   * be planned with by name only (`withoutStundenplan`). `later` are their
   * Zuweisung versions that start after the date.
   */
  async getPlanningChildren(
    profileId: string,
    date: string,
  ): Promise<PlanningChildren> {
    const parsed = PlanningDateSchema.parse({ profileId, date });
    const day = isoToDate(parsed.date);
    const [people, later] = await Promise.all([
      listChildrenForPlanning(parsed.profileId, day),
      listLaterAssignmentVersions(parsed.profileId, parsed.date),
    ]);
    const childIds = people.map((c) => c.id);
    const range = { from: day, to: day };
    const [schedules, assignments] = await Promise.all([
      loadScheduleSources(childIds, range),
      loadAssignmentSources({ childIds, profileId: parsed.profileId }, range),
    ]);
    const lessons = (blocks: { startTime: string; endTime: string }[]) =>
      blocks.map((b) => ({ start: b.startTime, end: b.endTime }));
    const windows = (
      blocks: { startTime: string | null; endTime: string | null }[],
    ) => blocks.map(toWindow);

    const children = people.flatMap((child) => {
      const schedule = schedules.find((s) => s.childId === child.id)!;
      const own = assignments.find((a) => a.childId === child.id);
      const week = Array.from({ length: 7 }, (_, weekday) => ({
        lessons: lessons(
          versionInEffect(schedule.versions, weekday, parsed.date)?.blocks ??
            [],
        ),
        windows: windows(
          versionInEffect(own?.versions ?? [], weekday, parsed.date)?.blocks ??
            [],
        ),
      }));
      const ownDay = resolveDay(
        own?.versions ?? [],
        own?.days ?? [],
        parsed.date,
      );
      const scheduleDay = resolveDay(
        schedule.versions,
        schedule.days,
        parsed.date,
      );
      const onDate = {
        lessons: lessons(scheduleDay.blocks),
        windows: windows(ownDay.blocks),
        changed: ownDay.source === "day",
        holiday: (child.school?.holidayPlan?.holidays.length ?? 0) > 0,
      };
      const relevant = [onDate, ...week].some(
        (d) => d.lessons.length > 0 || d.windows.length > 0,
      );
      return relevant || onDate.changed
        ? [
            {
              id: child.id,
              name: `${child.firstName} ${child.lastName}`,
              hasSchedule: hasStundenplan(scheduleDay),
              week,
              day: onDate,
            },
          ]
        : [];
    });
    const listed = new Set(children.map((c) => c.id));
    return {
      children,
      withoutStundenplan: people
        .filter((c) => !listed.has(c.id))
        .map((c) => ({ id: c.id, name: `${c.firstName} ${c.lastName}` })),
      later: later.map((v) => ({
        childId: v.childId,
        weekday: v.weekday,
        validFrom: formatIsoDateUtc(v.validFrom),
      })),
    };
  },

  /**
   * Saves changes of a Schulbegleiter's weekly schedule, valid from
   * `validFrom`: per child and weekday all their windows (none = no longer
   * there). All of it is saved or nothing, under the locks of every child in
   * it. Each window follows the rules of `changeAssignment` for "from"
   * (`extendSchedule` per child and weekday), only that dates changed for
   * one day keep their own Zuweisung, `validFrom` included, and that it may
   * start in the holidays. What is not named stays
   * as it is, so a Zuweisung another admin added meanwhile is kept.
   */
  async saveSchoolAssistantWeeklyPlan(input: SchoolAssistantWeeklyPlanInput) {
    const { profileId, validFrom, confirmed, changes } =
      SchoolAssistantWeeklyPlanSchema.parse(input);
    const childIds = [...new Set(changes.map((c) => c.childId))].sort();
    for (const childId of childIds) {
      const own = changes.filter((c) => c.childId === childId);
      logBusinessEvent("CHILD_ASSIGNED", {
        childId,
        profileId,
        date: validFrom,
        scope: "from",
        windows: own.reduce((n, c) => n + c.blocks.length, 0),
      });
    }
    return changePlan(
      { childIds, profileIds: [profileId] },
      { from: validFrom },
      confirmed,
      async (tx) => {
        const names = await listChildNames(childIds, tx);
        for (const { childId, weekday, blocks, extendSchedule } of changes) {
          const plan = { childId, profileId, weekday, blocks };
          try {
            await assertWindowsFit(tx, {
              ...plan,
              date: validFrom,
              scope: "from",
              extendSchedule,
            });
          } catch (error) {
            // With several children and days, say which one is meant.
            if (!(error instanceof UserError)) throw error;
            throw new UserError(
              `${names.get(childId)}, ${WEEKDAYS_LONG[weekday]}: ${error.message}`,
            );
          }
          await saveAssignmentPlanVersion({ ...plan, validFrom }, tx);
        }
      },
    );
  },

  /**
   * Start dates of the Zuweisung versions a change from `date` replaces: those
   * of the date's weekday.
   */
  async listAssignmentVersionsFrom(
    childId: string,
    profileId: string,
    date: string,
  ) {
    const parsed = AssignmentDateSchema.parse({ childId, profileId, date });
    const rows = await listAssignmentPlanVersionsFrom(
      parsed.childId,
      parsed.profileId,
      weekdayOfIso(parsed.date),
      parsed.date,
    );
    return rows.map((r) => formatIsoDateUtc(r.validFrom));
  },

  // ---------------------------------------------------------------------
  // Stundenplan: weekly plan versions ("gültig ab") + per-date overrides.
  // Every reader resolves a date through `@/lib/schedule`.

  /** Plan versions and day overrides (in range, if given) per child. */
  async getScheduleSources(
    childIds: string[],
    range?: { from: Date; to: Date },
  ) {
    return loadScheduleSources(childIds, range);
  },

  /** Concrete Stundenplan blocks per child and date (inclusive range). */
  async getDatedSchedule(childIds: string[], from: Date, to: Date) {
    const sources = await loadScheduleSources(childIds, { from, to });
    return resolveRange(sources, formatIsoDateUtc(from), formatIsoDateUtc(to));
  },

  /**
   * Weekday and start date of the versions from `validFrom` on. A save from
   * then replaces those of the weekdays it changes.
   */
  async listPlanVersionsFrom(childId: string, validFrom: string) {
    const rows = await listPlanVersionsFrom(childId, validFrom);
    return rows.map((r) => ({
      weekday: r.weekday,
      validFrom: formatIsoDateUtc(r.validFrom),
    }));
  },

  /**
   * Saves the weekly Stundenplan valid from `validFrom`. Only the weekdays
   * whose blocks differ from those in effect on that date get a new version,
   * which replaces their versions starting on or after it: a change of the
   * Monday leaves a change planned for the Tuesday alone. A child without a
   * Stundenplan on that date gets one for every weekday, so a weekday without
   * blocks means no school. Past weeks keep their plan; dates changed
   * individually keep their own Stundenplan. `validFrom` may lie in the past, as
   * long as nobody's handed-over month changes (keepingHandedOverMonths).
   */
  async saveWeeklyPlan(input: WeeklyPlanInput) {
    const parsed = WeeklyPlanSchema.parse(input);
    const { childId, validFrom, weekdays, confirmed } = parsed;
    return changePlan(
      { childIds: [childId] },
      { from: validFrom },
      confirmed,
      async (tx) => {
        const [{ versions }] = await loadScheduleSources(
          [childId],
          undefined,
          tx,
        );
        const first = !hasVersionOn(versions, validFrom);
        for (let weekday = 0; weekday < 7; weekday++) {
          if (!first && weekdays && !weekdays.includes(weekday)) continue;
          const blocks = parsed.blocks
            .filter((b) => b.weekday === weekday)
            .map(({ startTime, endTime }) => ({ startTime, endTime }));
          const current = versionInEffect(versions, weekday, validFrom);
          if (!first && sameBlocks(blocks, current?.blocks ?? [])) continue;
          await savePlanVersion({ childId, weekday, validFrom, blocks }, tx);
        }
      },
    );
  },

  /**
   * Replaces the Stundenplan of one date; other dates stay unchanged. Refused
   * on a day the child is sick or in its school's holidays.
   */
  async setDaySchedule(input: DayScheduleInput) {
    const parsed = DayScheduleSchema.parse(input);
    // Nothing is planned on a day the child is sick or in the school
    // holidays: the calendar hides the Stundenplan there, so it is not
    // changed either. Deleting the sick day unlocks it again.
    const status = await findChildDayStatus(parsed.childId, parsed.date);
    if (status.absent) {
      throw new UserError(
        "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar.",
      );
    }
    if (status.holidays.length > 0) {
      throw new UserError(
        "Ferien – der Stundenplan ist an diesem Tag nicht änderbar.",
      );
    }
    const { childId, date, blocks, confirmed } = parsed;
    return changePlan(
      { childIds: [childId] },
      { date },
      confirmed,
      async (tx) => {
        await setScheduleDay({ childId, date, blocks }, tx);
      },
    );
  },

  /** Drops a date's own Stundenplan: the weekly plan applies again. */
  async resetDaySchedule(childId: string, date: string, confirmed?: true) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new UserError("Ungültiges Datum.");
    }
    return changePlan(
      { childIds: [childId] },
      { date },
      confirmed,
      async (tx) => {
        await deleteScheduleDay(childId, date, tx);
      },
    );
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

  /**
   * Books a substitute for a Schulbegleiter assigned to the child on a date
   * (being sick is the usual reason): for all of their time that day, or with
   * times for a part of it. See `assertVertretungFits` for what is refused.
   * With `times`, one Vertretung for each, all in one transaction: if one
   * is refused, none is saved (review 2026-12-24, "Die ganze Zeit" for
   * someone covered in part).
   */
  async createVertretung(input: VertretungInput) {
    const { times, ...parsed } = VertretungSchema.parse(input);
    if (parsed.replacedProfileId === parsed.substituteProfileId) {
      throw new UserError(SELF_REPLACED);
    }
    const each = times ? times.map((t) => ({ ...parsed, ...t })) : [parsed];
    const crossing = each.find((v, i) =>
      each.slice(0, i).some((w) => windowsOverlap(toWindow(v), toWindow(w))),
    );
    if (crossing) {
      throw new UserError(
        `Die Zeit ${crossing.startTime}–${crossing.endTime} überschneidet sich mit einer anderen Zeit dieser Vertretung.`,
      );
    }
    await runInChildTransaction(parsed.childId, async (tx) => {
      await assertChildStillExists(tx, parsed.childId);
      await assertPeopleStillExist(tx, [
        parsed.replacedProfileId,
        parsed.substituteProfileId,
      ]);
      for (const v of each) await assertVertretungFits(tx, v);
      await keepingHandedOverMonths(
        tx,
        [parsed.childId],
        { date: parsed.date },
        [parsed.replacedProfileId, parsed.substituteProfileId],
        async () => {
          for (const v of each) {
            await createVertretung({ ...v, date: isoToDate(v.date) }, tx);
          }
        },
      );
    });
  },

  /**
   * Changes who covers a Vertretung, or when. Unchanged times are not checked
   * again: another substitute can be named even when the plan has changed
   * since.
   */
  async updateVertretung(id: string, input: UpdateVertretungInput) {
    const parsed = UpdateVertretungSchema.parse(input);
    const childId = (await findVertretung(id))?.childId;
    if (!childId) throw new UserError(VERTRETUNG_NOT_FOUND);
    await runInChildTransaction(childId, async (tx) => {
      await assertPeopleStillExist(tx, [parsed.substituteProfileId]);
      const stored = await findVertretung(id, tx);
      if (!stored) throw new UserError(VERTRETUNG_NOT_FOUND);
      if (stored.replacedProfileId === parsed.substituteProfileId) {
        throw new UserError(SELF_REPLACED);
      }
      if (
        stored.startTime !== parsed.startTime ||
        stored.endTime !== parsed.endTime
      ) {
        await assertVertretungFits(tx, {
          id,
          childId,
          date: formatIsoDateUtc(stored.date),
          replacedProfileId: stored.replacedProfileId,
          startTime: parsed.startTime,
          endTime: parsed.endTime,
        });
      }
      await keepingHandedOverMonths(
        tx,
        [childId],
        { date: formatIsoDateUtc(stored.date) },
        [parsed.substituteProfileId],
        async () => {
          if (!(await updateVertretung(id, parsed, tx))) {
            throw new UserError(VERTRETUNG_NOT_FOUND);
          }
        },
      );
    });
  },

  /** One deleted meanwhile is refused (#449). Under the child's lock, as a change is. */
  async deleteVertretung(id: string) {
    const stored = await findVertretung(id);
    if (!stored) throw new UserError(VERTRETUNG_NOT_FOUND);
    const { childId } = stored;
    const scope = { date: formatIsoDateUtc(stored.date) };
    await runInChildTransaction(childId, (tx) =>
      keepingHandedOverMonths(tx, [childId], scope, [], async () => {
        if (!(await deleteVertretung(id, tx))) {
          throw new UserError(VERTRETUNG_NOT_FOUND);
        }
      }),
    );
  },

  /**
   * The children a Schulbegleiter works with in [from, to): those assigned
   * on a date of it (a Zuweisung window of the version in effect, or of the
   * date's own change), and those they only cover as substitute, planned or
   * reported by themselves (`reported`: their entry is the only record). For
   * a child they are not regularly assigned to, so only as substitute or by a
   * Zuweisung of single days, `limitedDays` holds those dates: they get
   * nothing beyond what these days need (the Stundenplan only of a date they
   * are assigned on; absences, without the reason, and holidays only on those
   * dates).
   * `assignedChildIdsByDate` lists the assigned children of each date. Each
   * planned Vertretung comes with the time it covers (`spans`, by Stundenplan
   * block); none = the time is not known. A Vertretung the plan has left with
   * nothing to cover is not listed (decided 2026-12-24).
   */
  async getAssignedChildrenForUser(userId: string, from: Date, to: Date) {
    const lastDay = new Date(to.getTime() - 24 * 60 * 60 * 1000);
    const [sources, stored, reportedEntries] = await Promise.all([
      loadAssignmentSources({ userId }, { from, to: lastDay }),
      listVertretungenForUserAsSubstitute(userId, from, to),
      listReportedVertretungen({ userId }, from, lastDay),
    ]);
    const reported = reportedEntries.flatMap(({ child, childId, ...entry }) =>
      child && childId ? [{ ...entry, child, childId }] : [],
    );

    const coveredChildIds = [...new Set(stored.map((v) => v.childId))];
    const [schedules, teams] = await Promise.all([
      loadScheduleSources(coveredChildIds, { from, to: lastDay }),
      loadAssignmentSources(
        { childIds: coveredChildIds },
        { from, to: lastDay },
      ),
    ]);
    // A Vertretung that a plan change left with nothing to cover is left
    // out: the substitute has nothing to do that day. It stays in the
    // admin's calendar until an admin deletes it.
    const covering = stored.flatMap((v) => {
      const date = formatIsoDateUtc(v.date);
      const day = coverageOn(
        {
          schedule: schedules.find((s) => s.childId === v.childId)!,
          assignments: teams.filter((t) => t.childId === v.childId),
          vertretungen: [{ ...toCoverVertretung(v), date }],
        },
        date,
      );
      const coverer = day.coverers.find((c) => c.vertretung);
      if (coverer?.empty) return [];
      return [
        {
          v,
          day: `${v.childId}|${date}`,
          schedule: day.schedule,
          spans: coverer?.spans ?? [],
        },
      ];
    });
    // Someone who covers two people of a child at the same time is there
    // once: a later Vertretung of the day keeps only the time the earlier
    // ones don't have, and goes when nothing is left of it. Those with a
    // known time come first, so one without says nothing more.
    const timeOfDay = new Map<string, Span[]>();
    const vertretungen = [
      ...covering.filter((c) => c.spans.length > 0),
      ...covering.filter((c) => c.spans.length === 0),
    ]
      .flatMap(({ v, day, schedule, spans }) => {
        const earlier = timeOfDay.get(day);
        const left = earlier ? subtractSpans(spans, earlier) : spans;
        if (earlier && left.length === 0) return [];
        timeOfDay.set(day, [...(earlier ?? []), ...spans]);
        return [{ ...v, spans: splitByBlocks(left, schedule) }];
      })
      .sort((a, b) => a.date.getTime() - b.date.getTime());

    const assignedChildIdsByDate: Record<string, string[]> = {};
    const slots = resolveAssignmentRange(
      sources,
      formatIsoDateUtc(from),
      formatIsoDateUtc(lastDay),
    );
    for (const slot of slots) {
      const ids = (assignedChildIdsByDate[slot.date] ??= []);
      if (!ids.includes(slot.childId)) ids.push(slot.childId);
    }
    const assignedIds = new Set(slots.map((s) => s.childId));
    // The regular team: a weekly Zuweisung applies on a date of the range.
    const regularIds = new Set(
      slots.filter((s) => s.source === "plan").map((s) => s.childId),
    );

    const children = await listChildrenForSchoolAssistantApp([...assignedIds]);
    const seen = new Set(assignedIds);
    const limitedDays = new Map<string, Set<string>>();
    const limitTo = (childId: string, date: string) => {
      if (regularIds.has(childId)) return;
      const days = limitedDays.get(childId) ?? new Set<string>();
      limitedDays.set(childId, days.add(date));
    };
    for (const slot of slots) limitTo(slot.childId, slot.date);
    for (const v of [...vertretungen, ...reported]) {
      if (!seen.has(v.childId)) {
        seen.add(v.childId);
        children.push(v.child);
      }
      limitTo(v.childId, formatIsoDateUtc(v.date));
    }

    return {
      children,
      vertretungen,
      reported,
      limitedDays,
      assignedChildIdsByDate,
    };
  },

  /**
   * The children a Schulbegleiter sees on a day (UTC midnight): those they
   * support with a Zuweisung in the week of the day, on any weekday of it,
   * and those they cover that day by a Vertretung they see (planned, with
   * time left to cover, or reported by themselves once an admin has checked
   * its match). Indirect service for one of them is saved at once, by the
   * child's id (createTimesheetEvent), or by name once the Schulbegleiter
   * has confirmed the child (createIndirectEventByName); for any other child
   * it goes by name to the admins (decided 2026-12-24). The entry form asks
   * about the same children; the Vertretung route works out the same set on
   * its own (ownChildrenNamed in the vertretung-requests facade).
   */
  async childrenSeenOnDay(userId: string, day: Date) {
    const monday = addDays(day, -weekdayIndex(day));
    const { children, vertretungen, reported, assignedChildIdsByDate } =
      await ChildrenFacade.getAssignedChildrenForUser(
        userId,
        monday,
        addDays(monday, 7),
      );
    const date = formatIsoDateUtc(day);
    const seen = new Set([
      ...Object.values(assignedChildIdsByDate).flat(),
      ...[...vertretungen, ...reported]
        .filter((v) => formatIsoDateUtc(v.date) === date)
        .map((v) => v.childId),
    ]);
    return children.filter((child) => seen.has(child.id));
  },

  /**
   * The user's assigned children of each date in the week of `date`, with
   * their Stundenplan on those dates and their schools' holidays in the week:
   * what the entry form needs for a date the start page has not loaded.
   */
  async getOwnChildrenInWeekOf(userId: string, date: Date) {
    const monday = addDays(date, -weekdayIndex(date));
    const sunday = addDays(monday, 6);
    const { children, assignedChildIdsByDate } =
      await ChildrenFacade.getAssignedChildrenForUser(
        userId,
        monday,
        addDays(monday, 7),
      );
    const ids = [...new Set(Object.values(assignedChildIdsByDate).flat())];
    const [schedules, holidays] = await Promise.all([
      ChildrenFacade.getDatedSchedule(ids, monday, sunday),
      listSchoolHolidaysOfChildren(ids, monday, sunday),
    ]);
    return {
      children: children.filter((c) => ids.includes(c.id)),
      assignedChildIdsByDate,
      schedules: schedules.filter((b) =>
        assignedChildIdsByDate[b.date]?.includes(b.childId),
      ),
      holidays,
    };
  },

  /**
   * Cross-feature access guard: verifies that every childId in the list is
   * either assigned to userId on that date (a Zuweisung window of the
   * version in effect, or of the date's own change) OR covered by a
   * Vertretung for that specific date, planned or reported by the user
   * themselves. Throws if any child is uncovered.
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
    const dateOnly = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
    const sources = await loadAssignmentSources(
      { userId, childIds },
      { from: dateOnly, to: dateOnly },
    );
    const coveredByAssignment = new Set(
      resolveAssignmentsOn(sources, formatIsoDateUtc(dateOnly)).map(
        (s) => s.childId,
      ),
    );

    const uncovered = childIds.filter((id) => !coveredByAssignment.has(id));
    if (uncovered.length === 0) return;

    const coveredByVertretung = await getVertretungCoverage(
      userId,
      uncovered,
      dateOnly,
    );

    const stillUncovered = uncovered.filter(
      (id) => !coveredByVertretung.has(id),
    );
    if (stillUncovered.length > 0) {
      throw new UserError(CHILD_NOT_ASSIGNED);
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
      withdrawals: versions.map((v): RestoreWithdrawal => ({
        id: v.id,
        userName: v.user.name,
        date: formatIsoDateUtc(v.date),
        startTime: v.startTime,
        endTime: v.endTime,
        confirmed: v.signatureKey !== null,
        isCorrection: v.replacesEventId !== null,
      })),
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
      if (isOpenCorrection(event)) {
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

  /** Work and indirect entries of a child's calendar in a range. */
  async listCalendarEntriesForChildInRange(
    childId: string,
    from: Date,
    to: Date,
  ) {
    return listCalendarEntriesForChildInRange(childId, from, to);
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

  /**
   * The children a Schulbegleiter works with in a range (inclusive), assigned
   * on a date of it or covered by a Vertretung in it, and when: `days` has
   * each of those dates with the time planned for them (by Stundenplan
   * block), `replaced` when Vertretungen take over all of it, `timeUnknown`
   * when the child has no Stundenplan to say when, the child's `lessons`
   * that date, and `regular`: the time their weekly Zuweisung gives that a
   * change for that day took away (shown as a ghost to add back; a date
   * with only that is listed too). `reported` are the
   * Vertretungen reported for the children. The children in `alsoChildIds`
   * (those of the Schulbegleiter's entries) come back in any case, without
   * days when nothing was planned with them. For the admin's Schulbegleiter
   * calendar (use case get-school-assistant-week).
   */
  async getChildrenPlanForSchoolAssistant(
    profileId: string,
    from: Date,
    to: Date,
    alsoChildIds: string[] = [],
  ) {
    const range = { from, to };
    const candidates = await listChildrenPlanForProfile(
      profileId,
      from,
      to,
      alsoChildIds,
    );
    const childIds = candidates.map((c) => c.id);
    const [schedules, assignments, reported] = await Promise.all([
      loadScheduleSources(childIds, range),
      loadAssignmentSources({ childIds }, range),
      listReportedVertretungen({ childIds }, from, to),
    ]);
    const dates = eachIsoDate(formatIsoDateUtc(from), formatIsoDateUtc(to));

    const children = candidates.flatMap(({ vertretungen, ...child }) => {
      const plan = {
        schedule: schedules.find((s) => s.childId === child.id)!,
        assignments: assignments.filter((a) => a.childId === child.id),
        vertretungen: vertretungen.map((v) => ({
          ...toCoverVertretung(v),
          date: formatIsoDateUtc(v.date),
        })),
      };
      const days = dates.flatMap((date) => {
        const { coverers, schedule } = coverageOn(plan, date);
        const own = coverers.filter((c) => c.profileId === profileId);
        const regular = regularTimeMissing(plan, profileId, date, schedule);
        if (own.length === 0 && regular.length === 0) return [];
        const planned = timeOfPerson(own, schedule);
        const replaced = own.length > 0 && own.every((c) => c.replaced);
        const timeUnknown = own.some((c) => c.timeUnknown);
        // A Zuweisung that meets no lesson that date plans nothing, and
        // neither does a Vertretung left with nothing to cover (coverDay
        // gives it no time): no day, so no note either; unless a change for
        // that day took away their weekly time.
        if (
          planned.length === 0 &&
          !replaced &&
          !timeUnknown &&
          regular.length === 0
        ) {
          return [];
        }
        return [
          {
            date,
            planned,
            replaced,
            timeUnknown,
            lessons: schedule?.blocks ?? [],
            regular,
          },
        ];
      });
      return days.length > 0 || alsoChildIds.includes(child.id)
        ? [{ ...child, days }]
        : [];
    });
    return { children, reported };
  },

  /**
   * When each Schulbegleiter is planned with another child than `childId`
   * on `date` ("Wer springt ein?" offers the free ones first): by the same
   * rules as the calendars (`coverageOn`, `timeOfPerson`), one item per
   * span, without times where that child has no Stundenplan. Left out: the
   * child itself, children sick or on a school holiday that date (nothing
   * is planned with them), time taken over by a Vertretung and Vertretungen
   * with nothing to cover. Only the person, the other child's name and the
   * times: no notes, and nothing about who is sick.
   */
  async listBusyTimes(
    date: string,
    exceptChildId: string,
  ): Promise<BusyTime[]> {
    const day = isoToDate(date);
    const range = { from: day, to: day };
    const [assignments, vertretungen] = await Promise.all([
      loadAssignmentSources({}, range),
      listVertretungenOnDate({ date }),
    ]);
    const childIds = [
      ...new Set([
        ...assignments.map((a) => a.childId),
        ...vertretungen.map((v) => v.childId),
      ]),
    ]
      .filter((id) => id !== exceptChildId)
      .sort();
    const [schedules, children] = await Promise.all([
      loadScheduleSources(childIds, range),
      listChildrenOffOnDate(childIds, date),
    ]);
    const out: BusyTime[] = [];
    for (const child of children) {
      if (child.off) continue;
      const { coverers, schedule } = coverageOn(
        {
          schedule: schedules.find((s) => s.childId === child.id)!,
          assignments: assignments.filter((a) => a.childId === child.id),
          vertretungen: vertretungen
            .filter((v) => v.childId === child.id)
            .map((v) => ({ ...toCoverVertretung(v), date })),
        },
        date,
      );
      for (const profileId of new Set(coverers.map((c) => c.profileId))) {
        const own = coverers.filter((c) => c.profileId === profileId);
        const spans = timeOfPerson(own, schedule);
        for (const s of spans) {
          out.push({
            profileId,
            childName: child.name,
            start: s.start,
            end: s.end,
          });
        }
        if (
          spans.length === 0 &&
          own.some((c) => c.timeUnknown && !c.replaced)
        ) {
          out.push({
            profileId,
            childName: child.name,
            start: null,
            end: null,
          });
        }
      }
    }
    return out.sort(
      (a, b) =>
        a.profileId.localeCompare(b.profileId) ||
        (a.start ?? "").localeCompare(b.start ?? "") ||
        a.childName.localeCompare(b.childName, "de"),
    );
  },

  /**
   * One date of the child's plan (see SerializedChildDay), for the
   * Schulbegleiter calendar's tap-to-place; who is reported sick comes from
   * the use case get-child-day. Only the plan: names, times, whether the
   * child is sick or on holiday, no notes.
   */
  async getChildDayPlan(
    childId: string,
    date: string,
  ): Promise<Omit<SerializedChildDay, "sickUserIds">> {
    const day = isoToDate(date);
    const range = { from: day, to: day };
    const [names, [schedule], sources, vertretungen, status] =
      await Promise.all([
        listChildNames([childId]),
        loadScheduleSources([childId], range),
        loadAssignmentSources({ childIds: [childId] }, range),
        listVertretungenOnDate({ date, childId }),
        findChildDayStatus(childId, date),
      ]);
    const childName = names.get(childId);
    if (!childName) throw new UserError(CHILD_NOT_FOUND);
    const resolved = resolveDay(schedule.versions, schedule.days, date);
    return {
      childId,
      childName,
      blocks: resolved.blocks,
      weeklyBlocks:
        resolved.source === "day"
          ? weeklyBlocksOn(schedule.versions, date)
          : null,
      hasPlan: hasStundenplan(resolved),
      lessons: formLessons(schedule.versions, { date, ...resolved }),
      assignments: assignmentsOn(sources, date),
      weeklyAssignments: weeklyAssignmentsOn(sources, date),
      vertretungen: vertretungen.map(serializeVertretung),
      absent: status.absent,
      holiday: status.holidays.length > 0,
    };
  },

  /**
   * The accounts of everyone who covers the child in a range (inclusive):
   * its Schulbegleiter assigned on a date of it and the substitutes of its
   * Vertretungen then. Profiles without an account yet are left out.
   */
  async listCovererUserIds(childId: string, from: Date, to: Date) {
    const [assignmentSources, { substituteUserIds }] = await Promise.all([
      loadAssignmentSources({ childIds: [childId] }, { from, to }),
      listChildCovererAccounts(childId, from, to),
    ]);
    // Only who is assigned on a date of the range.
    const assignedProfiles = new Set(
      resolveAssignmentRange(
        assignmentSources,
        formatIsoDateUtc(from),
        formatIsoDateUtc(to),
      ).map((s) => s.profileId),
    );
    const assignedUserIds = assignmentSources
      .filter((s) => assignedProfiles.has(s.profileId))
      .map((s) => s.userId);
    return [
      ...new Set(
        [...assignedUserIds, ...substituteUserIds].filter(
          (id): id is string => id !== null,
        ),
      ),
    ];
  },
};
