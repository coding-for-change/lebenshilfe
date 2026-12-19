// lint-as: src/features/kostentraeger-export/components/some-warning.tsx
// errors: 3
// A date-time string without a zone is read in the device's time zone.
export function localMidnight(iso: string) {
  return new Date(`${iso}T00:00:00`);
}
export const localNoon = new Date("2026-12-01T12:00");
export const localSecond = new Date("2026-12-01T00:00:01.500");
