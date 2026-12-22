import { describe, expect, it } from "vitest";
import { shiftTime as billedTime } from "@/lib/dates";
import { quarterHourHint, quarterHoursOfBlock } from "./quarter-hour";

// The Vor-/Nachviertelstunde hint in the Schulbegleiter's form. It only shows
// the span the Kostenträger export will bill; the stored times stay as entered.

describe("quarterHourHint", () => {
  it.each([
    {
      shows: "both quarter hours",
      before: true,
      after: true,
      hint: { label: "Vor- & Nachviertelstunde", billed: "07:45–12:15" },
    },
    {
      shows: "the quarter hour before",
      before: true,
      after: false,
      hint: { label: "Vorviertelstunde", billed: "ab 07:45" },
    },
    {
      shows: "the quarter hour after",
      before: false,
      after: true,
      hint: { label: "Nachviertelstunde", billed: "bis 12:15" },
    },
    { shows: "no hint", before: false, after: false, hint: null },
  ])(
    "shows $shows for 08:00–12:00 with before $before and after $after",
    ({ before, after, hint }) => {
      expect(quarterHourHint(before, after, "08:00", "12:00")).toEqual(hint);
    },
  );

  // This compares the hint's widening with shiftTime, which the export uses
  // too (one copy since #399), one block at a time. The rule that matters for
  // billing, ±15 once per day on the child's earliest start and latest end
  // (not on every block of a split day), is quarterHoursOfBlock below for the
  // entry form; the day view keeps its own copy in tab-day.tsx
  // (workBoundsByChild, isEarliest/isLatest).
  it("widens like the export's shiftTime, clamped to the day", () => {
    const blocks = [
      ["08:00", "12:00"],
      ["07:50", "13:05"],
      // At the edges of the day: 00:05 - 15 stops at 00:00, and 23:50 + 15
      // stops at the end of the day, as in the export.
      ["00:05", "23:50"],
    ];

    for (const [start, end] of blocks) {
      expect(quarterHourHint(true, true, start, end)?.billed).toBe(
        `${billedTime(start, -15)}–${billedTime(end, 15)}`,
      );
    }
  });

  // #399, decided 2026-12-19: a shifted end stops at 24:00, the exact end of
  // the day, not at 23:59. The export's shifted end does the same.
  it("lets the shifted end reach 24:00, the end of the day (#399)", () => {
    expect(quarterHourHint(true, true, "00:05", "23:50")?.billed).toBe(
      "00:00–24:00",
    );
    expect(quarterHourHint(false, true, "20:00", "23:50")?.billed).toBe(
      "bis 24:00",
    );
  });
});

// The export adds the quarter hours once per day, on the child's earliest
// start and latest end, never per block (#465).
describe("quarterHoursOfBlock", () => {
  const both = { before: true, after: true };
  const span = (startTime: string, endTime: string) => ({ startTime, endTime });
  // In no particular order, as the planned blocks may come.
  const day = [
    span("13:00", "15:30"),
    span("08:00", "10:00"),
    span("10:30", "12:00"),
  ];

  it("gives a single block both approved quarter hours", () => {
    const block = span("08:00", "12:00");
    expect(quarterHoursOfBlock(both, [block], block)).toEqual(both);
  });

  it.each([
    [
      "the earliest block only the quarter hour before",
      day[1],
      { before: true, after: false },
    ],
    ["a block in between none", day[2], { before: false, after: false }],
    [
      "the latest block only the quarter hour after",
      day[0],
      { before: false, after: true },
    ],
  ])("gives %s", (_, block, expected) => {
    expect(quarterHoursOfBlock(both, day, block)).toEqual(expected);
  });

  it("gives no quarter hour that is not approved", () => {
    expect(
      quarterHoursOfBlock({ before: false, after: true }, day, day[1]),
    ).toEqual({ before: false, after: false });
    expect(
      quarterHoursOfBlock({ before: true, after: false }, day, day[0]),
    ).toEqual({ before: false, after: false });
  });
});
