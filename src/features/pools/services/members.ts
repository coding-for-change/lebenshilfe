import "server-only";

import { prisma } from "@/lib/prisma";

// Replaces the full set of members on a pool: unlinks those removed, links the
// listed ones (moving them out of any other pool — one pool per member).
export async function setPoolChildren(poolId: string, childIds: string[]) {
  await prisma.$transaction([
    prisma.child.updateMany({
      where: { poolId, id: { notIn: childIds } },
      data: { poolId: null },
    }),
    prisma.child.updateMany({
      where: { id: { in: childIds } },
      data: { poolId },
    }),
  ]);
}

export async function setPoolAssistants(poolId: string, profileIds: string[]) {
  await prisma.$transaction([
    prisma.schoolAssistantProfile.updateMany({
      where: { poolId, id: { notIn: profileIds } },
      data: { poolId: null },
    }),
    prisma.schoolAssistantProfile.updateMany({
      where: { id: { in: profileIds } },
      data: { poolId },
    }),
  ]);
}

/** The ids in `childIds` that belong to no child. */
export async function findUnknownChildIds(childIds: string[]) {
  const found = await prisma.child.findMany({
    where: { id: { in: childIds } },
    select: { id: true },
  });
  const known = new Set(found.map((c) => c.id));
  return childIds.filter((id) => !known.has(id));
}

/** The ids in `profileIds` that belong to no Schulbegleiter profile. */
export async function findUnknownProfileIds(profileIds: string[]) {
  const found = await prisma.schoolAssistantProfile.findMany({
    where: { id: { in: profileIds } },
    select: { id: true },
  });
  const known = new Set(found.map((p) => p.id));
  return profileIds.filter((id) => !known.has(id));
}
