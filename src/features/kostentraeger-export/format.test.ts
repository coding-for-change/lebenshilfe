import { describe, expect, it } from "vitest";
import {
  durationHours,
  formatHoursDe,
  roundHours,
  sanitizeFileName,
} from "./format";

// The small helpers the billed numbers of the Einsatznachweis are made of
// (test package L1). Expected values are worked out by hand. Times of day are
// read and shifted by the app's one parser (timeToMinutes, spanMinutes and
// shiftTime in src/lib/dates.ts), tested in src/lib/dates-calendar.test.ts.

describe("durationHours and roundHours", () => {
  // B5 (#399): impossible clock times like 07:75 and 25:00 count as
  // malformed, and a span with one lasts 0 hours.
  it("gives 0 hours for a span with an impossible clock time", () => {
    // A span with a malformed time gives 0 hours. Reading only the malformed
    // time as 0 is not enough, because the span would then be measured from
    // or to 00:00.
    expect(durationHours("08:00", "25:00")).toBe(0);
    expect(durationHours("07:75", "12:00")).toBe(0);
  });

  // B5 (#399): an end that is not after the start bills nothing, never
  // negative hours.
  it("gives 0 hours for a span that ends before it starts", () => {
    // 14:00 → 08:00 would be −6.00 h, or 18.00 h read across midnight.
    expect(durationHours("14:00", "08:00")).toBe(0);
  });

  it("gives the hours between two times", () => {
    // 240 min = 4.00 h
    expect(durationHours("08:00", "12:00")).toBe(4);
    // 07:45 → 12:15 = 270 min = 4.50 h
    expect(durationHours("07:45", "12:15")).toBe(4.5);
    // 15 min = 0.25 h
    expect(durationHours("08:00", "08:15")).toBe(0.25);
    expect(durationHours("08:00", "08:00")).toBe(0);
  });

  it("rounds to two decimals, half up", () => {
    expect(roundHours(1 / 3)).toBe(0.33);
    expect(roundHours(2 / 3)).toBe(0.67);
    // 0.125 × 100 = 12.5 → 13
    expect(roundHours(0.125)).toBe(0.13);
    // 0.1 + 0.2 is 0.30000000000000004 in floating point.
    expect(roundHours(0.1 + 0.2)).toBe(0.3);
  });
});

describe("formatHoursDe", () => {
  it("writes hours with a decimal comma and two decimals", () => {
    expect(formatHoursDe(4)).toBe("4,00");
    expect(formatHoursDe(1.5)).toBe("1,50");
    expect(formatHoursDe(0.25)).toBe("0,25");
    expect(formatHoursDe(83.33)).toBe("83,33");
    expect(formatHoursDe(0)).toBe("0,00");
  });
});

describe("sanitizeFileName", () => {
  it("spells out umlauts and ß and keeps only safe file-name characters", () => {
    expect(sanitizeFileName("Einsatznachweis Mia Müller-Groß 2026/11")).toBe(
      "Einsatznachweis_Mia_Mueller-Gross_2026_11",
    );
    expect(sanitizeFileName("Ärger Öl Übung")).toBe("Aerger_Oel_Uebung");
    // Path separators and other unsafe characters become one "_"; leading
    // and trailing ones are dropped.
    expect(sanitizeFileName("a/b\\c:d*e")).toBe("a_b_c_d_e");
    expect(sanitizeFileName("  Mia   Test  ")).toBe("Mia_Test");
    expect(sanitizeFileName("Nachweis_2026-11.pdf")).toBe(
      "Nachweis_2026-11.pdf",
    );
  });
});
