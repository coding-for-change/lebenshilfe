import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import {
  ANY_YEAR,
  BERLIN_TIME_ZONE,
  WEEKDAYS_SHORT,
  isValidIsoDate,
  parseIsoDate,
  startOfDayUtc,
  weekdayIndex,
  type IsoDate,
} from "./dates";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function getInitials(name: string) {
  return name
    .split(" ")
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

const listFormatter = new Intl.ListFormat("de-DE", { type: "conjunction" });

/** Names in German quotes, as a list: „Nord“, „Mitte“ und „Süd“. */
export function formatQuotedList(names: readonly string[]): string {
  return listFormatter.format(names.map((name) => `„${name}“`));
}

// Calendar dates (a `YYYY-MM-DD` string or a UTC-midnight Date) are formatted
// in UTC, so every device shows the same date, whatever its time zone.
const dateFormatter = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "UTC",
});

const monthYearLongFormatter = new Intl.DateTimeFormat("de-DE", {
  year: "numeric",
  month: "long",
  timeZone: "UTC",
});

const shortDateWithWeekdayFormatter = new Intl.DateTimeFormat("de-DE", {
  weekday: "short",
  day: "2-digit",
  month: "2-digit",
  timeZone: "UTC",
});

// Points in time (`createdAt` and the like) by the Berlin clock.
const berlinDateFormatter = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: BERLIN_TIME_ZONE,
});

/**
 * Throws unless `value` is the UTC midnight of a calendar date (an invalid
 * Date included). `forPointInTime` names the function to use instead.
 */
function assertUtcMidnight(value: Date, forPointInTime: string): void {
  if (startOfDayUtc(value).getTime() !== value.getTime()) {
    throw new RangeError(
      `Not a calendar date (UTC midnight): ${String(value.getTime())}. Use ${forPointInTime} for a point in time.`,
    );
  }
}

/**
 * The UTC midnight of a calendar date. Throws for anything else, rather than
 * show the wrong day: these formatters read the date in UTC, so a timestamp
 * (`createdAt` at 00:30 in Berlin is still the day before in UTC) or a
 * date-time without a zone (read in the device's time zone) would come out a
 * day early or late. Use `formatDateInBerlin` for a point in time.
 */
function toCalendarDate(value: IsoDate | Date): Date {
  if (value instanceof Date) {
    assertUtcMidnight(value, "formatDateInBerlin");
    return value;
  }
  // Any year: these show a date, and a stored typo year must still show.
  if (!isValidIsoDate(value, ANY_YEAR)) {
    throw new RangeError(
      `Not a calendar date (YYYY-MM-DD): "${value}". Use formatDateInBerlin for a point in time.`,
    );
  }
  return parseIsoDate(value);
}

/** DD.MM.YYYY of a calendar date: `YYYY-MM-DD` or a UTC-midnight Date. */
export function formatDate(value: IsoDate | Date): string {
  return dateFormatter.format(toCalendarDate(value));
}

/** "Dezember 2026" of a calendar date: `YYYY-MM-DD` or a UTC-midnight Date. */
export function formatMonthYearLong(value: IsoDate | Date): string {
  return monthYearLongFormatter.format(toCalendarDate(value));
}

/** "Mo 14.12.2026" of a calendar date: `YYYY-MM-DD` or a UTC-midnight Date. */
export function formatDateWithWeekday(value: IsoDate | Date): string {
  const day = toCalendarDate(value);
  return `${WEEKDAYS_SHORT[weekdayIndex(day)]} ${dateFormatter.format(day)}`;
}

/**
 * "Mo 14.12.2026, 08:00–12:00": the day of an entry with its weekday, and its
 * times when it has both (a whole-day entry such as a sick day has none). For
 * a question that must name one entry among similar ones, such as "Eintrag
 * löschen?".
 */
export function formatEntryDayAndTime(
  date: IsoDate | Date,
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): string {
  const day = formatDateWithWeekday(date);
  return startTime && endTime ? `${day}, ${startTime}–${endTime}` : day;
}

/** "Di., 01.12." of a calendar date: `YYYY-MM-DD` or a UTC-midnight Date. */
export function formatShortDateWithWeekday(value: IsoDate | Date): string {
  return shortDateWithWeekdayFormatter.format(toCalendarDate(value));
}

/**
 * DD.MM.YYYY of a point in time (a Date or an ISO timestamp, e.g. `createdAt`)
 * by the Berlin clock: 23:30 UTC on 30 November is already 1 December.
 */
export function formatDateInBerlin(value: Date | string): string {
  return berlinDateFormatter.format(new Date(value));
}

/**
 * A calendar date as `YYYY-MM-DD`: a `@db.Date` value from Prisma, or another
 * UTC-midnight Date (`parseIsoDate`, `startOfDayUtc`). The year always has four
 * digits, so a stored `0202-09-01` comes back as `"0202-09-01"`, which the
 * formatters above accept.
 *
 * Throws for any other Date, rather than give the wrong day: a point in time
 * such as `createdAt` has no calendar date of its own (00:30 in Berlin is
 * still the day before in UTC). Use `isoDateInBerlin` for one.
 */
export function formatIsoDateUtc(date: Date): IsoDate {
  assertUtcMidnight(date, "isoDateInBerlin");
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const iso = `${y}-${m}-${d}`;
  // Only a year outside 0000–9999 gets here (MySQL's DATE stops at 9999).
  if (!isValidIsoDate(iso, ANY_YEAR)) {
    throw new RangeError(`Year outside 0000–9999: "${iso}".`);
  }
  return iso;
}
