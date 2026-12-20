import "server-only";

import {
  CreatePoolSchema,
  UpdatePoolSchema,
  type CreatePoolInput,
  type UpdatePoolInput,
} from "./schemas";
import {
  createPool,
  deletePoolById,
  findPoolById,
  lockChildrenAndListUnknown,
  lockPool,
  lockProfilesAndListUnknown,
  runInMembersTransaction,
  listPools,
  setPoolAssistants,
  setPoolChildren,
  updatePool,
} from "./services";
import { UserError } from "@/lib/action-result";

export const PoolsFacade = {
  async list() {
    return listPools();
  },

  async getById(id: string) {
    return findPoolById(id);
  },

  async create(input: CreatePoolInput) {
    const parsed = CreatePoolSchema.parse(input);
    return createPool(parsed);
  },

  async update(id: string, input: UpdatePoolInput) {
    const parsed = UpdatePoolSchema.parse(input);
    const existing = await findPoolById(id);
    if (!existing) throw new UserError("Pool nicht gefunden.");
    return updatePool(id, parsed);
  },

  async delete(id: string) {
    await deletePoolById(id);
  },

  /**
   * Makes `childIds` the pool's children. One pool per child, so a child of
   * another pool leaves that pool; the forms name them before saving (#425).
   * An id that belongs to no child is refused, and nothing changes.
   *
   * One transaction that locks the pool and then the listed children, so a
   * pool or child deleted meanwhile is refused too instead of being left out.
   */
  async setChildren(poolId: string, childIds: string[]) {
    await runInMembersTransaction(async (tx) => {
      if (!(await lockPool(poolId, tx))) {
        throw new UserError("Pool nicht gefunden.");
      }
      if ((await lockChildrenAndListUnknown(childIds, tx)).length > 0) {
        throw new UserError(
          "Ein ausgewähltes Kind wurde nicht gefunden. Bitte die Ansicht neu laden.",
        );
      }
      await setPoolChildren(poolId, childIds, tx);
    });
  },

  /** Like `setChildren`, for the pool's Schulbegleiter (profile ids). */
  async setAssistants(poolId: string, profileIds: string[]) {
    await runInMembersTransaction(async (tx) => {
      if (!(await lockPool(poolId, tx))) {
        throw new UserError("Pool nicht gefunden.");
      }
      if ((await lockProfilesAndListUnknown(profileIds, tx)).length > 0) {
        throw new UserError(
          "Ein ausgewählter Schulbegleiter wurde nicht gefunden. Bitte die Ansicht neu laden.",
        );
      }
      await setPoolAssistants(poolId, profileIds, tx);
    });
  },
};
