// lint-as: src/features/timesheet/components/handover-view.tsx
// errors: 2
// new Date(year, month, …) is midnight in the device's time zone.
export const firstOfDecember = new Date(2026, 11, 1);
export const lastOfNovember = new Date(2026, 11, 0, 23, 59);
