import { afterEach, beforeEach } from "vitest";

// Fixtures of the Handlungsbedarf and map tests (L11).

/**
 * Time zones the date logic must not depend on. The code reads calendar
 * dates from DATE columns (UTC midnight) with UTC getters only, so every
 * zone gives the same days and weekdays. New York is behind UTC, so a local
 * getter there would land on the day before; Berlin is the operator's zone.
 */
export const TIME_ZONES = ["Europe/Berlin", "UTC", "America/New_York"] as const;

/**
 * Runs each test of the surrounding `describe` with the process set to
 * `timeZone` (Node.js applies a change of `process.env.TZ` right away), and
 * restores the previous setting afterwards. The same as `runInTimeZone` in
 * tests/time-zone.ts, which arrives with #408; switch to it once that lands.
 */
export function inTimeZone(timeZone: string): void {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env.TZ;
    process.env.TZ = timeZone;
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
