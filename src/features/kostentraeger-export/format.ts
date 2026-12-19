/**
 * Pure formatting helpers for the Einsatznachweis export.
 *
 * Plain code only, no server modules — safe to import from the server
 * (facade, render) and from client components (the export dialog) alike.
 * Times of day are read by the app's one parser in src/lib/dates.ts.
 */

import { spanMinutes } from "@/lib/dates";

export const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mrz",
  "Apr",
  "Mai",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Okt",
  "Nov",
  "Dez",
] as const;

/** Sunday-first, matching `Date.prototype.getUTCDay()`. */
export const WEEKDAYS_SHORT = [
  "So",
  "Mo",
  "Di",
  "Mi",
  "Do",
  "Fr",
  "Sa",
] as const;

/** "Mrz 26" — short month plus two-digit year, as in the Tabelle-7 template. */
export function monthLabel(year: number, month: number): string {
  return `${MONTHS_SHORT[month - 1]} ${String(year).slice(-2)}`;
}

/** UTC calendar date formatted as "DD.MM.YY". */
export function dateLabelShort(date: Date): string {
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const year = String(date.getUTCFullYear()).slice(-2);
  return `${day}.${month}.${year}`;
}

export function weekdayShort(date: Date): string {
  return WEEKDAYS_SHORT[date.getUTCDay()];
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Hours between two "HH:MM" times, rounded to two decimals. A span that is
 * not a real one (a time that is not a time, or an end that is not after the
 * start) lasts 0 hours (spanMinutes).
 */
export function durationHours(start: string, end: string): number {
  return roundHours(spanMinutes(start, end) / 60);
}

export function roundHours(value: number): number {
  return Math.round(value * 100) / 100;
}

/** German decimal formatting, e.g. `1.5` -> `"1,50"`. */
export function formatHoursDe(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

/** Strips characters that are unsafe in a file name. */
export function sanitizeFileName(value: string): string {
  return value
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae")
    .replace(/Ö/g, "Oe")
    .replace(/Ü/g, "Ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}
