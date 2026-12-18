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

  // Known bug B5 (#399): hhmmToMinutes accepts impossible clock times like 07:75 and 25:00, although it promises 0 for malformed input. Remove .fails when fixed.
  it.fails("treats impossible clock times as malformed", () => {
    // Today 07:75 is read as 7 × 60 + 75 = 495 (the same as 08:15) and
    // 25:00 as 1500, so 08:00–25:00 would bill 17 hours.
    expect(hhmmToMinutes("07:75")).toBe(0);
    expect(hhmmToMinutes("25:00")).toBe(0);
    // A span with a malformed time bills nothing: reading the time as 0 alone
    // would turn 08:00–25:00 into −8 hours and 07:75–12:00 into 12 hours.
    expect(durationHours("08:00", "25:00")).toBe(0);
    expect(durationHours("07:75", "12:00")).toBe(0);
  });
});

describe("durationHours and roundHours", () => {
  it("gives the hours between two times, rounded to two decimals", () => {
    // 240 min = 4.00 h
    expect(durationHours("08:00", "12:00")).toBe(4);
    // 07:45 → 12:15 = 270 min = 4.50 h
    expect(durationHours("07:45", "12:15")).toBe(4.5);
    // 250 min = 4.1666… h → 4.17 h
    expect(durationHours("08:00", "12:10")).toBe(4.17);
    // 20 min = 0.333… h → 0.33 h
    expect(durationHours("08:00", "08:20")).toBe(0.33);
    expect(durationHours("08:00", "08:00")).toBe(0);
  });

  it("rounds to two decimals, half up", () => {
    expect(roundHours(1 / 3)).toBe(0.33);
    expect(roundHours(2 / 3)).toBe(0.67);
    // 0.125 × 100 = 12.5 → 13
    expect(roundHours(0.125)).toBe(0.13);
    expect(roundHours(83.40000000000002)).toBe(83.4);
  });
});

describe("shiftTime", () => {
  it("moves a time by a quarter hour across the full hour", () => {
    expect(shiftTime("08:00", -15)).toBe("07:45");
    expect(shiftTime("12:00", 15)).toBe("12:15");
    expect(shiftTime("10:50", 15)).toBe("11:05");
    expect(shiftTime("09:05", -15)).toBe("08:50");
  });

  // Part of B6 (open decision, #399): the clamp to one day [00:00, 23:59] is
  // documented in format.ts, but at the edges of the day it bills less than a
  // quarter hour. This pins today's behaviour.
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
