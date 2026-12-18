import { describe, expect, it } from "vitest";
import { isMonthOverInBerlin, todayIsoBerlin } from "./dates";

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
