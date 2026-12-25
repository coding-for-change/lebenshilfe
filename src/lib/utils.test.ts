import { afterAll, describe, expect, it, vi } from "vitest";
import { parseIsoDate, type IsoDate } from "./dates";

// A device set to New York time (UTC-5 in winter): UTC midnight of a calendar
// date is still the evening before there. Set before the module below loads,
// as its formatters are created when it loads.
vi.hoisted(() => {
  vi.stubEnv("TZ", "America/New_York");
});

const {
  formatDate,
  formatDateInBerlin,
  formatDateWithWeekday,
  formatEntryDayAndTime,
  formatIsoDateUtc,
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

  it.each(MONDAY)("formatDateWithWeekday of %s", (_, value) => {
    expect(formatDateWithWeekday(value)).toBe("Mo 01.02.2027");
  });

  it.each(MONDAY)("formatEntryDayAndTime of %s", (_, value) => {
    expect(formatEntryDayAndTime(value, "08:00", "12:00")).toBe(
      "Mo 01.02.2027, 08:00–12:00",
    );
  });
});

describe("formatEntryDayAndTime: the day of an entry, and its times", () => {
  it("names every weekday", () => {
    // 1 to 7 February 2027: Monday to Sunday.
    const dates: IsoDate[] = [
      "2027-02-01",
      "2027-02-02",
      "2027-02-03",
      "2027-02-04",
      "2027-02-05",
      "2027-02-06",
      "2027-02-07",
    ];
    const days = dates.map((date) => formatEntryDayAndTime(date, null, null));
    expect(days).toEqual([
      "Mo 01.02.2027",
      "Di 02.02.2027",
      "Mi 03.02.2027",
      "Do 04.02.2027",
      "Fr 05.02.2027",
      "Sa 06.02.2027",
      "So 07.02.2027",
    ]);
  });

  it("names no time when one of the two is missing", () => {
    expect(formatEntryDayAndTime("2026-12-14", "08:00", null)).toBe(
      "Mo 14.12.2026",
    );
    expect(formatEntryDayAndTime("2026-12-14", undefined, "12:00")).toBe(
      "Mo 14.12.2026",
    );
  });
});

describe("calendar date formatters refuse anything that is not a calendar date", () => {
  // They read the date in UTC. Before they refused, each of these came out a
  // day early on a device set to German time.
  const FORMATTERS = [
    ["formatDate", formatDate],
    ["formatMonthYearLong", formatMonthYearLong],
    ["formatShortDateWithWeekday", formatShortDateWithWeekday],
    ["formatDateWithWeekday", formatDateWithWeekday],
  ] as const;

  it.each(FORMATTERS)("%s: a date-time without a zone", (_, format) => {
    // @ts-expect-error a date-time is not a calendar date
    expect(() => format("2026-12-01T00:00:00")).toThrow(RangeError);
  });

  it.each(FORMATTERS)("%s: a timestamp such as createdAt", (_, format) => {
    // 00:30 on 1 December in Berlin, still 30 November in UTC.
    const createdAt = "2026-11-30T23:30:00.000Z";
    // @ts-expect-error a timestamp is not a calendar date
    expect(() => format(createdAt)).toThrow(RangeError);
    expect(() => format(new Date(createdAt))).toThrow(RangeError);
  });

  it.each(FORMATTERS)("%s: a malformed or impossible date", (_, format) => {
    for (const value of ["", "1.12.2026", "2026-12-1", "2026-02-30"]) {
      expect(() => format(value as IsoDate)).toThrow(RangeError);
    }
    expect(() => format(new Date(Number.NaN))).toThrow(RangeError);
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

describe("formatIsoDateUtc: a stored calendar date comes back as itself", () => {
  // A year below 1000 is saved as typed, for example when an admin drops a
  // digit (0202 for 2026). It came back without its leading zero ("202-09-01"),
  // which the formatters refuse, and the whole Schulbegleiter list failed.
  it.each([
    // [stored date, as formatDate shows it]
    ["0202-09-01", "01.09.202"],
    ["0999-12-31", "31.12.999"],
    ["0050-09-01", "01.09.50"],
    ["2027-02-01", "01.02.2027"],
  ] as const)("%s", (iso, shown) => {
    // UTC midnight, as Prisma returns a @db.Date value.
    const stored = new Date(`${iso}T00:00:00.000Z`);
    expect(formatIsoDateUtc(stored)).toBe(iso);
    expect(formatIsoDateUtc(parseIsoDate(iso))).toBe(iso);
    expect(formatDate(formatIsoDateUtc(stored))).toBe(shown);
  });
});

describe("formatIsoDateUtc refuses a Date that is not a calendar date", () => {
  it("a timestamp such as createdAt", () => {
    // 00:30 on 1 December in Berlin, still 30 November in UTC.
    const createdAt = new Date("2026-11-30T23:30:00.000Z");
    expect(() => formatIsoDateUtc(createdAt)).toThrow(RangeError);
  });

  it("an invalid Date", () => {
    expect(() => formatIsoDateUtc(new Date(Number.NaN))).toThrow(RangeError);
  });

  it("a year that has no four digits", () => {
    const yearMinusOne = new Date(0);
    yearMinusOne.setUTCFullYear(-1, 0, 1);
    for (const date of [new Date(Date.UTC(10000, 0, 1)), yearMinusOne]) {
      expect(() => formatIsoDateUtc(date)).toThrow(RangeError);
    }
  });
});
