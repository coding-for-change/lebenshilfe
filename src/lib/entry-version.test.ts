import { describe, expect, it } from "vitest";
import { isExactlyAsShown } from "./entry-version";

// The hand-over compares the month's live entries with the ones its dialog
// counted (#524), and "Änderungen bestätigen" the entries awaiting
// confirmation with the ones it listed, each in the version shown. The
// database tests play the changes (tests/db/handover-as-shown.test.ts,
// tests/db/confirm-what-was-seen.test.ts); these pin the comparison.

const AT_NINE = new Date("2026-12-01T09:00:00.000Z");
const A_MOMENT_LATER = new Date("2026-12-01T09:00:00.001Z");
const stored = (id: string, updatedAt = AT_NINE) => ({ id, updatedAt });
const shown = (id: string, at = AT_NINE) => ({
  id,
  version: at.toISOString(),
});

describe("isExactlyAsShown", () => {
  it("holds for the same entries in the same versions, in any order", () => {
    expect(
      isExactlyAsShown([stored("a"), stored("b")], [shown("b"), shown("a")]),
    ).toBe(true);
    expect(isExactlyAsShown([], [])).toBe(true);
  });

  it("fails for an entry added, or one that is gone", () => {
    expect(isExactlyAsShown([stored("a"), stored("b")], [shown("a")])).toBe(
      false,
    );
    expect(isExactlyAsShown([stored("a")], [shown("a"), shown("b")])).toBe(
      false,
    );
  });

  it("fails for an entry in another version, by a millisecond", () => {
    expect(
      isExactlyAsShown([stored("a", A_MOMENT_LATER)], [shown("a", AT_NINE)]),
    ).toBe(false);
  });

  it("fails for another entry in place of one, or one counted twice", () => {
    expect(
      isExactlyAsShown([stored("a"), stored("b")], [shown("a"), shown("c")]),
    ).toBe(false);
    expect(
      isExactlyAsShown([stored("a"), stored("b")], [shown("a"), shown("a")]),
    ).toBe(false);
  });
});
