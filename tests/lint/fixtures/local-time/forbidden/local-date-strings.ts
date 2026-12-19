// lint-as: src/features/school-assistants/components/some-sheet.tsx
// errors: 2
export function labels(date: Date) {
  return [date.toDateString(), date.toTimeString()];
}
