import "server-only";

import { prisma } from "@/lib/prisma";
import { isChildNamed } from "@/lib/child-name";

export type ChildMatchResult = { childId: string };

async function loadChildren() {
  return prisma.child.findMany({
    select: { id: true, firstName: true, lastName: true },
  });
}

/**
 * The one child the typed name matches exactly. A name that matches no child,
 * or two or more children, gives null: it does not say which child is meant,
 * so an admin assigns the request (#400). It decides what a submission
 * writes, never what the Schulbegleiter gets back: they see their entry as
 * waiting for the admin either way (decided 2026-12-23).
 */
export async function exactMatchChild(
  nameText: string,
): Promise<ChildMatchResult | null> {
  const matches = (await loadChildren()).filter((child) =>
    isChildNamed(child, nameText),
  );
  return matches.length === 1 ? { childId: matches[0].id } : null;
}

/** How many children each typed name matches exactly, in the same order. */
export async function countExactMatches(
  nameTexts: string[],
): Promise<number[]> {
  const children = await loadChildren();
  return nameTexts.map(
    (nameText) =>
      children.filter((child) => isChildNamed(child, nameText)).length,
  );
}
