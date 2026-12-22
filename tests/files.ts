// Reads export files back, for tests of the exports. The xlsx reader lives in
// tests/xlsx.ts.

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const BOM = "\uFEFF";

/**
 * Parses a CSV export (src/features/kostentraeger-export/render/csv.ts) into
 * rows of cells, the way Excel with a German locale reads it: UTF-8 with a
 * BOM, `;` between cells, CRLF between rows, cells with `;`, `"` or a line
 * break in double quotes with `""` for a quote. Takes an action's file
 * (`{ base64 }`) or the bytes.
 *
 * - Every line is a row, so the blank lines between blocks are rows with one
 *   empty cell (`[""]`). The CRLF after the last row does not start another.
 * - Cells are returned as written: a value the export guards against formula
 *   injection keeps its leading apostrophe ("'=1+1").
 * - It throws when the file is not what Excel would read the same way: no
 *   BOM, invalid UTF-8, a CR or LF on its own outside quotes, or a stray quote.
 */
export function csvRows(file: { base64: string } | Uint8Array): string[][] {
  const bytes =
    file instanceof Uint8Array ? file : Buffer.from(file.base64, "base64");
  const text = utf8.decode(bytes);
  if (!text.startsWith(BOM)) throw new Error("CSV: no UTF-8 BOM");

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  // Whether the current row has begun: a last row without CRLF still counts.
  let inRow = false;
  let i = BOM.length;
  while (i < text.length) {
    const char = text[i];
    inRow = true;
    if (char === '"') {
      if (cell !== "") throw new Error(`CSV: stray quote at offset ${i}`);
      // A quoted cell: up to the quote that is not doubled.
      i += 1;
      for (;;) {
        if (i >= text.length) throw new Error("CSV: unclosed quote");
        if (text[i] === '"') {
          if (text[i + 1] !== '"') break;
          i += 1;
        }
        cell += text[i];
        i += 1;
      }
      i += 1;
      const next = text[i];
      if (next !== undefined && next !== ";" && next !== "\r") {
        throw new Error(`CSV: text after a closing quote at offset ${i}`);
      }
    } else if (char === ";") {
      row.push(cell);
      cell = "";
      i += 1;
    } else if (char === "\r" && text[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      inRow = false;
      i += 2;
    } else if (char === "\r" || char === "\n") {
      throw new Error(`CSV: a line break that is not CRLF at offset ${i}`);
    } else {
      cell += char;
      i += 1;
    }
  }
  // The last row, unless the file ends with CRLF.
  if (inRow) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
