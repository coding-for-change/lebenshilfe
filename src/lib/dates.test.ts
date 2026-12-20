import { describe, expect, it, vi } from "vitest";
import {
  ANY_YEAR,
  EARLIEST_YEAR,
  currentMonthInBerlin,
  hourInBerlin,
  isFutureIsoDate,
  isMonthOverInBerlin,
  isValidIsoDate,
  isWeekend,
  isoDateInBerlin,
  minutesInBerlin,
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

describe("isFutureIsoDate", () => {
  it.each([
    // [what, now (UTC), date, future]
    [
      "tomorrow is in the future",
      "2026-12-01T10:00:00.000Z",
      "2026-12-02",
      true,
    ],
    [
      "a day next year is in the future",
      "2026-12-01T10:00:00.000Z",
      "2027-01-01",
      true,
    ],
    [
      "today is not in the future",
      "2026-12-01T10:00:00.000Z",
      "2026-12-01",
      false,
    ],
    [
      "yesterday is not in the future",
      "2026-12-01T10:00:00.000Z",
      "2026-11-30",
      false,
    ],
    // UTC still has 30 November (30 June), Berlin already the 1st.
    [
      "the 1st is today at 00:30 on 1 December in Berlin",
      "2026-11-30T23:30:00.000Z",
      "2026-12-01",
      false,
    ],
    [
      "the 2nd is in the future at 00:30 on 1 December in Berlin",
      "2026-11-30T23:30:00.000Z",
      "2026-12-02",
      true,
    ],
    [
      "the 1st is today at 00:30 on 1 July in Berlin (summer time)",
      "2026-06-30T22:30:00.000Z",
      "2026-07-01",
      false,
    ],
    [
      "the 1st is in the future at 23:30 on 30 November in Berlin",
      "2026-11-30T22:30:00.000Z",
      "2026-12-01",
      true,
    ],
    [
      "the 1st is in the future at 23:30 on 30 June in Berlin (summer time)",
      "2026-06-30T21:30:00.000Z",
      "2026-07-01",
      true,
    ],
  ] as const)("%s", (_, now, date, future) => {
    expect(isFutureIsoDate(date, new Date(now))).toBe(future);
  });

  it("reads the clock when no time is given", () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-11-30T23:30:00.000Z"),
    });
    try {
      expect(isFutureIsoDate("2026-12-01")).toBe(false);
      expect(isFutureIsoDate("2026-12-02")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("isValidIsoDate", () => {
  it.each([
    ["an ordinary day", "2026-12-01"],
    ["the last day of a 31-day month", "2026-12-31"],
    ["the last day of a 30-day month", "2026-11-30"],
    ["29 February in a leap year", "2028-02-29"],
    ["29 February in a leap year divisible by 400", "2400-02-29"],
    ["New Year's Day", "2027-01-01"],
    ["a day in the 1990s", "1999-06-15"],
    ["a start decades back", "1965-08-01"],
    ["the first day of the earliest year, 1900", "1900-01-01"],
    ["the last day the format can write", "9999-12-31"],
  ])("accepts %s", (_, date) => {
    expect(isValidIsoDate(date)).toBe(true);
    // The day parseIsoDate reads is the day written.
    expect(parseIsoDate(date).toISOString().slice(0, 10)).toBe(date);
  });

  it.each([
    // parseIsoDate would roll each of these over into another day.
    ["day 32", "2026-11-32", "2026-12-02"],
    ["31 November", "2026-11-31", "2026-12-01"],
    ["30 February", "2026-02-30", "2026-03-02"],
    ["29 February outside a leap year", "2026-02-29", "2026-03-01"],
    [
      "29 February in a century year not divisible by 400",
      "2100-02-29",
      "2100-03-01",
    ],
    ["day 99", "2026-11-99", "2027-02-07"],
    ["day 0", "2026-12-00", "2026-11-30"],
    ["month 13", "2026-13-01", "2027-01-01"],
    ["month 0", "2026-00-10", "2025-12-10"],
  ])("refuses %s, which would be read as another day", (_, date, readAs) => {
    expect(parseIsoDate(date).toISOString().slice(0, 10)).toBe(readAs);
    expect(isValidIsoDate(date)).toBe(false);
  });

  // Real days, read as written, but before the earliest year: an earlier year
  // is a typo, such as "202" typed for "2026". A browser's date field turns
  // the year 202 into "0202".
  it.each([
    ["the last day before 1900", "1899-12-31"],
    ["a year typed with three digits, 202 for 2026", "0202-11-30"],
    ["a year typed with two digits, 26 for 2026", "0026-12-01"],
    ["the first year with four digits", "1000-01-01"],
    ["a year typed with a dropped digit, 1026 for 2026", "1026-12-01"],
    ["the year 0", "0000-01-01"],
  ])("refuses %s, which lies before 1900", (_, date) => {
    expect(parseIsoDate(date).toISOString().slice(0, 10)).toBe(date);
    expect(isValidIsoDate(date)).toBe(false);
  });

  it("starts on 1 January of the earliest year, 1900", () => {
    expect(EARLIEST_YEAR).toBe(1900);
    expect(isValidIsoDate("1899-12-31")).toBe(false);
    expect(isValidIsoDate("1900-01-01")).toBe(true);
  });

  it("keeps the floor when called with a stray second argument", () => {
    // TypeScript refuses `.filter(isValidIsoDate)`: an array index is no
    // floor. Should one get through anyway, the floor stays, and so it does
    // for a context object such as Zod's.
    const check = isValidIsoDate as (
      value: unknown,
      extra?: unknown,
    ) => boolean;
    expect(["0202-11-30", "1899-12-31"].filter(check)).toEqual([]);
    expect(check("0202-11-30", { addIssue: () => {} })).toBe(false);
    expect(isValidIsoDate("0202-11-30", {})).toBe(false);
  });

  it.each([
    ["an empty value", ""],
    ["a half-typed date", "2026-12-"],
    ["a German date", "01.12.2026"],
    ["a date without leading zeros", "2026-1-5"],
    ["a date with a time", "2026-12-01T00:00:00.000Z"],
    ["a date with spaces", " 2026-12-01"],
    ["a date followed by a line break", "2026-12-01\n"],
    ["a five-digit year", "12026-12-01"],
    ["a three-digit year, 202 for 2026", "202-11-30"],
    ["signs in place of digits", "+026-12-01"],
  ])("refuses %s", (_, date) => {
    expect(isValidIsoDate(date)).toBe(false);
  });

  it.each([
    ["a number", 20261201],
    ["null", null],
    ["undefined", undefined],
    ["an object that prints as a date", { toString: () => "2026-12-01" }],
  ])("refuses %s sent in place of the text", (_, value) => {
    expect(isValidIsoDate(value as unknown as string)).toBe(false);
  });
});

describe("isValidIsoDate with ANY_YEAR, for showing a stored date", () => {
  it.each([
    ["2027-02-01", true],
    ["2024-02-29", true], // a leap day
    ["0202-09-01", true], // a year below 1000, as stored
    ["0050-09-01", true], // not 1950
    ["0000-01-01", true],
    ["2026-02-29", false], // 2026 has none
    ["2026-13-01", false],
    ["2026-12-1", false],
    ["202-09-01", false],
    ["2026-12-01T00:00:00", false],
    ["2026-11-30T23:30:00.000Z", false],
    ["", false],
  ])("%s → %s", (value, expected) => {
    expect(isValidIsoDate(value, ANY_YEAR)).toBe(expected);
  });

  it("only lowers the floor: every date accepted without it is accepted", () => {
    for (const date of [`${EARLIEST_YEAR}-01-01`, "2026-12-01", "9999-12-31"]) {
      expect(isValidIsoDate(date)).toBe(true);
      expect(isValidIsoDate(date, ANY_YEAR)).toBe(true);
    }
    for (const date of ["0202-09-01", `${EARLIEST_YEAR - 1}-12-31`]) {
      expect(isValidIsoDate(date)).toBe(false);
      expect(isValidIsoDate(date, ANY_YEAR)).toBe(true);
    }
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

describe("minutesInBerlin", () => {
  it.each([
    // [what, now (UTC), minutes since midnight in Berlin]
    ["midnight in winter (UTC+1)", "2026-11-30T23:00:00.000Z", 0],
    ["10:45 in winter", "2026-12-01T09:45:00.000Z", 10 * 60 + 45],
    ["23:59 in winter", "2026-11-30T22:59:59.000Z", 23 * 60 + 59],
    ["10:45 in summer time (UTC+2)", "2026-07-01T08:45:00.000Z", 10 * 60 + 45],
    // 29 March 2026: the clocks go from 02:00 straight to 03:00.
    ["03:00 when summer time begins", "2026-03-29T01:00:00.000Z", 3 * 60],
  ] as const)("%s", (_, now, minutes) => {
    expect(minutesInBerlin(new Date(now))).toBe(minutes);
  });
});
