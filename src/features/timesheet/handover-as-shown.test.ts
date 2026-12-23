import { describe, expect, it } from "vitest";
import { isMonthAsShown } from "./handover-as-shown";

// The hand-over compares the month's live entries with the ones its dialog
// counted, each in the version it showed (#524). The database tests play the
// changes (tests/db/handover-as-shown.test.ts); these pin the comparison.

const AT_NINE = new Date("2026-12-01T09:00:00.000Z");
const A_MOMENT_LATER = new Date("2026-12-01T09:00:00.001Z");
const stored = (id: string, updatedAt = AT_NINE) => ({ id, updatedAt });
const shown = (id: string, at = AT_NINE) => ({
  id,
  version: at.toISOString(),
});

describe("isMonthAsShown", () => {
  it("holds for the same entries in the same versions, in any order", () => {
    expect(
      isMonthAsShown([stored("a"), stored("b")], [shown("b"), shown("a")]),
    ).toBe(true);
    expect(isMonthAsShown([], [])).toBe(true);
  });

  it("fails for an entry added, or one that is gone", () => {
    expect(isMonthAsShown([stored("a"), stored("b")], [shown("a")])).toBe(
      false,
    );
    expect(isMonthAsShown([stored("a")], [shown("a"), shown("b")])).toBe(false);
  });

  it("fails for an entry in another version, by a millisecond", () => {
    expect(
      isMonthAsShown([stored("a", A_MOMENT_LATER)], [shown("a", AT_NINE)]),
    ).toBe(false);
  });

  it("fails for another entry in place of one, or one counted twice", () => {
    expect(
      isMonthAsShown([stored("a"), stored("b")], [shown("a"), shown("c")]),
    ).toBe(false);
    expect(
      isMonthAsShown([stored("a"), stored("b")], [shown("a"), shown("a")]),
    ).toBe(false);
  });
});
