// lint-as: src/features/children/components/calendar/week-calendar.tsx
// errors: 1
// The week calendar's grid has no exception either (issue #398).
export const dayOfMonth = (date: Date) =>
  date.getDate().toString().padStart(2, "0");
