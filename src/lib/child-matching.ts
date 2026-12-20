import "server-only";

import { prisma } from "@/lib/prisma";

export type ChildMatchResult = {
  childId: string;
  vorviertelstunde: boolean;
  nachviertelstunde: boolean;
};

type ChildName = { firstName: string; lastName: string };

function normalize(s: string): string {
  return s.toLowerCase().trim().replace(/\s+/g, " ");
}

// The typed name is the child's "Vorname Nachname" or "Nachname Vorname";
// case and extra spaces do not count.
function isExactMatch(child: ChildName, query: string): boolean {
  const full = normalize(`${child.firstName} ${child.lastName}`);
  const reversed = normalize(`${child.lastName} ${child.firstName}`);
  return query === full || query === reversed;
}

async function loadChildren() {
  return prisma.child.findMany({
    select: {
      id: true,
      firstName: true,
      lastName: true,
      vorviertelstunde: true,
      nachviertelstunde: true,
    },
  });
}

/** Every child the typed name matches exactly. */
export async function exactMatchChildren(
  nameText: string,
): Promise<ChildMatchResult[]> {
  const query = normalize(nameText);
  return (await loadChildren())
    .filter((child) => isExactMatch(child, query))
    .map((child) => ({
      childId: child.id,
      vorviertelstunde: child.vorviertelstunde,
      nachviertelstunde: child.nachviertelstunde,
    }));
}

/**
 * The one child the typed name matches exactly. A name that matches no child,
 * or two or more children, gives null: it does not say which child is meant,
 * so an admin assigns the request (#400).
 */
export async function exactMatchChild(
  nameText: string,
): Promise<ChildMatchResult | null> {
  const matches = await exactMatchChildren(nameText);
  return matches.length === 1 ? matches[0] : null;
}

/** How many children each typed name matches exactly, in the same order. */
export async function countExactMatches(
  nameTexts: string[],
): Promise<number[]> {
  const children = await loadChildren();
  return nameTexts.map((nameText) => {
    const query = normalize(nameText);
    return children.filter((child) => isExactMatch(child, query)).length;
  });
}
