import { unzipSync } from "fflate";
// @ts-expect-error -- jsdom ships no type declarations (no @types/jsdom here).
import { JSDOM } from "jsdom";

// Reads an .xlsx file back the way a spreadsheet program does: unzips it,
// decodes every part as strict UTF-8, parses it with a real XML parser and
// follows the package relationships from _rels/.rels to the worksheets.
// Reading throws when a part is not well-formed XML, when a relationship or
// style index points nowhere, or when rows or cells are out of order. Used by
// the tests of src/lib/xlsx and of the exports built on it.

export const NS = {
  main: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  rel: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  packageRel: "http://schemas.openxmlformats.org/package/2006/relationships",
  contentTypes: "http://schemas.openxmlformats.org/package/2006/content-types",
} as const;

const { DOMParser } = (new JSDOM() as { window: typeof globalThis }).window;
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Parses XML strictly; throws with the parser's message if malformed. */
export function parseXml(xml: string): Document {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const error = doc.getElementsByTagName("parsererror")[0];
  if (error) throw new Error(`Malformed XML: ${error.textContent}`);
  return doc;
}

/** Decodes Excel's `_xHHHH_` escapes in cell text, as Excel shows the text. */
export function decodeExcelText(text: string): string {
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}

/** The elements named `name` in the SpreadsheetML namespace below `node`. */
export function elements(node: Document | Element, name: string): Element[] {
  return [...node.getElementsByTagNameNS(NS.main, name)];
}

/** The direct child elements of `parent`, by local name. */
export function childNames(parent: Element): string[] {
  return [...parent.children].map((child) => child.localName);
}

/** "AA" → 27 */
export function columnNumber(letters: string): number {
  return [...letters].reduce(
    (number, letter) => number * 26 + letter.charCodeAt(0) - 64,
    0,
  );
}

/** "AA12" → { row: 12, column: 27 } */
export function parseRef(ref: string): { row: number; column: number } {
  const match = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!match) throw new Error(`Not a cell reference: ${ref}`);
  return { row: Number(match[2]), column: columnNumber(match[1]) };
}

// ECMA-376 Part 1, 18.8.30: the number formats Excel knows by id.
const BUILT_IN_NUM_FMTS: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
};

export type ResolvedStyle = {
  bold: boolean;
  fontSize: number;
  fontName: string | null;
  /** ARGB of a solid fill, or null. */
  fill: string | null;
  border: {
    left: string | null;
    right: string | null;
    top: string | null;
    bottom: string | null;
  };
  numFmt: string;
  horizontal: string | null;
  vertical: string | null;
};

export type ReadCell = {
  ref: string;
  kind: "string" | "number" | "formula" | "empty";
  /** Text as Excel shows it, the number, a formula's cached result, or null. */
  value: string | number | null;
  formula: string | null;
  /** The `s` attribute (cellXfs index), 0 when absent. */
  styleIndex: number;
  style: ResolvedStyle;
};

export type ReadSheet = {
  name: string;
  sheetId: string;
  path: string;
  /** The worksheet part as written. */
  xml: string;
  doc: Document;
  dimension: string | null;
  /** Row numbers with a `<row>` element, in file order. */
  rows: number[];
  /** Cell references in file order. */
  refs: string[];
  cell(ref: string): ReadCell | undefined;
  merges: string[];
  /** Column number → width, from `<cols>`. */
  columnWidths: Map<number, number>;
};

export type SharedString = { raw: string; text: string; preserve: boolean };

export type ReadWorkbook = {
  /** Zip entry names in file order. */
  entries: string[];
  /** Part path → XML text. */
  parts: Map<string, string>;
  /** Part path → parsed document (every part parses). */
  docs: Map<string, Document>;
  contentTypes: {
    defaults: Map<string, string>;
    overrides: Map<string, string>;
  };
  workbookPath: string;
  /** Relationship type (last URL segment) → part path, for the workbook. */
  workbookRelTargets: Map<string, string[]>;
  sheets: ReadSheet[];
  sharedStrings: { count: number; uniqueCount: number; items: SharedString[] };
  cellXfsCount: number;
  styleOf(index: number): ResolvedStyle;
};

function attr(element: Element, name: string): string | null {
  return element.getAttribute(name);
}

function requireAttr(element: Element, name: string): string {
  const value = element.getAttribute(name);
  if (value === null) {
    throw new Error(`<${element.localName}> lacks the ${name} attribute.`);
  }
  return value;
}

/** Resolves a relationship target relative to the part that owns the rels. */
function resolveTarget(ownerPath: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const base = ownerPath.includes("/")
    ? ownerPath.slice(0, ownerPath.lastIndexOf("/") + 1)
    : "";
  return base + target;
}

function relsPathOf(partPath: string): string {
  const slash = partPath.lastIndexOf("/");
  return `${partPath.slice(0, slash + 1)}_rels/${partPath.slice(slash + 1)}.rels`;
}

function readRelationships(
  docs: Map<string, Document>,
  ownerPath: string,
): { id: string; type: string; path: string }[] {
  const relsPath = ownerPath === "" ? "_rels/.rels" : relsPathOf(ownerPath);
  const doc = docs.get(relsPath);
  if (!doc) throw new Error(`Missing relationships part ${relsPath}.`);
  return [...doc.getElementsByTagNameNS(NS.packageRel, "Relationship")].map(
    (rel) => {
      const path = resolveTarget(ownerPath, requireAttr(rel, "Target"));
      if (!docs.has(path)) {
        throw new Error(`${relsPath} points at the missing part ${path}.`);
      }
      return {
        id: requireAttr(rel, "Id"),
        type: requireAttr(rel, "Type").split("/").at(-1)!,
        path,
      };
    },
  );
}

function readStyles(doc: Document) {
  const sheet = doc.documentElement;
  const list = (name: string) => {
    const container = elements(sheet, name)[0];
    if (!container) throw new Error(`styles.xml lacks <${name}>.`);
    const items = [...container.children];
    if (Number(attr(container, "count")) !== items.length) {
      throw new Error(`<${name} count> does not match its children.`);
    }
    return items;
  };
  const fonts = list("fonts");
  const fills = list("fills");
  const borders = list("borders");
  const xfs = list("cellXfs");
  const customNumFmts = new Map<number, string>(
    elements(sheet, "numFmt").map((numFmt) => [
      Number(requireAttr(numFmt, "numFmtId")),
      requireAttr(numFmt, "formatCode"),
    ]),
  );

  const at = <T>(items: T[], index: string | null, what: string): T => {
    const item = items[Number(index ?? "0")];
    if (item === undefined) throw new Error(`Dangling ${what} ${index}.`);
    return item;
  };

  const styleOf = (index: number): ResolvedStyle => {
    const xf = at(xfs, String(index), "cellXfs index");
    const font = at(fonts, attr(xf, "fontId"), "fontId");
    const fill = at(fills, attr(xf, "fillId"), "fillId");
    const border = at(borders, attr(xf, "borderId"), "borderId");
    const numFmtId = Number(attr(xf, "numFmtId") ?? "0");
    const numFmt = customNumFmts.get(numFmtId) ?? BUILT_IN_NUM_FMTS[numFmtId];
    if (numFmt === undefined) throw new Error(`Dangling numFmtId ${numFmtId}.`);
    const pattern = elements(fill, "patternFill")[0];
    const side = (name: string) => {
      const element = elements(border, name)[0];
      return element ? attr(element, "style") : null;
    };
    const alignment = elements(xf, "alignment")[0];
    return {
      bold: elements(font, "b").length > 0,
      fontSize: Number(attr(elements(font, "sz")[0], "val")),
      fontName: elements(font, "name")[0]
        ? attr(elements(font, "name")[0], "val")
        : null,
      fill:
        attr(pattern, "patternType") === "solid"
          ? attr(elements(pattern, "fgColor")[0], "rgb")
          : null,
      border: {
        left: side("left"),
        right: side("right"),
        top: side("top"),
        bottom: side("bottom"),
      },
      numFmt,
      horizontal: alignment ? attr(alignment, "horizontal") : null,
      vertical: alignment ? attr(alignment, "vertical") : null,
    };
  };
  return { styleOf, cellXfsCount: xfs.length };
}

function readSharedStrings(doc: Document) {
  const sst = doc.documentElement;
  const items = elements(sst, "si").map((si) => {
    const t = elements(si, "t")[0];
    const raw = t.textContent ?? "";
    return {
      raw,
      text: decodeExcelText(raw),
      preserve: t.getAttribute("xml:space") === "preserve",
    };
  });
  return {
    count: Number(requireAttr(sst, "count")),
    uniqueCount: Number(requireAttr(sst, "uniqueCount")),
    items,
  };
}

function readSheet(
  name: string,
  sheetId: string,
  path: string,
  xml: string,
  doc: Document,
  strings: SharedString[],
  styleOf: (index: number) => ResolvedStyle,
): ReadSheet {
  const cells = new Map<string, ReadCell>();
  const rows: number[] = [];
  const refs: string[] = [];
  for (const row of elements(doc, "row")) {
    const rowNumber = Number(requireAttr(row, "r"));
    if (rows.length > 0 && rowNumber <= rows.at(-1)!) {
      throw new Error(`Row ${rowNumber} is out of order.`);
    }
    rows.push(rowNumber);
    let lastColumn = 0;
    for (const c of elements(row, "c")) {
      const ref = requireAttr(c, "r");
      const { row: cellRow, column } = parseRef(ref);
      if (cellRow !== rowNumber || column <= lastColumn) {
        throw new Error(`Cell ${ref} is out of order in row ${rowNumber}.`);
      }
      lastColumn = column;
      refs.push(ref);
      const styleIndex = Number(attr(c, "s") ?? "0");
      const v = elements(c, "v")[0]?.textContent ?? null;
      const f = elements(c, "f")[0]?.textContent ?? null;
      let kind: ReadCell["kind"];
      let value: ReadCell["value"];
      if (f !== null) {
        kind = "formula";
        value = v === null ? null : Number(v);
      } else if (attr(c, "t") === "s") {
        kind = "string";
        const item = strings[Number(v)];
        if (item === undefined) throw new Error(`Dangling string in ${ref}.`);
        value = item.text;
      } else if (v !== null) {
        kind = "number";
        value = Number(v);
      } else {
        kind = "empty";
        value = null;
      }
      cells.set(ref, {
        ref,
        kind,
        value,
        formula: f,
        styleIndex,
        style: styleOf(styleIndex),
      });
    }
  }
  const dimension = elements(doc, "dimension")[0];
  const columnWidths = new Map<number, number>();
  for (const col of elements(doc, "col")) {
    const min = Number(requireAttr(col, "min"));
    const max = Number(requireAttr(col, "max"));
    for (let column = min; column <= max; column += 1) {
      columnWidths.set(column, Number(requireAttr(col, "width")));
    }
  }
  return {
    name,
    sheetId,
    path,
    xml,
    doc,
    dimension: dimension ? attr(dimension, "ref") : null,
    rows,
    refs,
    cell: (ref) => cells.get(ref),
    merges: elements(doc, "mergeCell").map((m) => requireAttr(m, "ref")),
    columnWidths,
  };
}

/** Reads an .xlsx file; see the comment at the top of this file. */
export function readXlsx(bytes: Uint8Array): ReadWorkbook {
  const files = unzipSync(bytes);
  const entries = Object.keys(files);
  const parts = new Map(
    entries.map((path) => [path, utf8.decode(files[path])] as const),
  );
  const docs = new Map(
    [...parts].map(([path, xml]) => {
      try {
        return [path, parseXml(xml)] as const;
      } catch (error) {
        throw new Error(`${path}: ${(error as Error).message}`);
      }
    }),
  );

  const typesDoc = docs.get("[Content_Types].xml");
  if (!typesDoc) throw new Error("Missing [Content_Types].xml.");
  const contentTypes = {
    defaults: new Map(
      [...typesDoc.getElementsByTagNameNS(NS.contentTypes, "Default")].map(
        (d) => [requireAttr(d, "Extension"), requireAttr(d, "ContentType")],
      ),
    ),
    overrides: new Map(
      [...typesDoc.getElementsByTagNameNS(NS.contentTypes, "Override")].map(
        (o) => [requireAttr(o, "PartName"), requireAttr(o, "ContentType")],
      ),
    ),
  };

  const officeDocument = readRelationships(docs, "").find(
    (rel) => rel.type === "officeDocument",
  );
  if (!officeDocument) throw new Error("No officeDocument relationship.");
  const workbookPath = officeDocument.path;
  const workbookRels = readRelationships(docs, workbookPath);
  const workbookRelTargets = new Map<string, string[]>();
  for (const rel of workbookRels) {
    workbookRelTargets.set(rel.type, [
      ...(workbookRelTargets.get(rel.type) ?? []),
      rel.path,
    ]);
  }
  const single = (type: string) => {
    const [path, ...more] = workbookRelTargets.get(type) ?? [];
    if (!path || more.length > 0) throw new Error(`Need one ${type} part.`);
    return docs.get(path)!;
  };
  const { styleOf, cellXfsCount } = readStyles(single("styles"));
  const sharedStrings = readSharedStrings(single("sharedStrings"));

  const sheets = elements(docs.get(workbookPath)!, "sheet").map((sheet) => {
    const id = sheet.getAttributeNS(NS.rel, "id");
    const rel = workbookRels.find((r) => r.id === id);
    if (!rel || rel.type !== "worksheet") {
      throw new Error(`Sheet r:id ${id} is not a worksheet relationship.`);
    }
    return readSheet(
      requireAttr(sheet, "name"),
      requireAttr(sheet, "sheetId"),
      rel.path,
      parts.get(rel.path)!,
      docs.get(rel.path)!,
      sharedStrings.items,
      styleOf,
    );
  });

  return {
    entries,
    parts,
    docs,
    contentTypes,
    workbookPath,
    workbookRelTargets,
    sheets,
    sharedStrings,
    cellXfsCount,
    styleOf,
  };
}
