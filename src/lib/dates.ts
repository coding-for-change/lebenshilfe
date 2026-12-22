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

/** Whether a calendar date (UTC midnight) is a Saturday or a Sunday. */
export function isWeekend(date: Date): boolean {
  return weekdayIndex(date) >= 5;
}

/**
 * UTC midnight of a year, month (0–11) and day. Unlike `Date.UTC`, it takes the
 * years 0–99 as written, not as 1900–1999, so a stored `0050-09-01` stays in
 * the year 50.
 */
function utcMidnight(year: number, monthIndex: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, day);
  return date;
}

/** UTC midnight of the date represented by any Date. */
export function startOfDayUtc(date: Date): Date {
  return utcMidnight(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
  );
}

/** Monday of the ISO week containing `date` (UTC). */
export function startOfWeekUtc(date: Date): Date {
  const d = startOfDayUtc(date);
  d.setUTCDate(d.getUTCDate() - weekdayIndex(d));
  return d;
}

/**
 * Thursday of the ISO week containing `date` (UTC). ISO 8601 counts a week in
 * the year its Thursday falls in, so it decides both the week's number and
 * its year.
 */
function isoWeekThursday(date: Date): Date {
  return addDays(startOfWeekUtc(date), 3);
}

/** ISO 8601 calendar-week number. */
export function isoWeek(date: Date): number {
  const thursday = isoWeekThursday(date);
  const yearStart = utcMidnight(thursday.getUTCFullYear(), 0, 1);
  return Math.ceil(
    ((thursday.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
  );
}

/**
 * The year the ISO 8601 calendar week containing `date` belongs to (UTC): the
 * year of its Thursday. Around New Year it can differ from the date's own
 * year: Friday 1 January 2027 is in "KW 53 · 2026", Monday 30 December 2024
 * in "KW 1 · 2025". Show it with `isoWeek`, never the calendar year.
 */
export function isoWeekYear(date: Date): number {
  return isoWeekThursday(date).getUTCFullYear();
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
 * The UTC midnight of a `YYYY-MM-DD` date, its year as written. It does not
 * check the date: an impossible one rolls over into a real day ("2026-11-32"
 * becomes 2 December, "2026-02-30" becomes 2 March), so a date from the client
 * is checked with isValidIsoDate first (src/lib/iso-date.ts).
 */
export function parseIsoDate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return utcMidnight(y, m - 1, d);
}

/**
 * A calendar date as `YYYY-MM-DD`, the form the app passes calendar dates
 * around in (`formatIsoDateUtc` makes one from a `@db.Date`). A plain `string`
 * is not one: a timestamp such as `createdAt`, or a date-time without a zone,
 * must not reach code that reads it as a calendar date. The type can't check
 * the digits; `isValidIsoDate` does.
 */
export type IsoDate = `${number}-${number}-${number}`;

/**
 * The first year the app accepts in a date someone enters: a day date
 * (isValidIsoDate and everything built on it) and the year of a month
 * (yearSchema in iso-date-schema.ts). Generous on purpose: an Einführungstag or
 * a workshop may lie decades back. A year before it is a typo, such as "202"
 * or "0202" typed for "2026", which would be stored as the year 202. The one
 * place to change the floor.
 */
export const EARLIEST_YEAR = 1900;

/**
 * For code that only shows a date, never accepts one: any four-digit year. A
 * date stored with a typo year ("0202-09-01") is shown as it is, rather than
 * break the page (formatIsoDateUtc in utils.ts) or hide behind a dash. Every
 * input check keeps the default, EARLIEST_YEAR.
 */
export const ANY_YEAR = { earliestYear: 0 } as const;

/**
 * Whether `value` is a real calendar date written as `YYYY-MM-DD`, in the year
 * EARLIEST_YEAR or later: the day that parseIsoDate reads from it is exactly
 * the day written. So "2026-02-29", "2026-11-31", "2026-11-32" and
 * "2026-13-01" are false, and so are "1899-12-31" and "0202-11-30". The
 * four-digit format sets the upper end, 9999-12-31.
 *
 * The app's one date check, in the browser and on the server. Only code that
 * shows a date passes ANY_YEAR. The floor comes in an object, so that a stray
 * second argument (an array index from `.filter`, a context from Zod) leaves
 * it at EARLIEST_YEAR.
 */
export function isValidIsoDate(
  value: unknown,
  { earliestYear = EARLIEST_YEAR }: { earliestYear?: number } = {},
): value is IsoDate {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  if (Number(value.slice(0, 4)) < earliestYear) return false;
  return parseIsoDate(value).toISOString().slice(0, 10) === value;
}

/**
 * The time zone of every point in time the app shows or compares: "now",
 * `createdAt` and the like. Calendar dates are UTC midnight instead, and are
 * read and formatted in UTC.
 */
export const BERLIN_TIME_ZONE = "Europe/Berlin";

const berlinDateFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: BERLIN_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const berlinHourFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: BERLIN_TIME_ZONE,
  hour: "numeric",
  hourCycle: "h23",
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

/** The hour (0–23) on the Berlin clock, whatever the device's time zone. */
export function hourInBerlin(now: Date = new Date()): number {
  const hour = berlinHourFormat
    .formatToParts(now)
    .find((part) => part.type === "hour");
  return Number(hour?.value);
}

const berlinMinuteFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: BERLIN_TIME_ZONE,
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
});

/**
 * Minutes since midnight (0–1439) on the Berlin clock, whatever the device's
 * time zone: "now" on today's date in the calendars.
 */
export function minutesInBerlin(now: Date = new Date()): number {
  const parts = Object.fromEntries(
    berlinMinuteFormat.formatToParts(now).map((p) => [p.type, p.value]),
  );
  return Number(parts.hour) * 60 + Number(parts.minute);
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
 * True when a YYYY-MM-DD date lies after today in Europe/Berlin (from midnight
 * in Berlin, not UTC). The server check for work entries uses it. The entry
 * form compares with the page's today instead (`todayIso`), the later of the
 * server's and the device's Berlin date.
 */
export function isFutureIsoDate(
  isoDate: string,
  now: Date = new Date(),
): boolean {
  return isoDate > todayIsoBerlin(now);
}

// ----- Times of day ("HH:MM") ----------------------------------------------
// The app's one reading of a time of day, for the entry forms, the
// Vor-/Nachviertelstunde hint and the Kostenträger export alike (#399, #458).
// A time is two digits for the hour, 00 to 23, a colon and two digits for the
// minute, 00 to 59. "24:00", the end of the day, is also an end time. Anything
// else, such as "8:00", "25:00" or "07:75", is not a time.

/** Minutes in a day: "24:00", the end of the day, is minute 1440. */
const MINUTES_PER_DAY = 24 * 60;

const CLOCK_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Whether `value` is a start time: "HH:MM" from 00:00 to 23:59. */
export function isStartTime(value: unknown): value is string {
  return typeof value === "string" && CLOCK_TIME.test(value);
}

/**
 * Whether `value` is an end time: "HH:MM" from 00:00 to 23:59, or "24:00",
 * the end of the day.
 */
export function isEndTime(value: unknown): value is string {
  return value === "24:00" || isStartTime(value);
}

/**
 * Minutes since midnight of a start or end time, 0 to 1440. Not a time
 * ("8:00", "25:00", "07:75") counts as 0: never as another time of the day.
 * Use spanMinutes for the length of an entry.
 */
export function timeToMinutes(t: string): number {
  if (!isEndTime(t)) return 0;
  return Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
}

/**
 * Minutes from `start` to `end`. 0 for a span that is not a real one: a
 * start or end that is not a time, or an end that is not after the start.
 * Such an entry lasts no time; it is never read as running backwards or past
 * midnight.
 */
export function spanMinutes(start: string, end: string): number {
  if (!isStartTime(start) || !isEndTime(end)) return 0;
  return Math.max(0, timeToMinutes(end) - timeToMinutes(start));
}

/**
 * Shifts "HH:MM" by signed minutes, clamped to the day: a start stops at
 * 00:00, an end at 24:00, the end of the day. The Vor-/Nachviertelstunde
 * (±15) of the export and of the entry form's hint.
 */
export function shiftTime(t: string, deltaMinutes: number): string {
  return minutesToTime(
    Math.max(0, Math.min(MINUTES_PER_DAY, timeToMinutes(t) + deltaMinutes)),
  );
}

/** Minutes since midnight, 0 to 1440, as "HH:MM" ("24:00" for 1440). */
export function minutesToTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** A number of minutes as the app shows a length: "4h", "4h 30m", "0h 45m". */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function formatDuration(startTime: string, endTime: string): string {
  return formatMinutes(timeToMinutes(endTime) - timeToMinutes(startTime));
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
