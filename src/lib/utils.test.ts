import { afterAll, describe, expect, it, vi } from "vitest";

// A device set to New York time (UTC-5 in winter): UTC midnight of a calendar
// date is still the evening before there. Set before the module below loads,
// as its formatters are created when it loads.
vi.hoisted(() => {
  vi.stubEnv("TZ", "America/New_York");
});

const {
  formatDate,
  formatDateInBerlin,
  formatMonthYearLong,
  formatShortDateWithWeekday,
} = await import("./utils");

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("calendar dates show the same date on every device", () => {
  // Monday, 1 February 2027, as a string and as UTC midnight.
  const MONDAY = [
    ["the string", "2027-02-01"],
    ["UTC midnight", new Date("2027-02-01T00:00:00.000Z")],
  ] as const;

  it.each(MONDAY)("formatDate of %s", (_, value) => {
    expect(formatDate(value)).toBe("01.02.2027");
  });

  it.each(MONDAY)("formatMonthYearLong of %s", (_, value) => {
    expect(formatMonthYearLong(value)).toBe("Februar 2027");
  });

  it.each(MONDAY)("formatShortDateWithWeekday of %s", (_, value) => {
    expect(formatShortDateWithWeekday(value)).toBe("Mo., 01.02.");
  });
});

describe("formatDateInBerlin: a point in time by the Berlin clock", () => {
  it.each([
    // [what, instant (UTC), date in Berlin]
    [
      "23:30 on 30 November in Berlin",
      "2026-11-30T22:30:00.000Z",
      "30.11.2026",
    ],
    ["00:30 on 1 December in Berlin", "2026-11-30T23:30:00.000Z", "01.12.2026"],
    [
      "00:30 on 1 July in summer time",
      "2026-06-30T22:30:00.000Z",
      "01.07.2026",
    ],
  ])("%s", (_, instant, date) => {
    expect(formatDateInBerlin(instant)).toBe(date);
    expect(formatDateInBerlin(new Date(instant))).toBe(date);
  });
});
