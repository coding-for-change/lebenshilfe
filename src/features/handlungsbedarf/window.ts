import { todayBerlinUtcMidnight } from "@/lib/dates";

/** How many days /admin/handlungsbedarf looks ahead of today. */
export const WINDOW_DAYS = 7;

/**
 * The days /admin/handlungsbedarf shows: from today's Berlin date (UTC
 * midnight, like every calendar date) to WINDOW_DAYS days later. The facade
 * includes both ends.
 */
export function upcomingWindow(now: Date = new Date()): {
  from: Date;
  to: Date;
} {
  const from = todayBerlinUtcMidnight(now);
  const to = new Date(from.getTime() + WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return { from, to };
}
