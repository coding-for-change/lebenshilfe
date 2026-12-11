import {
  Workbook,
  type CellStyle,
  type CellValue,
  type Worksheet,
} from "@/lib/xlsx";
import type { ExportDocument, ExportMonth } from "../schemas";

const HEADER_FILL = "FFD9D9D9";
const WEEKEND_FILL = "FFF2F2F2";
const THIN_BORDER: CellStyle["border"] = {
  top: "thin",
  left: "thin",
  bottom: "thin",
  right: "thin",
};
const BOLD: CellStyle = { font: { bold: true } };
const HOURS: CellStyle = { numFmt: "0.00" };
/** Column C labels the summary rows, column D holds the hours. */
const LABEL_COLUMN = 3;
const HOURS_COLUMN = 4;

/** Excel sheet names: max 31 chars, no `[]:*?/\`, and must be unique. */
function uniqueSheetName(used: Set<string>, label: string): string {
  const base =
    label
      .replace(/[[\]:*?/\\]/g, " ")
      .trim()
      .slice(0, 28) || "Monat";
  let name = base;
  let suffix = 2;
  while (used.has(name)) {
    name = `${base} ${suffix}`;
    suffix += 1;
  }
  used.add(name);
  return name;
}

/**
 * Writes one bordered row of the table, columns A–F: `values[i]` goes to
 * column i + 1, styled by `styleOf(column)` plus the border.
 */
function writeTableRow(
  worksheet: Worksheet,
  row: number,
  values: CellValue[],
  styleOf: (column: number) => CellStyle = () => ({}),
): void {
  values.forEach((value, index) => {
    const column = index + 1;
    worksheet.setCell(row, column, value, {
      ...styleOf(column),
      border: THIN_BORDER,
    });
  });
}

function writeMonthSheet(
  worksheet: Worksheet,
  doc: ExportDocument,
  month: ExportMonth,
): void {
  [6, 12, 20, 9, 26, 38].forEach((width, index) =>
    worksheet.setColumnWidth(index + 1, width),
  );

  worksheet.mergeCells(1, 1, 1, 2); // A1:B1
  worksheet.setCell(1, 1, "Einsatznachweis Schulbegleitung für:", BOLD);
  worksheet.mergeCells(1, 3, 1, 6); // C1:F1
  worksheet.setCell(1, 3, doc.subjectName);

  worksheet.setCell(2, 1, "Monat / Jahr:", BOLD);
  worksheet.setCell(2, 3, month.label);

  if (doc.schulbegleiterName) {
    worksheet.setCell(3, 1, "SchulbegleiterIn:", BOLD);
    worksheet.setCell(3, 3, doc.schulbegleiterName);
  }

  const headerRowIndex = 5;
  writeTableRow(
    worksheet,
    headerRowIndex,
    ["Tag", "Datum", "Uhrzeit", "Std.", "SchulbegleiterIn", "Bemerkungen"],
    () => ({
      ...BOLD,
      fill: HEADER_FILL,
      alignment: { horizontal: "center" },
    }),
  );

  let rowIndex = headerRowIndex + 1;
  const firstDayRow = rowIndex;
  for (const day of month.days) {
    const fill = day.isWeekend ? WEEKEND_FILL : undefined;
    writeTableRow(
      worksheet,
      rowIndex,
      [
        day.weekday,
        day.dateLabel,
        day.uhrzeit,
        day.hours > 0 ? day.hours : null,
        day.schulbegleiter,
        day.bemerkungen,
      ],
      (column) => ({ fill, ...(column === HOURS_COLUMN && HOURS) }),
    );
    rowIndex += 1;
  }
  // The "Indirekte Leistung" row is always written (empty without indirect
  // hours), directly below the last day, so "Gesamt" can sum days and
  // indirect hours as one range.
  const indirectRow = rowIndex;

  writeTableRow(
    worksheet,
    rowIndex,
    [
      null,
      null,
      "Indirekte Leistung",
      month.indirectHours > 0 ? month.indirectHours : null,
      null,
      null,
    ],
    (column) => (column === HOURS_COLUMN ? HOURS : {}),
  );
  rowIndex += 1;

  writeTableRow(
    worksheet,
    rowIndex,
    [
      null,
      null,
      "Gesamt:",
      {
        formula: `SUM(D${firstDayRow}:D${indirectRow})`,
        result: month.totalHours,
      },
      null,
      null,
    ],
    (column) => ({
      ...((column === LABEL_COLUMN || column === HOURS_COLUMN) && BOLD),
      ...(column === HOURS_COLUMN && HOURS),
    }),
  );
  rowIndex += 2;

  worksheet.setCell(
    rowIndex,
    1,
    "Die Ausführung der Leistung wird bestätigt:",
    BOLD,
  );
  rowIndex += 2;
  worksheet.setCell(rowIndex, 1, "Unterschrift Leitung:");
}

/** Renders the Einsatznachweis as an `.xlsx` workbook, one worksheet per month. */
export async function renderXlsx(doc: ExportDocument): Promise<Buffer> {
  const workbook = new Workbook();
  const usedNames = new Set<string>();
  for (const month of doc.months) {
    const worksheet = workbook.addWorksheet(
      uniqueSheetName(usedNames, month.label),
    );
    writeMonthSheet(worksheet, doc, month);
  }
  const bytes = workbook.toXlsx();
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
