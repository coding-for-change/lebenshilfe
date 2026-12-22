import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseRef,
  readXlsx,
  type ReadSheet,
  type ResolvedStyle,
} from "../../../../tests/xlsx";
import {
  dateLabelShort,
  daysInMonth,
  monthLabel,
  weekdayShort,
} from "../format";
import type { ExportDay, ExportDocument, ExportMonth } from "../schemas";
import { isWeekend } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import { renderXlsx } from "./xlsx";

// Generated test data only: the names are made up.
const CHILD = "Mia Testkind";
const ASSISTANT = "Sam Beispiel";
const SUBSTITUTE = "Alex Vertretung";

type Entry = Pick<ExportDay, "uhrzeit" | "hours"> &
  Partial<Pick<ExportDay, "schulbegleiter" | "bemerkungen">>;

/**
 * A month as the facade builds it: one row per calendar day; days without an
 * entry (absences, weekends) stay empty.
 */
function month(
  year: number,
  monthNumber: number,
  entries: Record<number, Entry>,
  indirectHours: number,
): ExportMonth {
  const days: ExportDay[] = [];
  for (let day = 1; day <= daysInMonth(year, monthNumber); day += 1) {
    const date = new Date(Date.UTC(year, monthNumber - 1, day));
    const entry = entries[day];
    days.push({
      iso: formatIsoDateUtc(date),
      dateLabel: dateLabelShort(date),
      weekday: weekdayShort(date),
      isWeekend: isWeekend(date),
      uhrzeit: entry?.uhrzeit ?? "",
      hours: entry?.hours ?? 0,
      schulbegleiter: entry ? (entry.schulbegleiter ?? ASSISTANT) : "",
      bemerkungen: entry?.bemerkungen ?? "",
      signatures: [],
    });
  }
  // Exact sums, as the facade's (#411): nothing is rounded before it is
  // written.
  const directHours = days.reduce((sum, d) => sum + d.hours, 0);
  return {
    year,
    month: monthNumber,
    label: monthLabel(year, monthNumber),
    days,
    directHours,
    indirectHours,
    totalHours: directHours + indirectHours,
  };
}

// February 2026: 28 days, no entries at all.
const FEBRUARY = month(2026, 2, {}, 0);
// March 2026: 31 days, starting on a Sunday. Thursday the 5th is an absence.
// The 3rd shows a span widened by the Vor-/Nachviertelstunde (the facade
// widens it; the renderer writes what it gets).
const MARCH = month(
  2026,
  3,
  {
    2: { uhrzeit: "08:00 - 12:30", hours: 4.5 },
    3: { uhrzeit: "07:45 - 13:15", hours: 5.5, bemerkungen: "Ausflug" },
    4: {
      uhrzeit: "08:00 - 10:00, 11:00 - 13:15",
      hours: 4.25,
      schulbegleiter: `${ASSISTANT}, ${SUBSTITUTE}`,
      bemerkungen: "Arzttermin | Vertretung",
    },
    6: { uhrzeit: "08:00 - 11:00", hours: 3 },
  },
  2.75,
);
// April 2026: 30 days, no direct entries but indirect hours ("auffüllen").
const APRIL = month(2026, 4, {}, 6);

const PER_ASSISTANT: ExportDocument = {
  subjectName: CHILD,
  schulbegleiterName: ASSISTANT,
  months: [FEBRUARY, MARCH, APRIL],
};
const COMBINED: ExportDocument = { ...PER_ASSISTANT, schulbegleiterName: null };

const THIN_ALL_SIDES = {
  left: "thin",
  right: "thin",
  top: "thin",
  bottom: "thin",
};
const COLUMNS = ["A", "B", "C", "D", "E", "F"];
const FIRST_DAY_ROW = 6;

async function read(doc: ExportDocument) {
  return readXlsx(await renderXlsx(doc));
}

async function sheetFor(doc: ExportDocument, label: string) {
  const sheet = (await read(doc)).sheets.find((s) => s.name === label);
  if (!sheet) throw new Error(`No sheet ${label}`);
  return sheet;
}

const value = (sheet: ReadSheet, ref: string) => sheet.cell(ref)?.value;
const style = (sheet: ReadSheet, ref: string): ResolvedStyle => {
  const cell = sheet.cell(ref);
  if (!cell) throw new Error(`No cell ${ref}`);
  return cell.style;
};

/** Evaluates `SUM(Dx:Dy)` over the cells as written. */
function evaluateSum(sheet: ReadSheet, formula: string): number {
  const match = /^SUM\((D\d+):(D\d+)\)$/.exec(formula);
  if (!match) throw new Error(`Unexpected formula ${formula}`);
  const from = parseRef(match[1]).row;
  const to = parseRef(match[2]).row;
  let sum = 0;
  for (let row = from; row <= to; row += 1) {
    const hours = value(sheet, `D${row}`);
    if (typeof hours === "number") sum += hours;
  }
  return sum;
}

describe("renderXlsx", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the bytes of a zip file", async () => {
    const bytes = await renderXlsx(PER_ASSISTANT);
    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(bytes.subarray(0, 4)).toEqual(Buffer.from("PK\x03\x04", "binary"));
  });

  it("writes one worksheet per month, named by the month label", async () => {
    const { sheets } = await read(PER_ASSISTANT);
    expect(sheets.map((sheet) => sheet.name)).toEqual([
      "Feb 26",
      "Mrz 26",
      "Apr 26",
    ]);
  });

  it("writes the header block with the child, the month and the Schulbegleiter", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Mrz 26");
    expect(sheet.merges).toEqual(["A1:B1", "C1:F1"]);
    expect(value(sheet, "A1")).toBe("Einsatznachweis Schulbegleitung für:");
    expect(value(sheet, "C1")).toBe(CHILD);
    expect(value(sheet, "A2")).toBe("Monat / Jahr:");
    expect(value(sheet, "C2")).toBe("Mrz 26");
    expect(value(sheet, "A3")).toBe("SchulbegleiterIn:");
    expect(value(sheet, "C3")).toBe(ASSISTANT);
    for (const ref of ["A1", "B1", "A2", "A3"]) {
      expect(style(sheet, ref).bold).toBe(true);
    }
    for (const ref of ["C1", "C2", "C3"]) {
      expect(style(sheet, ref).bold).toBe(false);
    }
    expect(sheet.rows.filter((row) => row < 5)).toEqual([1, 2, 3]);
  });

  it("leaves out the Schulbegleiter line in the combined document", async () => {
    const sheet = await sheetFor(COMBINED, "Mrz 26");
    expect(value(sheet, "C1")).toBe(CHILD);
    expect(sheet.cell("A3")).toBeUndefined();
    expect(sheet.cell("C3")).toBeUndefined();
    expect(sheet.rows.filter((row) => row < 5)).toEqual([1, 2]);
  });

  it("writes the column widths of the template", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Mrz 26");
    expect([...sheet.columnWidths]).toEqual([
      [1, 6],
      [2, 12],
      [3, 20],
      [4, 9],
      [5, 26],
      [6, 38],
    ]);
  });

  it("writes the table header in row 5: bold, grey, centred, bordered", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Mrz 26");
    expect(COLUMNS.map((column) => value(sheet, `${column}5`))).toEqual([
      "Tag",
      "Datum",
      "Uhrzeit",
      "Std.",
      "SchulbegleiterIn",
      "Bemerkungen",
    ]);
    for (const column of COLUMNS) {
      expect(style(sheet, `${column}5`)).toMatchObject({
        bold: true,
        fill: "FFD9D9D9",
        horizontal: "center",
        border: THIN_ALL_SIDES,
      });
    }
  });

  it("writes one row per calendar day from row 6 on", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Mrz 26");
    const row = (day: number) =>
      COLUMNS.map((column) =>
        value(sheet, `${column}${FIRST_DAY_ROW + day - 1}`),
      );
    expect(row(1)).toEqual(["So", "01.03.26", "", null, "", ""]);
    expect(row(2)).toEqual([
      "Mo",
      "02.03.26",
      "08:00 - 12:30",
      4.5,
      ASSISTANT,
      "",
    ]);
    expect(row(3)).toEqual([
      "Di",
      "03.03.26",
      "07:45 - 13:15",
      5.5,
      ASSISTANT,
      "Ausflug",
    ]);
    expect(row(4)).toEqual([
      "Mi",
      "04.03.26",
      "08:00 - 10:00, 11:00 - 13:15",
      4.25,
      `${ASSISTANT}, ${SUBSTITUTE}`,
      "Arzttermin | Vertretung",
    ]);
    // An absence: no entry, so no times and no hours.
    expect(row(5)).toEqual(["Do", "05.03.26", "", null, "", ""]);
    expect(row(6)).toEqual([
      "Fr",
      "06.03.26",
      "08:00 - 11:00",
      3,
      ASSISTANT,
      "",
    ]);
    expect(row(31)).toEqual(["Di", "31.03.26", "", null, "", ""]);
    // Every day of the month, in order.
    for (let day = 1; day <= 31; day += 1) {
      expect(value(sheet, `B${FIRST_DAY_ROW + day - 1}`)).toBe(
        `${String(day).padStart(2, "0")}.03.26`,
      );
    }
  });

  it("writes hours as numbers with two decimals and leaves days without hours empty", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Mrz 26");
    for (const [index, day] of MARCH.days.entries()) {
      const cell = sheet.cell(`D${FIRST_DAY_ROW + index}`)!;
      expect(cell.style.numFmt).toBe("0.00");
      if (day.hours > 0) {
        expect(cell).toMatchObject({ kind: "number", value: day.hours });
      } else {
        expect(cell).toMatchObject({ kind: "empty", value: null });
      }
    }
  });

  it("shades weekend rows and borders every table cell", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Mrz 26");
    const weekendRows: number[] = [];
    for (const [index, day] of MARCH.days.entries()) {
      const row = FIRST_DAY_ROW + index;
      if (day.isWeekend) weekendRows.push(row);
      for (const column of COLUMNS) {
        expect(style(sheet, `${column}${row}`)).toMatchObject({
          fill: day.isWeekend ? "FFF2F2F2" : null,
          border: THIN_ALL_SIDES,
          bold: false,
        });
      }
    }
    // 1., 7./8., 14./15., 21./22., 28./29. March 2026.
    expect(weekendRows).toEqual([6, 12, 13, 19, 20, 26, 27, 33, 34]);
  });

  it("writes the Indirekte Leistung row directly below the last day", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Mrz 26");
    const row = FIRST_DAY_ROW + 31; // 37
    expect(COLUMNS.map((column) => value(sheet, `${column}${row}`))).toEqual([
      null,
      null,
      "Indirekte Leistung",
      2.75,
      null,
      null,
    ]);
    for (const column of COLUMNS) {
      expect(style(sheet, `${column}${row}`)).toMatchObject({
        border: THIN_ALL_SIDES,
        fill: null,
        bold: false,
      });
    }
    expect(style(sheet, `D${row}`).numFmt).toBe("0.00");
  });

  it("writes the Gesamt row with a SUM over the days and the indirect row", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Mrz 26");
    const row = FIRST_DAY_ROW + 31 + 1; // 38
    expect(value(sheet, `C${row}`)).toBe("Gesamt:");
    expect(sheet.cell(`D${row}`)).toMatchObject({
      kind: "formula",
      // The range ends at the Indirekte Leistung row (37), not at the last day
      // (36): the regression fixed in commit 4f57495.
      formula: "SUM(D6:D37)",
      value: 20, // 4.5 + 5.5 + 4.25 + 3 direct, 2.75 indirect
    });
    expect(style(sheet, `C${row}`).bold).toBe(true);
    expect(style(sheet, `D${row}`)).toMatchObject({
      bold: true,
      numFmt: "0.00",
    });
    for (const column of COLUMNS) {
      expect(style(sheet, `${column}${row}`).border).toEqual(THIN_ALL_SIDES);
    }
    for (const column of ["A", "B", "E", "F"]) {
      expect(sheet.cell(`${column}${row}`)).toMatchObject({
        kind: "empty",
        style: { bold: false },
      });
    }
  });

  it.each([
    ["Feb 26", FEBRUARY, 34, "SUM(D6:D34)", 0],
    ["Mrz 26", MARCH, 37, "SUM(D6:D37)", 20],
    ["Apr 26", APRIL, 36, "SUM(D6:D36)", 6],
  ])(
    "in %s, Gesamt sums to the month's total, including indirect hours, when Excel recalculates",
    async (label, exportMonth, indirectRow, formula, total) => {
      const sheet = await sheetFor(PER_ASSISTANT, label);
      expect(value(sheet, `C${indirectRow}`)).toBe("Indirekte Leistung");
      const gesamt = sheet.cell(`D${indirectRow + 1}`)!;
      expect(gesamt.formula).toBe(formula);
      expect(gesamt.value).toBe(exportMonth.totalHours);
      expect(exportMonth.totalHours).toBe(total);
      // What Excel shows after recalculating must equal the cached total.
      expect(evaluateSum(sheet, formula)).toBeCloseTo(total, 10);
    },
  );

  it("writes a month without entries: empty days, no indirect hours, a total of 0", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Feb 26");
    for (let row = FIRST_DAY_ROW; row < FIRST_DAY_ROW + 28; row += 1) {
      expect(value(sheet, `C${row}`)).toBe("");
      expect(sheet.cell(`D${row}`)).toMatchObject({ kind: "empty" });
      expect(value(sheet, `E${row}`)).toBe("");
    }
    expect(value(sheet, "B33")).toBe("28.02.26");
    expect(sheet.cell("D34")).toMatchObject({
      kind: "empty",
      style: { numFmt: "0.00" },
    });
    expect(sheet.cell("D35")).toMatchObject({
      formula: "SUM(D6:D34)",
      value: 0,
    });
    expect(value(sheet, "A37")).toBe(
      "Die Ausführung der Leistung wird bestätigt:",
    );
  });

  it("writes the confirmation and the signature line below the table", async () => {
    const sheet = await sheetFor(PER_ASSISTANT, "Mrz 26");
    // Gesamt in row 38, one row gap, confirmation, one row gap, signature.
    expect(value(sheet, "A40")).toBe(
      "Die Ausführung der Leistung wird bestätigt:",
    );
    expect(style(sheet, "A40").bold).toBe(true);
    expect(value(sheet, "A42")).toBe("Unterschrift Leitung:");
    expect(style(sheet, "A42").bold).toBe(false);
    expect(sheet.rows.at(-1)).toBe(42);
    expect(sheet.dimension).toBe("A1:F42");
  });

  it("writes names and notes with XML special characters and umlauts as they are", async () => {
    const special = month(
      2026,
      3,
      {
        2: {
          uhrzeit: "08:00 - 09:00",
          hours: 1,
          schulbegleiter: "Jürgen Ölmann",
          bemerkungen: 'Ausflug & "Schwimmen" <Halle> _x0041_',
        },
      },
      0,
    );
    const sheet = (
      await read({
        subjectName: 'Kim "K." <Test> & Co',
        schulbegleiterName: "Jürgen Ölmann",
        months: [special],
      })
    ).sheets[0];
    expect(value(sheet, "C1")).toBe('Kim "K." <Test> & Co');
    expect(value(sheet, "C3")).toBe("Jürgen Ölmann");
    expect(value(sheet, "E7")).toBe("Jürgen Ölmann");
    expect(value(sheet, "F7")).toBe('Ausflug & "Schwimmen" <Halle> _x0041_');
  });

  it("cuts Bemerkungen over Excel's 32,767-character limit and marks the cut", async () => {
    // The facade joins all notes of a day with " | ". 20 notes of 2,000
    // characters, the most a Schulbegleiter note may have, make 40,057.
    const notes = Array.from({ length: 20 }, (_, index) =>
      `Notiz ${index + 1}: `.padEnd(2_000, "x"),
    );
    const bemerkungen = notes.join(" | ");
    expect(bemerkungen).toHaveLength(40_057);
    const long = month(
      2026,
      3,
      { 2: { uhrzeit: "08:00 - 09:00", hours: 1, bemerkungen } },
      0,
    );
    const sheet = (await read({ ...PER_ASSISTANT, months: [long] })).sheets[0];
    const shown = value(sheet, "F7");
    expect(shown).toHaveLength(32_767);
    expect(shown).toBe(`${bemerkungen.slice(0, 32_756)}… (gekürzt)`);
    // The rest of the row is untouched.
    expect(value(sheet, "C7")).toBe("08:00 - 09:00");
    expect(value(sheet, "D7")).toBe(1);
  });

  it("makes sheet names valid and unique", async () => {
    const labels = ["Mrz 26", "Mrz 26", "a/b:c*d?e[f]g\\h", "", "x".repeat(40)];
    const { sheets } = await read({
      ...COMBINED,
      months: labels.map((label) => ({ ...FEBRUARY, label })),
    });
    expect(sheets.map((sheet) => sheet.name)).toEqual([
      "Mrz 26",
      "Mrz 26 2",
      "a b c d e f g h",
      "Monat",
      "x".repeat(28),
    ]);
    // The cell keeps the label as it is.
    expect(sheets[2].cell("C2")?.value).toBe("a/b:c*d?e[f]g\\h");
  });

  // The facade always exports at least one month (the request needs from <= to).
  it("refuses a document without months", async () => {
    await expect(renderXlsx({ ...COMBINED, months: [] })).rejects.toThrow(
      "A workbook needs at least one worksheet.",
    );
  });

  it("renders the same document to the same bytes, whenever it runs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-31T22:00:00Z"));
    const first = await renderXlsx(PER_ASSISTANT);
    vi.setSystemTime(new Date("2027-01-01T08:00:00Z"));
    const second = await renderXlsx(PER_ASSISTANT);
    expect(second.equals(first)).toBe(true);
  });
});
