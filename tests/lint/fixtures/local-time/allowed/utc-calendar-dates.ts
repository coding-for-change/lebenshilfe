// lint-as: src/features/timesheet/components/some-view.tsx
// Calendar dates are UTC midnight and read with the UTC methods.
export function parts(iso: string, date: Date) {
  const d = new Date(Date.UTC(2026, 11, 1));
  d.setUTCDate(d.getUTCDate() + 1);
  return [
    d,
    new Date(`${iso}T00:00:00.000Z`),
    new Date("2026-12-01T00:00:00Z"),
    new Date("2026-12-01T00:00:00+01:00"),
    new Date(date.getTime()),
    new Date(),
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDay(),
    date.getUTCHours(),
    date.toISOString(),
  ];
}
