/**
 * Stundenplan resolution — pure, shared by server and client.
 *
 * A child's Stundenplan for a date is:
 * 1. the ScheduleDay of that date, if one exists (it replaces the whole day;
 *    no blocks = no school that day);
 * 2. otherwise the weekly plan version with the latest `validFrom` <= date,
 *    filtered to the date's weekday;
 * 3. otherwise nothing.
 *
 * Dates are ISO strings (YYYY-MM-DD), weekdays Mon=0..Sun=6, times "HH:MM".
 */

export type PlanBlock = {
  id: string;
  weekday: number;
  startTime: string;
  endTime: string;
};

export type PlanVersion = {
  id: string;
  validFrom: string; // YYYY-MM-DD
  blocks: PlanBlock[];
};

export type DayBlock = { id: string; startTime: string; endTime: string };

export type DayOverride = {
  date: string; // YYYY-MM-DD
  blocks: DayBlock[];
};

export type ResolvedDay = {
  blocks: DayBlock[];
  /** "day" = changed for this date only, "plan" = from the weekly plan. */
  source: "day" | "plan";
  /** The weekly plan version in effect on this date (also for "day"). */
  plan: PlanVersion | null;
};

/** Mon=0..Sun=6 of an ISO date. */
export function weekdayOfIso(dateIso: string): number {
  return (new Date(`${dateIso}T00:00:00.000Z`).getUTCDay() + 6) % 7;
}

/** The weekly plan version in effect on a date (latest validFrom <= date). */
export function planForDate(
  versions: PlanVersion[],
  dateIso: string,
): PlanVersion | null {
  let best: PlanVersion | null = null;
  for (const v of versions) {
    if (v.validFrom > dateIso) continue;
    if (!best || v.validFrom > best.validFrom) best = v;
  }
  return best;
}

const byStart = (a: { startTime: string }, b: { startTime: string }) =>
  a.startTime.localeCompare(b.startTime);

export function resolveDay(
  versions: PlanVersion[],
  days: DayOverride[] | Map<string, DayOverride>,
  dateIso: string,
): ResolvedDay {
  const plan = planForDate(versions, dateIso);
  const override =
    days instanceof Map
      ? days.get(dateIso)
      : days.find((d) => d.date === dateIso);
  if (override) {
    return {
      blocks: [...override.blocks].sort(byStart),
      source: "day",
      plan,
    };
  }
  const weekday = weekdayOfIso(dateIso);
  return {
    blocks: (plan?.blocks ?? [])
      .filter((b) => b.weekday === weekday)
      .map(({ id, startTime, endTime }) => ({ id, startTime, endTime }))
      .sort(byStart),
    source: "plan",
    plan,
  };
}

/**
 * Whether a date has a Stundenplan at all (its own day or a weekly plan in
 * effect). A date that has one but no blocks means: no school that day.
 */
export function hasStundenplan(day: ResolvedDay): boolean {
  return day.source === "day" || day.plan !== null;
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
