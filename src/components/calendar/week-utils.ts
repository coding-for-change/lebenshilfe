// Shared helpers for the admin week calendars (child and Schulbegleiter).
//
// The calendar works with German calendar dates, never with the device's
// clock or time zone. Like every calendar date in the app, a day is the UTC
// midnight of its date (`parseIsoDate`, `startOfWeekUtc` in src/lib/dates.ts),
// "today" is today's date in Berlin, and day arithmetic counts calendar days
// in UTC (`addDays`). A week is therefore always Monday to Sunday, also in a
// week with a change of summer time, where the local clock has 167 or 169
// hours. Labels format these dates with `timeZone: "UTC"`, so they show the
// same date on every device.

import {
  addDays,
  parseIsoDate,
  startOfWeekUtc,
  todayBerlinUtcMidnight,
} from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";

export const HOUR_HEIGHT = 48; // px
// The hours a week shows: visible-hours.tsx.
export const DAY_LABELS_DE = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
] as const;
export const DAY_SHORT_DE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const;

/**
 * Monday (UTC midnight) of the week that contains today's date in Berlin: the
 * week the calendar opens with and returns to with "Heute".
 */
export function currentWeekStart(now: Date = new Date()): Date {
  return startOfWeekUtc(todayBerlinUtcMidnight(now));
}

/**
 * The dates (YYYY-MM-DD) of the seven columns Mo … So of the week that starts
 * on `weekStart`. Each column shows, and saves, exactly this date.
 */
export function weekIsoDates(weekStart: Date): string[] {
  return DAY_SHORT_DE.map((_, weekday) =>
    formatIsoDateUtc(addDays(weekStart, weekday)),
  );
}

/**
 * "26.10." for a calendar date (UTC midnight).
 *
 * The formatter is built on each call, not once when the module loads: a
 * formatter keeps the time zone that was current when it was created. Built
 * per call, it sees the device time zone that tests/time-zone.ts switches to,
 * so the tests fail if `timeZone: "UTC"` goes missing, also on CI in UTC.
 */
function formatDayMonth(date: Date): string {
  return new Intl.DateTimeFormat("de-DE", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "UTC",
  }).format(date);
}

/** "26" for 2026-10-26: the day of the month in a column head. */
export function dayOfMonthLabel(isoDate: string): string {
  return isoDate.slice(8, 10);
}

/** "26.10." for 2026-10-26. */
export function dayMonthLabel(isoDate: string): string {
  return formatDayMonth(parseIsoDate(isoDate));
}

// Convert "HH:MM" to fractional hours (e.g. "08:30" → 8.5).
export function timeToHours(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h + m / 60;
}

export function hoursToTime(hours: number): string {
  const total = Math.round(hours * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// Snap to 15-minute intervals.
export function snapHours(h: number): number {
  return Math.round(h * 4) / 4;
}

export type EventLayer = "schedule" | "absence" | "event";
export type EventKind = "work" | "indirect";

export type CalendarEvent = {
  layer: EventLayer;
  // The column the event is drawn in (the calendar shows one week).
  weekday: number; // 0..6 (Mon..Sun)
  startHour: number;
  endHour: number;
  // Reference back to the underlying record id.
  id: string;
  // Display fields
  label: string;
  sublabel?: string;
  // Event-only: distinguishes regular work from indirect
  // (Lehrergespräch/Workshop) entries so EventBlock can color them.
  eventKind?: EventKind;
};

/**
 * "21.–27. Dezember 2026", "28. Dezember 2026 – 3. Januar 2027": the title
 * of the week that starts on Monday `weekStart`.
 */
export function weekTitle(weekStart: Date): string {
  const end = addDays(weekStart, 6);
  const part = (date: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("de-DE", { ...options, timeZone: "UTC" }).format(
      date,
    );
  const last = part(end, { day: "numeric", month: "long", year: "numeric" });
  if (weekStart.getUTCFullYear() !== end.getUTCFullYear()) {
    return `${part(weekStart, { day: "numeric", month: "long", year: "numeric" })} – ${last}`;
  }
  if (weekStart.getUTCMonth() !== end.getUTCMonth()) {
    return `${part(weekStart, { day: "numeric", month: "long" })} – ${last}`;
  }
  return `${weekStart.getUTCDate()}.–${last}`;
}

/** "26.10. – 01.11." for the week that starts on Monday 2026-10-26. */
export function germanWeekRangeLabel(weekStart: Date) {
  const end = addDays(weekStart, 6);
  return `${formatDayMonth(weekStart)} – ${formatDayMonth(end)}`;
}

export type PositionedEvent = CalendarEvent & { col: number; cols: number };

export function parseTime(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h + m / 60;
}

// Column-pack overlapping events per weekday, like Google/Outlook calendars.
// Step 1: greedy lane assignment (each event goes into the leftmost lane that
// is free at its startHour). Step 2: union-find clusters of events connected
// by overlap. Step 3: every event in a cluster reports the cluster's max lane
// count + 1 as its `cols`, so widths are uniform within the cluster.
export function packEvents(events: CalendarEvent[]): PositionedEvent[] {
  const out: PositionedEvent[] = [];
  const byDay = new Map<number, CalendarEvent[]>();
  for (const e of events) {
    if (!byDay.has(e.weekday)) byDay.set(e.weekday, []);
    byDay.get(e.weekday)!.push(e);
  }

  for (const dayEvents of byDay.values()) {
    const sorted = [...dayEvents].sort((a, b) => {
      if (a.startHour !== b.startHour) return a.startHour - b.startHour;
      return b.endHour - b.startHour - (a.endHour - a.startHour);
    });

    // Greedy lane assignment.
    const lanes: number[] = []; // lane endHour
    const laneOf = new Map<CalendarEvent, number>();
    for (const ev of sorted) {
      let placed = -1;
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i] <= ev.startHour) {
          placed = i;
          lanes[i] = ev.endHour;
          break;
        }
      }
      if (placed === -1) {
        placed = lanes.length;
        lanes.push(ev.endHour);
      }
      laneOf.set(ev, placed);
    }

    // Cluster events connected by overlap (transitively) via union-find.
    const parent = new Map<CalendarEvent, CalendarEvent>();
    for (const e of sorted) parent.set(e, e);
    const find = (e: CalendarEvent): CalendarEvent => {
      const p = parent.get(e)!;
      if (p === e) return e;
      const root = find(p);
      parent.set(e, root);
      return root;
    };
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i];
        const b = sorted[j];
        if (a.startHour < b.endHour && b.startHour < a.endHour) {
          const ra = find(a);
          const rb = find(b);
          if (ra !== rb) parent.set(ra, rb);
        }
      }
    }

    // Cluster size = max lane index + 1, shared by all members.
    const clusterCols = new Map<CalendarEvent, number>();
    for (const e of sorted) {
      const root = find(e);
      const next = (laneOf.get(e) ?? 0) + 1;
      const cur = clusterCols.get(root) ?? 0;
      if (next > cur) clusterCols.set(root, next);
    }

    for (const e of sorted) {
      out.push({
        ...e,
        col: laneOf.get(e)!,
        cols: clusterCols.get(find(e))!,
      });
    }
  }

  return out;
}
