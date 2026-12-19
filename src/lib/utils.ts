import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import {
  BERLIN_TIME_ZONE,
  isIsoDate,
  parseIsoDate,
  startOfDayUtc,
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
 * The UTC midnight of a calendar date. Throws for anything else, rather than
 * show the wrong day: these formatters read the date in UTC, so a timestamp
 * (`createdAt` at 00:30 in Berlin is still the day before in UTC) or a
 * date-time without a zone (read in the device's time zone) would come out a
 * day early or late. Use `formatDateInBerlin` for a point in time.
 */
function toCalendarDate(value: IsoDate | Date): Date {
  if (value instanceof Date) {
    if (startOfDayUtc(value).getTime() !== value.getTime()) {
      throw new RangeError(
        `Not a calendar date (UTC midnight): ${String(value.getTime())}. Use formatDateInBerlin for a point in time.`,
      );
    }
    return value;
  }
  if (!isIsoDate(value)) {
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
 * YYYY-MM-DD using UTC components. Use for `@db.Date` values from Prisma. The
 * year always has four digits, so a stored `0202-09-01` comes back as
 * `"0202-09-01"`, which the formatters above accept.
 */
export function formatIsoDateUtc(date: Date): IsoDate {
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const iso = `${y}-${m}-${d}`;
  // A year outside 0000–9999 (MySQL's DATE stops at 9999), or an invalid Date.
  if (!isIsoDate(iso)) {
    throw new RangeError(`Not a calendar date (YYYY-MM-DD): "${iso}".`);
  }
  return iso;
}
