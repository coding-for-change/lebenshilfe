import { minutesToTime, spanMinutes, timeToMinutes } from "@/lib/dates";
import { holidayOn, type SchoolHoliday } from "@/lib/school-holiday";
import type { DayPlan, TimeSpan } from "./schemas";

// Two items of Handlungsbedarf about a child's direct work (decided
// 2026-12-21), worked out from plain rows so the minute arithmetic can be
// tested without a database:
// - WORK_OUTSIDE_SCHEDULE: an entry's time outside the child's Stundenplan
//   blocks of that weekday, one minute already counts. A day without any
//   block, and a public or school holiday of the child's school, are outside
//   in full.
// - TWO_SCHULBEGLEITER_AT_ONCE: two different Schulbegleiter with the same
//   child at the same time, one item per pair and day.
// An entry is measured as the export bills it (spanMinutes): an entry
// without times, or one that is not a real span (an end not after its start,
// a time that does not exist, #399), lasts no time, so it is never outside
// and never at the same time as another.

/** A live entry of direct work for a child, as the checks read it. */
export type DirectWork = {
  id: string;
  childId: string;
  userId: string;
  /** `YYYY-MM-DD` */
  date: string;
  startTime: string | null;
  endTime: string | null;
};

/** Minutes since midnight, start included, end excluded. */
type Range = [number, number];

/** The minutes of a real span, or null for one that lasts no time. */
function rangeOf(span: {
  startTime: string | null;
  endTime: string | null;
}): Range | null {
  const { startTime, endTime } = span;
  if (startTime === null || endTime === null) return null;
  if (spanMinutes(startTime, endTime) === 0) return null;
  return [timeToMinutes(startTime), timeToMinutes(endTime)];
}

/** The real spans of a list, as ranges. */
function rangesOf(spans: TimeSpan[]): Range[] {
  const ranges: Range[] = [];
  for (const span of spans) {
    const range = rangeOf(span);
    if (range) ranges.push(range);
  }
  return ranges;
}

/** The ranges joined where they overlap or touch, earliest first. */
function merge(ranges: Range[]): Range[] {
  const sorted =
    ranges.length < 2
      ? ranges
      : [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Range[] = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

/** The minutes of `[start, end)` that no block covers. */
function uncovered([start, end]: Range, blocks: Range[]): number {
  const covered: Range[] = [];
  for (const [s, e] of blocks) {
    const from = Math.max(s, start);
    const to = Math.min(e, end);
    if (from < to) covered.push([from, to]);
  }
  let inside = 0;
  for (const [s, e] of merge(covered)) inside += e - s;
  return end - start - inside;
}

/**
 * The minutes of `entry` outside all `blocks`: 0 when the blocks cover it,
 * one for an entry that starts a minute before the first block. Time between
 * two blocks is outside (08:00–15:00 with 08:00–12:00 and 13:00–15:00: 60).
 * Overlapping blocks count once; a block that is not a real span covers
 * nothing. An entry that is not a real span has no minutes outside.
 */
export function minutesOutside(entry: TimeSpan, blocks: TimeSpan[]): number {
  const own = rangeOf(entry);
  return own ? uncovered(own, rangesOf(blocks)) : 0;
}

/**
 * The time both lists cover, earliest first, joined where it touches:
 * 09:00–10:00 and 10:00–11:00 are 09:00–11:00. Spans that only touch
 * (08:00–10:00 and 10:00–12:00) share no time.
 */
export function sharedTime(a: TimeSpan[], b: TimeSpan[]): TimeSpan[] {
  const shared: Range[] = [];
  for (const [startA, endA] of rangesOf(a)) {
    for (const [startB, endB] of rangesOf(b)) {
      const start = Math.max(startA, startB);
      const end = Math.min(endA, endB);
      if (start < end) shared.push([start, end]);
    }
  }
  return merge(shared).map(([s, e]) => ({
    startTime: minutesToTime(s),
    endTime: minutesToTime(e),
  }));
}

/**
 * The blocks of a day as the item shows them: earliest first, a block entered
 * twice once. A block that is not a real span is shown as stored, so the
 * admin sees it.
 */
function planOf(blocks: TimeSpan[]): TimeSpan[] {
  const sorted = [...blocks].sort(
    (x, y) =>
      x.startTime.localeCompare(y.startTime) ||
      x.endTime.localeCompare(y.endTime),
  );
  return sorted.filter(
    (block, i) =>
      i === 0 ||
      block.startTime !== sorted[i - 1].startTime ||
      block.endTime !== sorted[i - 1].endTime,
  );
}

/** An entry with time outside the plan of its day, before naming. */
export type WorkOutside = {
  entry: DirectWork & TimeSpan;
  plan: DayPlan;
  minutesOutside: number;
};

/**
 * The entries with time outside the child's plan of their day, one result
 * per entry, in the order given. `blocksOf` gives the child's Stundenplan
 * blocks of a weekday (Mon = 0); `holidaysOf` the holidays of the child's
 * school, which take the whole day out of the plan.
 */
export function findWorkOutsideSchedule(
  work: DirectWork[],
  blocksOf: (childId: string, date: string) => TimeSpan[],
  holidaysOf: (childId: string) => readonly SchoolHoliday[],
): WorkOutside[] {
  const found: WorkOutside[] = [];
  // blocksOf gives the same list for the same child and weekday: read its
  // times once, not once per entry.
  const parsed = new Map<TimeSpan[], Range[]>();
  for (const entry of work) {
    const { startTime, endTime } = entry;
    const own = rangeOf(entry);
    if (startTime === null || endTime === null || !own) continue;
    const holiday = holidayOn(holidaysOf(entry.childId), entry.date);
    const blocks = holiday ? [] : blocksOf(entry.childId, entry.date);
    let ranges = blocks.length === 0 ? [] : parsed.get(blocks);
    if (!ranges) {
      ranges = rangesOf(blocks);
      parsed.set(blocks, ranges);
    }
    const outside = uncovered(own, ranges);
    if (outside === 0) continue;
    const timed = { ...entry, startTime, endTime };
    const plan: DayPlan = holiday
      ? { kind: "holiday", name: holiday.name }
      : blocks.length > 0
        ? { kind: "blocks", blocks: planOf(blocks) }
        : { kind: "none" };
    found.push({ entry: timed, plan, minutesOutside: outside });
  }
  return found;
}

/** Two Schulbegleiter with the same child at the same time, before naming. */
export type TwoAtOnce = {
  childId: string;
  date: string;
  /** The two users, the smaller id first. */
  userIds: [string, string];
  /** The time both were with the child, earliest first. */
  sharedTime: TimeSpan[];
};

/**
 * Each pair of different Schulbegleiter whose entries for the same child on
 * the same day overlap, once per pair and day, with all the time they shared
 * that day. Entries of one Schulbegleiter never pair with each other, and
 * entries that only touch (08:00–10:00 and 10:00–12:00) don't overlap.
 */
export function findTwoAtOnce(work: DirectWork[]): TwoAtOnce[] {
  // Most children have one entry a day: group by child and day first, and
  // look at the users only where a day has more.
  const byChildDay = new Map<string, DirectWork[]>();
  for (const entry of work) {
    const key = `${entry.childId}|${entry.date}`;
    const entries = byChildDay.get(key);
    if (entries) entries.push(entry);
    else byChildDay.set(key, [entry]);
  }
  const found: TwoAtOnce[] = [];
  for (const entries of byChildDay.values()) {
    if (entries.length < 2) continue;
    const byUser = new Map<string, TimeSpan[]>();
    for (const { userId, startTime, endTime } of entries) {
      if (startTime === null || endTime === null) continue;
      const spans = byUser.get(userId);
      if (spans) spans.push({ startTime, endTime });
      else byUser.set(userId, [{ startTime, endTime }]);
    }
    if (byUser.size < 2) continue;
    const { childId, date } = entries[0];
    const users = [...byUser.keys()].sort();
    for (let i = 0; i < users.length; i += 1) {
      for (let j = i + 1; j < users.length; j += 1) {
        const shared = sharedTime(
          byUser.get(users[i]) ?? [],
          byUser.get(users[j]) ?? [],
        );
        if (shared.length === 0) continue;
        found.push({
          childId,
          date,
          userIds: [users[i], users[j]],
          sharedTime: shared,
        });
      }
    }
  }
  return found;
}
