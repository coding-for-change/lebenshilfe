import { todayBerlinUtcMidnight } from "@/lib/dates";

/**
 * How many days /admin/handlungsbedarf shows, today included. The page says
 * "der nächsten 7 Tage".
 */
export const WINDOW_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The days /admin/handlungsbedarf shows: WINDOW_DAYS days from today's Berlin
 * date (UTC midnight, like every calendar date). The facade includes both
 * ends, so `to` is the last day shown, WINDOW_DAYS - 1 days after `from`.
 */
export function upcomingWindow(now: Date = new Date()): {
  from: Date;
  to: Date;
} {
  const from = todayBerlinUtcMidnight(now);
  const to = new Date(from.getTime() + (WINDOW_DAYS - 1) * DAY_MS);
  return { from, to };
}
