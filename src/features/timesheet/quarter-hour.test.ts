import { describe, expect, it } from "vitest";
import { shiftTime as billedTime } from "@/features/kostentraeger-export/format";
import { quarterHourHint } from "./quarter-hour";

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

  // This compares the hint's widening with the export's shiftTime, one block
  // at a time. The rule that matters for billing, ±15 once per day on the
  // child's earliest start and latest end (not on every block of a split
  // day), lives in tab-day.tsx (workBoundsByChild, isEarliest/isLatest) and
  // is not tested here.
  it("widens like the export's shiftTime, clamped to the day", () => {
    const blocks = [
      ["08:00", "12:00"],
      ["07:50", "13:05"],
      // Clamped to the day: 00:05 - 15 is 00:00, 23:50 + 15 is 23:59.
      ["00:05", "23:50"],
    ];

    for (const [start, end] of blocks) {
      expect(quarterHourHint(true, true, start, end)?.billed).toBe(
        `${billedTime(start, -15)}–${billedTime(end, 15)}`,
      );
    }
    expect(quarterHourHint(true, true, "00:05", "23:50")?.billed).toBe(
      "00:00–23:59",
    );
  });
});
