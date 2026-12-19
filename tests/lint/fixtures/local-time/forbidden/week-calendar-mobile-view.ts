// lint-as: src/features/children/components/calendar/calendar-mobile-view.tsx
// errors: 3
// Nor has the week calendar's mobile view (issue #398).
export const todayWeekday = () => (new Date().getDay() + 6) % 7;
export const dayAndMonth = (date: Date) =>
  `${date.getDate()}.${date.getMonth() + 1}.`;
