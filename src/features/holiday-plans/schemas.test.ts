import { describe, expect, it } from "vitest";
import {
  CreateHolidayPlanSchema,
  HolidayEntrySchema,
  UpdateHolidayEntrySchema,
  UpdateHolidayPlanSchema,
} from "./schemas";

// The holiday-plan contracts (L13). A holiday is a range of days with both
// ends included, so a range of one day is a single day off and a range that
// ends before it starts means nothing. Every way a range reaches the server
// goes through one of three schemas: the holidays of a new plan, a holiday
// added to a plan, and a holiday changed.
//
// Impossible days ("2026-02-30") and days before 1900 are refused by #362's
// strict date schema; they are not tested here.

const END_BEFORE_START = "Enddatum darf nicht vor dem Startdatum liegen.";

type Range = { startDate: string; endDate: string; name?: string | null };

/**
 * A range in each of the three shapes the schemas take: `parse` checks it,
 * `range` picks the parsed range out of the result.
 */
const RANGE_SCHEMAS = [
  {
    what: "a holiday of a new plan",
    parse: (range: Range) =>
      CreateHolidayPlanSchema.safeParse({ name: "Ferien", entries: [range] }),
    range: (data: unknown) =>
      (data as { entries: Range[] } | undefined)?.entries[0],
    path: ["entries", 0, "endDate"],
  },
  {
    what: "a holiday added to a plan",
    parse: (range: Range) =>
      HolidayEntrySchema.safeParse({ planId: "plan-1", ...range }),
    range: (data: unknown) => data as Range | undefined,
    path: ["endDate"],
  },
  {
    what: "a holiday changed",
    parse: (range: Range) => UpdateHolidayEntrySchema.safeParse(range),
    range: (data: unknown) => data as Range | undefined,
    path: ["endDate"],
  },
];

describe.each(RANGE_SCHEMAS)("$what", ({ parse, range, path }) => {
  it.each([
    ["ends a day before it starts", "2026-10-20", "2026-10-19"],
    ["ends a month before it starts", "2026-11-02", "2026-10-30"],
    // Across New Year the year decides, not the month or the day.
    ["ends in the year before it starts", "2027-01-04", "2026-12-21"],
  ])(
    "refuses a range that %s, on the end date",
    (_what, startDate, endDate) => {
      const result = parse({ startDate, endDate });

      expect(result.success).toBe(false);
      expect(result.error?.issues).toEqual([
        expect.objectContaining({ message: END_BEFORE_START, path }),
      ]);
    },
  );

  it.each([
    ["one day", "2026-11-18", "2026-11-18"],
    ["the days around New Year", "2026-12-21", "2027-01-02"],
    ["a whole summer", "2027-07-01", "2027-08-11"],
  ])("accepts %s", (_what, startDate, endDate) => {
    const result = parse({ startDate, endDate });

    expect(result.error?.issues).toBeUndefined();
    expect(range(result.data)).toMatchObject({ startDate, endDate });
  });

  it.each([
    { what: "an empty name", name: "", read: null },
    { what: "a blank name", name: "   ", read: null },
    {
      what: "a name with spaces around it",
      name: " Herbstferien ",
      read: "Herbstferien",
    },
    { what: "no name", name: null, read: null },
  ])("reads $what as $read", ({ name, read }) => {
    const result = parse({
      name,
      startDate: "2026-10-19",
      endDate: "2026-10-30",
    });

    expect(range(result.data)?.name).toBe(read);
  });

  // The column holds 191 characters (#401).
  it("takes a name of 191 characters and refuses one of 192", () => {
    const dates = { startDate: "2026-10-19", endDate: "2026-10-30" };
    const name = "F".repeat(191);

    expect(range(parse({ ...dates, name }).data)?.name).toBe(name);
    expect(parse({ ...dates, name: `${name}F` }).error?.issues).toEqual([
      expect.objectContaining({
        message: "Der Name ist zu lang (höchstens 191 Zeichen).",
        path: [...path.slice(0, -1), "name"],
      }),
    ]);
  });
});

// A change sends only the fields it changes (#456); the facade keeps the
// others as stored.
describe("a holiday changed in part", () => {
  it.each([
    ["nothing", {}],
    ["only a start", { startDate: "2026-10-19" }],
    ["only an end", { endDate: "2026-10-30" }],
    ["only a name", { name: "Herbstferien" }],
  ])("takes %s and leaves the other fields out", (_what, change) => {
    expect(UpdateHolidayEntrySchema.parse(change)).toStrictEqual(change);
  });

  it("reads an empty name as clearing the name", () => {
    expect(UpdateHolidayEntrySchema.parse({ name: " " })).toStrictEqual({
      name: null,
    });
  });
});

describe("the plan itself", () => {
  it("trims a new plan's name, and takes a plan without holidays", () => {
    expect(CreateHolidayPlanSchema.parse({ name: "  Ferien Nord " })).toEqual({
      name: "Ferien Nord",
    });
  });

  it.each([
    ["an empty name", ""],
    ["a blank name", "   "],
  ])("refuses a new plan with %s", (_what, name) => {
    expect(CreateHolidayPlanSchema.safeParse({ name }).error?.issues).toEqual([
      expect.objectContaining({ message: "Name fehlt." }),
    ]);
  });

  it("refuses a new plan if any one of its holidays ends before it starts", () => {
    const result = CreateHolidayPlanSchema.safeParse({
      name: "Ferien Nord",
      entries: [
        { startDate: "2026-10-19", endDate: "2026-10-30" },
        { startDate: "2026-12-23", endDate: "2026-12-21" },
      ],
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        message: END_BEFORE_START,
        path: ["entries", 1, "endDate"],
      }),
    ]);
  });

  it("changes nothing for an empty change, and refuses a blank name", () => {
    expect(UpdateHolidayPlanSchema.parse({})).toEqual({});
    expect(UpdateHolidayPlanSchema.parse({ name: " Ferien Süd " })).toEqual({
      name: "Ferien Süd",
    });
    expect(
      UpdateHolidayPlanSchema.safeParse({ name: " " }).error?.issues,
    ).toEqual([expect.objectContaining({ message: "Name fehlt." })]);
  });
});
