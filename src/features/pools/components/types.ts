/**
 * The pool a child or Schulbegleiter belongs to now, null for none. One pool
 * per member: joining a pool takes them out of this one.
 */
export type CurrentPool = { id: string; name: string } | null;

export type PoolChildOption = {
  id: string;
  firstName: string;
  lastName: string;
  schoolId: string | null;
  pool: CurrentPool;
};

export type PoolAssistantOption = {
  id: string;
  name: string;
  email: string;
  pool: CurrentPool;
};
