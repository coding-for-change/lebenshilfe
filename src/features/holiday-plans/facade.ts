import "server-only";

import { parseIsoDate } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import type { AuditActor } from "@/lib/audit";
import {
  CreateHolidayPlanSchema,
  END_BEFORE_START_ERROR,
  HolidayEntrySchema,
  UpdateHolidayEntrySchema,
  UpdateHolidayPlanSchema,
  holidayPlanInUseError,
  type CreateHolidayPlanInput,
  type HolidayEntryInput,
  type UpdateHolidayEntryInput,
  type UpdateHolidayPlanInput,
} from "./schemas";
import {
  createEntry,
  createHolidayPlan,
  deleteEntry,
  deleteHolidayPlan,
  findEntryForUpdate,
  findHolidayPlanById,
  listEntriesForPlanIds,
  listHolidayPlans,
  lockHolidayPlan,
  runInTransaction,
  updateEntry,
  updateHolidayPlan,
  type EntryData,
} from "./services";
import type { PlanHolidayRange } from "./serialize";
import { UserError } from "@/lib/action-result";

const PLAN_NOT_FOUND = "Ferienplan nicht gefunden.";
const HOLIDAY_NOT_FOUND = "Ferien nicht gefunden.";

// Every change records who made it (the actor, passed down from the action)
// in the audit log, in the same transaction as the change (#424).
export const HolidayPlansFacade = {
  async list() {
    return listHolidayPlans();
  },

  async getById(id: string) {
    return findHolidayPlanById(id);
  },

  async create(actor: AuditActor, input: CreateHolidayPlanInput) {
    const parsed = CreateHolidayPlanSchema.parse(input);
    const entries = (parsed.entries ?? []).map((e) => ({
      name: e.name ?? null,
      startDate: parseIsoDate(e.startDate),
      endDate: parseIsoDate(e.endDate),
    }));
    return createHolidayPlan(parsed.name, entries, actor);
  },

  async update(actor: AuditActor, id: string, input: UpdateHolidayPlanInput) {
    const parsed = UpdateHolidayPlanSchema.parse(input);
    const existing = await findHolidayPlanById(id);
    if (!existing) throw new UserError(PLAN_NOT_FOUND);
    if (parsed.name === undefined) return existing;
    return updateHolidayPlan(id, { name: parsed.name }, actor);
  },

  /**
   * Deletes a plan that no school uses, with its holidays. A plan that
   * schools still use is refused, naming how many (#424): its holidays
   * decide on which days their children can have direct work, and a school
   * without a plan refuses nothing. The count is taken after the plan's row
   * is locked, so a school given the plan at that moment can't slip past it.
   */
  async delete(actor: AuditActor, id: string) {
    await runInTransaction(async (tx) => {
      await lockHolidayPlan(id, tx);
      const plan = await findHolidayPlanById(id, tx);
      if (!plan) throw new UserError(PLAN_NOT_FOUND);
      if (plan._count.schools > 0) {
        throw new UserError(holidayPlanInUseError(plan._count.schools));
      }
      await deleteHolidayPlan(plan, actor, tx);
    });
  },

  /**
   * Adds a holiday to its plan. A plan that is gone, for example deleted by
   * another admin while the page was open, is refused (#449). The plan's row
   * is locked first, so a deletion at that moment either waits or is seen.
   */
  async addEntry(actor: AuditActor, input: HolidayEntryInput) {
    const parsed = HolidayEntrySchema.parse(input);
    return runInTransaction(async (tx) => {
      if (!(await lockHolidayPlan(parsed.planId, tx))) {
        throw new UserError(PLAN_NOT_FOUND);
      }
      return createEntry(
        {
          planId: parsed.planId,
          name: parsed.name ?? null,
          startDate: parseIsoDate(parsed.startDate),
          endDate: parseIsoDate(parsed.endDate),
        },
        actor,
        tx,
      );
    });
  },

  // Changes only the fields that are sent, like WorkshopsFacade.update, and
  // records what changed (#424).
  async updateEntry(
    actor: AuditActor,
    id: string,
    input: UpdateHolidayEntryInput,
  ) {
    const parsed = UpdateHolidayEntrySchema.parse(input);
    return runInTransaction(async (tx) => {
      const existing = await findEntryForUpdate(id, tx);
      if (!existing) throw new UserError(HOLIDAY_NOT_FOUND);

      const patch: Partial<EntryData> = {};
      if (parsed.name !== undefined) patch.name = parsed.name;
      if (parsed.startDate !== undefined) {
        patch.startDate = parseIsoDate(parsed.startDate);
      }
      if (parsed.endDate !== undefined) {
        patch.endDate = parseIsoDate(parsed.endDate);
      }
      if (Object.keys(patch).length === 0) return existing;

      // A start or end sent alone must still fit the stored other end.
      const startDate = patch.startDate ?? existing.startDate;
      const endDate = patch.endDate ?? existing.endDate;
      if (endDate.getTime() < startDate.getTime()) {
        throw new UserError(END_BEFORE_START_ERROR);
      }
      return updateEntry(existing, patch, actor, tx);
    });
  },

  async deleteEntry(actor: AuditActor, id: string) {
    await runInTransaction(async (tx) => {
      const existing = await findEntryForUpdate(id, tx);
      if (!existing) throw new UserError(HOLIDAY_NOT_FOUND);
      await deleteEntry(existing, actor, tx);
    });
  },

  // For the Schulbegleiter day view: holiday ranges (as ISO strings) for the
  // given plans that overlap the requested window.
  async listEntriesForPlanIds(
    planIds: string[],
    rangeStart: Date,
    rangeEnd: Date,
  ): Promise<PlanHolidayRange[]> {
    const rows = await listEntriesForPlanIds(planIds, rangeStart, rangeEnd);
    return rows.map((h) => ({
      id: h.id,
      planId: h.planId,
      name: h.name,
      startDate: formatIsoDateUtc(h.startDate),
      endDate: formatIsoDateUtc(h.endDate),
    }));
  },
};
