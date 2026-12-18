import { describe, expect, it } from "vitest";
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

describe("weekday helpers", () => {
  it("names a whole week, Monday first, in the order the database counts it", () => {
    expect(WEEKDAYS).toEqual(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
    expect(
      [0, 1, 2, 3, 4, 5, 6].map((i) => weekdayKeyFromDate(novemberDay(i))),
    ).toEqual(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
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
