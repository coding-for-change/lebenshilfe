import { describe, expect, it } from "vitest";
import { runInTimeZone } from "../../../tests/time-zone";
import {
  childIdsForDate,
  childIdsForWeekOf,
  weekStartsSundayToWeekStartsMondayDayKeyTranslation,
} from "./weekday";

// The children feature sends the assigned children per date (YYYY-MM-DD).
// Dates are stored as UTC midnight, so the date is read in UTC.

/** A day of the week from Monday 2 November 2026, at UTC midnight. */
function novemberDay(offset: number) {
  return new Date(Date.UTC(2026, 10, 2 + offset));
}

/** The same day's last millisecond in UTC. */
function endOfNovemberDay(offset: number) {
  return new Date(novemberDay(offset).getTime() + 24 * 60 * 60 * 1000 - 1);
}

// CI runs in UTC, where the local date and the UTC date are the same, so a
// helper that read the local date would pass there by chance. These zones
// tell them apart from both sides:
// - America/New_York (UTC-5 in November): UTC midnight is still the evening
//   before, so the local date is one day early.
// - Pacific/Kiritimati (UTC+14): the end of the UTC day is already the next
//   afternoon, so the local date is one day late.
const TIME_ZONES = ["America/New_York", "Pacific/Kiritimati"] as const;

describe("weekday helpers", () => {
  describe.each(TIME_ZONES)("with the process set to %s", (timeZone) => {
    runInTimeZone(timeZone);

    it("returns the children of the date's week, from Monday to Sunday", () => {
      const assigned = {
        "2026-11-01": ["week-before"],
        "2026-11-02": ["monday"],
        "2026-11-08": ["sunday"],
        "2026-11-09": ["week-after"],
      };
      for (const offset of [0, 3, 6]) {
        expect(childIdsForWeekOf(assigned, novemberDay(offset))).toEqual([
          "monday",
          "sunday",
        ]);
      }
      expect(childIdsForWeekOf(assigned, new Date(NaN))).toEqual([]);
    });

    it("returns the children of the date, read in UTC, from midnight to the end of the day", () => {
      const assigned = {
        "2026-11-02": ["child-a", "child-b"],
        "2026-11-08": ["child-c"],
      };

      expect(childIdsForDate(assigned, novemberDay(0))).toEqual([
        "child-a",
        "child-b",
      ]);
      expect(childIdsForDate(assigned, endOfNovemberDay(0))).toEqual([
        "child-a",
        "child-b",
      ]);
      expect(childIdsForDate(assigned, novemberDay(1))).toEqual([]);
      expect(childIdsForDate(assigned, novemberDay(6))).toEqual(["child-c"]);
      expect(childIdsForDate(assigned, endOfNovemberDay(6))).toEqual([
        "child-c",
      ]);
    });

    it("returns no children for a date still being typed", () => {
      expect(childIdsForDate({}, new Date(Number.NaN))).toEqual([]);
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
