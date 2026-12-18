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

// Every date the app accepts lies in 2020 or later (finding on #362): a day
// date and the year of a month alike. Before, a day date only had to be on
// the calendar, so a year typed as "202" for "2026" was stored as 30 November
// 202, and the month inputs took any year from 2000. EARLIEST_YEAR is the one
// place for the floor; the upper ends stay: 9999-12-31 for a day date (the
// four-digit format) and 3000 for the year of a month.

const SIGNATURE = "A".repeat(120);

describe("a day date", () => {
  it("is refused on 31 December 2019 and accepted from 1 January 2020", () => {
    expect(EARLIEST_YEAR).toBe(2020);

    const refused = isoDateSchema.safeParse("2019-12-31");
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((i) => i.message)).toEqual([
      "Ungültiges Datum.",
    ]);
    expect(() => parseValidIsoDate("2019-12-31")).toThrow("Ungültiges Datum.");

    expect(isoDateSchema.parse("2020-01-01")).toBe("2020-01-01");
    expect(parseValidIsoDate("2020-01-01").toISOString()).toBe(
      "2020-01-01T00:00:00.000Z",
    );
  });

  it("is refused for a year typed with three digits, 202 for 2026", () => {
    expect(isoDateSchema.safeParse("0202-11-30").success).toBe(false);
    expect(() => parseValidIsoDate("0202-11-30")).toThrow("Ungültiges Datum.");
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

  it("runs from 2020 to 3000", () => {
    expect(yearSchema.safeParse(2019).success).toBe(false);
    expect(yearSchema.safeParse(2020).success).toBe(true);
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
    "is refused for December 2019 and accepted for January 2020 in %s",
    (_, accepts) => {
      expect(accepts(2019, 12)).toBe(false);
      expect(accepts(2020, 1)).toBe(true);
    },
  );
});
