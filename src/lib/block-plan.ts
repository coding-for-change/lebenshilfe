// A child's Stundenplan as blocks that know who covers them, with validity
// periods (#516, draft). Pure functions on plain data, so the server and the
// browser read and change the plan the same way.
//
// - A block is one weekday slot of a child. Its times (versions) and its
//   people (covers) are two separate histories, each a list of rows valid
//   from/until a date (both inclusive; null = since the beginning /
//   open-ended).
// - An exception changes one date of a block only ("Nur an diesem Tag"):
//   other times, the block cancelled, or other people (a Vertretung).
// - A change asks from when it applies (ChangeScope): from a date on, for all
//   weeks, or only on one day. Changes from a date on cut the history at that
//   date: everything before keeps its value, everything from that date on
//   gets the new one, also over changes planned later.
//
// Dates are `YYYY-MM-DD` strings (IsoDate), compared as text.

import { addDays, parseIsoDate, weekdayIndex, type IsoDate } from "./dates";
import { formatIsoDateUtc } from "./utils";

export type BlockVersionRow = {
  validFrom: IsoDate | null;
  validUntil: IsoDate | null;
  startTime: string;
  endTime: string;
};

export type BlockCoverRow = {
  profileId: string;
  validFrom: IsoDate | null;
  validUntil: IsoDate | null;
};

export type BlockExceptionRow = {
  date: IsoDate;
  /** Null: the block's regular times that day. */
  startTime: string | null;
  endTime: string | null;
  cancelled: boolean;
  /** True: `profileIds` replace the regular people that day. */
  coverOverride: boolean;
  profileIds: string[];
};

export type PlanBlock = {
  id: string;
  childId: string;
  /** Mon = 0 … Sun = 6. */
  weekday: number;
  versions: BlockVersionRow[];
  covers: BlockCoverRow[];
  exceptions: (BlockExceptionRow & { id?: string })[];
};

/** A block as it is planned on one date. */
export type DayBlock = {
  blockId: string;
  childId: string;
  date: IsoDate;
  startTime: string;
  endTime: string;
  regularStartTime: string;
  regularEndTime: string;
  /** Who covers the block on that date in the regular plan. */
  regularProfileIds: string[];
  /** Who covers it that day: the exception's people, or the regular ones. */
  profileIds: string[];
  exceptionId: string | null;
  /** The exception gives the block other times that day. */
  timesChanged: boolean;
  /** Other people than the regular plan that day: a Vertretung. */
  isVertretung: boolean;
  cancelled: boolean;
};

export type ChangeScope =
  | { kind: "from"; date: IsoDate }
  | { kind: "always" }
  | { kind: "day"; date: IsoDate };

type Validity = { validFrom: IsoDate | null; validUntil: IsoDate | null };

export function addIsoDays(date: IsoDate, days: number): IsoDate {
  return formatIsoDateUtc(addDays(parseIsoDate(date), days));
}

export function isoWeekday(date: IsoDate): number {
  return weekdayIndex(parseIsoDate(date));
}

export function validOn(row: Validity, date: IsoDate): boolean {
  return (
    (row.validFrom === null || row.validFrom <= date) &&
    (row.validUntil === null || date <= row.validUntil)
  );
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

function byTime(a: { startTime: string }, b: { startTime: string }) {
  return a.startTime.localeCompare(b.startTime);
}

/** The regular plan of a block on a date, before its exception. */
function regularOn(block: PlanBlock, date: IsoDate) {
  if (isoWeekday(date) !== block.weekday) return null;
  const version = block.versions.find((v) => validOn(v, date));
  if (!version) return null;
  const profileIds = [
    ...new Set(
      block.covers.filter((c) => validOn(c, date)).map((c) => c.profileId),
    ),
  ].sort();
  return { version, profileIds };
}

/**
 * The block as planned on `date`: null when it does not exist that day (other
 * weekday, or no version valid then). A cancelled block comes back with
 * `cancelled`, so the admin's view can show it; the readers skip it.
 */
export function blockOn(block: PlanBlock, date: IsoDate): DayBlock | null {
  const regular = regularOn(block, date);
  if (!regular) return null;
  const exception = block.exceptions.find((e) => e.date === date) ?? null;
  const timesChanged = !!exception?.startTime && !!exception.endTime;
  const coverOverride = !!exception?.coverOverride;
  const profileIds = coverOverride
    ? [...new Set(exception!.profileIds)].sort()
    : regular.profileIds;
  return {
    blockId: block.id,
    childId: block.childId,
    date,
    startTime: timesChanged ? exception!.startTime! : regular.version.startTime,
    endTime: timesChanged ? exception!.endTime! : regular.version.endTime,
    regularStartTime: regular.version.startTime,
    regularEndTime: regular.version.endTime,
    regularProfileIds: regular.profileIds,
    profileIds,
    exceptionId: exception?.id ?? null,
    timesChanged,
    isVertretung: coverOverride && !sameSet(profileIds, regular.profileIds),
    cancelled: !!exception?.cancelled,
  };
}

/**
 * The blocks planned on `date`, earliest first. Cancelled blocks only with
 * `includeCancelled` (the admin's calendar shows them struck through).
 */
export function planOn(
  blocks: PlanBlock[],
  date: IsoDate,
  { includeCancelled = false }: { includeCancelled?: boolean } = {},
): DayBlock[] {
  return blocks
    .map((b) => blockOn(b, date))
    .filter((b): b is DayBlock => !!b && (includeCancelled || !b.cancelled))
    .sort(byTime);
}

/** Every block planned from `from` to `to` (both included), by date. */
export function planInRange(
  blocks: PlanBlock[],
  from: IsoDate,
  to: IsoDate,
): DayBlock[] {
  const out: DayBlock[] = [];
  for (let d = from; d <= to; d = addIsoDays(d, 1)) {
    out.push(...planOn(blocks, d));
  }
  return out;
}

// ----- Changing a history ---------------------------------------------------

/**
 * Cuts a history at `from`: rows that end before it stay, a row that runs
 * over it ends the day before, rows that start on or after it go. With
 * `from` null everything goes.
 */
function cutBefore<T extends Validity>(rows: T[], from: IsoDate | null): T[] {
  if (from === null) return [];
  const dayBefore = addIsoDays(from, -1);
  const out: T[] = [];
  for (const row of rows) {
    if (row.validFrom !== null && row.validFrom >= from) continue;
    if (row.validUntil !== null && row.validUntil < from) {
      out.push(row);
    } else {
      out.push({ ...row, validUntil: dayBefore });
    }
  }
  return out;
}

/** Joins rows of one key that follow each other without a gap. */
function mergeAdjacent<T extends Validity>(
  rows: T[],
  sameValue: (a: T, b: T) => boolean,
): T[] {
  const sorted = [...rows].sort((a, b) =>
    (a.validFrom ?? "").localeCompare(b.validFrom ?? ""),
  );
  const out: T[] = [];
  for (const row of sorted) {
    const prev = out.at(-1);
    if (
      prev &&
      sameValue(prev, row) &&
      prev.validUntil !== null &&
      row.validFrom !== null &&
      addIsoDays(prev.validUntil, 1) === row.validFrom
    ) {
      out[out.length - 1] = { ...prev, validUntil: row.validUntil };
    } else {
      out.push(row);
    }
  }
  return out;
}

/** When the block's life ends: the latest end of its versions (null = open). */
function lastDay(versions: BlockVersionRow[]): IsoDate | null {
  if (versions.some((v) => v.validUntil === null)) return null;
  return versions.reduce<IsoDate | null>(
    (max, v) => (max === null || v.validUntil! > max ? v.validUntil : max),
    null,
  );
}

/** When the block's life starts: the earliest start of its versions. */
function firstDay(versions: BlockVersionRow[]): IsoDate | null {
  if (versions.some((v) => v.validFrom === null)) return null;
  return versions.reduce<IsoDate | null>(
    (min, v) => (min === null || v.validFrom! < min ? v.validFrom : min),
    null,
  );
}

/** Whether the block exists on `from` or any later date. */
export function existsFrom(block: PlanBlock, from: IsoDate | null): boolean {
  if (block.versions.length === 0) return false;
  if (from === null) return true;
  const end = lastDay(block.versions);
  return end === null || end >= from;
}

/**
 * New times from `from` on (null: for all weeks). Versions before `from`
 * keep their times; from `from` on, every version gets the new ones, keeping
 * when the block starts and ends.
 */
export function setTimesFrom(
  versions: BlockVersionRow[],
  from: IsoDate | null,
  times: { startTime: string; endTime: string },
): BlockVersionRow[] {
  const start = from === null ? null : firstDay(versions);
  const effectiveFrom =
    from !== null && start !== null && start > from ? start : from;
  const kept = cutBefore(versions, effectiveFrom);
  const changed: BlockVersionRow = {
    validFrom: effectiveFrom === null ? firstDay(versions) : effectiveFrom,
    validUntil: lastDay(versions),
    ...times,
  };
  return mergeAdjacent(
    [...kept, changed],
    (a, b) => a.startTime === b.startTime && a.endTime === b.endTime,
  );
}

/**
 * New people from `from` on (null: for all weeks). Rows before `from` stay;
 * from `from` on, exactly `profileIds` cover the block.
 */
export function setCoversFrom(
  covers: BlockCoverRow[],
  from: IsoDate | null,
  profileIds: string[],
): BlockCoverRow[] {
  const kept = cutBefore(covers, from);
  const added = [...new Set(profileIds)].map((profileId) => ({
    profileId,
    validFrom: from,
    validUntil: null,
  }));
  const out: BlockCoverRow[] = [];
  for (const profileId of new Set(
    [...kept, ...added].map((c) => c.profileId),
  )) {
    out.push(
      ...mergeAdjacent(
        [...kept, ...added].filter((c) => c.profileId === profileId),
        () => true,
      ),
    );
  }
  return out;
}

/**
 * The block's history after it is removed from `from` on (null: entirely):
 * versions and covers end the day before; exceptions from `from` on go.
 */
export function removeFrom(block: PlanBlock, from: IsoDate | null): PlanBlock {
  return {
    ...block,
    versions: cutBefore(block.versions, from),
    covers: cutBefore(block.covers, from),
    exceptions:
      from === null ? [] : block.exceptions.filter((e) => e.date < from),
  };
}

/**
 * Brings the exceptions in line with the regular plan after a change: one on
 * a date the block no longer exists goes; times or people equal to the
 * regular ones are no exception any more; one that changes nothing goes.
 */
export function normalizeExceptions(block: PlanBlock): PlanBlock {
  const exceptions: PlanBlock["exceptions"] = [];
  for (const e of block.exceptions) {
    const regular = regularOn(block, e.date);
    if (!regular) continue;
    let { startTime, endTime, coverOverride, profileIds } = e;
    if (
      startTime === null ||
      endTime === null ||
      (startTime === regular.version.startTime &&
        endTime === regular.version.endTime)
    ) {
      startTime = null;
      endTime = null;
    }
    if (coverOverride && sameSet(profileIds, regular.profileIds)) {
      coverOverride = false;
    }
    if (!coverOverride) profileIds = [];
    if (e.cancelled) {
      exceptions.push({
        ...e,
        startTime: null,
        endTime: null,
        coverOverride: false,
        profileIds: [],
      });
    } else if (startTime !== null || coverOverride) {
      exceptions.push({ ...e, startTime, endTime, coverOverride, profileIds });
    }
  }
  return { ...block, exceptions };
}

/** Sets (or changes) the exception of one date, then normalizes. */
export function setException(
  block: PlanBlock,
  date: IsoDate,
  change: Partial<BlockExceptionRow>,
): PlanBlock {
  const existing = block.exceptions.find((e) => e.date === date);
  const base: PlanBlock["exceptions"][number] = existing ?? {
    date,
    startTime: null,
    endTime: null,
    cancelled: false,
    coverOverride: false,
    profileIds: [],
  };
  const next = { ...base, ...change };
  return normalizeExceptions({
    ...block,
    exceptions: [...block.exceptions.filter((e) => e.date !== date), next],
  });
}

// ----- Handed-over months ----------------------------------------------------

/**
 * The people a change touches: who covers the block in the changed period
 * (regular and exceptions) and who will cover it. `from` null: the whole
 * history; `day`: that date only.
 */
export function involvedProfiles(
  block: PlanBlock,
  scope: ChangeScope,
  newProfileIds: string[] = [],
): string[] {
  const out = new Set(newProfileIds);
  if (scope.kind === "day") {
    const day = blockOn(block, scope.date);
    for (const id of [
      ...(day?.regularProfileIds ?? []),
      ...(day?.profileIds ?? []),
    ]) {
      out.add(id);
    }
    return [...out];
  }
  const from = scope.kind === "from" ? scope.date : null;
  for (const c of block.covers) {
    if (from === null || c.validUntil === null || c.validUntil >= from) {
      out.add(c.profileId);
    }
  }
  for (const e of block.exceptions) {
    if (from === null || e.date >= from) {
      for (const id of e.profileIds) out.add(id);
    }
  }
  return [...out];
}

/**
 * The first date a change may reach: the day after the latest handed-over
 * month of the people it touches (`handedOverUntil`: the last day of each
 * person's latest handed-over month). Null when none of them handed over a
 * month.
 */
export function earliestChangeDate(
  profileIds: string[],
  handedOverUntil: ReadonlyMap<string, IsoDate>,
): { date: IsoDate; profileId: string } | null {
  let latest: { date: IsoDate; profileId: string } | null = null;
  for (const id of profileIds) {
    const until = handedOverUntil.get(id);
    if (until && (!latest || until >= latest.date)) {
      latest = { date: until, profileId: id };
    }
  }
  return (
    latest && { date: addIsoDays(latest.date, 1), profileId: latest.profileId }
  );
}

// ----- Vertretungen a Schulbegleiter reports ----------------------------------

const overlaps = (
  a: { startTime: string; endTime: string },
  b: { startTime: string; endTime: string },
) => a.startTime < b.endTime && b.startTime < a.endTime;

/** A block of one date only, as the migration and a reported Vertretung make. */
function isOneDayBlock(block: PlanBlock, date: IsoDate) {
  return block.versions.every(
    (v) => v.validFrom === date && v.validUntil === date,
  );
}

/**
 * A Vertretung a Schulbegleiter reports for a child and date with the times
 * they worked (or an admin assigns from the queue): they cover that day's
 * blocks whose times overlap the reported ones, unless someone else's
 * Vertretung is planned there (it stays). A day without such a block gets a
 * block of that date only, with the reported times and nobody in the
 * regular plan. Returns the blocks to save.
 */
export function reportVertretung(
  blocks: PlanBlock[],
  report: {
    childId: string;
    date: IsoDate;
    profileId: string;
    startTime: string;
    endTime: string;
  },
): {
  changed: { before: PlanBlock; after: PlanBlock }[];
  created: PlanBlock | null;
} {
  const { date, profileId } = report;
  const day = planOn(blocks, date).filter((b) => overlaps(b, report));
  if (day.length === 0) {
    return {
      changed: [],
      created: {
        id: "",
        childId: report.childId,
        weekday: isoWeekday(date),
        versions: [
          {
            validFrom: date,
            validUntil: date,
            startTime: report.startTime,
            endTime: report.endTime,
          },
        ],
        covers: [],
        exceptions: [
          {
            date,
            startTime: null,
            endTime: null,
            cancelled: false,
            coverOverride: true,
            profileIds: [profileId],
          },
        ],
      },
    };
  }
  const changed: { before: PlanBlock; after: PlanBlock }[] = [];
  for (const b of day) {
    if (b.profileIds.includes(profileId) || b.isVertretung) continue;
    const before = blocks.find((x) => x.id === b.blockId)!;
    changed.push({
      before,
      after: setException(before, date, {
        coverOverride: true,
        profileIds: [profileId],
      }),
    });
  }
  return { changed, created: null };
}

/**
 * Takes the Schulbegleiter out of the Vertretungen of a date (the undo of a
 * reported Vertretung): the regular plan applies again, or the other people
 * of the exception. A block of that date only that is left with nobody goes.
 */
export function withdrawVertretung(
  blocks: PlanBlock[],
  date: IsoDate,
  profileId: string,
): {
  changed: { before: PlanBlock; after: PlanBlock }[];
  removed: PlanBlock[];
} {
  const changed: { before: PlanBlock; after: PlanBlock }[] = [];
  const removed: PlanBlock[] = [];
  for (const before of blocks) {
    const e = before.exceptions.find((x) => x.date === date);
    if (!e?.coverOverride || !e.profileIds.includes(profileId)) continue;
    const rest = e.profileIds.filter((id) => id !== profileId);
    const after = setException(
      before,
      date,
      rest.length > 0
        ? { profileIds: rest }
        : { coverOverride: false, profileIds: [] },
    );
    if (
      isOneDayBlock(after, date) &&
      after.covers.length === 0 &&
      after.exceptions.length === 0
    ) {
      removed.push(before);
    } else {
      changed.push({ before, after });
    }
  }
  return { changed, removed };
}
