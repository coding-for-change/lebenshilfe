import {
  AbsenceSchema,
  AssignmentSchema,
  CreateChildSchema,
  WeeklyPlanSchema,
  DayScheduleSchema,
  UpdateChildSchema,
  UpdateVertretungSchema,
  VertretungSchema,
  type AbsenceInput,
  type AssignmentInput,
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
} from "./schemas";
import { logBusinessEvent } from "@/lib/logger";
import {
  createAssignment,
  createChild,
  createVertretungBlocks,
  deleteAbsenceById,
  deleteAssignmentById,
  deleteChildById,
  deleteVertretungByChildAndDate,
  updateVertretungSubstituteForDate,
  childExists,
  findAbsenceById,
  findAbsenceByIdAndCreator,
  findChildById,
  searchAssignedChildrenByName,
  getAssignmentCoverage,
  getVertretungCoverage,
  listAbsencesForChild,
  listAbsencesForChildrenInRange,
  listAssignmentsForChild,
  listAssignmentsForUser,
  listChildren,
  listVertretungenForUserAsSubstitute,
  listWorkEventsForChild,
  getEventDateBoundsForChild,
  listVertretungRowsForSync,
  replaceVertretungBlocks,
  loadScheduleSources,
  savePlanVersion,
  listPlanVersionsFrom,
  setScheduleDay,
  deleteScheduleDay,
  listWorkEventsForChildInRange,
  listSickDaysOfChildCoverersInRange,
  listChildrenPlanForProfile,
  updateAssignment,
  updateChild,
  upsertAbsence,
  createWorkEventAsAdmin,
  updateWorkEventAsAdmin,
  deleteWorkEventAsAdmin,
  restoreWorkEventAsAdmin,
} from "./services";
import { UserError } from "@/lib/action-result";
import {
  resolveDay,
  resolveRange,
  resolveRangeDays,
  type DayOverride,
} from "@/lib/schedule";
import { todayIsoBerlin } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";

const isoToDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/**
 * Re-copies the Stundenplan blocks into a child's Vertretungen after the
 * Stundenplan changed — for the given dates, or for every date from `from`.
 * A Vertretung covers the child's Stundenplan of its date, so its rows mirror
 * the blocks (one row per block, same substitute). Dates that now have no
 * blocks are left untouched: the Vertretung stays recorded, and readers take
 * the times from the Stundenplan of the date anyway.
 */
async function syncVertretungen(
  childId: string,
  scope: { dates: string[] } | { from: string },
) {
  const rows = await listVertretungRowsForSync(childId, scope);
  if (rows.length === 0) return;

  const substituteByDate = new Map<string, string>();
  for (const r of rows) {
    const iso = formatIsoDateUtc(r.date);
    if (!substituteByDate.has(iso)) {
      substituteByDate.set(iso, r.substituteProfileId);
    }
  }

  const [source] = await loadScheduleSources([childId]);
  const dayMap = new Map<string, DayOverride>(
    source.days.map((d) => [d.date, d]),
  );
  const resync = [...substituteByDate.entries()].flatMap(
    ([iso, substituteProfileId]) => {
      const blocks = resolveDay(source.versions, dayMap, iso).blocks;
      return blocks.length > 0 ? [{ iso, substituteProfileId, blocks }] : [];
    },
  );
  if (resync.length === 0) return;

  await replaceVertretungBlocks(
    childId,
    resync.map((d) => isoToDate(d.iso)),
    resync.flatMap((d) =>
      d.blocks.map((b) => ({
        substituteProfileId: d.substituteProfileId,
        date: isoToDate(d.iso),
        startTime: b.startTime,
        endTime: b.endTime,
      })),
    ),
  );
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

  // Search children currently assigned to a given Schulbegleiter (used by the
  // timesheet entry form to pick a child for indirect work).
  async searchAssignedChildren(userId: string, query: string) {
    return searchAssignedChildrenByName(userId, query);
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

  /** Replaces the Stundenplan of one date; other dates stay unchanged. */
  async setDaySchedule(input: DayScheduleInput) {
    const parsed = DayScheduleSchema.parse(input);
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

  async createVertretung(input: VertretungInput) {
    const parsed = VertretungSchema.parse(input);
    const date = new Date(`${parsed.date}T00:00:00.000Z`);

    // Copy the Stundenplan blocks of this date exactly as-is (a changed day
    // or the weekly plan in effect). The Stundenplan is the source of truth
    // for WHEN the Schulbegleiter works — the Zuweisung only records WHO.
    const [source] = await loadScheduleSources([parsed.childId], {
      from: date,
      to: date,
    });
    const dayBlocks = resolveDay(
      source.versions,
      source.days,
      parsed.date,
    ).blocks.map((b) => ({ startTime: b.startTime, endTime: b.endTime }));

    // Fallback: if no schedule rows exist, create a single whole-day block.
    const timeBlocks =
      dayBlocks.length > 0
        ? dayBlocks
        : [{ startTime: "00:00", endTime: "23:59" }];

    await createVertretungBlocks({
      childId: parsed.childId,
      substituteProfileId: parsed.substituteProfileId,
      date,
      timeBlocks,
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
      new Date(`${date}T00:00:00.000Z`),
      parsed.substituteProfileId,
    );
  },

  async deleteVertretung(childId: string, date: string) {
    await deleteVertretungByChildAndDate(
      childId,
      new Date(`${date}T00:00:00.000Z`),
    );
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

  async createWorkEventAsAdmin(input: WorkEventInput) {
    const parsed = WorkEventSchema.parse(input);
    return createWorkEventAsAdmin(parsed);
  },

  async updateWorkEventAsAdmin(id: string, input: UpdateWorkEventInput) {
    const parsed = UpdateWorkEventSchema.parse(input);
    return updateWorkEventAsAdmin(id, parsed);
  },

  async deleteWorkEventAsAdmin(id: string) {
    return deleteWorkEventAsAdmin(id);
  },

  async restoreWorkEventAsAdmin(id: string) {
    return restoreWorkEventAsAdmin(id);
  },

  async listWorkEventsForChildInRange(childId: string, from: Date, to: Date) {
    return listWorkEventsForChildInRange(childId, from, to);
  },

  /**
   * The children a Schulbegleiter works with in a range (inclusive), plus the
   * children's Stundenplan per date — only dates that have one; a date with
   * no blocks means no school that day.
   */
  async getSchoolAssistantPlan(profileId: string, from: Date, to: Date) {
    const children = await listChildrenPlanForProfile(profileId, from, to);
    const sources = await loadScheduleSources(
      children.map((c) => c.id),
      { from, to },
    );
    const schedule = resolveRangeDays(
      sources,
      formatIsoDateUtc(from),
      formatIsoDateUtc(to),
    );
    return { children, schedule };
  },

  /** Sick days of the Schulbegleiter covering the child (Zuweisung/Vertretung). */
  async listSickDaysOfCoverersInRange(childId: string, from: Date, to: Date) {
    return listSickDaysOfChildCoverersInRange(childId, from, to);
  },
};
