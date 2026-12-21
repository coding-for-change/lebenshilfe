import type { Event } from "@/generated/prisma";
import { billedMinutes } from "@/lib/billed-minutes";
import { spanMinutes } from "@/lib/dates";

// The Schulbegleiter's own totals: the day's total in the day view and the
// month's totals in the hand-over (#483). They count the time the
// Schulbegleiter worked, measured with the export's own function
// (billedMinutes in src/lib/billed-minutes.ts):
// - An entry whose times are not a real span (stored before #399, such as
//   12:00–08:00 or an end at "25:00") counts 0 minutes, as the export bills
//   it. The screens mark it with "Zeiten prüfen" (TimesToCheckBadge).
// - Direct work at the same time counts once per day for the Schulbegleiter,
//   across children, Vertretungen and pool work (DECISIONS.md, "One
//   Schulbegleiter with two children at the same time"). Each child's own
//   hours, and what is billed for each child, stay as they are.
// - Indirect hours count once per day and child, as the export bills them,
//   but are not merged across children: only direct work is, as #483 says
//   nothing about indirect hours.

/** What the totals read of an entry. */
export type OwnEntry = Pick<
  Event,
  "date" | "type" | "startTime" | "endTime" | "childId"
>;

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
 * for several children (or a pool) at the same time counts once. A
 * Vertretung that falls into the Schulbegleiter's own direct work at the same
 * time adds nothing: that time counts once, as direct work. Indirect hours
 * count once per day and child. So the direct, Vertretung and indirect
 * minutes add up to the total.
 */
export function ownTotals<E extends OwnEntry>(
  entries: E[],
  isVertretung: (entry: E) => boolean = () => false,
): OwnTotals {
  const work: E[] = [];
  const indirectByChild = new Map<string | null, E[]>();
  let sickDays = 0;
  for (const entry of entries) {
    if (entry.type === "SICK") {
      sickDays += 1;
    } else if (entry.type === "INDIRECT") {
      const child = entry.childId;
      indirectByChild.set(child, [
        ...(indirectByChild.get(child) ?? []),
        entry,
      ]);
    } else {
      work.push(entry);
    }
  }
  const workMinutes = mergedMinutes(work);
  const directMinutes = mergedMinutes(work.filter((e) => !isVertretung(e)));
  let indirectMinutes = 0;
  for (const childEntries of indirectByChild.values()) {
    indirectMinutes += mergedMinutes(childEntries);
  }
  return {
    directMinutes,
    vertretungMinutes: workMinutes - directMinutes,
    indirectMinutes,
    totalMinutes: workMinutes + indirectMinutes,
    sickDays,
  };
}
