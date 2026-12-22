import { formatQuotedList } from "./utils";

// A school or cost bearer that children or pools still use can't be deleted
// (#417, DECISIONS.md "Cost bearers and schools in use can't be deleted").
// Its children would lose their school, and with it the holiday plan that
// decides on which days they can have direct work, or silently drop out of
// the cost bearer's export; a pool can't be without either. The facades
// refuse the delete with this message, and the schools page shows it before
// the admin confirms. Shared by both features, which word it alike.

const WORDING = {
  school: {
    children: (count: number) =>
      count === 1
        ? "Diese Schule besucht noch 1 Kind."
        : `Diese Schule besuchen noch ${count} Kinder.`,
    pools: "Diese Schule wird noch",
    poolsToo: "Außerdem wird sie noch",
    another: "eine andere Schule",
  },
  costBearer: {
    children: (count: number) =>
      `Dieser Kostenträger ist noch ${
        count === 1 ? "1 Kind" : `${count} Kindern`
      } zugeordnet.`,
    pools: "Dieser Kostenträger wird noch",
    poolsToo: "Außerdem wird er noch",
    another: "einen anderen Kostenträger",
  },
} as const;

/**
 * Why the school or cost bearer can't be deleted, or null when no child and
 * no pool uses it. Children are counted, pools named, for example "Diese
 * Schule besuchen noch 2 Kinder. Außerdem wird sie noch vom Pool „Pool Nord“
 * verwendet. Bitte zuerst den Kindern eine andere Schule zuweisen und den
 * Pool ändern oder löschen."
 */
export function deletionInUseError(
  kind: keyof typeof WORDING,
  childCount: number,
  poolNames: readonly string[],
): string | null {
  const wording = WORDING[kind];
  const usedBy: string[] = [];
  const todo: string[] = [];
  if (childCount > 0) {
    usedBy.push(wording.children(childCount));
    todo.push(
      `${childCount === 1 ? "dem Kind" : "den Kindern"} ${wording.another} zuweisen`,
    );
  }
  if (poolNames.length > 0) {
    const pools = `${
      poolNames.length === 1 ? "vom Pool" : "von den Pools"
    } ${formatQuotedList(poolNames)}`;
    usedBy.push(
      `${childCount > 0 ? wording.poolsToo : wording.pools} ${pools} verwendet.`,
    );
    todo.push(
      `${poolNames.length === 1 ? "den Pool" : "die Pools"} ändern oder löschen`,
    );
  }
  if (usedBy.length === 0) return null;
  return `${usedBy.join(" ")} Bitte zuerst ${todo.join(" und ")}.`;
}
