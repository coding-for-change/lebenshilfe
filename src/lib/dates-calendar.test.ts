import { describe, expect, it } from "vitest";
import {
  addDays,
  formatDateLong,
  formatDuration,
  formatMinutes,
  isSameUtcDay,
  isoWeek,
  isoWeekYear,
  parseIsoDate,
  relativeLabel,
  isEndTime,
  isStartTime,
  shiftTime,
  spanMinutes,
  startOfDayUtc,
  startOfWeekUtc,
  timeToMinutes,
  weekdayIndex,
} from "./dates";
import { describeInEachTimeZone } from "../../tests/time-zone";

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
  });

  describe("isoWeekYear: the year of the KW, the year of its Thursday (#441)", () => {
    it.each([
      // Monday 28 December 2026 to Sunday 3 January 2027 is week 53 of 2026.
      ["2026-12-28", 2026],
      ["2026-12-29", 2026],
      ["2026-12-30", 2026],
      ["2026-12-31", 2026],
      ["2027-01-01", 2026],
      ["2027-01-02", 2026],
      ["2027-01-03", 2026],
      ["2027-01-04", 2027],
      // Monday 30 December 2024 to Sunday 5 January 2025 is week 1 of 2025.
      ["2024-12-29", 2024],
      ["2024-12-30", 2025],
      ["2024-12-31", 2025],
      ["2025-01-01", 2025],
      ["2025-01-02", 2025],
      ["2025-01-03", 2025],
      ["2025-01-04", 2025],
      ["2025-01-05", 2025],
      // Its Thursday is 1 January 2026, still 31 December west of Greenwich.
      ["2025-12-29", 2026],
      ["2026-01-04", 2026],
      // A Sunday in January in the last week of the year before.
      ["2021-01-03", 2020],
      ["2026-06-15", 2026],
    ])("%s is in a week of %i", (iso, year) => {
      expect(isoWeekYear(day(iso))).toBe(year);
    });

    it("reads the date in UTC, whatever its time of day", () => {
      expect(isoWeekYear(new Date("2025-12-29T23:59:59.999Z"))).toBe(2026);
      expect(isoWeekYear(new Date("2024-12-29T23:59:59.999Z"))).toBe(2024);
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
    // Both arguments are calendar dates, as in the day view.
    const today = day("2026-11-04");

    it.each([
      ["the same day", "2026-11-04", "Heute"],
      ["the day before", "2026-11-03", "Gestern"],
      ["the day after", "2026-11-05", "Morgen"],
      ["three days before", "2026-11-01", "3 Tage zurück"],
      ["five days after", "2026-11-09", "5 Tage voraus"],
      // Across the end of summer time (25 October) the count stays exact.
      ["ten days before", "2026-10-25", "10 Tage zurück"],
    ])("calls %s %s", (_, iso, label) => {
      expect(relativeLabel(day(iso), today)).toBe(label);
    });
  });
});

// One reading of a time of day for the entry forms, the
// Vor-/Nachviertelstunde hint and the Kostenträger export (#399, #458). The
// export used to have its own copy, which read "8:00" as 00:00 where this one
// read it as 08:00; the cases of both copies' tests are here.
describe("times of day (HH:MM)", () => {
  describe("timeToMinutes", () => {
    it.each([
      ["00:00", 0],
      // 8 × 60 + 15 = 495
      ["08:15", 495],
      ["08:30", 510],
      // 23 × 60 + 59 = 1439
      ["23:59", 1439],
      // "24:00", the end of the day, is an end time.
      ["24:00", 1440],
    ])("%s is minute %i of the day", (time, minutes) => {
      expect(timeToMinutes(time)).toBe(minutes);
    });

    it("reads malformed text as 0", () => {
      for (const malformed of ["8:15", "", "08:15:00", "08.15", "ab:cd"]) {
        expect(timeToMinutes(malformed)).toBe(0);
      }
    });

    // B5 (#399): impossible clock times like 07:75 and 25:00 count as
    // malformed.
    it("treats impossible clock times as malformed", () => {
      // The old copies read 07:75 as 7 × 60 + 75 = 495 minutes (the same as
      // 08:15), and 25:00 as 1500 minutes.
      expect(timeToMinutes("07:75")).toBe(0);
      expect(timeToMinutes("25:00")).toBe(0);
      expect(timeToMinutes("24:01")).toBe(0);
    });
  });

  describe("isStartTime and isEndTime: what an entry may be given", () => {
    it.each([
      ["00:00", true, true],
      ["07:05", true, true],
      ["23:59", true, true],
      // The end of the day ends an entry; nothing starts there.
      ["24:00", false, true],
      ["24:01", false, false],
      ["25:00", false, false],
      ["07:60", false, false],
      ["07:75", false, false],
      ["8:00", false, false],
      ["08:00:00", false, false],
      ["", false, false],
    ])("%s: start %s, end %s", (time, start, end) => {
      expect(isStartTime(time)).toBe(start);
      expect(isEndTime(time)).toBe(end);
    });

    it("takes only text", () => {
      expect(isStartTime(480)).toBe(false);
      expect(isEndTime(null)).toBe(false);
    });
  });

  describe("spanMinutes: the length of an entry", () => {
    it.each([
      ["08:00", "12:00", 240],
      ["07:45", "12:15", 270],
      ["08:00", "08:15", 15],
      // Exact minutes, never rounded hours (#411): 250 min is 4.1666… h,
      // not 4.17 h, and 20 min is 0.333… h, not 0.33 h.
      ["08:00", "12:10", 250],
      ["08:00", "08:20", 20],
      ["20:00", "24:00", 240],
      // An end that is not after the start is no span: never negative, and
      // never read as running past midnight (14:00 → 08:00 is not 18 h).
      ["08:00", "08:00", 0],
      ["14:00", "08:00", 0],
      // A time that is not a time makes the whole span 0, not a span from or
      // to 00:00 (08:00 → "25:00" is not −8 h or 17 h).
      ["08:00", "25:00", 0],
      ["07:75", "12:00", 0],
      ["24:00", "24:00", 0],
    ])("%s → %s is %i minutes", (start, end, minutes) => {
      expect(spanMinutes(start, end)).toBe(minutes);
    });
  });

  describe("shiftTime: the Vor-/Nachviertelstunde hint", () => {
    it.each([
      ["08:00", -15, "07:45"],
      ["12:00", 15, "12:15"],
      ["09:55", 15, "10:10"],
      ["10:05", -15, "09:50"],
      ["10:50", 15, "11:05"],
      ["09:05", -15, "08:50"],
      // A shifted start stops at 00:00, never in the day before. A shifted
      // end stops at 24:00, the end of the day, like the span the export
      // bills (#399).
      ["00:05", -15, "00:00"],
      ["00:10", -15, "00:00"],
      ["23:50", 15, "24:00"],
      // An entry may end at 24:00; its Nachviertelstunde stays at 24:00.
      ["24:00", 15, "24:00"],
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

  describe("formatMinutes: a total in the day view and the hand-over", () => {
    it.each([
      [0, "0h"],
      [45, "0h 45m"],
      [240, "4h"],
      [375, "6h 15m"],
      [1440, "24h"],
    ])("%i minutes are %s", (minutes, text) => {
      expect(formatMinutes(minutes)).toBe(text);
    });
  });
});
