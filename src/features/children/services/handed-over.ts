import "server-only";

import { Prisma } from "@/generated/prisma";
import type { Db } from "@/lib/prisma";
import { lockHandOver } from "@/lib/month-handover";
import { lockProfileForPlan } from "./assignments";
import type { HandedOverMonth } from "../handed-over-plan";

/**
 * The months from `from` (its month included) on that the Schulbegleiter have
 * handed over to the teacher, oldest first. Until the transaction ends none
 * of them can hand over another one: it locks their profiles and then their
 * user rows, the hand-over's lock, each in a fixed order. Take it after the
 * child's lock, in the app's order (src/lib/month-handover.ts). The reports
 * are read with a lock (FOR SHARE), so one committed while this waited is
 * seen, whatever the transaction read before.
 */
export async function lockHandedOverMonths(
  profileIds: string[],
  from: Date,
  tx: Db,
): Promise<HandedOverMonth[]> {
  const ids = [...new Set(profileIds)].sort();
  for (const id of ids) await lockProfileForPlan(id, tx);
  const profiles = await tx.schoolAssistantProfile.findMany({
    where: { id: { in: ids }, userId: { not: null } },
    select: { id: true, name: true, userId: true },
  });
  const byUser = new Map(profiles.map((p) => [p.userId!, p]));
  const userIds = [...byUser.keys()].sort();
  if (userIds.length === 0) return [];
  for (const userId of userIds) await lockHandOver(tx, userId);
  const firstMonth = from.getUTCFullYear() * 12 + from.getUTCMonth() + 1;
  const reports = await tx.$queryRaw<
    { userId: string; year: number; month: number }[]
  >`
    SELECT userId, year, month FROM monthly_report
    WHERE userId IN (${Prisma.join(userIds)})
      AND year * 12 + month >= ${firstMonth}
    ORDER BY year, month, userId FOR SHARE`;
  return reports.map(({ userId, year, month }) => {
    const { id, name } = byUser.get(userId)!;
    return { profileId: id, name, year, month };
  });
}
