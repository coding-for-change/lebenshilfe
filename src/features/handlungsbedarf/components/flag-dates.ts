import { parseIsoDate } from "@/lib/dates";
import { formatDate, formatDateWithWeekday } from "@/lib/utils";

/** "14.12.2026": the day of an item (`YYYY-MM-DD`). */
export function formatDay(iso: string): string {
  return formatDate(parseIsoDate(iso));
}

/** "Mo 14.12.2026": the day of an entry, with its weekday. */
export function formatDayWithWeekday(iso: string): string {
  return formatDateWithWeekday(parseIsoDate(iso));
}
