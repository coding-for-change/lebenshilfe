import type { Event } from "@/generated/prisma/browser";
import { billedMinutes } from "@/lib/billed-minutes";
import { spanMinutes } from "@/lib/dates";

// The Schulbegleiter's own totals: the day's total in the day view and the
// month's totals in the hand-over (#483). They count the time the
// Schulbegleiter worked, measured with the export's own function
// (billedMinutes in src/lib/billed-minutes.ts). The bill doesn't change:
// - An entry whose times are not a real span (stored before #399, such as
//   12:00–08:00 or an end at "25:00") counts 0 minutes, as the export bills
//   it. The screens mark it with "Zeiten prüfen" (TimesToCheckBadge).
// - Direct work at the same time counts once per day for the Schulbegleiter,
//   across children, Vertretungen and pool work (DECISIONS.md, "One
//   Schulbegleiter with two children at the same time"). Each child's own
//   hours, and what is billed for each child, stay as they are.
// - "Direkt" and "Vertretung" each show their own time. Time they share counts
//   in both, and once in the total, so they can add up to more than the
//   total; the hand-over says by how much (overlapMinutes).
// - Indirect hours at the same time count once per day, also for different
//   children, but are not merged with direct work: indirect hours at the time
//   of direct work for another child count in both.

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
 * The minutes of these entries as the export measures them: per day, time
 * that two of them share counts once, and entries that only touch
 * (08:00–10:00, 10:00–12:00) share none. They are all one Schulbegleiter's
 * own, so one key stands for that person.
 */
function mergedMinutes(entries: OwnEntry[]): number {
  return billedMinutes(
    entries.map(({ date, startTime, endTime }) => ({
      userId: "own",
      date,
      startTime,
      endTime,
    })),
  );
}

export type OwnTotals = {
  /** The Schulbegleiter's own direct work (for a child or a pool). */
  directMinutes: number;
  /** The Vertretungen, also where they share time with the direct work. */
  vertretungMinutes: number;
  indirectMinutes: number;
  /**
   * The time "Direkt" and "Vertretung" share: it counts in both, and once in
   * the total.
   */
  overlapMinutes: number;
  /**
   * Everything the Schulbegleiter worked: the direct work and Vertretungen
   * with shared time counted once, plus the indirect hours.
   */
  totalMinutes: number;
  sickDays: number;
};

/**
 * The totals of one Schulbegleiter's entries (#483). Per day, direct work for
 * several children (or a pool) at the same time counts once, and so do
 * Vertretungen at the same time, and indirect hours at the same time. A
 * Vertretung at the time of the Schulbegleiter's own direct work counts under
 * both, and once in the total. Indirect hours are not merged with direct work.
 */
export function ownTotals<E extends OwnEntry>(
  entries: E[],
  isVertretung: (entry: E) => boolean = () => false,
): OwnTotals {
  const direct: E[] = [];
  const vertretungen: E[] = [];
  const indirect: E[] = [];
  let sickDays = 0;
  for (const entry of entries) {
    if (entry.type === "SICK") sickDays += 1;
    else if (entry.type === "INDIRECT") indirect.push(entry);
    else if (isVertretung(entry)) vertretungen.push(entry);
    else direct.push(entry);
  }
  const directMinutes = mergedMinutes(direct);
  const vertretungMinutes = mergedMinutes(vertretungen);
  const workMinutes = mergedMinutes([...direct, ...vertretungen]);
  const indirectMinutes = mergedMinutes(indirect);
  return {
    directMinutes,
    vertretungMinutes,
    indirectMinutes,
    overlapMinutes: directMinutes + vertretungMinutes - workMinutes,
    totalMinutes: workMinutes + indirectMinutes,
    sickDays,
  };
}
