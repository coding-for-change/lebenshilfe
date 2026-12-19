import { afterEach, beforeEach, describe, expect } from "vitest";

// Runs a block of tests once per device time zone, for code that must give
// the same calendar date whatever time zone the server or browser is set to.
// Calendar dates in the app are UTC midnight ("2026-11-02" is
// 2026-11-02T00:00:00Z). Code that reads them with local getters (getDate,
// getDay) instead of the UTC ones still passes on CI, which runs in UTC; in
// New York it lands on the day before, which these tests catch.
//
// Node.js applies a change of process.env.TZ right away, for every Date
// method and every Intl formatter created afterwards.
//
// The same idea as runInTimeZone / describeInEachTimeZone in
// tests/time-zone.ts, which comes with the Berlin-time fixes (#388, #409) and
// is not on this branch yet. Once it is, these tests can use it instead.

/**
 * Each zone with its offset in minutes (Date#getTimezoneOffset) on Monday
 * 2 November 2026 at 12:00 UTC, which shows that the zone was applied.
 */
const OFFSETS = {
  "Europe/Berlin": -60,
  UTC: 0,
  // Behind UTC: UTC midnight is still the day before.
  "America/New_York": 300,
  // Far ahead of UTC (+14): its date is already the next day at 10:00 UTC.
  "Pacific/Kiritimati": -840,
} as const;

export const TIME_ZONES = Object.keys(OFFSETS) as Array<keyof typeof OFFSETS>;

/** Runs `body` once per zone in TIME_ZONES, set as the local time zone. */
export function describeInEachTimeZone(name: string, body: () => void) {
  describe.each(TIME_ZONES)(`${name} (time zone %s)`, (zone) => {
    let previous: string | undefined;

    beforeEach(() => {
      previous = process.env.TZ;
      process.env.TZ = zone;
      // Fail rather than test in the wrong zone if the change did not apply.
      expect(new Date(Date.UTC(2026, 10, 2, 12)).getTimezoneOffset()).toBe(
        OFFSETS[zone],
      );
    });

    afterEach(() => {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    });

    body();
  });
}
