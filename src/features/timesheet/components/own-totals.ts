import type { Event } from "@/generated/prisma";
import { spanMinutes, timeToMinutes } from "@/lib/dates";

// The Schulbegleiter's own totals: the day's total in the day view and the
// month's totals in the hand-over (#483). They count the time the
// Schulbegleiter worked, measured like the export measures it:
// - An entry whose times are not a real span (stored before #399, such as
//   12:00–08:00 or an end at "25:00") counts 0 minutes, as the export bills
//   it. The screens mark it with "Zeiten prüfen" (TimesToCheckBadge).
// - Direct work for two children at the same time counts once for the
//   Schulbegleiter (DECISIONS.md, "One Schulbegleiter with two children at
//   the same time"). Each child's own hours, and what is billed for each
//   child, stay as they are.
// - Indirect hours are added up entry by entry, also where they overlap: only
//   direct work is merged, as #483 says nothing about indirect hours.
// PR #493 moves the export's merge into src/lib/billed-minutes.ts; once that
// is on main, coveredMinutes could reuse it.

/** What the totals read of an entry. */
export type OwnEntry = Pick<Event, "date" | "type" | "startTime" | "endTime">;

type Times = Pick<Event, "startTime" | "endTime">;

/**
 * The minutes of one entry: 0 without times, and 0 for times that are not a
 * real span (an end that is not after the start, or not a clock time).
 */
export function entryMinutes(entry: Times): number {
  return entry.startTime && entry.endTime
    ? spanMinutes(entry.startTime, entry.endTime)
    : 0;
}

/**
 * Whether an entry has times that are not a real span: stored before #399,
 * it ends before it starts or at an impossible time. It counts 0 hours, and
 * the screens ask to check its times instead of showing its length.
 */
export function hasTimesToCheck(entry: Times): boolean {
  return !!entry.startTime && !!entry.endTime && entryMinutes(entry) === 0;
}

/**
 * The minutes that a day's entries cover together: time that two of them
 * share counts once. Entries that only touch (08:00–10:00, 10:00–12:00) share
 * no time.
 */
function coveredMinutes(entries: Times[]): number {
  const spans = entries
    .flatMap((entry) =>
      entry.startTime && entry.endTime && entryMinutes(entry) > 0
        ? [
            {
              start: timeToMinutes(entry.startTime),
              end: timeToMinutes(entry.endTime),
            },
          ]
        : [],
    )
    .sort((a, b) => a.start - b.start);
  let total = 0;
  let coveredUntil = 0;
  for (const { start, end } of spans) {
    total += Math.max(0, end - Math.max(start, coveredUntil));
    coveredUntil = Math.max(coveredUntil, end);
  }
  return total;
}

export type OwnTotals = {
  /** Direct work, without the Vertretungen. */
  directMinutes: number;
  /** Vertretungen: the time they add to the direct work. */
  vertretungMinutes: number;
  indirectMinutes: number;
  /** Everything the Schulbegleiter worked: direct, Vertretung, indirect. */
  totalMinutes: number;
  sickDays: number;
};

/**
 * The totals of one Schulbegleiter's entries (#483). Per day, the direct work
 * for several children at the same time counts once. A Vertretung that falls
 * into the Schulbegleiter's own direct work at the same time adds nothing: that
 * time counts once, as direct work. So the direct, Vertretung and indirect
 * minutes add up to the total.
 */
export function ownTotals<E extends OwnEntry>(
  entries: E[],
  isVertretung: (entry: E) => boolean = () => false,
): OwnTotals {
  const workByDay = new Map<string, E[]>();
  let indirectMinutes = 0;
  let sickDays = 0;
  for (const entry of entries) {
    if (entry.type === "SICK") {
      sickDays += 1;
    } else if (entry.type === "INDIRECT") {
      indirectMinutes += entryMinutes(entry);
    } else {
      const day = entry.date.toISOString().slice(0, 10);
      workByDay.set(day, [...(workByDay.get(day) ?? []), entry]);
    }
  }
  let directMinutes = 0;
  let workMinutes = 0;
  for (const work of workByDay.values()) {
    directMinutes += coveredMinutes(work.filter((e) => !isVertretung(e)));
    workMinutes += coveredMinutes(work);
  }
  return {
    directMinutes,
    vertretungMinutes: workMinutes - directMinutes,
    indirectMinutes,
    totalMinutes: workMinutes + indirectMinutes,
    sickDays,
  };
}
