import { describe, expect, it } from "vitest";
import { describeInEachTimeZone } from "../../../tests/time-zone";
import { HandlungsbedarfFacade } from "./facade";
import {
  DEFAULT_PERIOD_PRESET,
  PERIOD_PRESETS,
  PERIOD_PRESET_LABELS,
  parsePeriodParams,
  periodSearch,
  presetPeriod,
  scheduleHorizon,
} from "./period";

// The period of /admin/handlungsbedarf (decided 2026-12-21): by default the
// last and the next 7 days around today's Berlin date, or a preset, or a
// period of its own, kept in the URL. "Gesamter Zeitraum" needs the data and
// is tested in tests/db/handlungsbedarf.test.ts.

describe("parsePeriodParams", () => {
  it("gives the default without parameters", () => {
    expect(parsePeriodParams({})).toEqual({ preset: "around-7" });
    expect(DEFAULT_PERIOD_PRESET).toBe("around-7");
  });

  it.each(PERIOD_PRESETS)("reads the preset %s", (preset) => {
    expect(parsePeriodParams({ period: preset })).toEqual({ preset });
  });

  it("reads a period of its own, both days included", () => {
    expect(parsePeriodParams({ from: "2026-12-01", to: "2026-12-31" })).toEqual(
      { preset: null, from: "2026-12-01", to: "2026-12-31" },
    );
    expect(parsePeriodParams({ from: "2026-12-07", to: "2026-12-07" })).toEqual(
      { preset: null, from: "2026-12-07", to: "2026-12-07" },
    );
  });

  it("turns a period around that ends before it starts", () => {
    expect(parsePeriodParams({ from: "2026-12-31", to: "2026-12-01" })).toEqual(
      { preset: null, from: "2026-12-01", to: "2026-12-31" },
    );
  });

  it("prefers a period of its own to a preset in the same URL", () => {
    expect(
      parsePeriodParams({
        period: "last-30",
        from: "2026-12-01",
        to: "2026-12-31",
      }),
    ).toEqual({ preset: null, from: "2026-12-01", to: "2026-12-31" });
  });

  it("accepts the first and the last day the app takes", () => {
    expect(parsePeriodParams({ from: "1900-01-01", to: "9999-12-31" })).toEqual(
      { preset: null, from: "1900-01-01", to: "9999-12-31" },
    );
  });

  it.each([
    ["an unknown preset", { period: "letzte-woche" }],
    ["an empty preset", { period: "" }],
    ["a preset given twice", { period: ["last-30", "next-30"] }],
    ["a start day alone", { from: "2026-12-01" }],
    ["an end day alone", { to: "2026-12-31" }],
    ["a day that does not exist", { from: "2026-02-30", to: "2026-03-31" }],
    ["a day past the month", { from: "2026-11-01", to: "2026-11-31" }],
    ["a year before 1900", { from: "1899-12-31", to: "2026-12-31" }],
    ["a typo year", { from: "0202-12-01", to: "2026-12-31" }],
    ["a date with a time", { from: "2026-12-01T00:00", to: "2026-12-31" }],
    ["a German date", { from: "01.12.2026", to: "31.12.2026" }],
    ["text", { from: "gestern", to: "morgen" }],
    [
      "a start day given twice",
      { from: ["2026-12-01", "2026-12-02"], to: "2026-12-31" },
    ],
  ])("falls back to the default for %s", (_, params) => {
    expect(parsePeriodParams(params)).toEqual({ preset: "around-7" });
  });

  it("falls back to a valid preset when the days of a period are invalid", () => {
    expect(
      parsePeriodParams({ period: "next-30", from: "2026-13-01", to: "x" }),
    ).toEqual({ preset: "next-30" });
  });
});

describe("presetPeriod", () => {
  it.each([
    // [preset, first day, last day] on Monday 21 December 2026
    ["around-7", "2026-12-14", "2026-12-28"],
    ["last-30", "2026-11-21", "2026-12-21"],
    ["next-30", "2026-12-21", "2027-01-20"],
    ["last-365", "2025-12-21", "2026-12-21"],
    ["next-365", "2026-12-21", "2027-12-21"],
  ] as const)(
    "counts %s from today, both ends included",
    (preset, from, to) => {
      expect(presetPeriod(preset, "2026-12-21")).toEqual({ from, to });
    },
  );

  it("shows 15 days by default: the 7 before today, today and the 7 after", () => {
    const { from, to } = presetPeriod("around-7", "2026-12-21");
    const days =
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        86_400_000 +
      1;
    expect(days).toBe(15);
  });

  it("counts across a leap day and the year end", () => {
    expect(presetPeriod("around-7", "2028-02-26")).toEqual({
      from: "2028-02-19",
      to: "2028-03-04",
    });
    expect(presetPeriod("last-365", "2028-12-31")).toEqual({
      from: "2028-01-01",
      to: "2028-12-31",
    });
    expect(presetPeriod("around-7", "2026-12-30")).toEqual({
      from: "2026-12-23",
      to: "2027-01-06",
    });
  });

  it("counts whole days across the change to and from summer time", () => {
    // Berlin: summer time starts on 29 March and ends on 25 October 2026.
    expect(presetPeriod("around-7", "2026-03-29")).toEqual({
      from: "2026-03-22",
      to: "2026-04-05",
    });
    expect(presetPeriod("around-7", "2026-10-25")).toEqual({
      from: "2026-10-18",
      to: "2026-11-01",
    });
  });
});

describe("scheduleHorizon", () => {
  it("is the end of the preset 'Nächste 365 Tage'", () => {
    expect(scheduleHorizon("2026-12-21")).toBe(
      presetPeriod("next-365", "2026-12-21").to,
    );
  });
});

describe("periodSearch", () => {
  it("keeps the URL of the default plain", () => {
    expect(periodSearch({ preset: "around-7" })).toBe("");
  });

  it("writes a preset and a period of its own", () => {
    expect(periodSearch({ preset: "last-30" })).toBe("?period=last-30");
    expect(periodSearch({ preset: "all" })).toBe("?period=all");
    expect(
      periodSearch({ preset: null, from: "2026-12-01", to: "2026-12-31" }),
    ).toBe("?from=2026-12-01&to=2026-12-31");
  });

  it("is read back as the same period", () => {
    const choices = [
      ...PERIOD_PRESETS.map((preset) => ({ preset })),
      { preset: null, from: "2026-12-01", to: "2026-12-31" } as const,
    ];
    for (const choice of choices) {
      const params = Object.fromEntries(
        new URLSearchParams(periodSearch(choice)),
      );
      expect(parsePeriodParams(params)).toEqual(choice);
    }
  });
});

describe("PERIOD_PRESET_LABELS", () => {
  it("names each preset in German, in the picker's order", () => {
    expect(PERIOD_PRESETS.map((p) => PERIOD_PRESET_LABELS[p])).toEqual([
      "Letzte und nächste 7 Tage",
      "Letzte 30 Tage",
      "Nächste 30 Tage",
      "Letzte 365 Tage",
      "Nächste 365 Tage",
      "Gesamter Zeitraum",
    ]);
  });
});

// The server and the admin's device may run in any time zone: "today" is
// always the Berlin date.
describeInEachTimeZone("HandlungsbedarfFacade.resolvePeriod", () => {
  it.each([
    // [what, now (UTC), today in Berlin, first day, last day]
    [
      "the previous day until midnight in Berlin",
      "2026-11-30T22:30:00.000Z",
      "2026-11-30",
      "2026-11-23",
      "2026-12-07",
    ],
    [
      "the new day from midnight in Berlin, before UTC has it",
      "2026-11-30T23:30:00.000Z",
      "2026-12-01",
      "2026-11-24",
      "2026-12-08",
    ],
    [
      "the new day from midnight in Berlin in summer time",
      "2026-06-30T22:30:00.000Z",
      "2026-07-01",
      "2026-06-24",
      "2026-07-08",
    ],
    [
      "the new year from midnight in Berlin",
      "2026-12-31T23:30:00.000Z",
      "2027-01-01",
      "2026-12-25",
      "2027-01-08",
    ],
    [
      "the day summer time begins",
      "2026-03-28T23:30:00.000Z",
      "2026-03-29",
      "2026-03-22",
      "2026-04-05",
    ],
    [
      "the day summer time ends, an hour before midnight UTC",
      "2026-10-24T22:30:00.000Z",
      "2026-10-25",
      "2026-10-18",
      "2026-11-01",
    ],
  ])("counts the default from %s", async (_, now, today, from, to) => {
    expect(
      await HandlungsbedarfFacade.resolvePeriod(
        { preset: "around-7" },
        new Date(now),
      ),
    ).toEqual({ preset: "around-7", from, to, today });
  });

  it("counts a preset from today in Berlin", async () => {
    expect(
      await HandlungsbedarfFacade.resolvePeriod(
        { preset: "last-30" },
        new Date("2026-12-20T23:30:00.000Z"),
      ),
    ).toEqual({
      preset: "last-30",
      from: "2026-11-21",
      to: "2026-12-21",
      today: "2026-12-21",
    });
  });

  it("keeps a period of its own as it is", async () => {
    expect(
      await HandlungsbedarfFacade.resolvePeriod(
        { preset: null, from: "2025-09-01", to: "2026-07-31" },
        new Date("2026-12-21T10:00:00.000Z"),
      ),
    ).toEqual({
      preset: null,
      from: "2025-09-01",
      to: "2026-07-31",
      today: "2026-12-21",
    });
  });
});
