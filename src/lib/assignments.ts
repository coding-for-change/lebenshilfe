/**
 * Zuweisungen and coverage — pure, shared by server and client.
 *
 * A Zuweisung links one Schulbegleiter (profile) with one child. Like the
 * child's Stundenplan (`./schedule`) it has weekly versions ("gültig ab") and
 * per-date changes, kept per (child, Schulbegleiter):
 * - the versions' blocks are time windows per weekday;
 * - a changed date replaces that Schulbegleiter's windows of the date
 *   (no blocks = not there that day).
 * A window of 00:00–23:59 means "the whole Stundenplan". A Schulbegleiter
 * works window ∩ the child's Stundenplan of the date; only when the child
 * has no Stundenplan at all does the window itself count (never the
 * whole-day placeholder).
 *
 * Coverage of a child's date (`coverDay`) is the only place with the rules
 * of who covers: a sick Schulbegleiter drops out, a Vertretung puts the
 * substitute into the replaced Schulbegleiter's time (a Vertretung without a
 * replaced Schulbegleiter — older data — replaces everyone), a sick
 * substitute drops out too.
 */

import {
  intersectSpans,
  subtractSpans,
  unionSpans,
  type Span,
} from "./calendar-fill";
import {
  eachIsoDate,
  resolveDay,
  type DayOverride,
  type PlanVersion,
} from "./schedule";

export const WHOLE_DAY: Span = { start: "00:00", end: "23:59" };

/** The 00:00–23:59 placeholder ("whole Stundenplan" / no times known). */
export const isWholeDay = (s: Span): boolean =>
  s.start === WHOLE_DAY.start && s.end === WHOLE_DAY.end;

/** Zuweisungen of one Schulbegleiter with one child. */
export type AssignmentSource = {
  childId: string;
  profileId: string;
  /** Weekly versions; blocks are the windows per weekday. */
  versions: PlanVersion[];
  /** Dates changed for this Schulbegleiter only. */
  days: DayOverride[];
};

/** One Zuweisung window on a concrete date. */
export type Slot = Span & {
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
        start: b.startTime,
        end: b.endTime,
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
 * Working time of Zuweisung windows (or stored Vertretung times) on a date:
 * windows ∩ the child's Stundenplan of the date (`schedule`, null = the
 * child has no Stundenplan that date). Without a Stundenplan the windows
 * themselves count, except the whole-day placeholder.
 */
export function effectiveSpans(
  windows: Span[],
  schedule: { blocks: Span[] } | null,
): Span[] {
  if (schedule) return intersectSpans(windows, schedule.blocks);
  return unionSpans(windows.filter((w) => !isWholeDay(w)));
}

/**
 * The time a Vertretung for one Schulbegleiter covers on a date: their
 * Zuweisung windows ∩ the child's Stundenplan of the date (`schedule`, null
 * = no Stundenplan at all). Without a Stundenplan their windows count as
 * they are (the whole-day placeholder too: the time is not known). Empty =
 * nothing to cover that date (no school, or school only outside them).
 */
export function vertretungSpans(
  windows: Span[],
  schedule: { blocks: Span[] } | null,
): Span[] {
  if (schedule) return intersectSpans(windows, schedule.blocks);
  return unionSpans(windows);
}

/**
 * How Zuweisung windows fit the child's Stundenplan of a date (`schedule`,
 * null = no Stundenplan at all, nothing to check against):
 * - `outside`: windows with no time in the Stundenplan (refused);
 * - `trimmed`: windows that reach beyond it (only their part inside counts);
 * - `effective`: the time they cover (see `effectiveSpans`).
 * The whole-day window always fits.
 */
export function fitToSchedule(
  windows: Span[],
  schedule: { blocks: Span[] } | null,
): { outside: Span[]; trimmed: Span[]; effective: Span[] } {
  const effective = effectiveSpans(windows, schedule);
  if (!schedule) return { outside: [], trimmed: [], effective };
  const outside: Span[] = [];
  const trimmed: Span[] = [];
  for (const w of windows) {
    if (isWholeDay(w)) continue;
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

/** A Vertretung of a child on one date (its rows, grouped). */
export type CoverVertretung = {
  /** Who is replaced; null = everyone (older data). */
  replacedProfileId: string | null;
  substituteProfileId: string;
  /** Stored times (one row per block; may be the whole-day placeholder). */
  spans: Span[];
};

export type Coverer = {
  profileId: string;
  role: "assigned" | "substitute";
  /** Working time on the date (see `effectiveSpans`). */
  spans: Span[];
  /** An assigned Schulbegleiter replaced by a Vertretung (struck through). */
  replaced: boolean;
  /** Reported sick that day. */
  sick: boolean;
  /** For substitutes: whom they replace (null = everyone). */
  replacedProfileId: string | null;
};

export type DayCoverage = {
  coverers: Coverer[];
  /** Time someone is actually there for (not replaced, not sick). */
  covered: Span[];
  /** Stundenplan time nobody is there for. */
  open: Span[];
};

/** Who covers a child on a date, and when. */
export function coverDay(input: {
  /** The child's Stundenplan of the date; null = none at all. */
  schedule: { blocks: Span[] } | null;
  /** Zuweisung windows of the child on the date. */
  slots: (Span & { profileId: string })[];
  vertretungen: CoverVertretung[];
  sickProfileIds: Set<string>;
}): DayCoverage {
  const replacesAll = input.vertretungen.some(
    (v) => v.replacedProfileId === null,
  );
  const replaced = new Set(
    input.vertretungen.flatMap((v) =>
      v.replacedProfileId ? [v.replacedProfileId] : [],
    ),
  );

  const windowsByProfile = new Map<string, Span[]>();
  for (const s of input.slots) {
    const list = windowsByProfile.get(s.profileId) ?? [];
    list.push({ start: s.start, end: s.end });
    windowsByProfile.set(s.profileId, list);
  }

  const coverers: Coverer[] = [];
  for (const [profileId, windows] of windowsByProfile) {
    coverers.push({
      profileId,
      role: "assigned",
      spans: effectiveSpans(windows, input.schedule),
      replaced: replacesAll || replaced.has(profileId),
      sick: input.sickProfileIds.has(profileId),
      replacedProfileId: null,
    });
  }
  for (const v of input.vertretungen) {
    coverers.push({
      profileId: v.substituteProfileId,
      role: "substitute",
      spans: effectiveSpans(v.spans, input.schedule),
      replaced: false,
      sick: input.sickProfileIds.has(v.substituteProfileId),
      replacedProfileId: v.replacedProfileId,
    });
  }

  const covered = unionSpans(
    coverers.filter((c) => !c.replaced && !c.sick).flatMap((c) => c.spans),
  );
  const open = subtractSpans(input.schedule?.blocks ?? [], covered);
  return { coverers, covered, open };
}

/**
 * Groups a child's Vertretung rows of one date into `CoverVertretung`s
 * (one per replaced Schulbegleiter and substitute).
 */
export function groupVertretungen(
  rows: {
    replacedProfileId: string | null;
    substituteProfileId: string;
    startTime: string;
    endTime: string;
  }[],
): CoverVertretung[] {
  const byKey = new Map<string, CoverVertretung>();
  for (const r of rows) {
    const key = `${r.replacedProfileId ?? ""}|${r.substituteProfileId}`;
    const v = byKey.get(key) ?? {
      replacedProfileId: r.replacedProfileId,
      substituteProfileId: r.substituteProfileId,
      spans: [],
    };
    v.spans.push({ start: r.startTime, end: r.endTime });
    byKey.set(key, v);
  }
  return [...byKey.values()];
}
