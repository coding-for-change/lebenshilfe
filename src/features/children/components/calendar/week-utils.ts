// Shared helpers for the Kinder week calendar.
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
export const START_HOUR = 6; // 06:00
export const END_HOUR = 21; // exclusive — last visible band starts 20:00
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

// Clamp into the visible window [START_HOUR, END_HOUR].
export function clampHours(h: number): number {
  return Math.max(START_HOUR, Math.min(END_HOUR, h));
}

export type EventLayer = "schedule" | "assignment" | "absence" | "event";
export type EventKind = "work" | "indirect";

export type CalendarEvent = {
  layer: EventLayer;
  // The column of the shown week. A schedule block is the block as planned
  // on that column's date (#516); absences and events are date-specific.
  weekday: number; // 0..6 (Mon..Sun)
  startHour: number; // for full-day absences: START_HOUR
  endHour: number; // for full-day absences: END_HOUR
  // Reference back to the underlying record id.
  id: string;
  // Display fields
  label: string;
  sublabel?: string;
  // Event-only: distinguishes regular work from indirect
  // (Lehrergespräch/Workshop) entries so EventBlock can color them.
  eventKind?: EventKind;
  // Schedule only (#516): who covers the block that day ("Sam", "Vertretung:
  // Anna", "nicht besetzt"), and how the day differs from the regular plan.
  people?: string;
  vertretung?: boolean;
  cancelled?: boolean;
};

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

export type HourSpan = { startHour: number; endHour: number };

const toMinutes = (hours: number) => Math.round(hours * 60);

/**
 * How many minutes of the Einsatz lie inside the given span (0 when they do
 * not overlap).
 */
function overlapMinutes(
  einsatz: { startTime: string; endTime: string },
  span: HourSpan,
): number {
  const start = Math.max(
    toMinutes(parseTime(einsatz.startTime)),
    toMinutes(span.startHour),
  );
  const end = Math.min(
    toMinutes(parseTime(einsatz.endTime)),
    toMinutes(span.endHour),
  );
  return Math.max(0, end - start);
}

/**
 * Whether at least one minute of the Einsatz lies outside ALL of the day's
 * Stundenplan blocks. An Einsatz that runs through the break between two
 * blocks is outside; one that fits inside a single block never is. Blocks may
 * overlap or touch. Without both times there is nothing to flag.
 */
export function einsatzOutsideBlocks(
  einsatz: { startTime: string | null; endTime: string | null },
  blocks: HourSpan[],
): boolean {
  if (!einsatz.startTime || !einsatz.endTime) return false;
  const times = { startTime: einsatz.startTime, endTime: einsatz.endTime };
  const total = Math.max(
    0,
    toMinutes(parseTime(times.endTime)) - toMinutes(parseTime(times.startTime)),
  );
  // Merge the blocks first so overlapping ones are not counted twice.
  const merged: HourSpan[] = [];
  for (const b of [...blocks].sort((a, c) => a.startHour - c.startHour)) {
    const last = merged[merged.length - 1];
    if (last && b.startHour <= last.endHour) {
      last.endHour = Math.max(last.endHour, b.endHour);
    } else {
      merged.push({ ...b });
    }
  }
  const covered = merged.reduce((sum, b) => sum + overlapMinutes(times, b), 0);
  return covered < total;
}

/**
 * Index of the block an Einsatz is listed under: the block it overlaps most
 * (ties: the earlier start, then the earlier end). An Einsatz overlapping no
 * block goes under the earliest block of the day so it stays visible. Each
 * Einsatz is listed under exactly one block. -1 without blocks.
 */
export function einsatzHomeBlock(
  einsatz: { startTime: string | null; endTime: string | null },
  blocks: HourSpan[],
): number {
  const times =
    einsatz.startTime && einsatz.endTime
      ? { startTime: einsatz.startTime, endTime: einsatz.endTime }
      : null;
  let home = -1;
  let homeOverlap = -1;
  blocks.forEach((b, i) => {
    const overlap = times ? overlapMinutes(times, b) : 0;
    const h = home === -1 ? null : blocks[home];
    const earlier =
      h !== null &&
      (b.startHour < h.startHour ||
        (b.startHour === h.startHour && b.endHour < h.endHour));
    if (
      h === null ||
      overlap > homeOverlap ||
      (overlap === homeOverlap && earlier)
    ) {
      home = i;
      homeOverlap = overlap;
    }
  });
  return home;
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
