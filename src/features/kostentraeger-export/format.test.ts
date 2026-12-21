import { describe, expect, it } from "vitest";
import { formatHoursDe, sanitizeFileName, uniqueFileNames } from "./format";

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

  // #413: file names stay ASCII, so every mail program and ZIP tool reads
  // them (Windows' built-in ZIP refuses letters outside its code page). The
  // letters are spelled out rather than dropped, so the name stays readable.
  it("spells out letters such as Ł, ı, ş, ğ, ć and ř instead of dropping them", () => {
    expect(sanitizeFileName("Łucja Yılmaz")).toBe("Lucja_Yilmaz");
    expect(sanitizeFileName("Ayşe Doğan-Dvořák")).toBe("Ayse_Dogan-Dvorak");
    expect(sanitizeFileName("Ćirić Øland Æsir Œuvre Đorđe Þór")).toBe(
      "Ciric_Oland_AEsir_OEuvre_Dorde_Thor",
    );
    expect(sanitizeFileName("Straße STRAẞE")).toBe("Strasse_STRASSE");
  });

  it("spells out an umlaut the same way whether it is stored as one character or two", () => {
    // "ü" as u + combining diaeresis, as some keyboards and macOS write it.
    expect(sanitizeFileName("Müller")).toBe("Mueller");
    expect(sanitizeFileName("Müller")).toBe("Mueller");
  });

  it("drops letters it cannot spell out, and every control or format character", () => {
    expect(sanitizeFileName("Олена Test")).toBe("Test");
    // A right-to-left override could make "fdp.exe" read as "exe.pdf".
    expect(sanitizeFileName("Mia‮fdp.exe")).toBe("Mia_fdp.exe");
    expect(sanitizeFileName("Mia​\tTest\r\n")).toBe("Mia_Test");
  });
});

describe("uniqueFileNames", () => {
  it("keeps names that occur once, and numbers a repeated name from its second time on", () => {
    expect(
      uniqueFileNames([
        "Nachweis_Sam_2026-11.pdf",
        "Nachweis_Anna_2026-11.pdf",
        "Nachweis_Sam_2026-11.pdf",
        "Nachweis_Sam_2026-11.pdf",
      ]),
    ).toEqual([
      "Nachweis_Sam_2026-11.pdf",
      "Nachweis_Anna_2026-11.pdf",
      "Nachweis_Sam_2026-11_2.pdf",
      "Nachweis_Sam_2026-11_3.pdf",
    ]);
  });

  it("treats names that differ only in case as the same, as Windows and macOS do", () => {
    expect(uniqueFileNames(["Nachweis_SAM.csv", "Nachweis_Sam.csv"])).toEqual([
      "Nachweis_SAM.csv",
      "Nachweis_Sam_2.csv",
    ]);
  });

  it("never gives a number that another file already has as its name", () => {
    expect(
      uniqueFileNames(["Nachweis_2.csv", "Nachweis.csv", "Nachweis.csv"]),
    ).toEqual(["Nachweis_2.csv", "Nachweis.csv", "Nachweis_3.csv"]);
  });

  it("numbers a name without an extension at its end", () => {
    expect(uniqueFileNames(["Nachweis", "Nachweis"])).toEqual([
      "Nachweis",
      "Nachweis_2",
    ]);
  });
});
