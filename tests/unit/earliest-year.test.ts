import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EARLIEST_YEAR } from "@/lib/dates";
import { isoDateSchema, yearSchema } from "@/lib/iso-date-schema";
import { parseValidIsoDate } from "@/lib/iso-date";
import { SubmitMonthlyReportSchema } from "@/features/timesheet/schemas";
import { HistoryQuerySchema } from "@/features/children/schemas";
import {
  ExportRequestSchema,
  PoolExportRequestSchema,
} from "@/features/kostentraeger-export/schemas";

// Every date the app accepts lies in 1900 or later (finding on #362): a day
// date and the year of a month alike. Before, a day date only had to be on
// the calendar, so a year typed as "202" for "2026" was stored as 30 November
// 202, and the month inputs took any year from 2000. The floor is generous on
// purpose, as an Einführungstag or a workshop may lie decades back; a year
// before it can only be a typo. EARLIEST_YEAR is the one place for the floor;
// the upper ends stay: 9999-12-31 for a day date (the four-digit format) and
// 3000 for the year of a month.

const SIGNATURE = "A".repeat(120);

describe("a day date", () => {
  it("is refused on 31 December 1899 and accepted from 1 January 1900", () => {
    expect(EARLIEST_YEAR).toBe(1900);

    const refused = isoDateSchema.safeParse("1899-12-31");
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((i) => i.message)).toEqual([
      "Ungültiges Datum.",
    ]);
    expect(() => parseValidIsoDate("1899-12-31")).toThrow("Ungültiges Datum.");

    expect(isoDateSchema.parse("1900-01-01")).toBe("1900-01-01");
    expect(parseValidIsoDate("1900-01-01").toISOString()).toBe(
      "1900-01-01T00:00:00.000Z",
    );
  });

  it("is accepted decades back", () => {
    expect(isoDateSchema.parse("1965-08-01")).toBe("1965-08-01");
    expect(parseValidIsoDate("1965-08-01").toISOString()).toBe(
      "1965-08-01T00:00:00.000Z",
    );
  });

  it.each([
    // A browser's date field turns the year 202 into "0202".
    ["a year typed with three digits, 202 for 2026", "0202-11-30"],
    ["the year 202 sent as three digits", "202-11-30"],
    ["a year typed with two digits, 26 for 2026", "0026-11-30"],
    ["a year with a dropped digit, 1026 for 2026", "1026-11-30"],
  ])("is refused for %s", (_, date) => {
    const refused = isoDateSchema.safeParse(date);
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((i) => i.message)).toEqual([
      "Ungültiges Datum.",
    ]);
    expect(() => parseValidIsoDate(date)).toThrow("Ungültiges Datum.");
  });
});

describe("the year of a month", () => {
  // Tuesday 1 December 2026, 10:00 in Berlin: both months lie in the past.
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-01T09:00:00.000Z"),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs from 1900 to 3000", () => {
    expect(yearSchema.safeParse(202).success).toBe(false);
    expect(yearSchema.safeParse(1899).success).toBe(false);
    expect(yearSchema.safeParse(1900).success).toBe(true);
    expect(yearSchema.safeParse(3000).success).toBe(true);
    expect(yearSchema.safeParse(3001).success).toBe(false);
  });

  const monthInputs: [string, (year: number, month: number) => boolean][] = [
    [
      "a Monatsbericht",
      (year, month) =>
        SubmitMonthlyReportSchema.safeParse({
          year,
          month,
          supervisorName: "Lehrkraft",
          signaturePngBase64: SIGNATURE,
          entries: [],
        }).success,
    ],
    [
      "a child's Historie",
      (year, month) => HistoryQuerySchema.safeParse({ year, month }).success,
    ],
    [
      "a child's export",
      (year, month) =>
        ExportRequestSchema.safeParse({
          childId: "child-1",
          format: "pdf",
          scope: "combined",
          from: { year, month },
          to: { year, month },
          fillWithIndirect: true,
          embedSignatures: false,
        }).success,
    ],
    [
      "a pool's export",
      (year, month) =>
        PoolExportRequestSchema.safeParse({
          poolId: "pool-1",
          format: "pdf",
          scope: "combined",
          from: { year, month },
          to: { year, month },
          embedSignatures: false,
        }).success,
    ],
  ];

  it.each(monthInputs)(
    "is refused for December 1899 and accepted for January 1900 in %s",
    (_, accepts) => {
      expect(accepts(202, 1)).toBe(false);
      expect(accepts(1899, 12)).toBe(false);
      expect(accepts(1900, 1)).toBe(true);
    },
  );
});
