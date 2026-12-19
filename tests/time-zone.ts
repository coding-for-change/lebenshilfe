import { afterEach, beforeEach, describe, expect } from "vitest";

// Runs tests with the process set to another time zone, for code that must
// not depend on the time zone of the device or server it runs on.
//
// Node.js applies a change of process.env.TZ right away: every local-time Date
// method and every Intl formatter created afterwards uses the new zone. So the
// tests run in each zone also when the whole suite runs in another one, e.g.
// on CI in UTC.
//
// Formatters created earlier keep their zone. One created when a module loads
// stays in the zone the run started in (UTC on CI), so these tests cannot see
// whether it formats in the device's zone. The week calendar therefore builds
// its formatters inside the functions that use them (week-utils.ts).
// Module-level formatters elsewhere, e.g. in src/lib/utils.ts and
// src/lib/dates.ts, are guarded only by the lint rule that requires a timeZone
// (eslint.config.mjs). Running the tests with another TZ reaches them too:
//
//   TZ=America/New_York npx vitest run src/features/children/components/calendar

/**
 * Time zones far from Berlin on either side, for tests of code that must use
 * the Berlin date whatever time zone the device or server is set to. Such a
 * test passes by chance on a machine set to German time if the code reads the
 * local date instead; in these zones it fails.
 * - America/Los_Angeles (UTC-8/-7) still has yesterday after midnight in
 *   Berlin.
 * - Pacific/Kiritimati (UTC+14) already has tomorrow before midnight in Berlin.
 */
export const NON_BERLIN_TIME_ZONES = [
  "America/Los_Angeles",
  "Pacific/Kiritimati",
] as const;

/**
 * Device time zones for the admin week calendar, which works with German
 * calendar dates. Each with its offsets in minutes (Date#getTimezoneOffset) on
 * Monday 2 November 2026 and Monday 5 July 2027, which pin the summer-time
 * rules the calendar tests rely on.
 */
const DEVICE_TIME_ZONE_OFFSETS = {
  // Summer time ends on 25 Oct 2026 and starts on 28 Mar 2027.
  "Europe/Berlin": [-60, -120],
  // No summer time.
  UTC: [0, 0],
  // Summer time ends on 1 Nov 2026 and starts on 14 Mar 2027.
  "America/New_York": [300, 240],
  // No summer time; ahead of Berlin, so it reaches the next date first.
  "Asia/Tokyo": [-540, -540],
} as const;

export const DEVICE_TIME_ZONES = Object.keys(DEVICE_TIME_ZONE_OFFSETS) as Array<
  keyof typeof DEVICE_TIME_ZONE_OFFSETS
>;

/**
 * Runs each test of the surrounding `describe` with the process set to
 * `timeZone`, and restores the previous setting afterwards.
 */
export function runInTimeZone(timeZone: string): void {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env.TZ;
    process.env.TZ = timeZone;
    // Fail rather than test in the wrong time zone if the change did not apply.
    const applied = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (applied !== timeZone) {
      throw new Error(`Time zone ${timeZone} not applied, got ${applied}.`);
    }
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}

/** Runs `body` once per time zone in DEVICE_TIME_ZONES, set as the local one. */
export function describeInEachTimeZone(name: string, body: () => void) {
  describe.each(DEVICE_TIME_ZONES)(`${name} (device time zone %s)`, (zone) => {
    runInTimeZone(zone);
    beforeEach(() => {
      expect([
        new Date(Date.UTC(2026, 10, 2, 12)).getTimezoneOffset(),
        new Date(Date.UTC(2027, 6, 5, 12)).getTimezoneOffset(),
      ]).toEqual(DEVICE_TIME_ZONE_OFFSETS[zone]);
    });
    body();
  });
}
