// lint-as: src/features/timesheet/components/some-view.tsx
// errors: 7
// Read in the device's time zone: west of UTC a UTC-midnight date is still
// the day before.
export function parts(date: Date) {
  return [
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getDay(),
    date.getHours(),
    date.getMinutes(),
    date.getTimezoneOffset(),
  ];
}
