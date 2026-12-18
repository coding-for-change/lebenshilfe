import { escapeXml } from "./xml";

// The allowed values exist once, here: the types below and the runtime check
// in oneOf() are both derived from these lists.
const BORDER_STYLES = ["thin", "medium", "thick"] as const;
const HORIZONTAL_ALIGNMENTS = ["left", "center", "right"] as const;
const VERTICAL_ALIGNMENTS = ["top", "center", "bottom"] as const;

export type BorderStyle = (typeof BORDER_STYLES)[number];

export type CellStyle = {
  font?: { bold?: boolean; size?: number };
  /** ARGB colour of a solid fill, e.g. `"FFD9D9D9"`. */
  fill?: string;
  border?: {
    top?: BorderStyle;
    left?: BorderStyle;
    bottom?: BorderStyle;
    right?: BorderStyle;
  };
  alignment?: {
    horizontal?: (typeof HORIZONTAL_ALIGNMENTS)[number];
    vertical?: (typeof VERTICAL_ALIGNMENTS)[number];
  };
  /** Number format code, e.g. `"0.00"`. */
  numFmt?: string;
};

const DEFAULT_FONT_SIZE = 11;

// Formats Excel knows by id; any other code gets a custom id from 164 up.
// A Map, so that a code like "toString" does not find Object.prototype.
const BUILT_IN_NUM_FMTS = new Map<string, number>([
  ["General", 0],
  ["0", 1],
  ["0.00", 2],
  ["#,##0", 3],
  ["#,##0.00", 4],
  ["0%", 9],
  ["0.00%", 10],
]);
const FIRST_CUSTOM_NUM_FMT = 164;

/**
 * Returns `value` if it is one of `allowed`, and throws otherwise.
 *
 * TypeScript checks these values only at compile time. A cast or a value that
 * comes from outside the code could still pass anything, and it would be
 * written into an attribute of styles.xml as it is: an unknown value makes
 * Excel report the file as damaged, and a `"` would break the XML.
 */
function oneOf<T extends string>(
  allowed: readonly T[],
  value: string,
  what: string,
): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new RangeError(
      `Invalid ${what} ${JSON.stringify(value)}; expected one of: ${allowed.join(", ")}.`,
    );
  }
  return value as T;
}

/** Adds `xml` to `table` unless present and returns its index. */
function intern(table: Map<string, number>, xml: string): number {
  let index = table.get(xml);
  if (index === undefined) {
    index = table.size;
    table.set(xml, index);
  }
  return index;
}

function fontXml(font: CellStyle["font"] = {}): string {
  const size = font.size ?? DEFAULT_FONT_SIZE;
  if (!(size > 0 && size <= 409)) {
    throw new RangeError(`Invalid font size ${size}.`);
  }
  // Calibri by name rather than the theme's minor font: there is no theme
  // part, and newer Excel versions would fall back to a different font.
  return `<font>${font.bold ? "<b/>" : ""}<sz val="${size}"/><name val="Calibri"/><family val="2"/></font>`;
}

function fillXml(argb: string): string {
  if (!/^[0-9A-Fa-f]{8}$/.test(argb)) {
    throw new RangeError(`Invalid ARGB colour "${argb}".`);
  }
  return `<fill><patternFill patternType="solid"><fgColor rgb="${argb.toUpperCase()}"/></patternFill></fill>`;
}

function borderXml(border: CellStyle["border"] = {}): string {
  // The schema fixes this order: left, right, top, bottom, diagonal.
  const side = (name: string, style?: BorderStyle) =>
    style
      ? `<${name} style="${oneOf(BORDER_STYLES, style, "border style")}"/>`
      : `<${name}/>`;
  return `<border>${side("left", border.left)}${side("right", border.right)}${side("top", border.top)}${side("bottom", border.bottom)}<diagonal/></border>`;
}

/** Collects the distinct cell styles of a workbook and writes `styles.xml`. */
export class StyleTable {
  private readonly fonts = new Map<string, number>([[fontXml(), 0]]);
  // Fill 0 and 1 are reserved by Excel and must be exactly these two.
  private readonly fills = new Map<string, number>([
    ['<fill><patternFill patternType="none"/></fill>', 0],
    ['<fill><patternFill patternType="gray125"/></fill>', 1],
  ]);
  private readonly borders = new Map<string, number>([[borderXml(), 0]]);
  private readonly numFmts = new Map<string, number>();
  private readonly xfs = new Map<string, number>([
    ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>', 0],
  ]);

  /** The `s` attribute (cellXfs index) for a style; 0 is the default style. */
  indexOf(style: CellStyle = {}): number {
    const fontId = intern(this.fonts, fontXml(style.font));
    const fillId = style.fill ? intern(this.fills, fillXml(style.fill)) : 0;
    const borderId = intern(this.borders, borderXml(style.border));
    const numFmtId = this.numFmtId(style.numFmt);
    const { horizontal, vertical } = style.alignment ?? {};
    const alignment =
      horizontal || vertical
        ? `<alignment${horizontal ? ` horizontal="${oneOf(HORIZONTAL_ALIGNMENTS, horizontal, "horizontal alignment")}"` : ""}${vertical ? ` vertical="${oneOf(VERTICAL_ALIGNMENTS, vertical, "vertical alignment")}"` : ""}/>`
        : "";

    const applied = [
      numFmtId !== 0 && ' applyNumberFormat="1"',
      fontId !== 0 && ' applyFont="1"',
      fillId !== 0 && ' applyFill="1"',
      borderId !== 0 && ' applyBorder="1"',
      alignment && ' applyAlignment="1"',
    ]
      .filter(Boolean)
      .join("");
    const attributes = `numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${applied}`;
    return intern(
      this.xfs,
      alignment ? `<xf ${attributes}>${alignment}</xf>` : `<xf ${attributes}/>`,
    );
  }

  private numFmtId(code: string | undefined): number {
    if (code === undefined) return 0;
    const builtIn = BUILT_IN_NUM_FMTS.get(code);
    if (builtIn !== undefined) return builtIn;
    let id = this.numFmts.get(code);
    if (id === undefined) {
      id = FIRST_CUSTOM_NUM_FMT + this.numFmts.size;
      this.numFmts.set(code, id);
    }
    return id;
  }

  toXml(): string {
    const list = (tag: string, table: Map<string, number>) =>
      `<${tag} count="${table.size}">${[...table.keys()].join("")}</${tag}>`;
    const numFmts =
      this.numFmts.size > 0
        ? `<numFmts count="${this.numFmts.size}">${[...this.numFmts]
            .map(
              ([code, id]) =>
                `<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`,
            )
            .join("")}</numFmts>`
        : "";
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      numFmts +
      list("fonts", this.fonts) +
      list("fills", this.fills) +
      list("borders", this.borders) +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      list("cellXfs", this.xfs) +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      "</styleSheet>"
    );
  }
}
