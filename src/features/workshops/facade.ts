import "server-only";

import {
  WorkshopSchema,
  UpdateWorkshopSchema,
  type UpdateWorkshopInput,
  type WorkshopInput,
} from "./schemas";
import {
  countAttendancesForWorkshop,
  deleteWorkshopUnlessAttended,
  findWorkshopById,
  findWorkshopForUpdate,
  insertWorkshop,
  listWorkshops,
  runInTransaction,
  updateWorkshopPartial,
} from "./services";
import { logBusinessEvent } from "@/lib/logger";
import { UserError } from "@/lib/action-result";

const WORKSHOP_NOT_FOUND = "Workshop nicht gefunden.";
const STILL_ATTENDED =
  "Workshop kann nicht gelöscht werden, da Teilnahmen existieren.";

function normaliseDescription(description: string | null | undefined) {
  const trimmed = description?.trim();
  return trimmed ? trimmed : null;
}

export const WorkshopsFacade = {
  async list() {
    return listWorkshops();
  },

  async getById(id: string) {
    return findWorkshopById(id);
  },

  async create(input: WorkshopInput) {
    const parsed = WorkshopSchema.parse(input);
    const created = await insertWorkshop(
      parsed.name,
      normaliseDescription(parsed.description),
    );
    logBusinessEvent("WORKSHOP_CREATED", { workshopId: created.id });
    return created;
  },

  async update(id: string, input: UpdateWorkshopInput) {
    const parsed = UpdateWorkshopSchema.parse(input);
    const existing = await findWorkshopById(id);
    if (!existing) throw new UserError(WORKSHOP_NOT_FOUND);

    const patch: { name?: string; description?: string | null } = {};
    if (parsed.name !== undefined) patch.name = parsed.name;
    if (parsed.description !== undefined) {
      patch.description = normaliseDescription(parsed.description);
    }
    if (Object.keys(patch).length === 0) return existing;
    return updateWorkshopPartial(id, patch);
  },

  /**
   * Deletes a workshop that nobody attended. The count answers the usual
   * case. An attendance saved after it, while the delete runs, is caught by
   * the database: it refuses to delete a workshop that attendances point at
   * (ON DELETE RESTRICT), so the attendance stays and the admin gets the same
   * message (#445). A workshop deleted meanwhile, in another tab or by
   * another admin, is not found under the lock (#449).
   */
  async delete(id: string) {
    if ((await countAttendancesForWorkshop(id)) > 0) {
      throw new UserError(STILL_ATTENDED);
    }
    await runInTransaction(async (tx) => {
      if (!(await findWorkshopForUpdate(id, tx))) {
        throw new UserError(WORKSHOP_NOT_FOUND);
      }
      if (!(await deleteWorkshopUnlessAttended(id, tx))) {
        throw new UserError(STILL_ATTENDED);
      }
    });
  },
};
