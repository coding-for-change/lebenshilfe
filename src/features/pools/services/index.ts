import "server-only";

export {
  listPools,
  findPoolById,
  createPool,
  updatePool,
  runInPoolSaveTransaction,
  deletePoolById,
  listSignedPoolWork,
  listPoolMembers,
  lockPoolForDeletion,
  runInPoolDeletionTransaction,
  type PoolMembers,
  type PoolWithRelations,
} from "./pools";
export {
  setPoolChildren,
  setPoolAssistants,
  runInMembersTransaction,
  lockChildrenAndListUnknown,
  lockProfilesAndListUnknown,
} from "./members";
// The member changes take the pool's row first, before the members, as every
// write of pool work does (src/lib/entry-overlap.ts): deleting a pool locks
// the pool row before its members too, so they run one after the other
// instead of waiting for each other in a circle. False when there is no such
// pool.
export { lockPool } from "@/lib/entry-overlap";
// A new or changed pool locks its school and cost bearer before it is saved,
// after the pool's own row, and refuses one deleted meanwhile (#417), as a
// child does.
export { assertSchoolAndCostBearerExist } from "@/lib/school-and-cost-bearer";
