import type { AssignedChildIdsByDate } from "@/features/timesheet/weekday";

const KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
type WeekdayKey = (typeof KEYS)[number];

/**
 * The children assigned per date, from a regular week ("Lina on Mondays"):
 * every date from `from` to `to` (inclusive) gets the children of its
 * weekday. The tests' dates lie in 2026 and 2027.
 */
export function assignedOnWeekdays(
  week: Partial<Record<WeekdayKey, string[]>>,
  from = "2026-01-01",
  to = "2027-12-31",
): AssignedChildIdsByDate {
  const out: AssignedChildIdsByDate = {};
  const end = new Date(`${to}T00:00:00.000Z`).getTime();
  for (
    let d = new Date(`${from}T00:00:00.000Z`);
    d.getTime() <= end;
    d = new Date(d.getTime() + 24 * 60 * 60 * 1000)
  ) {
    const ids = week[KEYS[(d.getUTCDay() + 6) % 7]];
    if (ids?.length) out[d.toISOString().slice(0, 10)] = ids;
  }
  return out;
}
