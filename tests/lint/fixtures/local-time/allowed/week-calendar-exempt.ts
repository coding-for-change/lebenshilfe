// lint-as: src/features/children/components/calendar/week-utils.ts
// The week calendar still computes in local time until its fix (issue #398).
export function startOfWeekMonday(d: Date): Date {
  const date = new Date(d);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date;
}
