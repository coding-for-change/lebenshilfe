import {
  addDays,
  isValidIsoDate,
  parseIsoDate,
  type IsoDate,
} from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";

// The period /admin/handlungsbedarf shows. It lives in the URL, so a reload,
// the back button and a shared link keep it:
// - no parameter: the default, the last and the next 7 days;
// - ?period=<preset>: one of the presets below, counted from today's Berlin
//   date when the page loads ("Letzte 30 Tage" moves on with the days);
// - ?from=YYYY-MM-DD&to=YYYY-MM-DD: a period of its own, both days included.
// Anything else falls back to the default; it never breaks the page.

/** The presets, in the order the period picker offers them. */
export const PERIOD_PRESETS = [
  "around-7",
  "last-30",
  "next-30",
  "last-365",
  "next-365",
  "all",
] as const;

export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const DEFAULT_PERIOD_PRESET: PeriodPreset = "around-7";

export const PERIOD_PRESET_LABELS: Record<PeriodPreset, string> = {
  "around-7": "Letzte und nächste 7 Tage",
  "last-30": "Letzte 30 Tage",
  "next-30": "Nächste 30 Tage",
  "last-365": "Letzte 365 Tage",
  "next-365": "Nächste 365 Tage",
  all: "Gesamter Zeitraum",
};

/** The URL parameters of the period. */
export const PERIOD_PARAM = "period";
export const FROM_PARAM = "from";
export const TO_PARAM = "to";

/** What the URL asks for: a preset, or a period of its own. */
export type PeriodChoice =
  | { preset: PeriodPreset }
  | { preset: null; from: IsoDate; to: IsoDate };

/**
 * The days shown, both ends included, as calendar dates; `preset` is null for
 * a period of its own.
 */
export type Period = {
  preset: PeriodPreset | null;
  from: IsoDate;
  to: IsoDate;
};

/**
 * How many days after today a Stundenplan block is still checked for a
 * missing Schulbegleiter: the end of "Nächste 365 Tage". A block repeats every
 * week for ever, so a period that reaches further would list the same block
 * thousands of times. Every other kind of item comes from a stored row (an
 * entry, a sick report, a Vertretung) and is shown however far away it is.
 */
export const SCHEDULE_HORIZON_DAYS = 365;

type SearchParams = Record<string, string | string[] | undefined>;

/** One value of a parameter; a repeated or missing one counts as none. */
function single(value: string | string[] | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function isPreset(value: string | null): value is PeriodPreset {
  return (PERIOD_PRESETS as readonly (string | null)[]).includes(value);
}

/**
 * The period the page's URL asks for. A period of its own needs both days,
 * each a real calendar date from 1900 on (isValidIsoDate); one that ends
 * before it starts is turned around, so "?from=2026-12-31&to=2026-12-01" shows
 * December. It wins over a preset in the same URL. Anything else (a missing
 * or impossible day, an unknown preset, a repeated parameter) gives the
 * default, the last and the next 7 days.
 */
export function parsePeriodParams(params: SearchParams): PeriodChoice {
  const from = single(params[FROM_PARAM]);
  const to = single(params[TO_PARAM]);
  if (isValidIsoDate(from) && isValidIsoDate(to)) {
    return from <= to
      ? { preset: null, from, to }
      : { preset: null, from: to, to: from };
  }
  const preset = single(params[PERIOD_PARAM]);
  return { preset: isPreset(preset) ? preset : DEFAULT_PERIOD_PRESET };
}

function shift(day: IsoDate, days: number): IsoDate {
  return formatIsoDateUtc(addDays(parseIsoDate(day), days));
}

/**
 * The days of a preset, counted from `today` (the Berlin date), both ends
 * included. "Letzte N Tage" runs from N days ago to today, "Nächste N Tage"
 * from today to N days ahead, and the default from 7 days ago to 7 days
 * ahead: on 21.12.2026 that is 14.12.2026 to 28.12.2026, 15 days. "Gesamter
 * Zeitraum" depends on the data; the facade works it out (resolvePeriod).
 */
export function presetPeriod(
  preset: Exclude<PeriodPreset, "all">,
  today: IsoDate,
): { from: IsoDate; to: IsoDate } {
  switch (preset) {
    case "around-7":
      return { from: shift(today, -7), to: shift(today, 7) };
    case "last-30":
      return { from: shift(today, -30), to: today };
    case "next-30":
      return { from: today, to: shift(today, 30) };
    case "last-365":
      return { from: shift(today, -365), to: today };
    case "next-365":
      return { from: today, to: shift(today, 365) };
  }
}

/** The last day a Stundenplan block is checked on (SCHEDULE_HORIZON_DAYS). */
export function scheduleHorizon(today: IsoDate): IsoDate {
  return shift(today, SCHEDULE_HORIZON_DAYS);
}

/**
 * The query string of a period, for a link or router.push: empty for the
 * default, so its URL stays plain.
 */
export function periodSearch(choice: PeriodChoice): string {
  if (choice.preset === null) {
    const params = new URLSearchParams({
      [FROM_PARAM]: choice.from,
      [TO_PARAM]: choice.to,
    });
    return `?${params.toString()}`;
  }
  if (choice.preset === DEFAULT_PERIOD_PRESET) return "";
  return `?${new URLSearchParams({ [PERIOD_PARAM]: choice.preset }).toString()}`;
}
