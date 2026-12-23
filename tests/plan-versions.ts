import type { DayBlock, PlanVersion } from "@/lib/schedule";

/**
 * A whole week valid from a date, as one version per weekday: the weekdays
 * without a block get a version without blocks (nothing on that weekday).
 */
export function weekVersions(
  id: string,
  validFrom: string,
  blocks: (DayBlock & { weekday: number })[],
): PlanVersion[] {
  return Array.from({ length: 7 }, (_, weekday) => ({
    id: `${id}-${weekday}`,
    weekday,
    validFrom,
    blocks: blocks
      .filter((b) => b.weekday === weekday)
      .map(({ id, startTime, endTime }) => ({ id, startTime, endTime })),
  }));
}
