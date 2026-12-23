import "server-only";

import {
  CreateKostentraegerSchema,
  UpdateKostentraegerSchema,
  type CostBearerInput,
} from "./schemas";
import {
  createKostentraeger,
  deleteKostentraegerById,
  findKostentraegerById,
  findKostentraegerForDeletion,
  listKostentraeger,
  runInCostBearerTransaction,
  updateKostentraeger,
} from "./services";
import { logBusinessEvent } from "@/lib/logger";
import { UserError } from "@/lib/action-result";
import { COST_BEARER_NOT_FOUND } from "@/lib/school-and-cost-bearer";
import { deletionInUseError } from "@/lib/deletion-in-use";

function normalize(input: CostBearerInput) {
  return {
    name: input.name,
    email: input.email ?? null,
    address: input.address ?? null,
  };
}

export const CostBearersFacade = {
  async list() {
    return listKostentraeger();
  },

  async getById(id: string) {
    return findKostentraegerById(id);
  },

  async create(input: CostBearerInput) {
    const parsed = CreateKostentraegerSchema.parse(input);
    const created = await createKostentraeger(normalize(parsed));
    logBusinessEvent("COST_BEARER_CREATED", { costBearerId: created.id });
    return created;
  },

  async update(id: string, input: CostBearerInput) {
    const parsed = UpdateKostentraegerSchema.parse(input);
    const existing = await findKostentraegerById(id);
    if (!existing) throw new UserError(COST_BEARER_NOT_FOUND);
    return updateKostentraeger(id, normalize(parsed));
  },

  /**
   * Deletes a cost bearer that no child and no pool uses. Otherwise the
   * delete is refused, counting the children and naming the pools (#417):
   * the children would silently drop out of its export, and a pool can't be
   * without a cost bearer. A cost bearer that is already gone is refused too.
   * What uses it is read after its row is locked, so a child or pool given
   * the cost bearer at that moment can't slip past it.
   */
  async delete(id: string) {
    await runInCostBearerTransaction(async (tx) => {
      const costBearer = await findKostentraegerForDeletion(id, tx);
      if (!costBearer) throw new UserError(COST_BEARER_NOT_FOUND);
      const inUse = deletionInUseError(
        "costBearer",
        costBearer._count.children,
        costBearer.pools.map((pool) => pool.name),
      );
      if (inUse) throw new UserError(inUse);
      await deleteKostentraegerById(id, tx);
    });
  },
};
