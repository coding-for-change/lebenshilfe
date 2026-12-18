import { strToU8, zipSync } from "fflate";
import { StyleTable, type CellStyle } from "./styles";
import {
  assertCellPosition,
  cellRef,
  escapeCellText,
  escapeXml,
  limitCellText,
} from "./xml";

/**
 * A cell value. `null` leaves the cell empty (it can still carry a style). A
 * formula is written without the `=`; `result` is the cached value shown by
 * readers that do not calculate.
 */
export type CellValue =
  | string
  | number
  | null
  | { formula: string; result?: number };

type Cell = { value: CellValue; style: number };
type Range = { top: number; left: number; bottom: number; right: number };

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CONTENT_TYPE = "application/vnd.openxmlformats-officedocument";

/**
 * The time every part of the .xlsx is stamped with: 1 January 1980, 00:00, as
 * Excel itself does. A fixed time also makes the output reproducible.
 *
 * It wants the device's local time on purpose: a zip stores a DOS time, which
 * has no time zone, and fflate fills it in with the local getters
 * (getFullYear …). Local midnight is DOS time 0 in every time zone. A UTC
 * date would be 31 December 1979 west of UTC, which fflate refuses, and 01:00
 * or later east of it. Made on every call, so it is midnight in the time zone
 * the zip is written in.
 */
function zipMtime(): Date {
  // eslint-disable-next-line no-restricted-syntax -- a zip's DOS time is local time by definition, see above.
  return new Date(1980, 0, 1);
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Cannot write the number ${value} to a cell.`);
  }
  return String(value);
}

/** Deduplicates cell strings into the shared string table. */
class SharedStrings {
  private readonly indexes = new Map<string, number>();
  private count = 0;

  indexOf(value: string): number {
    this.count += 1;
    let index = this.indexes.get(value);
    if (index === undefined) {
      index = this.indexes.size;
      this.indexes.set(value, index);
    }
    return index;
  }

  toXml(): string {
    const items = [...this.indexes.keys()].map((value) => {
      // Leading/trailing whitespace and line breaks survive only with this.
      // CR counts too: escapeCellText writes it as LF.
      const preserve = /^\s|\s$|[\t\n\r]/.test(value)
        ? ' xml:space="preserve"'
        : "";
      return `<si><t${preserve}>${escapeCellText(value)}</t></si>`;
    });
    return `${XML_HEADER}<sst xmlns="${MAIN_NS}" count="${this.count}" uniqueCount="${this.indexes.size}">${items.join("")}</sst>`;
  }
}

export class Worksheet {
  private readonly rows = new Map<number, Map<number, Cell>>();
  private readonly widths = new Map<number, number>();
  private readonly merges: Range[] = [];
  readonly name: string;
  private readonly styles: StyleTable;

  constructor(name: string, styles: StyleTable) {
    this.name = name;
    this.styles = styles;
  }

  /** Width in characters, as in Excel's column-width dialog. */
  setColumnWidth(column: number, width: number): void {
    assertCellPosition(1, column);
    if (!(width >= 0 && width <= 255)) {
      throw new RangeError(`Invalid column width ${width}.`);
    }
    this.widths.set(column, width);
  }

  /** Sets a cell (1-based row and column), replacing any earlier content. */
  setCell(
    row: number,
    column: number,
    value: CellValue,
    style?: CellStyle,
  ): void {
    assertCellPosition(row, column);
    let cells = this.rows.get(row);
    if (!cells) {
      cells = new Map();
      this.rows.set(row, cells);
    }
    cells.set(column, { value, style: this.styles.indexOf(style) });
  }

  /** Merges a rectangle of cells; the top-left cell's value and style show. */
  mergeCells(top: number, left: number, bottom: number, right: number): void {
    assertCellPosition(top, left);
    assertCellPosition(bottom, right);
    if (bottom < top || right < left || (bottom === top && right === left)) {
      throw new RangeError("A merged range needs at least two cells.");
    }
    const overlaps = this.merges.some(
      (other) =>
        top <= other.bottom &&
        bottom >= other.top &&
        left <= other.right &&
        right >= other.left,
    );
    // Excel offers to "repair" a file with overlapping merges.
    if (overlaps) throw new RangeError("Merged ranges must not overlap.");
    this.merges.push({ top, left, bottom, right });
  }

  /**
   * The cells to write. Like Excel, every cell of a merged range gets the
   * top-left cell's style, so a border, for example, runs along the range.
   */
  private outputCells(): Map<number, Map<number, Cell>> {
    const rows = new Map(
      [...this.rows].map(([row, cells]) => [row, new Map(cells)] as const),
    );
    for (const range of this.merges) {
      const style = this.rows.get(range.top)?.get(range.left)?.style ?? 0;
      if (style === 0) continue;
      for (let row = range.top; row <= range.bottom; row += 1) {
        for (let column = range.left; column <= range.right; column += 1) {
          let cells = rows.get(row);
          if (!cells) {
            cells = new Map();
            rows.set(row, cells);
          }
          if (!cells.has(column)) cells.set(column, { value: null, style });
        }
      }
    }
    return rows;
  }

  /** @internal Serialises the sheet; strings go into `strings`. */
  toXml(strings: SharedStrings): string {
    const rows = this.outputCells();
    let minRow = Infinity;
    let maxRow = -Infinity;
    let minColumn = Infinity;
    let maxColumn = -Infinity;

    const rowXml: string[] = [];
    for (const row of [...rows.keys()].sort((a, b) => a - b)) {
      const cells = rows.get(row)!;
      const cellXml: string[] = [];
      for (const column of [...cells.keys()].sort((a, b) => a - b)) {
        const { value, style } = cells.get(column)!;
        const content = cellContent(value, strings);
        if (content === null && style === 0) continue;
        minRow = Math.min(minRow, row);
        maxRow = Math.max(maxRow, row);
        minColumn = Math.min(minColumn, column);
        maxColumn = Math.max(maxColumn, column);
        const attributes = `r="${cellRef(row, column)}"${style ? ` s="${style}"` : ""}`;
        cellXml.push(
          content === null
            ? `<c ${attributes}/>`
            : `<c ${attributes}${content.type ? ` t="${content.type}"` : ""}>${content.xml}</c>`,
        );
      }
      if (cellXml.length > 0) {
        rowXml.push(`<row r="${row}">${cellXml.join("")}</row>`);
      }
    }

    const dimension =
      rowXml.length > 0
        ? `${cellRef(minRow, minColumn)}:${cellRef(maxRow, maxColumn)}`
        : "A1";
    const cols =
      this.widths.size > 0
        ? `<cols>${[...this.widths]
            .sort(([a], [b]) => a - b)
            .map(
              ([column, width]) =>
                `<col min="${column}" max="${column}" width="${width}" customWidth="1"/>`,
            )
            .join("")}</cols>`
        : "";
    const merges =
      this.merges.length > 0
        ? `<mergeCells count="${this.merges.length}">${this.merges
            .map(
              (range) =>
                `<mergeCell ref="${cellRef(range.top, range.left)}:${cellRef(range.bottom, range.right)}"/>`,
            )
            .join("")}</mergeCells>`
        : "";

    // Child order is fixed by the schema.
    return (
      `${XML_HEADER}<worksheet xmlns="${MAIN_NS}" xmlns:r="${REL_NS}">` +
      `<dimension ref="${dimension}"/>` +
      '<sheetFormatPr defaultRowHeight="15"/>' +
      cols +
      `<sheetData>${rowXml.join("")}</sheetData>` +
      merges +
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>' +
      "</worksheet>"
    );
  }
}

function cellContent(
  value: CellValue,
  strings: SharedStrings,
): { type?: "s"; xml: string } | null {
  if (value === null) return null;
  if (typeof value === "string") {
    // Every string cell passes here: the one place text is cut to the limit.
    return {
      type: "s",
      xml: `<v>${strings.indexOf(limitCellText(value))}</v>`,
    };
  }
  if (typeof value === "number")
    return { xml: `<v>${formatNumber(value)}</v>` };
  const cached =
    value.result === undefined ? "" : `<v>${formatNumber(value.result)}</v>`;
  return { xml: `<f>${escapeXml(value.formula)}</f>${cached}` };
}

/**
 * Sheet names: 1–31 characters, no control characters or `[]:*?/\`, no `'` at
 * either end, unique ignoring case.
 */
function assertSheetName(name: string, taken: Worksheet[]): void {
  if (
    name.length === 0 ||
    name.length > 31 ||
    /[\x00-\x1F[\]:*?/\\]/.test(name) ||
    name.startsWith("'") ||
    name.endsWith("'")
  ) {
    throw new RangeError(`Invalid worksheet name "${name}".`);
  }
  const lower = name.toLowerCase();
  if (taken.some((sheet) => sheet.name.toLowerCase() === lower)) {
    throw new RangeError(`Duplicate worksheet name "${name}".`);
  }
}

/**
 * A minimal SpreadsheetML (.xlsx) writer: worksheets of string, number and
 * formula cells with fonts, solid fills, borders, alignment, number formats,
 * merged cells and column widths.
 */
export class Workbook {
  private readonly sheets: Worksheet[] = [];
  private readonly styles = new StyleTable();

  addWorksheet(name: string): Worksheet {
    assertSheetName(name, this.sheets);
    const sheet = new Worksheet(name, this.styles);
    this.sheets.push(sheet);
    return sheet;
  }

  /** The workbook as the bytes of an .xlsx file. */
  toXlsx(): Uint8Array {
    if (this.sheets.length === 0) {
      throw new Error("A workbook needs at least one worksheet.");
    }
    const strings = new SharedStrings();
    const sheetParts = this.sheets.map((sheet, index) => ({
      path: `xl/worksheets/sheet${index + 1}.xml`,
      xml: sheet.toXml(strings),
    }));

    // rId1/rId2 are styles and shared strings; sheets follow from rId3.
    const sheetRelId = (index: number) => `rId${index + 3}`;
    const contentTypes =
      `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/xl/workbook.xml" ContentType="${CONTENT_TYPE}.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="${CONTENT_TYPE}.spreadsheetml.styles+xml"/>` +
      `<Override PartName="/xl/sharedStrings.xml" ContentType="${CONTENT_TYPE}.spreadsheetml.sharedStrings+xml"/>` +
      sheetParts
        .map(
          (part) =>
            `<Override PartName="/${part.path}" ContentType="${CONTENT_TYPE}.spreadsheetml.worksheet+xml"/>`,
        )
        .join("") +
      "</Types>";
    const packageRels =
      `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/>` +
      "</Relationships>";
    const workbookRels =
      `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${REL_NS}/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId2" Type="${REL_NS}/sharedStrings" Target="sharedStrings.xml"/>` +
      this.sheets
        .map(
          (_, index) =>
            `<Relationship Id="${sheetRelId(index)}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
        )
        .join("") +
      "</Relationships>";
    // calcId as exceljs wrote it: Excel recalculates formulas on opening,
    // other readers show the cached results.
    const workbook =
      `${XML_HEADER}<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><sheets>` +
      this.sheets
        .map(
          (sheet, index) =>
            `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="${sheetRelId(index)}"/>`,
        )
        .join("") +
      '</sheets><calcPr calcId="171027"/></workbook>';

    // [Content_Types].xml first, as Excel writes it.
    const files: Record<string, Uint8Array> = {
      "[Content_Types].xml": strToU8(contentTypes),
      "_rels/.rels": strToU8(packageRels),
      "xl/workbook.xml": strToU8(workbook),
      "xl/_rels/workbook.xml.rels": strToU8(workbookRels),
      "xl/styles.xml": strToU8(this.styles.toXml()),
      "xl/sharedStrings.xml": strToU8(strings.toXml()),
    };
    for (const part of sheetParts) files[part.path] = strToU8(part.xml);
    return zipSync(files, { level: 6, mtime: zipMtime() });
  }
}
