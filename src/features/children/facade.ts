import "server-only";

import {
  AbsenceSchema,
  AssignmentChangeSchema,
  AssignmentDateSchema,
  CreateChildSchema,
  WeeklyPlanSchema,
  DayScheduleSchema,
  UpdateChildSchema,
  ReplacedProfileIdSchema,
  UpdateVertretungSchema,
  VertretungSchema,
  type AbsenceInput,
  type AssignmentChangeInput,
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
} from "./schemas";
import { logBusinessEvent, logger } from "@/lib/logger";
import type { AuditActor } from "@/lib/audit";
import type { Event } from "@/generated/prisma";
import {
  createChild,
  createVertretungBlocks,
  deleteAbsenceById,
  deleteChildById,
  deleteVertretungByChildAndDate,
  updateVertretungSubstituteForDate,
  childExists,
  findAbsenceById,
  findAbsenceByIdAndCreator,
  findChildById,
  loadAssignmentSources,
  listChildrenForSchoolAssistantApp,
  getVertretungCoverage,
  listAbsencesForChild,
  listAbsencesForChildrenInRange,
  listChildren,
  listVertretungenForUserAsSubstitute,
  listWorkEventsForChild,
  getEventDateBoundsForChild,
  listVertretungRowsForSync,
  replaceVertretungBlocks,
  loadScheduleSources,
  savePlanVersion,
  listPlanVersionsFrom,
  listAssignmentPlanVersionsFrom,
  saveAssignmentPlanVersion,
  setAssignmentDay,
  deleteAssignmentDay,
  setScheduleDay,
  deleteScheduleDay,
  findChildDayStatus,
  listCalendarEntriesForChildInRange,
  listChildCovererAccounts,
  listChildrenPlanForProfile,
  updateChild,
  upsertAbsence,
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
  findOverlappingEntries,
  listOpenCorrectionsOf,
  listOtherLiveVersions,
  runInChildTransaction,
  runInEntryTransaction,
  takeBackCorrectionRows,
  type CorrectionWithdrawal,
  type Db,
} from "./services";
import { UserError } from "@/lib/action-result";
import { parseValidIsoDate } from "@/lib/iso-date";
import { formatIsoDateUtc } from "@/lib/utils";
import { END_NOT_AFTER_START_ERROR, endsAfterStart } from "@/lib/time-schema";
import type { RestoreWithdrawal } from "./restore-question";
import { overlapRefusal, type EntrySlot } from "@/lib/entry-overlap";
import { parseIsoDate, todayIsoBerlin } from "@/lib/dates";
import { isBilledEntryType } from "./billed-entries";
import {
  hasStundenplan,
  planForDate,
  resolveDay,
  resolveRange,
  resolveRangeDays,
  weekdayOfIso,
  type DayOverride,
} from "@/lib/schedule";
import {
  fitToSchedule,
  resolveAssignmentRange,
  resolveAssignmentsOn,
  vertretungSpans,
  WHOLE_DAY,
} from "@/lib/assignments";
import type { Span } from "@/lib/calendar-fill";

const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/**
 * Re-computes the times of a child's Vertretungen after its Stundenplan or a
 * Zuweisung changed — for the given dates, or for every date from `from`.
 * A Vertretung for one Schulbegleiter covers their Zuweisung within the
 * Stundenplan of its date (`vertretungSpans`); an older one without a
 * replaced Schulbegleiter covers the whole Stundenplan. Each Vertretung
 * (replaced Schulbegleiter + substitute) keeps its own rows. Only dates
 * whose times change are rewritten. A Vertretung that would cover nothing
 * now keeps its times: it stays recorded.
 */
async function syncVertretungen(
  childId: string,
  scope: { dates: string[] } | { from: string },
) {
  const rows = await listVertretungRowsForSync(childId, scope);
  if (rows.length === 0) return;

  type Group = {
    replacedProfileId: string | null;
    substituteProfileId: string;
    times: Span[];
  };
  const byDate = new Map<string, Map<string, Group>>();
  for (const r of rows) {
    const iso = formatIsoDateUtc(r.date);
    const groups = byDate.get(iso) ?? new Map<string, Group>();
    const key = `${r.replacedProfileId ?? ""}|${r.substituteProfileId}`;
    const group = groups.get(key) ?? {
      replacedProfileId: r.replacedProfileId,
      substituteProfileId: r.substituteProfileId,
      times: [],
    };
    group.times.push({ start: r.startTime, end: r.endTime });
    groups.set(key, group);
    byDate.set(iso, groups);
  }

  const [schedule] = await loadScheduleSources([childId]);
  const dayMap = new Map<string, DayOverride>(
    schedule.days.map((d) => [d.date, d]),
  );
  const assignments = rows.some((r) => r.replacedProfileId)
    ? await loadAssignmentSources({ childIds: [childId] })
    : [];
  const sameTimes = (a: Span[], b: Span[]) =>
    a.length === b.length &&
    a.every((x, i) => x.start === b[i].start && x.end === b[i].end);

  const dates: Date[] = [];
  const replacement: {
    substituteProfileId: string;
    replacedProfileId: string | null;
    date: Date;
    startTime: string;
    endTime: string;
  }[] = [];
  for (const [iso, groups] of byDate) {
    const day = resolveDay(schedule.versions, dayMap, iso);
    const blocks = day.blocks.map((b) => ({
      start: b.startTime,
      end: b.endTime,
    }));
    const onDate = assignments.length
      ? resolveAssignmentsOn(assignments, iso)
      : [];
    let changed = false;
    const next: typeof replacement = [];
    for (const g of groups.values()) {
      const wanted = g.replacedProfileId
        ? vertretungSpans(
            onDate.filter((s) => s.profileId === g.replacedProfileId),
            hasStundenplan(day) ? { blocks } : null,
          )
        : blocks;
      const times = wanted.length > 0 ? wanted : g.times;
      if (!sameTimes(times, g.times)) changed = true;
      for (const t of times) {
        next.push({
          substituteProfileId: g.substituteProfileId,
          replacedProfileId: g.replacedProfileId,
          date: isoToDate(iso),
          startTime: t.start,
          endTime: t.end,
        });
      }
    }
    if (!changed) continue;
    dates.push(isoToDate(iso));
    replacement.push(...next);
  }
  if (dates.length === 0) return;

  await replaceVertretungBlocks(childId, dates, replacement);
}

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
 * (#412). Call it in the transaction that writes, after the child's lock.
 */
async function assertNoOverlappingEntry(tx: Db, slot: EntrySlot) {
  const [existing] = await findOverlappingEntries(slot, tx);
  if (existing) throw new UserError(overlapRefusal(existing, "admin"));
}

// ----- Withdrawing a correction ("Korrektur zurücknehmen", "Ablehnen") ------

const CANNOT_TAKE_BACK = "Die Korrektur kann nicht zurückgenommen werden:";
const CANNOT_REJECT = "Die Korrektur kann nicht abgelehnt werden:";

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
): Promise<{ predecessor: Event } | { refusal: string }> {
  if (!correction) return { refusal: "Eintrag nicht gefunden." };
  const refuse = (why: string) => ({ refusal: `${cannot} ${why}` });
  if (correction.deleted) return refuse("Sie ist gelöscht.");
  if (correction.signatureKey) {
    return refuse("Die Schulbegleitung hat sie schon bestätigt.");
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
  if (!correction.childId) return refuse("Sie gehört zu keinem Kind.");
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
    return refuse(
      "Für die Zeit des ursprünglichen Eintrags gibt es bereits einen anderen Eintrag. Bitte zuerst klären.",
    );
  }
  return { predecessor };
}

/**
 * Withdraws a correction and brings back the signed entry it replaced, with
 * its signature (checkCorrectionTakeBack, takeBackCorrectionRows), in one
 * transaction that locks the child first (runInEntryTransaction): the checks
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
    const check = await checkCorrectionTakeBack(correction, tx, cannot);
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

  async delete(id: string) {
    await deleteChildById(id);
  },

  /**
   * Sets one Schulbegleiter's Zuweisung with a child on a date: all their
   * windows of that date (none = not there).
   * - "day": that date only; other dates and the weekly versions stay.
   * - "from": that weekday in every week from the date on. The version in
   *   effect then keeps its other weekdays; later versions are replaced
   *   (`listAssignmentVersionsFrom` lists them first). Not in the past,
   *   like the weekly Stundenplan: that would rewrite weeks already worked.
   * Dates changed for one day keep their own Zuweisung, except the date
   * itself.
   *
   * Windows are checked against the child's Stundenplan: of the date
   * ("day"), or of that weekday in the weekly plan in effect then ("from").
   * A window with no time in it is refused; one reaching beyond it is saved,
   * and only its part inside counts (`trimmed` says so). "Ganzer Tag"
   * always fits; without any Stundenplan nothing is checked.
   */
  async changeAssignment(
    input: AssignmentChangeInput,
  ): Promise<{ trimmed: boolean; effective: Span[] }> {
    const parsed = AssignmentChangeSchema.parse(input);
    const { childId, profileId, date } = parsed;
    logBusinessEvent("CHILD_ASSIGNED", {
      childId,
      profileId,
      date,
      scope: parsed.scope,
      windows: parsed.blocks.length,
    });
    const blocks = parsed.blocks.map(({ startTime, endTime }) => ({
      startTime,
      endTime,
    }));
    if (parsed.scope === "from" && date < todayIsoBerlin()) {
      throw new UserError(
        "„Ab diesem Datum“ darf nicht in der Vergangenheit liegen – einen vergangenen Tag ändern Sie mit „Nur dieser Tag“.",
      );
    }
    // Nothing is planned in the school holidays: no Zuweisung either.
    if ((await findChildDayStatus(childId, date)).holidays.length > 0) {
      throw new UserError(
        "Ferien – an diesem Tag ist keine Zuweisung möglich.",
      );
    }

    const [schedule] = await loadScheduleSources([childId], {
      from: isoToDate(date),
      to: isoToDate(date),
    });
    const toSpans = (list: { startTime: string; endTime: string }[]) =>
      list.map((b) => ({ start: b.startTime, end: b.endTime }));
    let reference: { blocks: Span[] } | null;
    if (parsed.scope === "day") {
      const day = resolveDay(schedule.versions, schedule.days, date);
      reference = hasStundenplan(day) ? { blocks: toSpans(day.blocks) } : null;
    } else {
      const plan = planForDate(schedule.versions, date);
      const weekday = weekdayOfIso(date);
      reference = plan
        ? { blocks: toSpans(plan.blocks.filter((b) => b.weekday === weekday)) }
        : null;
    }
    const fit = fitToSchedule(toSpans(blocks), reference);
    if (fit.outside.length > 0) {
      const times = fit.outside.map((w) => `${w.start}–${w.end}`).join(", ");
      const where =
        parsed.scope === "day" ? "an diesem Tag" : "an diesem Wochentag";
      const plan = reference?.blocks.length
        ? `(Stundenplan ${reference.blocks.map((b) => `${b.start}–${b.end}`).join(", ")})`
        : "– laut Stundenplan ist dann kein Unterricht";
      throw new UserError(
        `Die Zeit ${times} liegt außerhalb des Stundenplans ${where} ${plan}.`,
      );
    }
    const result = {
      trimmed: fit.trimmed.length > 0,
      effective: fit.effective,
    };

    if (parsed.scope === "day") {
      await setAssignmentDay({ childId, profileId, date, blocks });
      await syncVertretungen(childId, { dates: [date] });
      return result;
    }
    const [source] = await loadAssignmentSources({
      childIds: [childId],
      profileId,
    });
    const weekday = weekdayOfIso(date);
    const otherDays = (planForDate(source?.versions ?? [], date)?.blocks ?? [])
      .filter((b) => b.weekday !== weekday)
      .map((b) => ({
        weekday: b.weekday,
        startTime: b.startTime,
        endTime: b.endTime,
      }));
    await saveAssignmentPlanVersion({
      childId,
      profileId,
      validFrom: date,
      blocks: [...otherDays, ...blocks.map((b) => ({ ...b, weekday }))],
    });
    await syncVertretungen(childId, { from: date });
    return result;
  },

  /** Drops a date's own Zuweisung: the weekly version applies again. */
  async resetAssignmentDay(childId: string, profileId: string, date: string) {
    const parsed = AssignmentDateSchema.parse({ childId, profileId, date });
    await deleteAssignmentDay(parsed.childId, parsed.profileId, parsed.date);
    await syncVertretungen(parsed.childId, { dates: [parsed.date] });
  },

  /** Start dates of the Zuweisung versions a change from `date` replaces. */
  async listAssignmentVersionsFrom(
    childId: string,
    profileId: string,
    date: string,
  ) {
    const parsed = AssignmentDateSchema.parse({ childId, profileId, date });
    const rows = await listAssignmentPlanVersionsFrom(
      parsed.childId,
      parsed.profileId,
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

  /** Start dates of versions a save from `validFrom` would replace. */
  async listPlanVersionsFrom(childId: string, validFrom: string) {
    const rows = await listPlanVersionsFrom(childId, validFrom);
    return rows.map((r) => formatIsoDateUtc(r.validFrom));
  },

  /**
   * Saves the weekly Stundenplan valid from `validFrom` (replacing versions
   * that start on or after it). Past weeks keep their plan; dates changed
   * individually keep their own Stundenplan. `validFrom` must not lie in the
   * past — that would rewrite weeks already worked and billed.
   */
  async saveWeeklyPlan(input: WeeklyPlanInput) {
    const parsed = WeeklyPlanSchema.parse(input);
    if (parsed.validFrom < todayIsoBerlin()) {
      throw new UserError(
        "„Gültig ab“ darf nicht in der Vergangenheit liegen – einzelne vergangene Tage ändern Sie direkt im Kalender.",
      );
    }
    const plan = await savePlanVersion(parsed);
    await syncVertretungen(parsed.childId, { from: parsed.validFrom });
    return plan;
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
    await setScheduleDay(parsed);
    await syncVertretungen(parsed.childId, { dates: [parsed.date] });
  },

  /** Drops a date's own Stundenplan: the weekly plan applies again. */
  async resetDaySchedule(childId: string, date: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new UserError("Ungültiges Datum.");
    }
    await deleteScheduleDay(childId, date);
    await syncVertretungen(childId, { dates: [date] });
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

  async saveAbsence(input: AbsenceInput, createdByUserId?: string | null) {
    const parsed = AbsenceSchema.parse(input);
    return upsertAbsence({
      childId: parsed.childId,
      date: new Date(`${parsed.date}T00:00:00.000Z`),
      note: parsed.note ?? null,
      createdByUserId: createdByUserId ?? null,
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

  /**
   * Books a substitute for a child on a date. With a replaced Schulbegleiter
   * (assigned that date; being sick is the usual reason) the Vertretung
   * covers their Zuweisung within the Stundenplan of the date, and there is
   * at most one per replaced Schulbegleiter and date. Without one (older
   * callers) it covers the whole Stundenplan, or the whole day without one.
   */
  async createVertretung(input: VertretungInput) {
    const parsed = VertretungSchema.parse(input);
    const { childId } = parsed;
    const replacedProfileId = parsed.replacedProfileId ?? null;
    const date = isoToDate(parsed.date);

    const [source] = await loadScheduleSources([childId], {
      from: date,
      to: date,
    });
    const day = resolveDay(source.versions, source.days, parsed.date);
    const blocks = day.blocks.map((b) => ({
      start: b.startTime,
      end: b.endTime,
    }));

    let spans: Span[];
    if (replacedProfileId) {
      if (replacedProfileId === parsed.substituteProfileId) {
        throw new UserError(
          "Eine Schulbegleitung kann sich nicht selbst vertreten.",
        );
      }
      const [assignments, existing] = await Promise.all([
        loadAssignmentSources(
          { childIds: [childId], profileId: replacedProfileId },
          { from: date, to: date },
        ),
        listVertretungRowsForSync(childId, { dates: [parsed.date] }),
      ]);
      const windows = resolveAssignmentsOn(assignments, parsed.date);
      if (windows.length === 0) {
        throw new UserError(
          "Diese Schulbegleitung ist dem Kind an diesem Tag nicht zugewiesen.",
        );
      }
      if (
        existing.some(
          (r) =>
            r.replacedProfileId === replacedProfileId ||
            r.replacedProfileId === null,
        )
      ) {
        throw new UserError(
          "Für diese Schulbegleitung gibt es an diesem Tag schon eine Vertretung.",
        );
      }
      spans = vertretungSpans(windows, hasStundenplan(day) ? { blocks } : null);
      if (spans.length === 0) {
        throw new UserError(
          "Laut Stundenplan gibt es an diesem Tag nichts zu vertreten.",
        );
      }
    } else {
      spans = blocks.length > 0 ? blocks : [WHOLE_DAY];
    }

    await createVertretungBlocks({
      childId,
      substituteProfileId: parsed.substituteProfileId,
      replacedProfileId,
      date,
      timeBlocks: spans.map((t) => ({ startTime: t.start, endTime: t.end })),
    });
  },

  /**
   * Hands the Vertretungen of a date to another substitute: the one for
   * `replacedProfileId` (null = the older one replacing everyone), or every
   * Vertretung of the date when not given.
   */
  async updateVertretung(
    childId: string,
    date: string,
    input: UpdateVertretungInput,
    replacedProfileId?: string | null,
  ) {
    const parsed = UpdateVertretungSchema.parse(input);
    await updateVertretungSubstituteForDate(
      childId,
      parseValidIsoDate(date),
      parsed.substituteProfileId,
      ReplacedProfileIdSchema.parse(replacedProfileId),
    );
  },

  /** Deletes Vertretungen of a date, chosen as in `updateVertretung`. */
  async deleteVertretung(
    childId: string,
    date: string,
    replacedProfileId?: string | null,
  ) {
    await deleteVertretungByChildAndDate(
      childId,
      parseValidIsoDate(date),
      ReplacedProfileIdSchema.parse(replacedProfileId),
    );
  },

  /**
   * The children a Schulbegleiter works with in [from, to): those assigned
   * on a date of it (a Zuweisung window of the version in effect, or of the
   * date's own change), and those they only cover as substitute. For the
   * latter, `substituteOnlyDays` holds the dates of their Vertretungen: the
   * Schulbegleiter gets nothing beyond what the Vertretung itself needs (no
   * Stundenplan; absences or holidays only on those dates).
   * `assignedChildIdsByDate` lists the assigned children of each date.
   */
  async getAssignedChildrenForUser(userId: string, from: Date, to: Date) {
    const lastDay = new Date(to.getTime() - 24 * 60 * 60 * 1000);
    const [sources, vertretungen] = await Promise.all([
      loadAssignmentSources({ userId }, { from, to: lastDay }),
      listVertretungenForUserAsSubstitute(userId, from, to),
    ]);

    const assignedChildIdsByDate: Record<string, string[]> = {};
    for (const slot of resolveAssignmentRange(
      sources,
      formatIsoDateUtc(from),
      formatIsoDateUtc(lastDay),
    )) {
      const ids = (assignedChildIdsByDate[slot.date] ??= []);
      if (!ids.includes(slot.childId)) ids.push(slot.childId);
    }
    const assignedIds = new Set(Object.values(assignedChildIdsByDate).flat());

    const children = await listChildrenForSchoolAssistantApp([...assignedIds]);
    const seen = new Set(assignedIds);
    // childId → ISO dates of the Vertretungen, for children the user is not
    // assigned to in the range.
    const substituteOnlyDays = new Map<string, Set<string>>();
    for (const v of vertretungen) {
      if (assignedIds.has(v.childId)) continue;
      if (!seen.has(v.childId)) {
        seen.add(v.childId);
        children.push(v.child);
      }
      const days = substituteOnlyDays.get(v.childId) ?? new Set<string>();
      days.add(formatIsoDateUtc(v.date));
      substituteOnlyDays.set(v.childId, days);
    }

    return {
      children,
      vertretungen,
      substituteOnlyDays,
      assignedChildIdsByDate,
    };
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
   * either assigned to userId on that date (a Zuweisung window of the
   * version in effect, or of the date's own change) OR covered by a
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
      throw new UserError("Ein Kind ist diesem Konto nicht zugewiesen.");
    }
  },

  async createWorkEventAsAdmin(actor: AuditActor, input: WorkEventInput) {
    const parsed = WorkEventSchema.parse(input);
    return runInChildTransaction(parsed.childId, async (tx) => {
      await assertNoOverlappingEntry(tx, {
        userId: parsed.userId,
        childId: parsed.childId,
        date: parseIsoDate(parsed.date),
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
   * Schulbegleiter's entries for the child (#412); the entry itself doesn't
   * count, since the change replaces it. The transaction locks the child
   * first (runInEntryTransaction).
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
      const startTime = parsed.startTime ?? existing.startTime;
      const endTime = parsed.endTime ?? existing.endTime;
      if (startTime && endTime && !endsAfterStart(startTime, endTime)) {
        throw new UserError(END_NOT_AFTER_START_ERROR);
      }
      // A withdrawn entry is never edited (updateWorkEventAsAdmin refuses it).
      if (
        !existing.deleted &&
        existing.childId &&
        isBilledEntryType(existing.type)
      ) {
        await assertNoOverlappingEntry(tx, {
          userId: parsed.userId ?? existing.userId,
          childId: existing.childId,
          date: parsed.date ? parseIsoDate(parsed.date) : existing.date,
          // Billed entries always have times; one without counts as the day.
          startTime: startTime ?? "00:00",
          endTime: endTime ?? "24:00",
          excludeIds: [existing.id],
        });
      }
      return updateWorkEventAsAdmin(existing, parsed, actor, tx);
    });
    // The dialog was opened on an older state of the entry: the
    // Schulbegleiter withdrew or confirmed it since (updateWorkEventAsAdmin).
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
  // child at an overlapping time is refused (#412). The entry's own other
  // versions (rows linked through `replacesEventId`, both ways, a confirmed
  // correction included) don't count: a restore withdraws them (decided for
  // #396, option A), so they never stand next to it.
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
        if (
          target?.deleted &&
          target.childId &&
          isBilledEntryType(target.type)
        ) {
          const versions = await listEntryVersions(target, tx);
          await assertNoOverlappingEntry(tx, {
            userId: target.userId,
            childId: target.childId,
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
   * question names them; an empty list leaves it as it is.
   */
  async previewRestoreWorkEventAsAdmin(id: string) {
    const versions = await listOtherLiveVersions(id);
    return versions.map(
      (v): RestoreWithdrawal => ({
        id: v.id,
        userName: v.user.name,
        date: formatIsoDateUtc(v.date),
        startTime: v.startTime,
        endTime: v.endTime,
        confirmed: v.signatureKey !== null,
        isCorrection: v.replacesEventId !== null,
      }),
    );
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
   * The plans of the children a Schulbegleiter works with in a range
   * (inclusive): the children (assigned on a date of it, or covered by a
   * Vertretung in it), their Stundenplan per date — only dates that have
   * one; a date with no blocks means no school that day — and this
   * Schulbegleiter's Zuweisung windows per date (`slots`). For the admin's
   * Schulbegleiter calendar (use case get-school-assistant-week).
   */
  async getChildrenPlanForSchoolAssistant(
    profileId: string,
    from: Date,
    to: Date,
  ) {
    const fromIso = formatIsoDateUtc(from);
    const toIso = formatIsoDateUtc(to);
    const [candidates, assignmentSources] = await Promise.all([
      listChildrenPlanForProfile(profileId, from, to),
      loadAssignmentSources({ profileId }, { from, to }),
    ]);
    // This Schulbegleiter's Zuweisung windows per date of the range.
    const slots = resolveAssignmentRange(assignmentSources, fromIso, toIso);
    const assigned = new Set(slots.map((s) => s.childId));
    // A child is in the week when assigned on one of its dates or covered
    // by a Vertretung in it.
    const children = candidates.filter(
      (c) =>
        assigned.has(c.id) ||
        c.vertretungen.some((v) => v.substituteProfileId === profileId),
    );
    const sources = await loadScheduleSources(
      children.map((c) => c.id),
      { from, to },
    );
    const schedule = resolveRangeDays(sources, fromIso, toIso);
    return { children, schedule, slots };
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
