/**
 * Shared look of the admin calendars (child and Schulbegleiter) — pure.
 *
 * Blue is the plan, violet a deviation (decided 2026-12-24, with a "+" or
 * "−" mark, so it does not rest on colour alone). A Stundenplan block is
 * filled per part:
 * - "planEntry":      planned and recorded               → solid blue
 * - "planAssigned":   planned, assigned, not yet due     → blue / white stripes
 * - "planMissing":    planned, assigned, time is over,
 *                     nothing recorded (Minusstunden)    → violet stripes, "−"
 * - "planUnassigned": planned, nobody assigned           → transparent blue
 * - "greyedOut":      planned, but the Schulbegleiter is
 *                     sick                               → warm grey (stone)
 * Recorded time outside the Stundenplan (Überstunden):
 * - "entryOnly":                                         → violet, "+"
 * It joins the Stundenplan box it touches; otherwise it is its own box.
 *
 * Times are "HH:MM"; intervals are minutes since midnight, half-open.
 */

export type FillKind =
  | "planEntry"
  | "planAssigned"
  | "planMissing"
  | "planUnassigned"
  | "entryOnly"
  | "greyedOut";

export type Span = { start: string; end: string };

/**
 * Why a whole day column is tinted: the child is sick ("sick", pink), the
 * Schulbegleiter whose calendar it is is sick ("sbSick", warm grey), it is a
 * school holiday, or a Vertretung takes place.
 */
export type DayTint = "sick" | "sbSick" | "holiday" | "vertretung";
export type Fill = Span & { kind: FillKind };

type Iv = [number, number];

export const toMin = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

const toHhmm = (min: number): string =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

const iv = (s: Span | { startTime: string; endTime: string }): Iv =>
  "start" in s
    ? [toMin(s.start), toMin(s.end)]
    : [toMin(s.startTime), toMin(s.endTime)];

/** Sorted and merged; touching intervals join. */
function union(ivs: Iv[]): Iv[] {
  const sorted = ivs
    .filter(([a, b]) => b > a)
    .map(([a, b]): Iv => [a, b])
    .sort((x, y) => x[0] - y[0]);
  const out: Iv[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

function intersect(xs: Iv[], ys: Iv[]): Iv[] {
  const out: Iv[] = [];
  for (const [a, b] of xs) {
    for (const [c, d] of ys) {
      const s = Math.max(a, c);
      const e = Math.min(b, d);
      if (e > s) out.push([s, e]);
    }
  }
  return union(out);
}

function subtract(xs: Iv[], ys: Iv[]): Iv[] {
  let rest = union(xs);
  for (const [c, d] of union(ys)) {
    rest = rest.flatMap(([a, b]): Iv[] => {
      if (d <= a || c >= b) return [[a, b]];
      const parts: Iv[] = [];
      if (c > a) parts.push([a, c]);
      if (d < b) parts.push([d, b]);
      return parts;
    });
  }
  return rest;
}

const spans = (ivs: Iv[]): Span[] =>
  ivs.map(([a, b]) => ({ start: toHhmm(a), end: toHhmm(b) }));

export const overlaps = (a: Span, b: Span) =>
  toMin(a.start) < toMin(b.end) && toMin(b.start) < toMin(a.end);

/**
 * Fill of one Stundenplan block: recorded parts solid; where someone is
 * assigned (`assigned`, the covered spans) the rest is striped blue while
 * still open and striped red once its time is over (Minusstunden); where
 * nobody is assigned it is transparent. `pastUntil` (minutes since midnight)
 * is "now" on this date: 24*60 for past days, 0 for future days.
 */
export function fillPlanBlock(
  block: Span,
  assigned: Span[],
  entries: Span[],
  pastUntil = 0,
): Fill[] {
  const b = [iv(block)];
  const recorded = intersect(b, entries.map(iv));
  const rest = subtract(b, recorded);
  const covered = intersect(rest, assigned.map(iv));
  const uncovered = subtract(rest, covered);
  const over = intersect(covered, [[0, pastUntil]]);
  const open = subtract(covered, [[0, pastUntil]]);
  return [
    ...spans(recorded).map((s) => ({ ...s, kind: "planEntry" as const })),
    ...spans(over).map((s) => ({ ...s, kind: "planMissing" as const })),
    ...spans(open).map((s) => ({ ...s, kind: "planAssigned" as const })),
    ...spans(uncovered).map((s) => ({ ...s, kind: "planUnassigned" as const })),
  ].sort((x, y) => x.start.localeCompare(y.start));
}

/**
 * Planned time already over (before `pastUntil`, minutes since midnight)
 * that no entry covers.
 */
export function missingEntrySpans(
  planned: Span[],
  entries: Span[],
  pastUntil: number,
): Span[] {
  const past = intersect(planned.map(iv), [[0, pastUntil]]);
  return spans(subtract(past, entries.map(iv)));
}

/** Intersection of two span lists, as connected spans. */
export function intersectSpans(a: Span[], b: Span[]): Span[] {
  return spans(intersect(a.map(iv), b.map(iv)));
}

/** Union of spans, as connected spans (touching spans join). */
export function unionSpans(list: Span[]): Span[] {
  return spans(union(list.map(iv)));
}

/** `a` without `b`, as connected spans. */
export function subtractSpans(a: Span[], b: Span[]): Span[] {
  return spans(subtract(a.map(iv), b.map(iv)));
}

/**
 * The fills with the parts of kind `from` inside `within` turned into `to`,
 * e.g. the open time of a sick Schulbegleiter into "greyedOut".
 */
export function recolour(
  fills: Fill[],
  within: Span[],
  from: FillKind,
  to: FillKind,
): Fill[] {
  const w = within.map(iv);
  return fills
    .flatMap((f) =>
      f.kind !== from
        ? [f]
        : [
            ...spans(intersect([iv(f)], w)).map((s) => ({ ...s, kind: to })),
            ...spans(subtract([iv(f)], w)).map((s) => ({ ...s, kind: from })),
          ],
    )
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** Minutes per fill kind (for the "−1:00" / "+0:30" chips and totals). */
export function minutesOf(fills: Fill[], kind: FillKind): number {
  return fills
    .filter((f) => f.kind === kind)
    .reduce((sum, f) => sum + toMin(f.end) - toMin(f.start), 0);
}

/** "1:30" for 90 minutes. */
export function formatMinutes(min: number): string {
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
}

/** "now" on a date in minutes: whole day if past, 0 if future. */
export function pastUntilFor(
  dateIso: string,
  todayIso: string,
  nowMin: number,
): number {
  if (dateIso < todayIso) return 24 * 60;
  if (dateIso > todayIso) return 0;
  return nowMin;
}

/** Recorded time outside the planned blocks, as connected ranges. */
export function entryOnlyRanges(planned: Span[], entries: Span[]): Span[] {
  return spans(subtract(union(entries.map(iv)), union(planned.map(iv))));
}

/** Minus- (planned, not recorded) and Überstunden (recorded, not planned). */
export function deviations(planned: Span[], entries: Span[]) {
  const p = union(planned.map(iv));
  const e = union(entries.map(iv));
  return {
    minus: entries.length > 0 ? spans(subtract(p, e)) : [],
    over: spans(subtract(e, p)),
  };
}

export const spanMinutes = (list: Span[]): number =>
  list.reduce((sum, s) => sum + toMin(s.end) - toMin(s.start), 0);
