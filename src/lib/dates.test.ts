import { describe, expect, it, vi } from "vitest";
import {
  currentMonthInBerlin,
  hourInBerlin,
  isMonthOverInBerlin,
  isIsoDate,
  isWeekend,
  isoDateInBerlin,
  parseIsoDate,
  startOfDayUtc,
  todayBerlinUtcMidnight,
  todayIsoBerlin,
} from "./dates";

// Berlin is UTC+1 in winter and UTC+2 in summer (from the last Sunday in March
// to the last Sunday in October).

describe("todayIsoBerlin", () => {
  it.each([
    ["the same day as UTC at noon", "2026-11-30T12:00:00.000Z", "2026-11-30"],
    [
      "the next day after 23:00 UTC in winter",
      "2026-11-30T23:30:00.000Z",
      "2026-12-01",
    ],
    [
      "the next day after 22:00 UTC in summer",
      "2026-06-30T22:30:00.000Z",
      "2026-07-01",
    ],
    [
      "still the same day before 22:00 UTC in summer",
      "2026-06-30T21:59:59.000Z",
      "2026-06-30",
    ],
    [
      "the new year before UTC has it",
      "2026-12-31T23:00:00.000Z",
      "2027-01-01",
    ],
  ])("is %s", (_, now, expected) => {
    expect(todayIsoBerlin(new Date(now))).toBe(expected);
  });
});

describe("todayBerlinUtcMidnight", () => {
  it.each([
    // [what, now (UTC), today in Berlin]
    [
      "23:59:59 on 30 November in winter",
      "2026-11-30T22:59:59.999Z",
      "2026-11-30",
    ],
    ["00:00 on 1 December in winter", "2026-11-30T23:00:00.000Z", "2026-12-01"],
    ["00:59 on 1 December in winter", "2026-11-30T23:59:59.999Z", "2026-12-01"],
    [
      "23:59:59 on 30 June in summer time",
      "2026-06-30T21:59:59.999Z",
      "2026-06-30",
    ],
    [
      "00:00 on 1 July in summer time",
      "2026-06-30T22:00:00.000Z",
      "2026-07-01",
    ],
    [
      "01:59 on 1 July in summer time",
      "2026-06-30T23:59:59.999Z",
      "2026-07-01",
    ],
    ["23:59:59 on New Year's Eve", "2026-12-31T22:59:59.999Z", "2026-12-31"],
    ["00:00 on New Year's Day", "2026-12-31T23:00:00.000Z", "2027-01-01"],
    // The days the clocks change: 29 March and 25 October 2026.
    [
      "00:00 on the day summer time starts",
      "2026-03-28T23:00:00.000Z",
      "2026-03-29",
    ],
    [
      "00:00 on the day summer time ends",
      "2026-10-24T22:00:00.000Z",
      "2026-10-25",
    ],
    ["noon, the same day as UTC", "2026-11-30T12:00:00.000Z", "2026-11-30"],
  ])("is the Berlin date at %s", (_, now, expected) => {
    expect(todayBerlinUtcMidnight(new Date(now))).toEqual(
      new Date(`${expected}T00:00:00.000Z`),
    );
  });

  it("reads the clock when no time is given", () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-11-30T23:30:00.000Z"),
    });
    try {
      expect(todayBerlinUtcMidnight()).toEqual(
        new Date("2026-12-01T00:00:00.000Z"),
      );
      expect(todayIsoBerlin()).toBe("2026-12-01");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("isoDateInBerlin", () => {
  it.each([
    ["22:59:59 UTC in winter", "2026-11-30T22:59:59.999Z", "2026-11-30"],
    ["23:00 UTC in winter", "2026-11-30T23:00:00.000Z", "2026-12-01"],
    ["21:59:59 UTC in summer time", "2026-06-30T21:59:59.999Z", "2026-06-30"],
    ["22:00 UTC in summer time", "2026-06-30T22:00:00.000Z", "2026-07-01"],
  ])("gives the Berlin date of an instant at %s", (_, at, expected) => {
    expect(isoDateInBerlin(new Date(at))).toBe(expected);
  });
});

describe("currentMonthInBerlin", () => {
  it.each([
    // [what, now (UTC), year, month]
    ["23:59:59 on 30 November", "2026-11-30T22:59:59.999Z", 2026, 11],
    ["00:00 on 1 December", "2026-11-30T23:00:00.000Z", 2026, 12],
    ["23:59:59 on 30 June in summer time", "2026-06-30T21:59:59.999Z", 2026, 6],
    ["00:00 on 1 July in summer time", "2026-06-30T22:00:00.000Z", 2026, 7],
    ["23:59:59 on New Year's Eve", "2026-12-31T22:59:59.999Z", 2026, 12],
    ["00:00 on New Year's Day", "2026-12-31T23:00:00.000Z", 2027, 1],
  ] as const)("is the Berlin month at %s", (_, now, year, month) => {
    expect(currentMonthInBerlin(new Date(now))).toEqual({ year, month });
  });
});

describe("isMonthOverInBerlin", () => {
  it.each([
    // [what, now (UTC), year, month, over]
    [
      "November, at 23:59 on 30 November in Berlin",
      "2026-11-30T22:59:59.000Z",
      2026,
      11,
      false,
    ],
    [
      "November, at 00:00 on 1 December in Berlin",
      "2026-11-30T23:00:00.000Z",
      2026,
      11,
      true,
    ],
    [
      "June, at 23:59 on 30 June in Berlin (summer time)",
      "2026-06-30T21:59:59.000Z",
      2026,
      6,
      false,
    ],
    [
      "June, at 00:00 on 1 July in Berlin (summer time)",
      "2026-06-30T22:00:00.000Z",
      2026,
      6,
      true,
    ],
    [
      "December, at 00:00 on New Year's Day in Berlin",
      "2026-12-31T23:00:00.000Z",
      2026,
      12,
      true,
    ],
    [
      "December, at 23:59 on New Year's Eve in Berlin",
      "2026-12-31T22:59:59.000Z",
      2026,
      12,
      false,
    ],
    [
      "an earlier month of the same year",
      "2026-11-15T12:00:00.000Z",
      2026,
      3,
      true,
    ],
    [
      "any month of an earlier year",
      "2027-01-15T12:00:00.000Z",
      2026,
      12,
      true,
    ],
    [
      "a later month of the same year",
      "2026-11-15T12:00:00.000Z",
      2026,
      12,
      false,
    ],
    ["any month of a later year", "2026-11-15T12:00:00.000Z", 2027, 1, false],
  ] as const)("%s", (_, now, year, month, over) => {
    expect(isMonthOverInBerlin(year, month, new Date(now))).toBe(over);
  });
});

describe("isIsoDate", () => {
  it.each([
    ["2027-02-01", true],
    ["2024-02-29", true], // a leap day
    ["0202-09-01", true], // a year below 1000, as stored
    ["0050-09-01", true], // not 1950
    ["2026-02-29", false], // 2026 has none
    ["2026-13-01", false],
    ["2026-12-1", false],
    ["2026-12-01T00:00:00", false],
    ["2026-11-30T23:30:00.000Z", false],
    ["", false],
  ])("%s → %s", (value, expected) => {
    expect(isIsoDate(value)).toBe(expected);
  });
});

describe("parseIsoDate", () => {
  it.each([
    ["2027-02-01", "2027-02-01T00:00:00.000Z"],
    ["0202-09-01", "0202-09-01T00:00:00.000Z"],
    // Date.UTC reads the years 0–99 as 1900–1999.
    ["0050-09-01", "0050-09-01T00:00:00.000Z"],
    ["0000-01-01", "0000-01-01T00:00:00.000Z"],
  ])("%s → %s", (iso, instant) => {
    expect(parseIsoDate(iso).toISOString()).toBe(instant);
  });

  it.each(["", "2026-12", "1.12.2026", "2026-12-01T00:00:00"])(
    "%j is no date",
    (value) => {
      expect(parseIsoDate(value).getTime()).toBeNaN();
    },
  );
});

describe("startOfDayUtc", () => {
  it.each([
    ["2027-02-01T23:30:00.000Z", "2027-02-01T00:00:00.000Z"],
    ["0202-09-01T12:00:00.000Z", "0202-09-01T00:00:00.000Z"],
    // Date.UTC reads the years 0–99 as 1900–1999.
    ["0050-09-01T12:00:00.000Z", "0050-09-01T00:00:00.000Z"],
  ])("%s → %s", (instant, midnight) => {
    expect(startOfDayUtc(new Date(instant)).toISOString()).toBe(midnight);
  });
});

describe("isWeekend", () => {
  it.each([
    ["2027-02-05", false], // Friday
    ["2027-02-06", true], // Saturday
    ["2027-02-07", true], // Sunday
    ["2027-02-08", false], // Monday
  ])("%s → %s", (iso, weekend) => {
    expect(isWeekend(parseIsoDate(iso))).toBe(weekend);
  });
});

describe("hourInBerlin", () => {
  it.each([
    // [what, now (UTC), hour in Berlin]
    ["23:59 in winter (UTC+1)", "2026-11-30T22:59:59.000Z", 23],
    ["midnight in winter", "2026-11-30T23:00:00.000Z", 0],
    ["06:30 in winter", "2027-02-01T05:30:00.000Z", 6],
    ["midnight in summer time (UTC+2)", "2026-06-30T22:00:00.000Z", 0],
    ["noon in summer time", "2026-07-01T10:00:00.000Z", 12],
    // 29 March 2026: the clocks go from 02:00 straight to 03:00.
    ["01:59 before summer time begins", "2026-03-29T00:59:00.000Z", 1],
    ["03:00 when summer time begins", "2026-03-29T01:00:00.000Z", 3],
  ] as const)("%s", (_, now, hour) => {
    expect(hourInBerlin(new Date(now))).toBe(hour);
  });
});
