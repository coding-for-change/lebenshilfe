import "server-only";

import {
  CreatePoolSchema,
  DeletePoolSchema,
  POOL_DELETION_CONFIRMATION_MISMATCH,
  UpdatePoolSchema,
  matchesPoolDeletionConfirmation,
  type CreatePoolInput,
  type DeletePoolInput,
  type UpdatePoolInput,
} from "./schemas";
import {
  createPool,
  deletePoolById,
  findPoolById,
  listPools,
  listSignedPoolWork,
  lockPoolForDeletion,
  runInPoolTransaction,
  setPoolAssistants,
  setPoolChildren,
  updatePool,
} from "./services";
import { UserError } from "@/lib/action-result";
import { spanMinutes } from "@/lib/dates";

/** Minutes of signed pool work, per pool id. */
function signedMinutesByPool(
  work: Awaited<ReturnType<typeof listSignedPoolWork>>,
): Map<string, number> {
  const minutes = new Map<string, number>();
  for (const { poolId, startTime, endTime } of work) {
    if (!poolId) continue;
    minutes.set(
      poolId,
      (minutes.get(poolId) ?? 0) + spanMinutes(startTime ?? "", endTime ?? ""),
    );
  }
  return minutes;
}

export const PoolsFacade = {
  /**
   * Every pool with its members, and the minutes of signed work booked on it
   * (`signedMinutes`): the hours that no export bills any more once the pool
   * is deleted.
   */
  async list() {
    const [pools, work] = await Promise.all([
      listPools(),
      listSignedPoolWork(),
    ]);
    const minutes = signedMinutesByPool(work);
    return pools.map((pool) => ({
      ...pool,
      signedMinutes: minutes.get(pool.id) ?? 0,
    }));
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

  /**
   * Deletes the pool. Its children and Schulbegleiter leave it, and its
   * entries stay, without a pool, so no export bills them any more (#397).
   * A pool with signed hours goes only with the typed confirmation sentence
   * in `input.confirmation`; this is checked here so no caller can skip it.
   *
   * One transaction, with the pool and its entries locked first, so the
   * signed hours checked are exactly the ones the delete takes off the pool.
   */
  async delete(id: string, input: DeletePoolInput = {}) {
    const parsed = DeletePoolSchema.parse(input);
    const confirmed = matchesPoolDeletionConfirmation(parsed.confirmation);
    await runInPoolTransaction(async (tx) => {
      if (!(await lockPoolForDeletion(id, tx))) {
        throw new UserError("Pool nicht gefunden.");
      }
      const signedMinutes =
        signedMinutesByPool(await listSignedPoolWork(id, tx)).get(id) ?? 0;
      if (signedMinutes > 0 && !confirmed) {
        throw new UserError(POOL_DELETION_CONFIRMATION_MISMATCH);
      }
      await deletePoolById(id, tx);
    });
  },

  async setChildren(poolId: string, childIds: string[]) {
    const existing = await findPoolById(poolId);
    if (!existing) throw new UserError("Pool nicht gefunden.");
    await setPoolChildren(poolId, childIds);
  },

  async setAssistants(poolId: string, profileIds: string[]) {
    const existing = await findPoolById(poolId);
    if (!existing) throw new UserError("Pool nicht gefunden.");
    await setPoolAssistants(poolId, profileIds);
  },
};
