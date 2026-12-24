import {
  hasVersionOn,
  versionInEffect,
  weekdayOfIso,
  type DayBlock,
  type PlanVersion,
  type ResolvedDay,
} from "@/lib/schedule";
import { hasStundenplan } from "@/lib/schedule";
import type { Span } from "@/lib/calendar-fill";

/**
 * The weekly Stundenplan's blocks of a date: the version of its weekday in
 * effect then (none = no school that weekday). Null when no version of any
 * weekday is in effect: the child has no weekly Stundenplan then.
 */
export function weeklyBlocksOn(
  versions: PlanVersion[],
  dateIso: string,
): DayBlock[] | null {
  if (!hasVersionOn(versions, dateIso)) return null;
  return (
    versionInEffect(versions, weekdayOfIso(dateIso), dateIso)?.blocks ?? []
  );
}

const spans = (blocks: DayBlock[]): Span[] =>
  blocks.map((b) => ({ start: b.startTime, end: b.endTime }));

/**
 * The child's Stundenplan as the Zuweisung form checks it (FormLessons): the
 * date's (`day`, resolved) and the weekly one of its weekday.
 */
export function formLessons(
  versions: PlanVersion[],
  day: ResolvedDay & { date: string },
): { day: Span[] | null; weekly: Span[] | null } {
  const weekly = weeklyBlocksOn(versions, day.date);
  return {
    day: hasStundenplan(day) ? spans(day.blocks) : null,
    weekly: weekly ? spans(weekly) : null,
  };
}
