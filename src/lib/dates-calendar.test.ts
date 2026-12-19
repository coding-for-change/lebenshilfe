import { describe, expect, it } from "vitest";
import {
  addDays,
  addMonths,
  formatDateLong,
  formatDuration,
  isSameUtcDay,
  isoWeek,
  parseIsoDate,
  relativeLabel,
  shiftTime,
  startOfDayUtc,
  startOfWeekUtc,
  timeToMinutes,
  weekdayIndex,
} from "./dates";
import { describeInEachTimeZone } from "../../tests/each-time-zone";

// The calendar-date helpers of src/lib/dates.ts that the Schulbegleiter's
// day, week and month views use. A calendar date is the UTC midnight of its
// day, so every helper here must read and count in UTC and give the same day
// in every time zone. The Berlin-clock helpers ("today", "this month") and
// the date checks are tested with the Berlin-time fixes in dates.test.ts.

/** UTC midnight of a YYYY-MM-DD day, built without the code under test. */
function day(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

describeInEachTimeZone("calendar dates", () => {
  describe("weekdayIndex: Monday 0 … Sunday 6", () => {
    it.each([
      ["2026-11-02", 0, "Monday"],
      ["2026-11-06", 4, "Friday"],
      ["2026-11-07", 5, "Saturday"],
      ["2026-11-08", 6, "Sunday"],
    ])("%s is %i (%s)", (iso, index) => {
      expect(weekdayIndex(day(iso))).toBe(index);
    });
  });

  describe("startOfDayUtc", () => {
    it("drops the time of day, and leaves the date it was given alone", () => {
      const lateEvening = new Date("2026-11-02T23:59:59.999Z");

      expect(startOfDayUtc(lateEvening)).toEqual(day("2026-11-02"));
      expect(lateEvening.toISOString()).toBe("2026-11-02T23:59:59.999Z");
    });
  });

  describe("startOfWeekUtc: the Monday of the week", () => {
    it.each([
      ["a Monday", "2026-11-02", "2026-11-02"],
      ["a Sunday", "2026-11-08", "2026-11-02"],
      // The week in which summer time ends (25 Oct) is still Monday-based.
      ["the Sunday summer time ends", "2026-10-25", "2026-10-19"],
      ["the Monday after", "2026-10-26", "2026-10-26"],
      [
        "a Friday whose Monday is in the year before",
        "2027-01-01",
        "2026-12-28",
      ],
    ])("of %s (%s) is %s", (_, iso, monday) => {
      expect(startOfWeekUtc(day(iso))).toEqual(day(monday));
    });

    it("drops the time of day", () => {
      expect(startOfWeekUtc(new Date("2026-11-04T22:30:00.000Z"))).toEqual(
        day("2026-11-02"),
      );
    });
  });

  describe("isoWeek: the KW of the week views (ISO 8601)", () => {
    it.each([
      // 2026 starts on a Thursday, so 1 January is in week 1 and the year
      // has 53 weeks; its last week runs into 2027.
      ["2026-01-01", 1],
      ["2026-01-04", 1],
      ["2026-01-05", 2],
      ["2026-10-25", 43],
      ["2026-10-26", 44],
      ["2026-12-31", 53],
      ["2027-01-01", 53],
      ["2027-01-03", 53],
      ["2027-01-04", 1],
      // A Monday in December can already be week 1 of the next year.
      ["2024-12-30", 1],
      // A Sunday in January can still be the last week of the year before.
      ["2021-01-03", 53],
    ])("%s is week %i", (iso, week) => {
      expect(isoWeek(day(iso))).toBe(week);
    });

    it("counts the UTC date of a point in time", () => {
      // Sunday 4 January 2026 at 23:30 UTC is Monday 00:30 in Berlin; the
      // function counts the UTC day, like every calendar date in the app.
      expect(isoWeek(new Date("2026-01-04T23:30:00.000Z"))).toBe(1);
    });
  });

  describe("addDays: whole calendar days", () => {
    it.each([
      // A week that has 167 or 169 hours on the German clock still moves a
      // calendar date by exactly seven days.
      ["2026-10-19", 7, "2026-10-26"],
      ["2027-03-22", 7, "2027-03-29"],
      ["2026-10-26", -7, "2026-10-19"],
      ["2026-12-28", 6, "2027-01-03"],
      ["2026-02-28", 1, "2026-03-01"],
      ["2028-02-28", 1, "2028-02-29"],
      ["2026-11-02", 0, "2026-11-02"],
    ])("%s + %i days is %s", (from, days, to) => {
      expect(addDays(day(from), days)).toEqual(day(to));
    });

    it("returns a new date and leaves the one it was given alone", () => {
      const monday = day("2026-11-02");

      addDays(monday, 3);

      expect(monday).toEqual(day("2026-11-02"));
    });
  });

  describe("addMonths", () => {
    // addMonths has no caller in the app. Only the cases with one clear
    // answer are pinned here; from the 29th on, a shorter target month rolls
    // over into the month after it (31 January + 1 month is 3 March).
    it.each([
      ["2026-01-15", 1, "2026-02-15"],
      ["2026-11-01", 2, "2027-01-01"],
      ["2026-01-01", -1, "2025-12-01"],
      ["2026-03-28", 11, "2027-02-28"],
      ["2026-11-02", 0, "2026-11-02"],
    ])("%s + %i months is %s", (from, months, to) => {
      expect(addMonths(day(from), months)).toEqual(day(to));
    });

    it("returns UTC midnight, without the time of day", () => {
      expect(addMonths(new Date("2026-03-10T15:45:00.000Z"), 1)).toEqual(
        day("2026-04-10"),
      );
    });
  });

  describe("isSameUtcDay", () => {
    it("is true for two times on the same day", () => {
      expect(
        isSameUtcDay(
          new Date("2026-11-02T00:00:00.000Z"),
          new Date("2026-11-02T23:59:59.999Z"),
        ),
      ).toBe(true);
    });

    it.each([
      ["the next day", "2026-11-03T00:00:00.000Z"],
      ["the same day a month later", "2026-12-02T00:00:00.000Z"],
      ["the same day a year later", "2027-11-02T00:00:00.000Z"],
    ])("is false for %s", (_, other) => {
      expect(
        isSameUtcDay(new Date("2026-11-02T23:59:59.999Z"), new Date(other)),
      ).toBe(false);
    });
  });

  describe("formatDateLong: the heading of the day view", () => {
    it.each([
      ["2026-11-02", "Montag, 2. November"],
      ["2026-03-01", "Sonntag, 1. März"],
      ["2026-12-31", "Donnerstag, 31. Dezember"],
      ["2027-01-01", "Freitag, 1. Januar"],
    ])("%s is %s", (iso, text) => {
      expect(formatDateLong(day(iso))).toBe(text);
    });
  });

  describe("parseIsoDate", () => {
    it.each([
      ["2026-11-02", "2026-11-02T00:00:00.000Z"],
      ["2026-10-25", "2026-10-25T00:00:00.000Z"],
      ["2027-01-01", "2027-01-01T00:00:00.000Z"],
    ])("reads %s as UTC midnight of that day", (iso, instant) => {
      expect(parseIsoDate(iso).toISOString()).toBe(instant);
    });
  });

  describe("relativeLabel: the label next to the day view's date", () => {
    const today = new Date("2026-11-04T09:15:00.000Z");

    it.each([
      ["the same day, at another time", "2026-11-04T23:59:00.000Z", "Heute"],
      ["the day before", "2026-11-03T00:00:00.000Z", "Gestern"],
      ["the day after", "2026-11-05T00:00:00.000Z", "Morgen"],
      ["three days before", "2026-11-01T00:00:00.000Z", "3 Tage zurück"],
      ["five days after", "2026-11-09T00:00:00.000Z", "5 Tage voraus"],
      // Across the end of summer time (25 October) the count stays exact.
      ["ten days before", "2026-10-25T00:00:00.000Z", "10 Tage zurück"],
    ])("calls %s %s", (_, date, label) => {
      expect(relativeLabel(new Date(date), today)).toBe(label);
    });
  });
});

describe("times of day (HH:MM)", () => {
  describe("timeToMinutes", () => {
    it.each([
      ["00:00", 0],
      ["08:30", 510],
      ["23:59", 1439],
    ])("%s is minute %i of the day", (time, minutes) => {
      expect(timeToMinutes(time)).toBe(minutes);
    });
  });

  describe("shiftTime: the Vor-/Nachviertelstunde hint", () => {
    it.each([
      ["08:00", -15, "07:45"],
      ["12:00", 15, "12:15"],
      ["09:55", 15, "10:10"],
      ["10:05", -15, "09:50"],
      // Clamped to the day, never into the day before or after.
      ["00:05", -15, "00:00"],
      ["23:50", 15, "23:59"],
    ])("%s shifted by %i minutes is %s", (time, minutes, shifted) => {
      expect(shiftTime(time, minutes)).toBe(shifted);
    });
  });

  describe("formatDuration: an entry's length in the day view", () => {
    it.each([
      ["08:00", "12:00", "4h"],
      ["08:00", "12:30", "4h 30m"],
      ["08:15", "08:45", "0h 30m"],
      ["07:50", "13:05", "5h 15m"],
      ["08:00", "08:00", "0h"],
    ])("%s–%s is %s", (start, end, text) => {
      expect(formatDuration(start, end)).toBe(text);
    });
  });
});
