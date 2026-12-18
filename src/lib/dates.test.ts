import { describe, expect, it, vi } from "vitest";
import {
  currentMonthInBerlin,
  isFutureIsoDate,
  isMonthOverInBerlin,
  isoDateInBerlin,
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
