import { describe, expect, it } from "vitest";
import { formatHoursDe, sanitizeFileName } from "./format";

// The small helpers the billed numbers of the Einsatznachweis are made of
// (test package L1). Expected values are worked out by hand. Times of day are
// read and measured by the app's one parser (timeToMinutes, spanMinutes and
// shiftTime in src/lib/dates.ts), tested in src/lib/dates-calendar.test.ts.
// The facade adds up minutes and turns them into hours once (#411); hours are
// rounded only when they are written, here.

describe("formatHoursDe", () => {
  it("writes hours with a decimal comma and two decimals", () => {
    expect(formatHoursDe(4)).toBe("4,00");
    expect(formatHoursDe(1.5)).toBe("1,50");
    expect(formatHoursDe(0.25)).toBe("0,25");
    expect(formatHoursDe(83.33)).toBe("83,33");
    expect(formatHoursDe(0)).toBe("0,00");
  });

  // #411: the export keeps exact hours; only the written value is rounded.
  it("writes exact hours rounded to two decimals, half up", () => {
    // 250 min = 4.1666… h; 20 × 250 min = 83.333… h; 20 min = 0.333… h;
    // 40 min = 0.666… h.
    expect(formatHoursDe(250 / 60)).toBe("4,17");
    expect(formatHoursDe(5000 / 60)).toBe("83,33");
    expect(formatHoursDe(20 / 60)).toBe("0,33");
    expect(formatHoursDe(40 / 60)).toBe("0,67");
    // 0.1 + 0.2 is 0.30000000000000004 in floating point.
    expect(formatHoursDe(0.1 + 0.2)).toBe("0,30");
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
