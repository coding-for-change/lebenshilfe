import { MemberWarning } from "./member-warning";
import type { CurrentPool } from "./types";

/** A member who leaves another pool when the form is saved. */
export type PoolMove = { id: string; name: string; fromPool: string };

/**
 * The selected members who belong to another pool now, in the order of
 * `options`. One pool per member, so saving takes them out of it (#425).
 * `poolId` is the pool being edited, null for a new one.
 */
export function poolMoves<T extends { id: string; pool: CurrentPool }>(
  options: T[],
  selectedIds: string[],
  poolId: string | null,
  nameOf: (option: T) => string,
): PoolMove[] {
  return options.flatMap((option) =>
    option.pool && option.pool.id !== poolId && selectedIds.includes(option.id)
      ? [{ id: option.id, name: nameOf(option), fromPool: option.pool.name }]
      : [],
  );
}

/** Names each member who leaves another pool, and that pool. */
export function PoolMoveWarning({ moves }: { moves: PoolMove[] }) {
  if (moves.length === 0) return null;
  return (
    <MemberWarning>
      {moves.map((move) => (
        <p key={move.id}>
          {`${move.name} ist bereits im Pool „${move.fromPool}“ und wird dort entfernt.`}
        </p>
      ))}
    </MemberWarning>
  );
}
