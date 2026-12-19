// lint-as: src/lib/utils.ts
import { BERLIN_TIME_ZONE } from "@/lib/dates";

export const calendarDate = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "UTC",
});
export const pointInTime = new Intl.DateTimeFormat("de-DE", {
  hour: "2-digit",
  timeZone: BERLIN_TIME_ZONE,
});
export const numbers = new Intl.NumberFormat("de-DE");

export function labels(date: Date) {
  return [
    date.toLocaleDateString("de-DE", { timeZone: "UTC" }),
    date.toLocaleTimeString("de-DE", { timeZone: BERLIN_TIME_ZONE }),
    date.toLocaleString("de-DE", { month: "short", timeZone: "UTC" }),
  ];
}
