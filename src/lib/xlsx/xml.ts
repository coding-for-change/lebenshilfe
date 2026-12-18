/** XML escaping, cell text and cell addressing for the SpreadsheetML writer. */

// Characters XML 1.0 cannot carry at all, not even as character references:
// C0 controls other than tab, LF and CR, and U+FFFE/U+FFFF.
const INVALID_XML_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;
// With the `u` flag a valid surrogate pair is one code point, so this only
// matches unpaired surrogates, which UTF-8 cannot encode either.
const LONE_SURROGATES = /[\uD800-\uDFFF]/gu;

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

/**
 * Escapes text for an XML element or a double-quoted attribute. Characters XML
 * cannot represent are dropped; an unpaired surrogate becomes U+FFFD, as any
 * UTF-8 encoder would make it.
 */
export function escapeXml(value: string): string {
  return value
    .replace(INVALID_XML_CHARS, "")
    .replace(LONE_SURROGATES, "\uFFFD")
    .replace(/[&<>"]/g, (char) => ENTITIES[char]);
}

/**
 * Escapes the text of a cell. On top of {@link escapeXml}: line breaks become
 * LF (what an XML parser would make of a raw CR anyway), and a literal
 * `_xHHHH_` is written as `_x005F_xHHHH_`, because Excel decodes `_xHHHH_` in
 * cell text as an escaped character.
 */
export function escapeCellText(value: string): string {
  return escapeXml(
    value.replace(/\r\n?/g, "\n").replace(/_(?=x[0-9A-Fa-f]{4}_)/g, "_x005F_"),
  );
}

// Excel holds at most 32,767 characters in a cell, so longer text would not
// reach the reader in full; cutting it ourselves keeps the cut visible. Excel
// keeps text as UTF-16, so this counts UTF-16 code units, as String.length
// does: an emoji counts as two. Text within the limit this way also fits
// where Excel counts an emoji as one.
export const MAX_CELL_TEXT_LENGTH = 32_767;
/** Ends text cut at {@link MAX_CELL_TEXT_LENGTH}, so readers see it is cut. */
export const CELL_TEXT_CUT_MARKER = "… (gekürzt)";

/**
 * Cuts text longer than {@link MAX_CELL_TEXT_LENGTH} so that, with
 * {@link CELL_TEXT_CUT_MARKER} at the end, it has exactly that length; shorter
 * text is returned unchanged. Counts the text, not its escaped XML: escaping
 * lengthens only the XML, and the rest of writing can only shorten the text
 * (CRLF becomes LF, characters XML cannot carry are dropped). A surrogate pair
 * at the cut is dropped whole, so the result is then one shorter.
 */
export function limitCellText(value: string): string {
  if (value.length <= MAX_CELL_TEXT_LENGTH) return value;
  let end = MAX_CELL_TEXT_LENGTH - CELL_TEXT_CUT_MARKER.length;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return value.slice(0, end) + CELL_TEXT_CUT_MARKER;
}

export const MAX_ROWS = 1_048_576;
export const MAX_COLUMNS = 16_384;

/** Column letters for a 1-based column index: 1 → A, 27 → AA. */
export function columnName(column: number): string {
  let name = "";
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

/** A1-style reference for a 1-based row and column. */
export function cellRef(row: number, column: number): string {
  return `${columnName(column)}${row}`;
}

export function assertCellPosition(row: number, column: number): void {
  if (!Number.isInteger(row) || row < 1 || row > MAX_ROWS) {
    throw new RangeError(`Invalid row ${row}: must be 1–${MAX_ROWS}.`);
  }
  if (!Number.isInteger(column) || column < 1 || column > MAX_COLUMNS) {
    throw new RangeError(`Invalid column ${column}: must be 1–${MAX_COLUMNS}.`);
  }
}
