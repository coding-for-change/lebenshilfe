import "server-only";

import {
  AssignHolidayPlanSchema,
  CreateSchoolSchema,
  UpdateSchoolSchema,
  type AssignHolidayPlanInput,
  type SchoolInput,
  type UpdateSchoolInput,
} from "./schemas";
import {
  assignHolidayPlan,
  createSchool,
  deleteSchoolById,
  findSchoolById,
  findSchoolForDeletion,
  listSchools,
  runInSchoolTransaction,
  updateSchool,
} from "./services";
import { UserError } from "@/lib/action-result";
import { SCHOOL_NOT_FOUND } from "@/lib/school-and-cost-bearer";
import type { AuditActor } from "@/lib/audit";
import { deletionInUseError } from "@/lib/deletion-in-use";

function schoolData(input: SchoolInput) {
  return {
    name: input.name,
    address: input.address ?? null,
    placeId: input.placeId ?? null,
    lat: input.lat ?? null,
    lng: input.lng ?? null,
    holidayPlanId: input.holidayPlanId ?? null,
  };
}

export const SchoolsFacade = {
  async list() {
    return listSchools();
  },

  async getById(id: string) {
    return findSchoolById(id);
  },

  // A change of a school's holiday plan is recorded in the audit log, in the
  // transaction of the change (decided 2026-12-21; see the services).
  async create(actor: AuditActor, input: SchoolInput) {
    const parsed = CreateSchoolSchema.parse(input);
    return createSchool(schoolData(parsed), actor);
  },

  async update(actor: AuditActor, id: string, input: UpdateSchoolInput) {
    const parsed = UpdateSchoolSchema.parse(input);
    const existing = await findSchoolById(id);
    if (!existing) throw new UserError(SCHOOL_NOT_FOUND);
    // Only write keys that were actually provided so a partial edit cannot
    // clear untouched columns.
    const data: Partial<ReturnType<typeof schoolData>> = {};
    if (parsed.name !== undefined) data.name = parsed.name;
    if (parsed.address !== undefined) data.address = parsed.address ?? null;
    if (parsed.placeId !== undefined) data.placeId = parsed.placeId ?? null;
    if (parsed.lat !== undefined) data.lat = parsed.lat ?? null;
    if (parsed.lng !== undefined) data.lng = parsed.lng ?? null;
    if (parsed.holidayPlanId !== undefined) {
      data.holidayPlanId = parsed.holidayPlanId ?? null;
    }
    return updateSchool(id, data, actor);
  },

  /**
   * Deletes a school that no child attends and no pool uses. Otherwise the
   * delete is refused, counting the children and naming the pools (#417):
   * the children would lose their school and its holiday plan, and a pool
   * can't be without a school. A school that is already gone is refused too.
   * What uses the school is read after its row is locked, so a child or pool
   * given the school at that moment can't slip past it.
   */
  async delete(id: string) {
    await runInSchoolTransaction(async (tx) => {
      const school = await findSchoolForDeletion(id, tx);
      if (!school) throw new UserError(SCHOOL_NOT_FOUND);
      const inUse = deletionInUseError(
        "school",
        school._count.children,
        school.pools.map((pool) => pool.name),
      );
      if (inUse) throw new UserError(inUse);
      await deleteSchoolById(id, tx);
    });
  },

  // Batch (or single) assignment of a holiday plan to schools.
  async assignHolidayPlan(actor: AuditActor, input: AssignHolidayPlanInput) {
    const parsed = AssignHolidayPlanSchema.parse(input);
    return assignHolidayPlan(parsed.schoolIds, parsed.holidayPlanId, actor);
  },
};
