import { afterEach, describe, expect, it, vi } from "vitest";
import { UserError } from "./action-result";
import { FUTURE_DATE_ERROR, assertNotFutureDate } from "./future-date";

// The server check for work entries (issue #391). It reads the clock, like
// the Server Actions that call it. Berlin is UTC+1 in winter and UTC+2 in
// summer time.

const MESSAGE =
  "Für einen Tag in der Zukunft können Sie nur Krankmeldungen eintragen.";

function at(now: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
}

describe("assertNotFutureDate", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("explains that only sick reports may be entered for a future day", () => {
    expect(FUTURE_DATE_ERROR).toBe(MESSAGE);
  });

  it("refuses tomorrow with that message, as an error the user sees", () => {
    at("2026-12-01T10:00:00.000Z");

    let error: unknown;
    try {
      assertNotFutureDate("2026-12-02");
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(UserError);
    expect(error).toHaveProperty("message", MESSAGE);
  });

  // The check compares the text with today's date. "2026-11-32" sorts before
  // "2026-12-01" but is read as 2 December, so an impossible date must not
  // pass as "not in the future" (finding on #362).
  it.each(["2026-11-32", "2026-11-31", "2026-11-99", "2026-02-30", ""])(
    "refuses the impossible date %j as “Ungültiges Datum.”",
    (date) => {
      at("2026-12-01T10:00:00.000Z");

      let error: unknown;
      try {
        assertNotFutureDate(date);
      } catch (e) {
        error = e;
      }

      expect(error).toBeInstanceOf(UserError);
      expect(error).toHaveProperty("message", "Ungültiges Datum.");
    },
  );

  it("accepts today and earlier days", () => {
    at("2026-12-01T10:00:00.000Z");

    expect(() => assertNotFutureDate("2026-12-01")).not.toThrow();
    expect(() => assertNotFutureDate("2026-11-30")).not.toThrow();
    expect(() => assertNotFutureDate("2025-12-31")).not.toThrow();
  });

  it.each([
    // [what, now (UTC), today in Berlin, tomorrow in Berlin]
    [
      "00:30 on 1 December in Berlin (winter time)",
      "2026-11-30T23:30:00.000Z",
      "2026-12-01",
      "2026-12-02",
    ],
    [
      "00:30 on 1 July in Berlin (summer time)",
      "2026-06-30T22:30:00.000Z",
      "2026-07-01",
      "2026-07-02",
    ],
    [
      "00:30 on New Year's Day in Berlin",
      "2026-12-31T23:30:00.000Z",
      "2027-01-01",
      "2027-01-02",
    ],
  ])(
    "counts the new Berlin day as today at %s, while UTC still has the day before",
    (_, now, today, tomorrow) => {
      at(now);

      expect(() => assertNotFutureDate(today)).not.toThrow();
      expect(() => assertNotFutureDate(tomorrow)).toThrow(MESSAGE);
    },
  );

  it.each([
    [
      "23:30 on 30 November in Berlin",
      "2026-11-30T22:30:00.000Z",
      "2026-12-01",
    ],
    [
      "23:30 on 30 June in Berlin (summer time)",
      "2026-06-30T21:30:00.000Z",
      "2026-07-01",
    ],
  ])("still refuses the next day at %s", (_, now, nextDay) => {
    at(now);

    expect(() => assertNotFutureDate(nextDay)).toThrow(MESSAGE);
  });
});
