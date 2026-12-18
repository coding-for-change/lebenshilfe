import { afterAll, beforeAll, describe, expect } from "vitest";

// Runs tests once per device time zone, for code that must not depend on the
// time zone of the device it runs on (e.g. the admin week calendar, which works
// with German calendar dates).
//
// It switches the process's local time zone through process.env.TZ, which
// Node applies at once: every local-time Date method and every Intl formatter
// created afterwards uses the new zone. So the tests run each zone also when
// the whole suite runs in another one, e.g. on CI in UTC.
//
// Formatters created earlier keep their zone. One created when a module loads
// stays in the zone the run started in (UTC on CI), so these tests cannot see
// whether it formats in the device's zone. The calendar therefore builds its
// formatters inside the functions that use them (week-utils.ts). Module-level
// formatters elsewhere, e.g. in src/lib/utils.ts and src/lib/dates.ts, are
// guarded only by the lint rule that requires a timeZone (eslint.config.mjs).
// Running the tests with another TZ reaches them too:
//
//   TZ=America/New_York npx vitest run src/features/children/components/calendar
//
// Origin: new with the week calendar fix (#398).

/**
 * Offsets in minutes (Date#getTimezoneOffset) on Monday 2 November 2026 and
 * Monday 5 July 2027, to check that the switch took effect.
 */
const TIME_ZONES = {
  // Summer time ends on 25 Oct 2026 and starts on 28 Mar 2027.
  "Europe/Berlin": [-60, -120],
  // No summer time.
  UTC: [0, 0],
  // Summer time ends on 1 Nov 2026 and starts on 14 Mar 2027.
  "America/New_York": [300, 240],
  // No summer time; ahead of Berlin, so it reaches the next date first.
  "Asia/Tokyo": [-540, -540],
} as const;

export const DEVICE_TIME_ZONES = Object.keys(TIME_ZONES) as Array<
  keyof typeof TIME_ZONES
>;

/** Runs `body` once per time zone in DEVICE_TIME_ZONES, set as the local one. */
export function describeInEachTimeZone(name: string, body: () => void) {
  describe.each(DEVICE_TIME_ZONES)(`${name} (device time zone %s)`, (zone) => {
    const original = process.env.TZ;
    beforeAll(() => {
      process.env.TZ = zone;
      expect([
        new Date(Date.UTC(2026, 10, 2, 12)).getTimezoneOffset(),
        new Date(Date.UTC(2027, 6, 5, 12)).getTimezoneOffset(),
      ]).toEqual(TIME_ZONES[zone]);
    });
    afterAll(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    });
    body();
  });
}
