/**
 * Stundenplan resolution — pure, shared by server and client.
 *
 * A child's Stundenplan for a date is:
 * 1. the ScheduleDay of that date, if one exists (it replaces the whole day;
 *    no blocks = no school that day);
 * 2. otherwise the version of the date's weekday with the latest `validFrom`
 *    <= date. Each weekday has versions of its own, so a change of the Monday
 *    leaves a planned change of the Tuesday alone;
 * 3. otherwise nothing.
 *
 * Zuweisungen resolve the same way (`@/lib/assignments`).
 *
 * Dates are ISO strings (YYYY-MM-DD), weekdays Mon=0..Sun=6, times "HH:MM".
 */

/** The blocks of one weekday, valid from a date until the weekday's next version. */
export type PlanVersion<B = DayBlock> = {
  id: string;
  weekday: number;
  validFrom: string; // YYYY-MM-DD
  blocks: B[];
};

export type DayBlock = { id: string; startTime: string; endTime: string };

export type DayOverride<B = DayBlock> = {
  date: string; // YYYY-MM-DD
  blocks: B[];
};

export type ResolvedDay<B = DayBlock> = {
  blocks: B[];
  /** "day" = changed for this date only, "plan" = from the weekly plan. */
  source: "day" | "plan";
  /** Whether a version of any weekday is in effect on this date. */
  planned: boolean;
};

/** Mon=0..Sun=6 of an ISO date. */
export function weekdayOfIso(dateIso: string): number {
  return (new Date(`${dateIso}T00:00:00.000Z`).getUTCDay() + 6) % 7;
}

/** The version of one weekday in effect on a date (latest validFrom <= date). */
export function versionInEffect<B>(
  versions: PlanVersion<B>[],
  weekday: number,
  dateIso: string,
): PlanVersion<B> | null {
  let best: PlanVersion<B> | null = null;
  for (const v of versions) {
    if (v.weekday !== weekday || v.validFrom > dateIso) continue;
    if (!best || v.validFrom > best.validFrom) best = v;
  }
  return best;
}

type BlockTimes = { startTime: string; endTime: string };

/** Whether two lists hold the same blocks, in any order. */
export function sameBlocks(a: BlockTimes[], b: BlockTimes[]): boolean {
  const key = (list: BlockTimes[]) =>
    list
      .map((x) => `${x.startTime}-${x.endTime}`)
      .sort()
      .join();
  return key(a) === key(b);
}

/** Whether a version of any weekday is in effect on a date. */
export function hasVersionOn(
  versions: { validFrom: string }[],
  dateIso: string,
): boolean {
  return versions.some((v) => v.validFrom <= dateIso);
}

/** By start; a block without times ("Ganzer Tag") first. */
const byStart = (
  a: { startTime: string | null },
  b: { startTime: string | null },
) => (a.startTime ?? "").localeCompare(b.startTime ?? "");

export function resolveDay<B extends { startTime: string | null }>(
  versions: PlanVersion<B>[],
  days: DayOverride<B>[] | Map<string, DayOverride<B>>,
  dateIso: string,
): ResolvedDay<B> {
  const planned = hasVersionOn(versions, dateIso);
  const override =
    days instanceof Map
      ? days.get(dateIso)
      : days.find((d) => d.date === dateIso);
  if (override) {
    return {
      blocks: [...override.blocks].sort(byStart),
      source: "day",
      planned,
    };
  }
  const version = versionInEffect(versions, weekdayOfIso(dateIso), dateIso);
  return {
    blocks: [...(version?.blocks ?? [])].sort(byStart),
    source: "plan",
    planned,
  };
}

/**
 * Whether a date has a Stundenplan at all (its own day, or a version of any
 * weekday in effect). A date that has one but no blocks means: no school that day.
 */
export function hasStundenplan(day: {
  source: "day" | "plan";
  planned: boolean;
}): boolean {
  return day.source === "day" || day.planned;
}

/** Every date from `fromIso` to `toIso` (inclusive). */
export function eachIsoDate(fromIso: string, toIso: string): string[] {
  const out: string[] = [];
  const d = new Date(`${fromIso}T00:00:00.000Z`);
  const end = new Date(`${toIso}T00:00:00.000Z`);
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** A Stundenplan block on a concrete date. */
export type DatedBlock = {
  id: string;
  childId: string;
  date: string; // YYYY-MM-DD
  weekday: number;
  startTime: string;
  endTime: string;
  source: "day" | "plan";
};

/**
 * Resolves the Stundenplan of several children for a date range into
 * concrete dated blocks (inclusive range).
 */
export function resolveRange(
  children: {
    childId: string;
    versions: PlanVersion[];
    days: DayOverride[];
  }[],
  fromIso: string,
  toIso: string,
): DatedBlock[] {
  const dates = eachIsoDate(fromIso, toIso);
  const out: DatedBlock[] = [];
  for (const c of children) {
    const dayMap = new Map(c.days.map((d) => [d.date, d]));
    for (const date of dates) {
      const r = resolveDay(c.versions, dayMap, date);
      const weekday = weekdayOfIso(date);
      for (const b of r.blocks) {
        out.push({
          id: b.id,
          childId: c.childId,
          date,
          weekday,
          startTime: b.startTime,
          endTime: b.endTime,
          source: r.source,
        });
      }
    }
  }
  return out;
}

/** A date's Stundenplan (possibly without blocks = no school that day). */
export type DatedDay = {
  childId: string;
  date: string; // YYYY-MM-DD
  blocks: { startTime: string; endTime: string }[];
};

/**
 * Like `resolveRange`, but per date: one entry for every child and date that
 * has a Stundenplan (`hasStundenplan`), also when it has no blocks. Dates
 * without any Stundenplan are left out.
 */
export function resolveRangeDays(
  children: {
    childId: string;
    versions: PlanVersion[];
    days: DayOverride[];
  }[],
  fromIso: string,
  toIso: string,
): DatedDay[] {
  const dates = eachIsoDate(fromIso, toIso);
  const out: DatedDay[] = [];
  for (const c of children) {
    const dayMap = new Map(c.days.map((d) => [d.date, d]));
    for (const date of dates) {
      const r = resolveDay(c.versions, dayMap, date);
      if (!hasStundenplan(r)) continue;
      out.push({
        childId: c.childId,
        date,
        blocks: r.blocks.map((b) => ({
          startTime: b.startTime,
          endTime: b.endTime,
        })),
      });
    }
  }
  return out;
}

/** Whether any date of the range (inclusive) has a block. */
export function hasBlocksInRange<B extends { startTime: string | null }>(
  versions: PlanVersion<B>[],
  days: DayOverride<B>[],
  fromIso: string,
  toIso: string,
): boolean {
  return eachIsoDate(fromIso, toIso).some(
    (date) => resolveDay(versions, days, date).blocks.length > 0,
  );
}
