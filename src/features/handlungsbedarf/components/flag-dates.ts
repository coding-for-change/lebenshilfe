import { WEEKDAYS_SHORT, parseIsoDate, weekdayIndex } from "@/lib/dates";
import { formatDate } from "@/lib/utils";

/** "14.12.2026": the day of an item (`YYYY-MM-DD`). */
export function formatDay(iso: string): string {
  return formatDate(parseIsoDate(iso));
}

/** "Mo 14.12.2026": the day of an entry, with its weekday. */
export function formatDayWithWeekday(iso: string): string {
  const day = parseIsoDate(iso);
  return `${WEEKDAYS_SHORT[weekdayIndex(day)]} ${formatDate(day)}`;
}
