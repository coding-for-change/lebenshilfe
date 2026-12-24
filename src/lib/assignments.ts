/**
 * Zuweisungen, Vertretungen and coverage — pure, shared by server and client.
 *
 * A Zuweisung links one Schulbegleiter (profile) with one child. Like the
 * child's Stundenplan (`./schedule`) it has weekly versions ("gültig ab") and
 * per-date changes, kept per (child, Schulbegleiter):
 * - the versions' blocks are time windows per weekday;
 * - a changed date replaces that Schulbegleiter's windows of the date
 *   (no blocks = not there that day).
 * A window without times ("Ganzer Tag") means the whole Stundenplan.
 *
 * `coverDay` is the only place with the rules of who is there when:
 * - A Schulbegleiter works their windows ∩ the child's Stundenplan of the
 *   date. Only when the child has no Stundenplan at all do the windows
 *   themselves count, and a window without times then has no known time.
 * - A Vertretung takes over all of the replaced person's time, or with times
 *   of its own only then; the replaced person keeps the rest. So two
 *   substitutes can share a day.
 * - A Vertretung that meets none of the replaced person's time (any more)
 *   is `empty` and covers nothing, whatever its own times.
 * - Who is sick covers nothing, and neither does a sick substitute.
 * - A Vertretung a Schulbegleiter reported themselves (their signed entry)
 *   covers its own times.
 */

import {
  intersectSpans,
  overlaps,
  subtractSpans,
  unionSpans,
  type Span,
} from "./calendar-fill";
import {
  eachIsoDate,
  hasStundenplan,
  resolveDay,
  type DayOverride,
  type PlanVersion,
  type ResolvedDay,
} from "./schedule";

/** A stored window; both times null = "Ganzer Tag". */
export type WindowBlock = {
  id: string;
  startTime: string | null;
  endTime: string | null;
};

/** A window; both times null = the whole Stundenplan of the day. */
export type TimeWindow = { start: string | null; end: string | null };

/** What the app says for a time it can't know: no Stundenplan, no times. */
export const TIME_UNKNOWN = "Zeit nicht bekannt";

const hasTimes = <W extends TimeWindow>(w: W): w is W & Span =>
  w.start !== null && w.end !== null;

/** The window of a stored block. */
export const toWindow = (b: {
  startTime: string | null;
  endTime: string | null;
}): TimeWindow => ({ start: b.startTime, end: b.endTime });

/** The blocks of a resolved Stundenplan day; null = no Stundenplan at all. */
export function scheduleOf(day: ResolvedDay): { blocks: Span[] } | null {
  return hasStundenplan(day)
    ? {
        blocks: day.blocks.map((b) => ({ start: b.startTime, end: b.endTime })),
      }
    : null;
}

/** Zuweisungen of one Schulbegleiter with one child. */
export type AssignmentSource = {
  childId: string;
  profileId: string;
  /** Weekly versions; blocks are the windows per weekday. */
  versions: PlanVersion<WindowBlock>[];
  /** Dates changed for this Schulbegleiter only. */
  days: DayOverride<WindowBlock>[];
};

/** One Zuweisung window on a concrete date. */
export type Slot = TimeWindow & {
  childId: string;
  profileId: string;
  /** "day" = changed for this date only, "plan" = weekly version. */
  source: "day" | "plan";
};

/** The Zuweisung windows of every source on a date. */
export function resolveAssignmentsOn(
  sources: AssignmentSource[],
  dateIso: string,
): Slot[] {
  const out: Slot[] = [];
  for (const src of sources) {
    const r = resolveDay(src.versions, src.days, dateIso);
    for (const b of r.blocks) {
      out.push({
        childId: src.childId,
        profileId: src.profileId,
        ...toWindow(b),
        source: r.source,
      });
    }
  }
  return out;
}

/** `resolveAssignmentsOn` for every date of a range (inclusive). */
export function resolveAssignmentRange(
  sources: AssignmentSource[],
  fromIso: string,
  toIso: string,
): (Slot & { date: string })[] {
  return eachIsoDate(fromIso, toIso).flatMap((date) =>
    resolveAssignmentsOn(sources, date).map((s) => ({ ...s, date })),
  );
}

/**
 * Working time of windows on a date: windows ∩ the child's Stundenplan
 * (`schedule`, null = the child has none that date). Without a Stundenplan
 * the windows themselves count; one without times makes the time `unknown`.
 */
export function effectiveTime(
  windows: TimeWindow[],
  schedule: { blocks: Span[] } | null,
): { spans: Span[]; unknown: boolean } {
  const timed = windows.filter(hasTimes);
  const whole = timed.length < windows.length;
  if (!schedule) return { spans: unionSpans(timed), unknown: whole };
  return {
    spans: whole
      ? unionSpans(schedule.blocks)
      : intersectSpans(timed, schedule.blocks),
    unknown: false,
  };
}

/**
 * How Zuweisung windows fit the child's Stundenplan of a date (`schedule`,
 * null = no Stundenplan at all, nothing to check against):
 * - `outside`: windows with no time in the Stundenplan (refused);
 * - `trimmed`: windows that reach beyond it (only their part inside counts);
 * - `effective`: the time they cover (see `effectiveTime`).
 * A window without times always fits.
 */
export function fitToSchedule(
  windows: TimeWindow[],
  schedule: { blocks: Span[] } | null,
): { outside: Span[]; trimmed: Span[]; effective: Span[] } {
  const effective = effectiveTime(windows, schedule).spans;
  if (!schedule) return { outside: [], trimmed: [], effective };
  const outside: Span[] = [];
  const trimmed: Span[] = [];
  for (const w of windows.filter(hasTimes)) {
    const inside = intersectSpans([w], schedule.blocks);
    if (inside.length === 0) outside.push(w);
    else if (
      inside.length > 1 ||
      inside[0].start !== w.start ||
      inside[0].end !== w.end
    ) {
      trimmed.push(w);
    }
  }
  return { outside, trimmed, effective };
}

/** A Zuweisung window partly outside the Stundenplan, and its time outside. */
export type PartlyOutside = { window: Span; outside: Span[] };

/**
 * The windows that reach beyond the Stundenplan's blocks with part of their
 * time inside (`trimmed` of `fitToSchedule`, a break between two blocks
 * included), each with its time outside. A Zuweisung beyond the Stundenplan
 * is refused, so these are ones whose Stundenplan was shortened later: the
 * calendars mark them "teilweise außerhalb des Stundenplans", so nothing is
 * cut without a mark (decided by the developer 2026-12-24).
 */
export function partlyOutside(
  windows: TimeWindow[],
  blocks: Span[],
): PartlyOutside[] {
  return fitToSchedule(windows, { blocks }).trimmed.map((w) => ({
    window: { start: w.start, end: w.end },
    outside: subtractSpans([w], blocks),
  }));
}

/**
 * The time of the windows that lies outside the Stundenplan's blocks, a
 * break between two blocks included. Windows without times have none.
 */
export function timeBeyond(windows: TimeWindow[], blocks: Span[]): Span[] {
  return subtractSpans(unionSpans(windows.filter(hasTimes)), blocks);
}

/**
 * The Stundenplan's blocks, extended so that the windows lie inside them
 * (decided 2026-12-24: an admin may extend the Stundenplan from a
 * Zuweisung). Time beyond a block joins the block it touches, the one ending
 * there first, else the one starting there; other time becomes a block of
 * its own. The blocks stay apart as they were, so a filled break leaves two
 * blocks that touch.
 */
export function scheduleCovering(
  blocks: Span[],
  windows: TimeWindow[],
): Span[] {
  const result = blocks.map((b) => ({ start: b.start, end: b.end }));
  for (const part of timeBeyond(windows, blocks)) {
    const before = result.find((b) => b.end === part.start);
    const after = result.find((b) => b.start === part.end);
    if (before) before.end = part.end;
    else if (after) after.start = part.start;
    else result.push({ ...part });
  }
  return result.sort((a, b) => a.start.localeCompare(b.start));
}

/** Whether two lists of spans cover the same time. */
const sameTime = (a: Span[], b: Span[]) =>
  subtractSpans(a, b).length === 0 && subtractSpans(b, a).length === 0;

/**
 * The time a Schulbegleiter's weekly Zuweisung gives with a child on a date
 * that the date's own change of it leaves out (`day`; null = not changed
 * that day, so nothing is left out), within the date's Stundenplan
 * (`schedule`, null = none: the windows themselves count). Shown as a ghost
 * to add back (decided 2026-12-24), in the child's calendar and in the
 * Schulbegleiter's alike.
 */
export function weeklyTimeLeftOut(
  weekly: TimeWindow[],
  day: TimeWindow[] | null,
  schedule: { blocks: Span[] } | null,
): Span[] {
  if (day === null) return [];
  return subtractSpans(
    effectiveTime(weekly, schedule).spans,
    effectiveTime(day, schedule).spans,
  );
}

/**
 * "Wieder hinzufügen" of a Zuweisung ghost (decided 2026-12-24): the date's
 * own windows with `time` added back, and the rest of the day as it is.
 * Null when the date then has the time of the weekly Zuweisung again (within
 * `schedule`, see `effectiveTime`): its own change can go.
 */
export function addBackToDay(
  day: TimeWindow[],
  weekly: TimeWindow[],
  time: Span,
  schedule: { blocks: Span[] } | null,
): TimeWindow[] | null {
  const windows: TimeWindow[] = [
    ...day.filter((w) => !hasTimes(w)),
    ...unionSpans([...day.filter(hasTimes), time]),
  ];
  const added = effectiveTime(windows, schedule);
  const regular = effectiveTime(weekly, schedule);
  return added.unknown === regular.unknown &&
    sameTime(added.spans, regular.spans)
    ? null
    : windows;
}

/**
 * "Ersetzen" (decided 2026-12-24): someone's windows less the time `cut`
 * another Schulbegleiter takes over, as their windows that stay. A window
 * without times stands for the whole Stundenplan (`schedule`) and is cut
 * there; without a Stundenplan it has no known time and stays. A `cut`
 * without times takes all of it.
 */
export function windowsWithout(
  windows: TimeWindow[],
  cut: TimeWindow,
  schedule: { blocks: Span[] } | null,
): TimeWindow[] {
  if (!hasTimes(cut)) return [];
  return windows
    .flatMap((w): TimeWindow[] => {
      if (hasTimes(w)) return subtractSpans([w], [cut]);
      if (!schedule) return [w];
      return subtractSpans(schedule.blocks, [cut]);
    })
    .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
}

/**
 * "Wieder hinzufügen" of a Stundenplan ghost (decided 2026-12-24): the
 * date's own Stundenplan with `missing` added back, joined to a block it
 * touches (`scheduleCovering`). Null when the date then has the weekly
 * Stundenplan's time again: its own Stundenplan can go.
 */
export function addBackToSchedule(
  day: Span[],
  weekly: Span[],
  missing: Span[],
): Span[] | null {
  const blocks = scheduleCovering(day, missing);
  return sameTime(blocks, weekly) ? null : blocks;
}

/**
 * Time split at the Stundenplan's blocks: two blocks that touch stay two
 * parts, as the calendar shows them. Without a Stundenplan as it is.
 */
export function splitByBlocks(
  spans: Span[],
  schedule: { blocks: Span[] } | null,
): Span[] {
  if (!schedule) return spans;
  return schedule.blocks
    .flatMap((block) => intersectSpans(spans, [block]))
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** A Vertretung of a child on one date; no times = all of the replaced time. */
export type CoverVertretung = TimeWindow & {
  id: string;
  replacedProfileId: string;
  substituteProfileId: string;
};

/** A stored Vertretung as `coverDay` takes it. */
export const toCoverVertretung = (v: {
  id: string;
  replacedProfileId: string;
  substituteProfileId: string;
  startTime: string | null;
  endTime: string | null;
}): CoverVertretung => ({
  id: v.id,
  replacedProfileId: v.replacedProfileId,
  substituteProfileId: v.substituteProfileId,
  ...toWindow(v),
});

/** Whether two Vertretungen of the same person on one day overlap. */
export function windowsOverlap(a: TimeWindow, b: TimeWindow): boolean {
  return !hasTimes(a) || !hasTimes(b) || overlaps(a, b);
}

export type Coverer = {
  profileId: string;
  role: "assigned" | "substitute";
  /**
   * When they are there: an assigned person's time less what is taken over;
   * none for a substitute whose Vertretung has nothing to cover (`empty`).
   */
  spans: Span[];
  /** An assigned person's time taken over by Vertretungen. */
  takenOver: Span[];
  /** There, but at no known time: no Stundenplan and no times. */
  timeUnknown: boolean;
  /** An assigned person with nothing left to do (struck through). */
  replaced: boolean;
  /** Reported sick that day: covers nothing. */
  sick: boolean;
  /** For substitutes: the Vertretung, and whom it replaces. */
  vertretung: CoverVertretung | null;
  /** A Vertretung that meets none of the replaced person's time (any more). */
  empty: boolean;
};

export type DayCoverage = {
  /** Assigned people first, then one per Vertretung. */
  coverers: Coverer[];
  /** Known time someone is actually there for. */
  covered: Span[];
  /** Stundenplan time nobody is there for. */
  open: Span[];
};

/** Who covers a child on a date, and when. */
export function coverDay(input: {
  /** The child's Stundenplan of the date; null = none at all. */
  schedule: { blocks: Span[] } | null;
  /** Zuweisung windows of the child on the date. */
  slots: (TimeWindow & { profileId: string })[];
  vertretungen: CoverVertretung[];
  sickProfileIds?: ReadonlySet<string>;
  /** Times of Vertretungen reported by the substitutes themselves. */
  reported?: Span[];
}): DayCoverage {
  const { schedule, vertretungen, reported = [] } = input;
  const isSick = (id: string) => input.sickProfileIds?.has(id) ?? false;

  const windows = new Map<string, TimeWindow[]>();
  for (const s of input.slots) {
    const list = windows.get(s.profileId) ?? [];
    list.push({ start: s.start, end: s.end });
    windows.set(s.profileId, list);
  }
  const planned = (profileId: string) =>
    effectiveTime(windows.get(profileId) ?? [], schedule);

  const coverers: Coverer[] = [];
  for (const profileId of windows.keys()) {
    const time = planned(profileId);
    const own = vertretungen.filter((v) => v.replacedProfileId === profileId);
    const whole = own.some((v) => !hasTimes(v));
    const takenOver = whole
      ? time.spans
      : intersectSpans(time.spans, own.filter(hasTimes));
    const spans = subtractSpans(time.spans, takenOver);
    coverers.push({
      profileId,
      role: "assigned",
      spans,
      takenOver,
      timeUnknown: time.unknown && !whole,
      replaced:
        whole || (takenOver.length > 0 && spans.length === 0 && !time.unknown),
      sick: isSick(profileId),
      vertretung: null,
      empty: false,
    });
  }
  for (const v of vertretungen) {
    const replaced = planned(v.replacedProfileId);
    const time = hasTimes(v) ? effectiveTime([v], schedule) : replaced;
    // Nothing of the replaced person's time left to take over (a plan change
    // took it away): the substitute is not there at all, also when the
    // Vertretung's own times still lie in the Stundenplan (decided
    // 2026-12-24). Their time is then open, like any time nobody covers.
    const empty =
      !replaced.unknown &&
      intersectSpans(time.spans, replaced.spans).length === 0;
    coverers.push({
      profileId: v.substituteProfileId,
      role: "substitute",
      spans: empty ? [] : time.spans,
      takenOver: [],
      timeUnknown: time.unknown,
      replaced: false,
      sick: isSick(v.substituteProfileId),
      vertretung: v,
      empty,
    });
  }

  const covered = unionSpans([
    ...coverers.filter((c) => !c.sick).flatMap((c) => c.spans),
    ...reported,
  ]);
  return {
    coverers,
    covered,
    open: subtractSpans(schedule?.blocks ?? [], covered),
  };
}

/**
 * One person's time with a child on a date, each minute once: someone who
 * covers two people at the same time, or covers one while assigned there
 * themselves, is there once. Split at the Stundenplan's blocks; time they
 * are assigned for is not `vertretung`.
 */
export function timeOfPerson(
  coverers: Coverer[],
  schedule: { blocks: Span[] } | null,
): (Span & { vertretung: boolean })[] {
  const spansOf = (role: Coverer["role"]) =>
    unionSpans(coverers.filter((c) => c.role === role).flatMap((c) => c.spans));
  const assigned = spansOf("assigned");
  const covering = subtractSpans(spansOf("substitute"), assigned);
  return [
    ...splitByBlocks(assigned, schedule).map((s) => ({
      ...s,
      vertretung: false,
    })),
    ...splitByBlocks(covering, schedule).map((s) => ({
      ...s,
      vertretung: true,
    })),
  ].sort((a, b) => a.start.localeCompare(b.start));
}

/** A child's plan: what `coverageOn` needs to resolve any date. */
export type ChildPlanSources = {
  schedule: { versions: PlanVersion[]; days: DayOverride[] };
  assignments: AssignmentSource[];
  vertretungen: (CoverVertretung & { date: string })[];
};

/** `coverDay` for a date of a child's plan, with that date's Stundenplan. */
export function coverageOn(
  plan: ChildPlanSources,
  dateIso: string,
  extra: { sickProfileIds?: ReadonlySet<string>; reported?: Span[] } = {},
): DayCoverage & { schedule: { blocks: Span[] } | null } {
  const schedule = scheduleOf(
    resolveDay(plan.schedule.versions, plan.schedule.days, dateIso),
  );
  return {
    schedule,
    ...coverDay({
      schedule,
      slots: resolveAssignmentsOn(plan.assignments, dateIso),
      vertretungen: plan.vertretungen.filter((v) => v.date === dateIso),
      ...extra,
    }),
  };
}
