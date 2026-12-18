import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  WEEKDAYS,
  childIdsForDate,
  emptyAssignmentsByWeekday,
  weekStartsSundayToWeekStartsMondayDayKeyTranslation,
  weekdayKeyFromDate,
} from "./weekday";

// Assignments are stored per weekday with Monday = 0 … Sunday = 6. Dates are
// stored as UTC midnight, so the weekday is read in UTC.

/** A day of the week from Monday 2 November 2026, at UTC midnight. */
function novemberDay(offset: number) {
  return new Date(Date.UTC(2026, 10, 2 + offset));
}

/** The same day's last millisecond in UTC. */
function endOfNovemberDay(offset: number) {
  return new Date(novemberDay(offset).getTime() + 24 * 60 * 60 * 1000 - 1);
}

// CI runs in UTC, where the local weekday and the UTC weekday are the same,
// so a helper that read the local weekday would pass there by chance. These
// zones tell them apart from both sides:
// - America/New_York (UTC-5 in November): UTC midnight is still the evening
//   before, so the local weekday is one day early.
// - Pacific/Kiritimati (UTC+14): the end of the UTC day is already the next
//   afternoon, so the local weekday is one day late.
const TIME_ZONES = ["America/New_York", "Pacific/Kiritimati"] as const;

/**
 * Runs each test of the surrounding `describe` with the process set to
 * `timeZone` (Node.js applies a change of `process.env.TZ` right away), and
 * restores the previous setting afterwards.
 */
function runInTimeZone(timeZone: string) {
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

describe("weekday helpers", () => {
  it("names a whole week, Monday first, in the order the database counts it", () => {
    expect(WEEKDAYS).toEqual(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
  });

  describe.each(TIME_ZONES)("with the process set to %s", (timeZone) => {
    runInTimeZone(timeZone);

    it("reads the weekday of a date in UTC, from midnight to the end of the day", () => {
      const week = [0, 1, 2, 3, 4, 5, 6];
      const monToSun = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

      expect(week.map((i) => weekdayKeyFromDate(novemberDay(i)))).toEqual(
        monToSun,
      );
      expect(week.map((i) => weekdayKeyFromDate(endOfNovemberDay(i)))).toEqual(
        monToSun,
      );
    });

    it("returns the children of the date's weekday, Sunday included", () => {
      const assignments = {
        ...emptyAssignmentsByWeekday(),
        mon: ["child-a", "child-b"],
        sun: ["child-c"],
      };

      expect(childIdsForDate(assignments, novemberDay(0))).toEqual([
        "child-a",
        "child-b",
      ]);
      expect(childIdsForDate(assignments, novemberDay(1))).toEqual([]);
      expect(childIdsForDate(assignments, novemberDay(6))).toEqual(["child-c"]);
      expect(childIdsForDate(assignments, endOfNovemberDay(6))).toEqual([
        "child-c",
      ]);
    });
  });

  it("starts every week with new, empty lists", () => {
    const first = emptyAssignmentsByWeekday();
    first.mon.push("child-a");

    expect(emptyAssignmentsByWeekday()).toEqual({
      mon: [],
      tue: [],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [],
    });
  });

  it("turns a Sunday-first day number (Date.getDay) into the Monday-first one", () => {
    expect(
      [0, 1, 2, 3, 4, 5, 6].map(
        weekStartsSundayToWeekStartsMondayDayKeyTranslation,
      ),
    ).toEqual([6, 0, 1, 2, 3, 4, 5]);
  });
});
