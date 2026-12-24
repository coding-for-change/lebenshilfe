import { describe, expect, it } from "vitest";
import {
  deviations,
  entryOnlyRanges,
  fillPlanBlock,
  missingEntrySpans,
  formatMinutes,
  minutesOf,
  overlaps,
  intersectSpans,
  pastUntilFor,
  spanMinutes,
  subtractSpans,
  toMin,
  unionSpans,
  type Fill,
  recolour,
} from "./calendar-fill";

// The fill of the admin calendars: which part of a Stundenplan block is
// recorded, still open, missed (Minusstunden) or without Zuweisung, and which
// recorded time lies outside the Stundenplan (Überstunden).

const span = (start: string, end: string) => ({ start, end });
const fills = (list: Fill[]) => list.map((f) => [f.kind, f.start, f.end]);

const PAST = 24 * 60;
const FUTURE = 0;

describe("toMin, overlaps and spanMinutes", () => {
  it("reads HH:MM as minutes since midnight, 24:00 included", () => {
    expect(toMin("00:00")).toBe(0);
    expect(toMin("08:30")).toBe(510);
    expect(toMin("24:00")).toBe(1440);
  });

  it.each([
    ["overlapping", span("08:00", "10:00"), span("09:00", "11:00"), true],
    ["inside", span("08:00", "12:00"), span("09:00", "10:00"), true],
    ["touching", span("08:00", "10:00"), span("10:00", "11:00"), false],
    ["apart", span("08:00", "09:00"), span("10:00", "11:00"), false],
  ])("counts %s spans as overlapping: %s", (_, a, b, expected) => {
    expect(overlaps(a, b)).toBe(expected);
    expect(overlaps(b, a)).toBe(expected);
  });

  it("adds up the minutes of spans", () => {
    expect(spanMinutes([span("08:00", "09:30"), span("10:00", "10:15")])).toBe(
      105,
    );
    expect(spanMinutes([])).toBe(0);
  });
});

describe("fillPlanBlock", () => {
  const block = span("10:00", "12:00");

  it("fills a block recorded in full solid", () => {
    expect(
      fills(fillPlanBlock(block, [block], [span("10:00", "12:00")], PAST)),
    ).toEqual([["planEntry", "10:00", "12:00"]]);
  });

  it("stripes the open rest blue while its time is still to come", () => {
    expect(
      fills(fillPlanBlock(block, [block], [span("10:00", "11:00")], FUTURE)),
    ).toEqual([
      ["planEntry", "10:00", "11:00"],
      ["planAssigned", "11:00", "12:00"],
    ]);
  });

  it("marks the rest as missed once its time is over", () => {
    expect(
      fills(fillPlanBlock(block, [block], [span("10:00", "11:00")], PAST)),
    ).toEqual([
      ["planEntry", "10:00", "11:00"],
      ["planMissing", "11:00", "12:00"],
    ]);
  });

  it("splits today's open time at the current time", () => {
    // 11:30 now: 10:00–11:30 is missed, 11:30–12:00 is still open.
    expect(fills(fillPlanBlock(block, [block], [], 11 * 60 + 30))).toEqual([
      ["planMissing", "10:00", "11:30"],
      ["planAssigned", "11:30", "12:00"],
    ]);
  });

  it("shows time without Zuweisung as unassigned, never as missed", () => {
    expect(fills(fillPlanBlock(block, [], [], PAST))).toEqual([
      ["planUnassigned", "10:00", "12:00"],
    ]);
  });

  it("counts only the recorded time inside the block", () => {
    expect(
      fills(fillPlanBlock(block, [block], [span("09:00", "10:30")], PAST)),
    ).toEqual([
      ["planEntry", "10:00", "10:30"],
      ["planMissing", "10:30", "12:00"],
    ]);
  });

  it("splits a block that is only partly assigned", () => {
    expect(
      fills(
        fillPlanBlock(
          block,
          [span("08:00", "10:30"), span("11:30", "13:00")],
          [span("11:45", "12:00")],
          PAST,
        ),
      ),
    ).toEqual([
      ["planMissing", "10:00", "10:30"],
      ["planUnassigned", "10:30", "11:30"],
      ["planMissing", "11:30", "11:45"],
      ["planEntry", "11:45", "12:00"],
    ]);
  });

  it("fills recorded time solid even where nobody is assigned", () => {
    expect(
      fills(fillPlanBlock(block, [], [span("10:00", "11:00")], FUTURE)),
    ).toEqual([
      ["planEntry", "10:00", "11:00"],
      ["planUnassigned", "11:00", "12:00"],
    ]);
  });
});

describe("intersectSpans, unionSpans and subtractSpans", () => {
  it("intersects two span lists into connected spans", () => {
    expect(
      intersectSpans(
        [span("08:00", "12:00")],
        [
          span("07:00", "09:00"),
          span("09:00", "10:00"),
          span("11:00", "13:00"),
        ],
      ),
    ).toEqual([span("08:00", "10:00"), span("11:00", "12:00")]);
    expect(intersectSpans([span("08:00", "09:00")], [])).toEqual([]);
  });

  it("joins overlapping and touching spans, and drops empty ones", () => {
    expect(
      unionSpans([
        span("10:00", "11:00"),
        span("08:00", "09:00"),
        span("09:00", "09:30"),
        span("10:30", "12:00"),
        span("13:00", "13:00"),
      ]),
    ).toEqual([span("08:00", "09:30"), span("10:00", "12:00")]);
  });

  it("cuts spans out of others", () => {
    expect(
      subtractSpans(
        [span("08:00", "12:00"), span("13:00", "14:00")],
        [span("09:00", "10:00"), span("13:00", "15:00")],
      ),
    ).toEqual([span("08:00", "09:00"), span("10:00", "12:00")]);
  });
});

describe("entryOnlyRanges and deviations", () => {
  const planned = [span("10:00", "12:00")];

  it("finds recorded time outside the Stundenplan as connected ranges", () => {
    expect(
      entryOnlyRanges(planned, [
        span("09:00", "10:30"),
        span("11:30", "13:00"),
        span("12:30", "14:00"),
      ]),
    ).toEqual([span("09:00", "10:00"), span("12:00", "14:00")]);
  });

  it("finds nothing when everything recorded was planned", () => {
    expect(entryOnlyRanges(planned, [span("10:00", "12:00")])).toEqual([]);
  });

  it("splits a day into Minus- and Überstunden", () => {
    // Planned 10–13, worked 11–14: 10–11 missing, 13–14 extra.
    expect(
      deviations([span("10:00", "13:00")], [span("11:00", "14:00")]),
    ).toEqual({
      minus: [span("10:00", "11:00")],
      over: [span("13:00", "14:00")],
    });
  });

  it("counts no Minusstunden without any entry (nothing recorded yet)", () => {
    expect(deviations(planned, [])).toEqual({ minus: [], over: [] });
  });
});

describe("recolour", () => {
  it("turns the parts of one kind inside the spans into another, and leaves the rest", () => {
    expect(
      recolour(
        [
          { start: "08:00", end: "10:00", kind: "planEntry" },
          { start: "10:00", end: "12:00", kind: "planUnassigned" },
        ],
        [{ start: "09:00", end: "11:00" }],
        "planUnassigned",
        "greyedOut",
      ),
    ).toEqual([
      { start: "08:00", end: "10:00", kind: "planEntry" },
      { start: "10:00", end: "11:00", kind: "greyedOut" },
      { start: "11:00", end: "12:00", kind: "planUnassigned" },
    ]);
  });
});

describe("minutesOf and formatMinutes", () => {
  it("adds up the minutes of one kind of fill", () => {
    const list = fillPlanBlock(
      span("10:00", "12:00"),
      [span("10:00", "12:00")],
      [],
      11 * 60,
    );
    expect(minutesOf(list, "planMissing")).toBe(60);
    expect(minutesOf(list, "planAssigned")).toBe(60);
    expect(minutesOf(list, "planEntry")).toBe(0);
  });

  it.each([
    [0, "0:00"],
    [45, "0:45"],
    [90, "1:30"],
    [605, "10:05"],
  ])("writes %i minutes as %s", (minutes, text) => {
    expect(formatMinutes(minutes)).toBe(text);
  });
});

describe("pastUntilFor", () => {
  it("treats a past date as over, a future date as open, today up to now", () => {
    expect(pastUntilFor("2026-12-01", "2026-12-02", 600)).toBe(PAST);
    expect(pastUntilFor("2026-12-03", "2026-12-02", 600)).toBe(FUTURE);
    expect(pastUntilFor("2026-12-02", "2026-12-02", 600)).toBe(600);
  });
});

describe("missingEntrySpans", () => {
  const span = (start: string, end: string) => ({ start, end });

  it("is the past planned time no entry covers", () => {
    expect(
      missingEntrySpans(
        [span("08:00", "10:00"), span("11:00", "13:00")],
        [span("08:30", "09:00")],
        12 * 60,
      ),
    ).toEqual([
      span("08:00", "08:30"),
      span("09:00", "10:00"),
      span("11:00", "12:00"),
    ]);
  });

  it("is nothing before the time is over or when everything is recorded", () => {
    expect(missingEntrySpans([span("08:00", "10:00")], [], 0)).toEqual([]);
    expect(
      missingEntrySpans(
        [span("08:00", "10:00")],
        [span("07:00", "11:00")],
        24 * 60,
      ),
    ).toEqual([]);
  });
});
