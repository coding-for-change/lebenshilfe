import { minutesToTime, spanMinutes, timeToMinutes } from "./dates";

// How the Kostenträger export measures the time it bills, for every feature
// that has to name the same number: the export itself, and the pools page,
// which tells an admin how many signed hours a pool's deletion leaves
// unbilled (#397).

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

/**
 * The minutes the export bills for these entries, before any quarter hour:
 * per day, each Schulbegleiter's overlapping entries counted once (#412).
 * Pass only the entries to bill (signed, not deleted, of one type).
 */
export function billedMinutes(entries: BilledEntry[]): number {
  const byDay = new Map<number, BilledEntry[]>();
  for (const entry of entries) {
    const day = entry.date.getTime();
    byDay.set(day, [...(byDay.get(day) ?? []), entry]);
  }
  let total = 0;
  for (const dayEntries of byDay.values()) {
    for (const block of mergeOwnOverlaps(blocksOf(dayEntries))) {
      total += spanMinutes(block.start, block.end);
    }
  }
  return total;
}
