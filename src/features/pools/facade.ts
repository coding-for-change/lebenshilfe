import "server-only";

import {
  CreatePoolSchema,
  DeletePoolSchema,
  POOL_CHANGED_DURING_DELETION,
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
  findMissingSchoolOrCostBearer,
  findPoolById,
  lockChildrenAndListUnknown,
  lockPool,
  lockProfilesAndListUnknown,
  runInMembersTransaction,
  listPools,
  listSignedPoolWork,
  listPoolMembers,
  lockPoolForDeletion,
  runInPoolDeletionTransaction,
  runInPoolSaveTransaction,
  setPoolAssistants,
  setPoolChildren,
  updatePool,
} from "./services";
import { UserError } from "@/lib/action-result";
import { billedMinutes } from "@/lib/billed-minutes";

/** A pool's school or cost bearer that was deleted meanwhile (#417). */
const NOT_FOUND = {
  school: "Schule nicht gefunden.",
  costBearer: "Kostenträger nicht gefunden.",
} as const;

/**
 * Minutes of signed pool work per pool id, as the pool export bills them
 * over all months: each Schulbegleiter's overlapping entries of a day count
 * once (#412).
 */
function signedMinutesByPool(
  work: Awaited<ReturnType<typeof listSignedPoolWork>>,
): Map<string, number> {
  const byPool = new Map<string, typeof work>();
  for (const entry of work) {
    if (!entry.poolId) continue;
    const entries = byPool.get(entry.poolId);
    if (entries) entries.push(entry);
    else byPool.set(entry.poolId, [entry]);
  }
  return new Map(
    [...byPool].map(([poolId, entries]) => [poolId, billedMinutes(entries)]),
  );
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

  /**
   * A new pool. Its school and cost bearer must still exist: one deleted
   * since the form was opened is refused (#417), and neither can be deleted
   * until the pool is saved.
   */
  async create(input: CreatePoolInput) {
    const parsed = CreatePoolSchema.parse(input);
    return runInPoolSaveTransaction(async (tx) => {
      const missing = await findMissingSchoolOrCostBearer(tx, parsed);
      if (missing) throw new UserError(NOT_FOUND[missing]);
      return createPool(parsed, tx);
    });
  },

  /**
   * Changes the fields that are sent. A new school or cost bearer must still
   * exist, as for a new pool (#417). Locks the pool's row first, before the
   * school and cost bearer, as the other writes of a pool do
   * (services/index.ts).
   */
  async update(id: string, input: UpdatePoolInput) {
    const parsed = UpdatePoolSchema.parse(input);
    return runInPoolSaveTransaction(async (tx) => {
      if (!(await lockPool(tx, id))) {
        throw new UserError("Pool nicht gefunden.");
      }
      const missing = await findMissingSchoolOrCostBearer(tx, parsed);
      if (missing) throw new UserError(NOT_FOUND[missing]);
      return updatePool(id, parsed, tx);
    });
  },

  /**
   * Deletes the pool. Its children and Schulbegleiter leave it, and its
   * entries stay, without a pool, so no export bills them any more (#397).
   * A pool with signed hours goes only with the typed confirmation sentence
   * in `input.confirmation`; this is checked here so no caller can skip it.
   *
   * One transaction, with the pool, its children, its Schulbegleiter and its
   * entries locked first (lockPoolForDeletion), so the signed hours checked
   * are exactly the ones the delete takes off the pool. Which children and
   * Schulbegleiter are in the pool is read just before; if one joined in
   * between, nothing is deleted and the admin is asked to check the pool.
   */
  async delete(id: string, input: DeletePoolInput = {}) {
    const parsed = DeletePoolSchema.parse(input);
    const confirmed = matchesPoolDeletionConfirmation(parsed.confirmation);
    const members = await listPoolMembers(id);
    await runInPoolDeletionTransaction(async (tx) => {
      const lock = await lockPoolForDeletion(id, members, tx);
      if (lock === "gone") throw new UserError("Pool nicht gefunden.");
      if (lock === "changed") throw new UserError(POOL_CHANGED_DURING_DELETION);
      const signedMinutes =
        signedMinutesByPool(await listSignedPoolWork(id, tx)).get(id) ?? 0;
      if (signedMinutes > 0 && !confirmed) {
        throw new UserError(POOL_DELETION_CONFIRMATION_MISMATCH);
      }
      await deletePoolById(id, tx);
    });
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
      if (!(await lockPool(tx, poolId))) {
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
      if (!(await lockPool(tx, poolId))) {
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
