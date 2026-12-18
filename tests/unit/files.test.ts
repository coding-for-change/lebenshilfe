import { describe, expect, it } from "vitest";
import { renderCsv } from "@/features/kostentraeger-export/render/csv";
import type {
  ExportDay,
  ExportDocument,
} from "@/features/kostentraeger-export/schemas";
import { csvRows } from "../files";

// csvRows (tests/files.ts) reads the CSV export back. Checked against the
// real renderer, so a change to its quoting or separators shows up here.

function day(overrides: Partial<ExportDay> = {}): ExportDay {
  return {
    iso: "2026-11-02",
    dateLabel: "02.11.2026",
    weekday: "Mo",
    isWeekend: false,
    uhrzeit: "08:00 - 12:00",
    hours: 4,
    schulbegleiter: "Anna Muster",
    bemerkungen: "",
    signatureKey: null,
    ...overrides,
  };
}

const DOCUMENT: ExportDocument = {
  subjectName: "Ben Beispiel",
  schulbegleiterName: null,
  months: [
    {
      year: 2026,
      month: 11,
      label: "Nov 26",
      days: [
        day({ bemerkungen: 'Ausflug; "Zoo"\nzweite Zeile' }),
        day({
          iso: "2026-11-03",
          dateLabel: "03.11.2026",
          weekday: "Di",
          uhrzeit: "",
          hours: 0,
          schulbegleiter: "",
          bemerkungen: "=1+1",
        }),
      ],
      directHours: 4,
      indirectHours: 0,
      totalHours: 4,
    },
  ],
};

describe("csvRows", () => {
  it("reads the rows of a rendered export, with quoted cells unescaped", () => {
    const bytes = renderCsv(DOCUMENT);

    const rows = csvRows({ base64: bytes.toString("base64") });

    expect(rows).toEqual([
      ["Einsatznachweis Schulbegleitung für:", "Ben Beispiel"],
      ["Monat / Jahr:", "Nov 26"],
      [""],
      ["Tag", "Datum", "Uhrzeit", "Std.", "SchulbegleiterIn", "Bemerkungen"],
      [
        "Mo",
        "02.11.2026",
        "08:00 - 12:00",
        "4,00",
        "Anna Muster",
        'Ausflug; "Zoo"\nzweite Zeile',
      ],
      ["Di", "03.11.2026", "", "", "", "'=1+1"],
      ["", "", "Indirekte Leistung", "", "", ""],
      ["", "", "Gesamt:", "4,00", "", ""],
    ]);
    // The bytes themselves read the same.
    expect(csvRows(bytes)).toEqual(rows);
  });

  it("keeps a last row that has no CRLF after it", () => {
    const bytes = Buffer.from('\uFEFFa;b\r\n"c";""', "utf-8");

    expect(csvRows(bytes)).toEqual([
      ["a", "b"],
      ["c", ""],
    ]);
  });

  it.each([
    ["no BOM", "a;b\r\n", "no UTF-8 BOM"],
    ["a bare LF", "\uFEFFa\nb\r\n", "not CRLF"],
    ["a bare CR", "\uFEFFa\rb\r\n", "not CRLF"],
    ["a quote inside a cell", '\uFEFFa"b\r\n', "stray quote"],
    ["text after a closing quote", '\uFEFF"a"b\r\n', "after a closing quote"],
    ["an unclosed quote", '\uFEFF"ab\r\n', "unclosed quote"],
  ])("refuses a file with %s", (_what, text, message) => {
    expect(() => csvRows(Buffer.from(text, "utf-8"))).toThrow(message);
  });

  it("refuses bytes that are not UTF-8", () => {
    expect(() => csvRows(Uint8Array.from([0xef, 0xbb, 0xbf, 0xff]))).toThrow();
  });
});
