import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { BERLIN_TIME_ZONE, parseIsoDate } from "./dates";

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

function toCalendarDate(value: Date | string): Date {
  if (value instanceof Date) return value;
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? parseIsoDate(value)
    : new Date(value);
}

/** DD.MM.YYYY of a calendar date: `YYYY-MM-DD` or a UTC-midnight Date. */
export function formatDate(value: Date | string): string {
  return dateFormatter.format(toCalendarDate(value));
}

/** "Dezember 2026" of a calendar date: `YYYY-MM-DD` or a UTC-midnight Date. */
export function formatMonthYearLong(value: Date | string): string {
  return monthYearLongFormatter.format(toCalendarDate(value));
}

/** "Di., 01.12." of a calendar date: `YYYY-MM-DD` or a UTC-midnight Date. */
export function formatShortDateWithWeekday(value: Date | string): string {
  return shortDateWithWeekdayFormatter.format(toCalendarDate(value));
}

/**
 * DD.MM.YYYY of a point in time (a Date or an ISO timestamp, e.g. `createdAt`)
 * by the Berlin clock: 23:30 UTC on 30 November is already 1 December.
 */
export function formatDateInBerlin(value: Date | string): string {
  return berlinDateFormatter.format(new Date(value));
}

/** YYYY-MM-DD using UTC components. Use for `@db.Date` values from Prisma. */
export function formatIsoDateUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
