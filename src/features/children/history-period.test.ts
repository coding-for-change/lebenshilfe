import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveHistoryPeriod } from "./history-period";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function resolveAt(
  now: string,
  ...args: Parameters<typeof resolveHistoryPeriod>
) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  return resolveHistoryPeriod(...args);
}

describe("resolveHistoryPeriod", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("for a child without entries: the current Berlin month", () => {
    it.each([
      // [what, now (UTC), year, month]
      ["at 23:30 on 30 November", "2026-11-30T22:30:00.000Z", 2026, 11],
      [
        "at 00:30 on 1 December, before UTC has it",
        "2026-11-30T23:30:00.000Z",
        2026,
        12,
      ],
      [
        "at 00:30 on 1 July in summer time",
        "2026-06-30T22:30:00.000Z",
        2026,
        7,
      ],
      ["at 00:30 on New Year's Day", "2026-12-31T23:30:00.000Z", 2027, 1],
    ] as const)("%s", (_, now, year, month) => {
      expect(resolveAt(now, undefined, null)).toEqual({
        year,
        month,
        order: "desc",
      });
    });
  });

  it("opens on the month of the latest entry when there are entries", () => {
    expect(
      resolveAt("2026-11-30T23:30:00.000Z", undefined, {
        earliest: day("2025-09-03"),
        latest: day("2026-10-31"),
      }),
    ).toEqual({ year: 2026, month: 10, order: "desc" });
  });

  it("keeps an explicit choice", () => {
    const query = { year: 2025, month: null, order: "asc" as const };

    expect(resolveAt("2026-11-30T23:30:00.000Z", query, null)).toBe(query);
  });
});
