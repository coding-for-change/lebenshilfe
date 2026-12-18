// lint-as: src/features/children/components/calendar/day-quick-add.tsx
// errors: 1
// Only the three week-calendar files are exempt (issue #398), not the rest of
// the calendar folder.
export const day = (date: Date) => date.getDate();
