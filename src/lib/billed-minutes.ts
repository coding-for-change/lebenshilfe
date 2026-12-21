import { minutesToTime, shiftTime, spanMinutes, timeToMinutes } from "./dates";

// How the Kostenträger export measures the time it bills, for every feature
// that has to name the same number: the export itself, and the pools and
// children pages, which tell an admin how many signed hours the deletion of a
// pool (#397) or a child (#422) leaves unbilled.

/** What billing reads of an entry. */
export type BilledEntry = {
  userId: string;
  date: Date;
  startTime: string | null;
  endTime: string | null;
};

/** An entry's time on its day, as the export lists and bills it. */
export type Block<E extends Pick<BilledEntry, "userId">> = {
  start: string;
  end: string;
  event: E;
};

/** The blocks of the entries that have times, in their order. */
export function blocksOf<
  E extends Pick<BilledEntry, "userId" | "startTime" | "endTime">,
>(events: E[]): Block<E>[] {
  const blocks: Block<E>[] = [];
  for (const event of events) {
    if (event.startTime && event.endTime) {
      blocks.push({ start: event.startTime, end: event.endTime, event });
    }
  }
  return blocks;
}

/**
 * One day's blocks, with the overlapping blocks of one Schulbegleiter merged
 * into one (#412): a form sent twice, or the same morning entered again, is
 * billed once. Such entries are refused when they are made; this is for the
 * ones already stored. Blocks of two Schulbegleiter are never merged (how
 * such a day is billed is open, #453), and neither are blocks that only
 * touch (10:00–12:00 after 08:00–10:00). A merged block stands where its
 * first block was listed; a block that is not a real span (#399) stays as it
 * is.
 */
export function mergeOwnOverlaps<E extends Pick<BilledEntry, "userId">>(
  blocks: Block<E>[],
): Block<E>[] {
  const merged: (Block<E> | null)[] = [];
  for (const block of blocks) {
    if (spanMinutes(block.start, block.end) === 0) {
      merged.push(block);
      continue;
    }
    let into: Block<E> | null = null;
    let start = timeToMinutes(block.start);
    let end = timeToMinutes(block.end);
    for (let index = 0; index < merged.length; index += 1) {
      const other = merged[index];
      if (
        !other ||
        other.event.userId !== block.event.userId ||
        spanMinutes(other.start, other.end) === 0 ||
        timeToMinutes(other.start) >= end ||
        timeToMinutes(other.end) <= start
      ) {
        continue;
      }
      start = Math.min(start, timeToMinutes(other.start));
      end = Math.max(end, timeToMinutes(other.end));
      // A block that overlaps two earlier ones joins them into the first.
      if (into) merged[index] = null;
      else into = other;
    }
    if (into) {
      into.start = minutesToTime(start);
      into.end = minutesToTime(end);
    } else {
      merged.push({ ...block });
    }
  }
  return merged.filter((block): block is Block<E> => block !== null);
}

/** A child's "Vorviertelstunde" and "Nachviertelstunde" switches. */
export type QuarterHours = { before: boolean; after: boolean };

/**
 * Vor-/Nachviertelstunde: widens one day's direct-service span by a quarter
 * hour on each enabled side, changing `blocks` in place. Applied once per
 * child and day — to the earliest start and the latest end of all its
 * blocks, never per block or per Schulbegleiter — so a multi-block day still
 * gains at most 15 min per side. On a tie, the first block listed gets it, in
 * every scope. This is a billing-only convention: the underlying
 * Einträge/Historie stay untouched; the widening lives solely in the export
 * (and in what the children page says a child's deletion leaves unbilled,
 * #422). A block that is not a real span (an impossible time, or an end that
 * is not after its start, #399) bills 0 hours and gets no quarter hour.
 */
export function addQuarterHours<E extends Pick<BilledEntry, "userId">>(
  blocks: Block<E>[],
  quarterHours: QuarterHours,
): void {
  const billable = blocks
    .map((block, index) => ({ block, index }))
    .filter(({ block }) => spanMinutes(block.start, block.end) > 0);
  if (billable.length === 0) return;
  let earliestIndex = billable[0].index;
  let latestIndex = billable[0].index;
  for (const { block, index } of billable) {
    if (
      timeToMinutes(block.start) < timeToMinutes(blocks[earliestIndex].start)
    ) {
      earliestIndex = index;
    }
    if (timeToMinutes(block.end) > timeToMinutes(blocks[latestIndex].end)) {
      latestIndex = index;
    }
  }
  if (quarterHours.before) {
    blocks[earliestIndex].start = shiftTime(blocks[earliestIndex].start, -15);
  }
  if (quarterHours.after) {
    blocks[latestIndex].end = shiftTime(blocks[latestIndex].end, 15);
  }
}

/**
 * The minutes the export bills for these entries: per day, each
 * Schulbegleiter's overlapping entries counted once (#412). Pass only the
 * entries to bill (signed, not deleted, of one type). With `quarterHours`,
 * each day also gets the child's quarter hours (addQuarterHours), as the
 * child export adds them to direct work; without, the minutes are those
 * before any quarter hour (indirect work, pool work).
 */
export function billedMinutes(
  entries: BilledEntry[],
  quarterHours?: QuarterHours,
): number {
  const byDay = new Map<number, BilledEntry[]>();
  for (const entry of entries) {
    const day = entry.date.getTime();
    byDay.set(day, [...(byDay.get(day) ?? []), entry]);
  }
  let total = 0;
  for (const dayEntries of byDay.values()) {
    const blocks = mergeOwnOverlaps(blocksOf(dayEntries));
    if (quarterHours) addQuarterHours(blocks, quarterHours);
    for (const block of blocks) {
      total += spanMinutes(block.start, block.end);
    }
  }
  return total;
}
