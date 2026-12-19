import { describe, expect, it } from "vitest";
import {
  durationHours,
  formatHoursDe,
  hhmmToMinutes,
  roundHours,
  sanitizeFileName,
  shiftTime,
} from "./format";

// The small helpers the billed numbers of the Einsatznachweis are made of
// (test package L1). Expected values are worked out by hand.

describe("hhmmToMinutes", () => {
  it("reads an HH:MM time as minutes since midnight, and malformed text as 0", () => {
    expect(hhmmToMinutes("00:00")).toBe(0);
    // 8 × 60 + 15 = 495
    expect(hhmmToMinutes("08:15")).toBe(495);
    // 23 × 60 + 59 = 1439
    expect(hhmmToMinutes("23:59")).toBe(1439);
    for (const malformed of ["8:15", "", "08:15:00", "08.15", "ab:cd"]) {
      expect(hhmmToMinutes(malformed)).toBe(0);
    }
  });
});

describe("durationHours and roundHours", () => {
  it("gives the hours between two times", () => {
    // 240 min = 4.00 h
    expect(durationHours("08:00", "12:00")).toBe(4);
    // 07:45 → 12:15 = 270 min = 4.50 h
    expect(durationHours("07:45", "12:15")).toBe(4.5);
    // 15 min = 0.25 h
    expect(durationHours("08:00", "08:15")).toBe(0.25);
    // 250 min = 4.1666… h. Whether a block is rounded here is up to #411
    // (decided 2026-12-18: exact totals), so only two decimals are checked.
    expect(durationHours("08:00", "12:10")).toBeCloseTo(250 / 60, 2);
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

describe("shiftTime", () => {
  it("moves a time by a quarter hour across the full hour", () => {
    expect(shiftTime("08:00", -15)).toBe("07:45");
    expect(shiftTime("12:00", 15)).toBe("12:15");
    expect(shiftTime("10:50", 15)).toBe("11:05");
    expect(shiftTime("09:05", -15)).toBe("08:50");
  });

  // The clamp to one day [00:00, 23:59] is documented in format.ts. At the
  // edges of the day it adds less than a quarter hour. "24:00" stays allowed
  // as an end time (#399, decided 2026-12-19). Whether a shifted end may then
  // reach 24:00 is not decided; if the #399 fix allows it, the 23:59 line
  // changes with it.
  it("keeps the shifted time within the same day", () => {
    // 00:10 − 15 min would be the day before: 00:00, only 10 min earlier.
    expect(shiftTime("00:10", -15)).toBe("00:00");
    // 23:50 + 15 min would be the next day: 23:59, only 9 min later.
    expect(shiftTime("23:50", 15)).toBe("23:59");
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
