import { describe, expect, it } from "vitest";
import { UserError } from "./action-result";
import { INVALID_DATE_ERROR, parseValidIsoDate } from "./iso-date";
import { isoDateSchema } from "./iso-date-schema";

// Dates from the client (finding on #362): an impossible date such as
// "2026-11-32" had the right shape, passed the schemas and was then read as
// another day. Which strings count as a real date is tested with
// isValidIsoDate (dates.test.ts); here, how the schema and the parser refuse.

const IMPOSSIBLE = ["2026-11-32", "2026-02-30", "2026-11-99", ""];

describe("INVALID_DATE_ERROR", () => {
  it("is the wording the date schemas have always used", () => {
    expect(INVALID_DATE_ERROR).toBe("Ungültiges Datum.");
  });
});

describe("isoDateSchema", () => {
  it("accepts a real date and keeps it as it was sent", () => {
    expect(isoDateSchema.parse("2026-12-01")).toBe("2026-12-01");
    expect(isoDateSchema.parse("2028-02-29")).toBe("2028-02-29");
  });

  it.each(IMPOSSIBLE)("refuses %j with “Ungültiges Datum.”", (date) => {
    const result = isoDateSchema.safeParse(date);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message)).toEqual([
      "Ungültiges Datum.",
    ]);
  });

  it("refuses a value that is not text", () => {
    expect(isoDateSchema.safeParse(20261201).success).toBe(false);
    expect(isoDateSchema.safeParse(undefined).success).toBe(false);
  });
});

describe("parseValidIsoDate", () => {
  it("returns UTC midnight of the day sent", () => {
    expect(parseValidIsoDate("2026-12-01").toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(parseValidIsoDate("2028-02-29").toISOString()).toBe(
      "2028-02-29T00:00:00.000Z",
    );
  });

  it.each(IMPOSSIBLE)(
    "refuses %j as an error the user sees, instead of reading another day",
    (date) => {
      let error: unknown;
      try {
        parseValidIsoDate(date);
      } catch (e) {
        error = e;
      }

      expect(error).toBeInstanceOf(UserError);
      expect(error).toHaveProperty("message", "Ungültiges Datum.");
    },
  );
});
