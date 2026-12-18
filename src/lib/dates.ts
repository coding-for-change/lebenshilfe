export const WEEKDAYS_SHORT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
export const WEEKDAYS_LONG = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
];
export const MONTHS_LONG = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];
export const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mär",
  "Apr",
  "Mai",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Okt",
  "Nov",
  "Dez",
];

/** Monday-based weekday index: Mon=0 … Sun=6. */
export function weekdayIndex(date: Date): number {
  return (date.getUTCDay() + 6) % 7;
}

/** UTC midnight of the date represented by any Date. */
export function startOfDayUtc(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

/** Monday of the ISO week containing `date` (UTC). */
export function startOfWeekUtc(date: Date): Date {
  const d = startOfDayUtc(date);
  d.setUTCDate(d.getUTCDate() - weekdayIndex(d));
  return d;
}

/** ISO 8601 calendar-week number. */
export function isoWeek(date: Date): number {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

export function addMonths(date: Date, months: number): Date {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + months,
      date.getUTCDate(),
    ),
  );
}

export function isSameUtcDay(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

export function formatDateLong(date: Date): string {
  return `${WEEKDAYS_LONG[weekdayIndex(date)]}, ${date.getUTCDate()}. ${
    MONTHS_LONG[date.getUTCMonth()]
  }`;
}

/**
 * "YYYY-MM-DD" → UTC midnight of that day. It does not check the date: an
 * impossible one rolls over into a real day ("2026-11-32" becomes 2 December,
 * "2026-02-30" becomes 2 March), so a date from the client is checked with
 * isValidIsoDate first (src/lib/iso-date.ts).
 */
export function parseIsoDate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * The first year the app accepts in any date: a day date (isValidIsoDate and
 * everything built on it) and the year of a month (yearSchema in
 * iso-date-schema.ts). The app's records start long after it, so an earlier
 * year is a typo, such as "202" typed for "2026", which would be stored as the
 * year 202. The one place to change the floor.
 */
export const EARLIEST_YEAR = 2020;

/**
 * True only for a real calendar date written as "YYYY-MM-DD", in the year
 * EARLIEST_YEAR or later: the day that parseIsoDate reads from it is exactly
 * the day written. So "2026-02-29", "2026-11-31", "2026-11-32" and
 * "2026-13-01" are false, and so are "2019-12-31" and "0202-11-30". The
 * four-digit format sets the upper end, 9999-12-31.
 */
export function isValidIsoDate(s: string): boolean {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  if (Number(s.slice(0, 4)) < EARLIEST_YEAR) return false;
  return parseIsoDate(s).toISOString().slice(0, 10) === s;
}

const berlinDateFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * The calendar date (YYYY-MM-DD) in Europe/Berlin at an instant. Built from
 * the formatter's parts, not from a locale's date pattern, which can differ
 * between browsers and their versions (this also runs in the browser).
 */
export function isoDateInBerlin(at: Date): string {
  const parts = Object.fromEntries(
    berlinDateFormat.formatToParts(at).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// Today's calendar date as YYYY-MM-DD evaluated in Europe/Berlin. The UTC date
// is still yesterday between midnight and 1:00 in Berlin (2:00 in summer
// time).
export function todayIsoBerlin(now: Date = new Date()): string {
  return isoDateInBerlin(now);
}

/**
 * Today in Europe/Berlin as a calendar date: UTC midnight of the Berlin date,
 * like every other calendar date in the app (`parseIsoDate`, `startOfDayUtc`).
 * Used wherever "today" means the user's current day.
 */
export function todayBerlinUtcMidnight(now: Date = new Date()): Date {
  return parseIsoDate(todayIsoBerlin(now));
}

/**
 * The current month (1–12) and year by the Berlin clock. It starts at midnight
 * on the 1st in Europe/Berlin, not at midnight UTC (1:00, or 2:00 in summer,
 * in Berlin). Used wherever "this month" limits what the user may pick, in the
 * browser and on the server alike.
 */
export function currentMonthInBerlin(now: Date = new Date()): {
  year: number;
  month: number;
} {
  const [year, month] = todayIsoBerlin(now).split("-").map(Number);
  return { year, month };
}

/**
 * Whether a month (1–12) is over by the Berlin clock: from midnight on the 1st
 * of the next month in Europe/Berlin, not from midnight UTC (1:00, or 2:00 in
 * summer, in Berlin). The server check for handing over a month and the
 * timesheet's hand-over button both use this, so they always agree.
 */
export function isMonthOverInBerlin(
  year: number,
  month: number,
  now: Date = new Date(),
): boolean {
  const current = currentMonthInBerlin(now);
  return (
    year < current.year || (year === current.year && month < current.month)
  );
}

/**
 * True when a YYYY-MM-DD date lies after today in Europe/Berlin. The entry
 * form and the server check for work entries both use it, so they agree on
 * "today" (from midnight in Berlin, not UTC).
 */
export function isFutureIsoDate(
  isoDate: string,
  now: Date = new Date(),
): boolean {
  return isoDate > todayIsoBerlin(now);
}

/** "HH:MM" → minutes since midnight. */
export function timeToMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

/** Shift "HH:MM" by signed minutes, clamped to [00:00, 23:59]. */
export function shiftTime(t: string, deltaMinutes: number): string {
  const total = Math.max(
    0,
    Math.min(24 * 60 - 1, timeToMinutes(t) + deltaMinutes),
  );
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function formatDuration(startTime: string, endTime: string): string {
  const mins = timeToMinutes(endTime) - timeToMinutes(startTime);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function relativeLabel(date: Date, today: Date): string {
  const diff = Math.round(
    (startOfDayUtc(date).getTime() - startOfDayUtc(today).getTime()) /
      86_400_000,
  );
  if (diff === 0) return "Heute";
  if (diff === -1) return "Gestern";
  if (diff === 1) return "Morgen";
  if (diff < 0) return `${Math.abs(diff)} Tage zurück`;
  return `${diff} Tage voraus`;
}
