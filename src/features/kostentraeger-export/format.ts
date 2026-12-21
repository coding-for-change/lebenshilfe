/**
 * Pure formatting helpers for the Einsatznachweis export.
 *
 * Plain code only, no server modules — safe to import from the server
 * (facade, render) and from client components (the export dialog) alike.
 * Times of day are read by the app's one parser in src/lib/dates.ts, and
 * the facade counts in minutes; no hours are rounded before they are shown
 * (#411).
 */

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

/** German decimal formatting, e.g. `1.5` -> `"1,50"`. */
export function formatHoursDe(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

/**
 * Letters spelled out with more than their base letter, or with no accent to
 * take off: the German ones, and those of other European names.
 */
const SPELLED_OUT: Record<string, string> = {
  ä: "ae",
  ö: "oe",
  ü: "ue",
  Ä: "Ae",
  Ö: "Oe",
  Ü: "Ue",
  ß: "ss",
  ẞ: "SS",
  Æ: "AE",
  æ: "ae",
  Œ: "OE",
  œ: "oe",
  Ø: "O",
  ø: "o",
  Ł: "L",
  ł: "l",
  ı: "i",
  Đ: "D",
  đ: "d",
  Ð: "D",
  ð: "d",
  Þ: "Th",
  þ: "th",
};

/**
 * A file name of ASCII letters, digits, ".", "-" and "_" only. The PDF prints
 * every name as stored (#413), but the file names stay ASCII: the files go to
 * cost bearers' mail and file systems, and Windows' built-in ZIP refuses a
 * letter outside its code page. Letters are spelled out rather than dropped:
 * "Müller" gives "Mueller", "Łucja Yılmaz" "Lucja_Yilmaz", "Dvořák" "Dvorak".
 * What is left (other scripts, spaces, "/", control characters) becomes "_".
 */
export function sanitizeFileName(value: string): string {
  return (
    value
      // One character per letter: "ü" may be stored as "u" and a diaeresis.
      .normalize("NFC")
      .replace(/[^\p{ASCII}]/gu, (letter) => SPELLED_OUT[letter] ?? letter)
      // Accented letters as their base letter: "ř" is "r" and a caron.
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "")
  );
}

/**
 * The file names of one export, each its own: a name that occurs again gets
 * "_2", "_3", … before its extension (#413). Two Schulbegleiter with the same
 * name would otherwise get the same file, and the browser keeps one. Names
 * that differ only in case count as the same, as on Windows and macOS.
 */
export function uniqueFileNames(names: string[]): string[] {
  const taken = new Set(names.map((name) => name.toLowerCase()));
  const seen = new Set<string>();
  return names.map((name) => {
    if (!seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      return name;
    }
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    let number = 2;
    while (taken.has(`${stem}_${number}${extension}`.toLowerCase())) {
      number += 1;
    }
    const unique = `${stem}_${number}${extension}`;
    taken.add(unique.toLowerCase());
    seen.add(unique.toLowerCase());
    return unique;
  });
}
