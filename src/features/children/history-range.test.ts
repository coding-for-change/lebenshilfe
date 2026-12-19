import { describe, expect, it } from "vitest";
import { historyRange } from "./history-period";
import { describeInEachTimeZone } from "../../../tests/each-time-zone";

// The dates the child's Historie loads for the period the admin picked: from
// the first day of the month (or year) up to, but not including, the first
// day of the next one. Entry dates are UTC midnight, so the range is too, in
// every time zone. Which period opens by default (resolveHistoryPeriod) is
// tested with the Berlin-time fix in history-period.test.ts.

/** UTC midnight of a YYYY-MM-DD day. */
function day(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

describeInEachTimeZone("historyRange", () => {
  it.each([
    [2026, 3, "2026-03-01", "2026-04-01"],
    [2026, 1, "2026-01-01", "2026-02-01"],
    // December ends at the first day of next year.
    [2026, 12, "2026-12-01", "2027-01-01"],
    // February of a leap year has its 29th.
    [2028, 2, "2028-02-01", "2028-03-01"],
  ])("for %i-%i runs from %s up to %s", (year, month, from, to) => {
    expect(historyRange({ year, month, order: "desc" })).toEqual({
      from: day(from),
      to: day(to),
    });
  });

  it('for "Alle" (no month) covers the whole year', () => {
    expect(historyRange({ year: 2026, month: null, order: "asc" })).toEqual({
      from: day("2026-01-01"),
      to: day("2027-01-01"),
    });
  });

  it("holds the last day of the month and not the first day of the next", () => {
    const { from, to } = historyRange({ year: 2026, month: 10, order: "desc" });
    const inRange = (date: Date) => date >= from && date < to;

    expect(inRange(day("2026-10-01"))).toBe(true);
    expect(inRange(day("2026-10-31"))).toBe(true);
    expect(inRange(day("2026-09-30"))).toBe(false);
    expect(inRange(day("2026-11-01"))).toBe(false);
  });
});

describe("historyRange", () => {
  it("does not depend on the sort order", () => {
    expect(historyRange({ year: 2026, month: 5, order: "asc" })).toEqual(
      historyRange({ year: 2026, month: 5, order: "desc" }),
    );
  });
});
