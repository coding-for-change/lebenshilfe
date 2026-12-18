import { afterEach, beforeEach } from "vitest";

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
 * Runs each test of the surrounding `describe` with the process set to
 * `timeZone` (Node.js applies a change of `process.env.TZ` right away), and
 * restores the previous setting afterwards.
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
