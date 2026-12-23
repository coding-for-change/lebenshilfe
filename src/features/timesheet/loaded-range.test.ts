import { describe, expect, it } from "vitest";
import { parseIsoDate } from "@/lib/dates";
import { MONTH_TOO_FAR_BACK, HANDOVER_TOO_FAR_BACK } from "./handover-as-shown";
import {
  MONTHS_LOADED_BACK,
  isMonthBeforeLoaded,
  loadedRange,
} from "./loaded-range";

// The start page loads the months around today (src/app/page.tsx), and the
// month view offers the hand-over only for months it loaded (#524).

const iso = (date: Date) => date.toISOString().slice(0, 10);

describe("loadedRange", () => {
  it("runs from the first day of the month six months back to the end of the month after next", () => {
    const { start, endExclusive } = loadedRange(parseIsoDate("2026-12-15"));

    expect([iso(start), iso(endExclusive)]).toEqual([
      "2026-06-01",
      "2027-02-01",
    ]);
  });

  it("crosses the year at its start", () => {
    expect(iso(loadedRange(parseIsoDate("2027-01-01")).start)).toBe(
      "2026-07-01",
    );
  });
});

describe("isMonthBeforeLoaded", () => {
  const start = parseIsoDate("2026-06-01");

  it("holds for the months before the first day only", () => {
    expect(isMonthBeforeLoaded(2026, 5, start)).toBe(true);
    expect(isMonthBeforeLoaded(2025, 12, start)).toBe(true);
    expect(isMonthBeforeLoaded(2026, 6, start)).toBe(false);
    expect(isMonthBeforeLoaded(2026, 11, start)).toBe(false);
  });
});

describe("the refusals for a month too far back", () => {
  it("name the number of months the page loads", () => {
    expect(MONTHS_LOADED_BACK).toBe(6);
    expect(MONTH_TOO_FAR_BACK).toContain("mehr als sechs Monate zurück");
    expect(HANDOVER_TOO_FAR_BACK).toContain("mehr als sechs Monate zurück");
  });
});
