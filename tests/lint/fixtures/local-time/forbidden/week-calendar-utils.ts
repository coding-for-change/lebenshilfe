// lint-as: src/features/children/components/calendar/week-utils.ts
// errors: 4
// The week calendar has no exception: it once built its weeks from local
// midnight and showed every day one column early after a change of summer
// time (issue #398).
export function startOfWeekMonday(d: Date): Date {
  const date = new Date(d);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date;
}
