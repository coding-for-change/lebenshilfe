import { afterEach, describe, expect, it, vi } from "vitest";
import { childNames, elements, readXlsx } from "../../../tests/xlsx";
import { NON_BERLIN_TIME_ZONES, runInTimeZone } from "../../../tests/time-zone";
import { Workbook, type Worksheet } from "./index";

const SPREADSHEETML = "application/vnd.openxmlformats-officedocument";

/** Builds a workbook with one sheet "Tabelle", writes it and reads it back. */
function writeSheet(build: (sheet: Worksheet) => void) {
  const workbook = new Workbook();
  build(workbook.addWorksheet("Tabelle"));
  const read = readXlsx(workbook.toXlsx());
  return { ...read, sheet: read.sheets[0] };
}

/** The `<c>` element of a cell, exactly as written. */
function rawCell(sheet: { xml: string }, ref: string): string | undefined {
  return new RegExp(`<c r="${ref}"(?: [^>]*?)?(?:/>|>.*?</c>)`).exec(
    sheet.xml,
  )?.[0];
}

describe("Workbook package", () => {
  function twoSheets() {
    const workbook = new Workbook();
    workbook.addWorksheet("Erste").setCell(1, 1, "a");
    workbook.addWorksheet("Zweite").setCell(1, 1, 1);
    return readXlsx(workbook.toXlsx());
  }

  it("writes the parts of an .xlsx, [Content_Types].xml first, each well-formed UTF-8 XML", () => {
    // readXlsx parses every part strictly and throws otherwise.
    expect(twoSheets().entries).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/sharedStrings.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);
  });

  it("declares the content type of every part", () => {
    const { contentTypes, entries } = twoSheets();
    expect(Object.fromEntries(contentTypes.defaults)).toEqual({
      rels: "application/vnd.openxmlformats-package.relationships+xml",
      xml: "application/xml",
    });
    expect(Object.fromEntries(contentTypes.overrides)).toEqual({
      "/xl/workbook.xml": `${SPREADSHEETML}.spreadsheetml.sheet.main+xml`,
      "/xl/styles.xml": `${SPREADSHEETML}.spreadsheetml.styles+xml`,
      "/xl/sharedStrings.xml": `${SPREADSHEETML}.spreadsheetml.sharedStrings+xml`,
      "/xl/worksheets/sheet1.xml": `${SPREADSHEETML}.spreadsheetml.worksheet+xml`,
      "/xl/worksheets/sheet2.xml": `${SPREADSHEETML}.spreadsheetml.worksheet+xml`,
    });
    // Every override names a part that exists.
    for (const partName of contentTypes.overrides.keys()) {
      expect(entries).toContain(partName.slice(1));
    }
  });

  it("links workbook, styles, shared strings and sheets through relationships", () => {
    // readXlsx follows the relationships and throws on a dangling target.
    const read = twoSheets();
    expect(read.workbookPath).toBe("xl/workbook.xml");
    expect(Object.fromEntries(read.workbookRelTargets)).toEqual({
      styles: ["xl/styles.xml"],
      sharedStrings: ["xl/sharedStrings.xml"],
      worksheet: ["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"],
    });
    expect(read.sheets.map((sheet) => [sheet.name, sheet.path])).toEqual([
      ["Erste", "xl/worksheets/sheet1.xml"],
      ["Zweite", "xl/worksheets/sheet2.xml"],
    ]);
    const relIds = [
      ...read.docs
        .get("xl/_rels/workbook.xml.rels")!
        .getElementsByTagName("Relationship"),
    ].map((rel) => rel.getAttribute("Id"));
    expect(relIds).toEqual(["rId1", "rId2", "rId3", "rId4"]);
  });

  it("asks Excel to recalculate formulas on opening", () => {
    const calcPr = elements(twoSheets().docs.get("xl/workbook.xml")!, "calcPr");
    expect(calcPr.map((element) => element.getAttribute("calcId"))).toEqual([
      "171027",
    ]);
  });

  it("refuses to write a workbook without worksheets", () => {
    expect(() => new Workbook().toXlsx()).toThrow(
      "A workbook needs at least one worksheet.",
    );
  });
});

describe("worksheet names", () => {
  it("numbers the sheets in the order they were added", () => {
    const workbook = new Workbook();
    for (const name of ["Jan 26", "Feb 26", "Mrz 26"]) {
      workbook.addWorksheet(name).setCell(1, 1, name);
    }
    const { sheets } = readXlsx(workbook.toXlsx());
    expect(sheets.map((sheet) => [sheet.name, sheet.sheetId])).toEqual([
      ["Jan 26", "1"],
      ["Feb 26", "2"],
      ["Mrz 26", "3"],
    ]);
    expect(sheets.map((sheet) => sheet.cell("A1")?.value)).toEqual([
      "Jan 26",
      "Feb 26",
      "Mrz 26",
    ]);
  });

  it.each([
    ["XML special characters", `Q&A <1> "x"`],
    ["an apostrophe inside", "it's"],
    ["umlauts and an emoji", "Grüße 😀"],
    ["31 characters", "x".repeat(31)],
  ])("keeps a name with %s", (_, name) => {
    const workbook = new Workbook();
    expect(workbook.addWorksheet(name).name).toBe(name);
    expect(readXlsx(workbook.toXlsx()).sheets[0].name).toBe(name);
  });

  it.each([
    ["an empty name", ""],
    ["32 characters", "x".repeat(32)],
    ...["[", "]", ":", "*", "?", "/", "\\"].map((char) => [
      `"${char}"`,
      `a${char}b`,
    ]),
    ["a NUL", "a\u0000b"],
    ["a tab", "a\tb"],
    ["a line feed", "a\nb"],
    ["U+001F", "a\u001Fb"],
    ["an apostrophe at the start", "'a"],
    ["an apostrophe at the end", "a'"],
  ])("rejects a name with %s", (_, name) => {
    const workbook = new Workbook();
    expect(() => workbook.addWorksheet(name)).toThrow(
      new RangeError(`Invalid worksheet name "${name}".`),
    );
    // A rejected name adds no sheet.
    expect(() => workbook.toXlsx()).toThrow(/at least one worksheet/);
  });

  it.each([
    ["Mrz 26", "MRZ 26"],
    ["Übersicht", "übersicht"],
  ])("rejects %s and %s as duplicates, ignoring case", (first, second) => {
    const workbook = new Workbook();
    workbook.addWorksheet(first);
    expect(() => workbook.addWorksheet(second)).toThrow(
      new RangeError(`Duplicate worksheet name "${second}".`),
    );
  });

  // Not rejected (they are not control characters), but XML cannot carry them:
  // the name is written with them dropped or replaced and stays well-formed.
  it.each([
    ["a lone surrogate", "Mrz\uD800", "Mrz�"],
    ["U+FFFF", "Mrz￿", "Mrz"],
  ])("writes a name with %s as well-formed XML", (_, name, written) => {
    const workbook = new Workbook();
    workbook.addWorksheet(name);
    expect(readXlsx(workbook.toXlsx()).sheets[0].name).toBe(written);
  });
});

describe("cell values", () => {
  it("writes a string as a shared string", () => {
    const { sheet, sharedStrings } = writeSheet((s) =>
      s.setCell(1, 1, "Hallo"),
    );
    expect(rawCell(sheet, "A1")).toBe('<c r="A1" t="s"><v>0</v></c>');
    expect(sharedStrings.items.map((item) => item.text)).toEqual(["Hallo"]);
    expect(sheet.cell("A1")).toMatchObject({ kind: "string", value: "Hallo" });
  });

  it.each([
    [0, "0"],
    [-0, "0"],
    [1, "1"],
    [-1, "-1"],
    [4.5, "4.5"],
    [-3.75, "-3.75"],
    [0.1 + 0.2, "0.30000000000000004"],
    [1 / 3, "0.3333333333333333"],
    [Number.MAX_SAFE_INTEGER, "9007199254740991"],
    [1e21, "1e+21"],
    [-1e-7, "-1e-7"],
    [5e-324, "5e-324"],
    [Number.MAX_VALUE, "1.7976931348623157e+308"],
  ])(
    "writes the number %s as <v>%s</v>, which reads back exactly",
    (value, text) => {
      const { sheet } = writeSheet((s) => s.setCell(1, 1, value));
      expect(rawCell(sheet, "A1")).toBe(`<c r="A1"><v>${text}</v></c>`);
      expect(sheet.cell("A1")).toMatchObject({ kind: "number" });
      expect(sheet.cell("A1")?.value).toBe(value === 0 ? 0 : value);
    },
  );

  // setCell accepts them; writing the file fails rather than writing a value
  // Excel cannot read.
  it.each([NaN, Infinity, -Infinity])(
    "refuses to write the number %s, as a value or as a formula result",
    (value) => {
      const asValue = new Workbook();
      asValue.addWorksheet("A").setCell(1, 1, value);
      expect(() => asValue.toXlsx()).toThrow(
        new RangeError(`Cannot write the number ${value} to a cell.`),
      );
      const asResult = new Workbook();
      asResult
        .addWorksheet("A")
        .setCell(1, 1, { formula: "1/0", result: value });
      expect(() => asResult.toXlsx()).toThrow(RangeError);
    },
  );

  it("writes a formula without the = and with its cached result", () => {
    const { sheet } = writeSheet((s) => {
      s.setCell(1, 1, 1);
      s.setCell(2, 1, 2);
      s.setCell(3, 1, { formula: "SUM(A1:A2)", result: 3 });
    });
    expect(rawCell(sheet, "A3")).toBe(
      '<c r="A3"><f>SUM(A1:A2)</f><v>3</v></c>',
    );
    expect(sheet.cell("A3")).toMatchObject({
      kind: "formula",
      formula: "SUM(A1:A2)",
      value: 3,
    });
  });

  it("writes a cached result of 0", () => {
    const { sheet } = writeSheet((s) =>
      s.setCell(1, 1, { formula: "A2-A2", result: 0 }),
    );
    expect(rawCell(sheet, "A1")).toBe('<c r="A1"><f>A2-A2</f><v>0</v></c>');
  });

  it("writes a formula without a result as a formula only", () => {
    const { sheet } = writeSheet((s) => s.setCell(1, 1, { formula: "NOW()" }));
    expect(rawCell(sheet, "A1")).toBe('<c r="A1"><f>NOW()</f></c>');
    expect(sheet.cell("A1")).toMatchObject({ kind: "formula", value: null });
  });

  it("escapes XML special characters in a formula", () => {
    const formula = 'IF(A1<>"",A1&" & mehr",">")';
    const { sheet } = writeSheet((s) => s.setCell(1, 2, { formula }));
    expect(sheet.cell("B1")?.formula).toBe(formula);
  });

  it("writes an empty, unstyled cell not at all", () => {
    const { sheet } = writeSheet((s) => {
      s.setCell(1, 1, "a");
      s.setCell(2, 1, null);
      s.setCell(2, 2, null, {});
    });
    expect(sheet.rows).toEqual([1]);
    expect(sheet.refs).toEqual(["A1"]);
    expect(sheet.dimension).toBe("A1:A1");
  });

  it("writes an empty, styled cell with its style only", () => {
    const { sheet } = writeSheet((s) =>
      s.setCell(2, 2, null, { font: { bold: true } }),
    );
    expect(rawCell(sheet, "B2")).toBe('<c r="B2" s="1"/>');
    expect(sheet.cell("B2")).toMatchObject({ kind: "empty", value: null });
    expect(sheet.cell("B2")?.style.bold).toBe(true);
  });

  it("has no boolean or date cells: the type rejects them, and writing fails", () => {
    for (const value of [true, new Date(Date.UTC(2026, 2, 1))]) {
      const workbook = new Workbook();
      // @ts-expect-error booleans and dates are not cell values
      workbook.addWorksheet("A").setCell(1, 1, value);
      expect(() => workbook.toXlsx()).toThrow(TypeError);
    }
  });

  it("replaces the earlier value and style of a cell", () => {
    const { sheet, sharedStrings } = writeSheet((s) => {
      s.setCell(1, 1, "alt", { font: { bold: true } });
      s.setCell(1, 1, 42);
    });
    expect(rawCell(sheet, "A1")).toBe('<c r="A1"><v>42</v></c>');
    expect(sharedStrings.items).toEqual([]);
  });

  it("writes rows and cells in ascending order, whatever the order they were set in", () => {
    const { sheet } = writeSheet((s) => {
      s.setCell(10, 1, "A10");
      s.setCell(2, 27, "AA2");
      s.setCell(2, 2, "B2");
      s.setCell(1, 1, "A1");
      s.setCell(2, 1, "A2");
    });
    // readXlsx also throws on rows or cells out of order.
    expect(sheet.rows).toEqual([1, 2, 10]);
    expect(sheet.refs).toEqual(["A1", "A2", "B2", "AA2", "A10"]);
    for (const ref of sheet.refs) expect(sheet.cell(ref)?.value).toBe(ref);
  });

  it("spans the dimension over the written cells", () => {
    const { sheet } = writeSheet((s) => {
      s.setCell(3, 3, 1);
      s.setCell(2, 4, 1);
      s.setCell(5, 2, 1);
    });
    expect(sheet.dimension).toBe("B2:D5");
  });

  it("writes the last cell of the sheet", () => {
    const { sheet } = writeSheet((s) => s.setCell(1_048_576, 16_384, "Ende"));
    expect(sheet.cell("XFD1048576")?.value).toBe("Ende");
    expect(sheet.dimension).toBe("XFD1048576:XFD1048576");
  });

  it.each([
    [0, 1],
    [1, 0],
    [1.5, 1],
    [1_048_577, 1],
    [1, 16_385],
  ])("rejects a cell at row %s, column %s", (row, column) => {
    const sheet = new Workbook().addWorksheet("A");
    expect(() => sheet.setCell(row, column, "x")).toThrow(RangeError);
  });

  it("writes an empty sheet with dimension A1 and no rows", () => {
    const { sheet, sharedStrings } = writeSheet(() => {});
    expect(sheet.dimension).toBe("A1");
    expect(sheet.rows).toEqual([]);
    expect(elements(sheet.doc, "sheetData")).toHaveLength(1);
    expect(sharedStrings).toEqual({ count: 0, uniqueCount: 0, items: [] });
  });
});

describe("shared strings", () => {
  it("stores each distinct string once, in the order the cells are written", () => {
    const workbook = new Workbook();
    const first = workbook.addWorksheet("Eins");
    // Set out of order: the table follows the written order (row by row).
    first.setCell(2, 1, "b");
    first.setCell(1, 2, "a");
    first.setCell(1, 1, "b");
    first.setCell(3, 1, "B");
    first.setCell(3, 2, "b ");
    workbook.addWorksheet("Zwei").setCell(1, 1, "a");
    const { sharedStrings, sheets } = readXlsx(workbook.toXlsx());

    expect(sharedStrings.items.map((item) => item.text)).toEqual([
      "b",
      "a",
      "B",
      "b ",
    ]);
    expect(sharedStrings.count).toBe(6);
    expect(sharedStrings.uniqueCount).toBe(4);
    expect(rawCell(sheets[0], "A1")).toBe('<c r="A1" t="s"><v>0</v></c>');
    expect(rawCell(sheets[0], "A2")).toBe('<c r="A2" t="s"><v>0</v></c>');
    expect(rawCell(sheets[1], "A1")).toBe('<c r="A1" t="s"><v>1</v></c>');
  });

  it.each([
    ["leading space", " a", true],
    ["trailing space", "a ", true],
    ["only spaces", "   ", true],
    ["a tab", "a\tb", true],
    ["a line feed", "Zeile 1\nZeile 2", true],
    ["CRLF", "Zeile 1\r\nZeile 2", true],
    // Regression: a lone CR is written as LF too, so it needs the same.
    ["a lone CR", "Zeile 1\rZeile 2", true],
    ["inner spaces only", "a  b", false],
    ["no whitespace", "ab", false],
  ])(
    "marks text with %s as space-preserving only when needed",
    (_, text, preserve) => {
      const { sheet, sharedStrings } = writeSheet((s) => s.setCell(1, 1, text));
      expect(sharedStrings.items[0].preserve).toBe(preserve);
      expect(sheet.cell("A1")?.value).toBe(text.replace(/\r\n?/g, "\n"));
    },
  );

  it("writes a literal _xHHHH_ so that Excel shows it unchanged", () => {
    const { sheet, sharedStrings } = writeSheet((s) =>
      s.setCell(1, 1, "Code _x0041_"),
    );
    expect(sharedStrings.items[0].raw).toBe("Code _x005F_x0041_");
    expect(sheet.cell("A1")?.value).toBe("Code _x0041_");
  });

  it.each([
    ["XML special characters", `<b>"Q&A"</b> it's`, `<b>"Q&A"</b> it's`],
    ["umlauts, emoji, CJK and RTL", "Grüße 😀 日本 שלום", "Grüße 😀 日本 שלום"],
    ["a control character", "a\u0007b", "ab"],
    ["a lone surrogate", "a\uDC00b", "a�b"],
    ["U+FFFE", "a￾b", "ab"],
  ])("writes text with %s as well-formed XML", (_, text, shown) => {
    const { sheet } = writeSheet((s) => s.setCell(1, 1, text));
    expect(sheet.cell("A1")?.value).toBe(shown);
  });

  it("writes an empty string as a string cell with empty text", () => {
    const { sheet } = writeSheet((s) => s.setCell(1, 1, ""));
    expect(sheet.cell("A1")).toMatchObject({ kind: "string", value: "" });
  });
});

// Excel holds at most 32,767 characters in a cell. Longer text is cut and ends
// with a marker, so readers see that something is missing.
describe("text over Excel's cell limit", () => {
  const MARKER = "… (gekürzt)";
  // What is left of a cut text before the marker: 32,767 − 11 code units.
  const KEPT = 32_756;
  const lorem = (length: number) =>
    "Lorem ipsum ".repeat(Math.ceil(length / 12)).slice(0, length);

  it("writes text of exactly 32,767 characters in full", () => {
    const text = lorem(32_767);
    const { sheet } = writeSheet((s) => s.setCell(1, 1, text));
    expect(sheet.cell("A1")?.value).toBe(text);
  });

  it.each([
    ["one character", 32_768],
    ["far", 48_000],
  ])(
    "cuts text %s over the limit to 32,767 characters that end with the marker",
    (_, length) => {
      const text = lorem(length);
      const { sheet } = writeSheet((s) => s.setCell(1, 1, text));
      const shown = sheet.cell("A1")?.value;
      expect(shown).toHaveLength(32_767);
      expect(shown).toBe(`${text.slice(0, KEPT)}${MARKER}`);
    },
  );

  it("cuts before an emoji that would be split, so no half of it is written", () => {
    // The emoji's first UTF-16 code unit is the last one that would fit.
    const text = `${lorem(KEPT - 1)}😀${lorem(100)}`;
    const { sheet } = writeSheet((s) => s.setCell(1, 1, text));
    // Half an emoji would come back as U+FFFD.
    expect(sheet.cell("A1")?.value).toBe(`${lorem(KEPT - 1)}${MARKER}`);
  });

  it("counts the text, not its escaped XML", () => {
    // Every character here needs an entity in the XML.
    const atLimit = '&<"'.repeat(10_922) + "&";
    const overLimit = `${atLimit}<"&`;
    const { sheet, parts, sharedStrings } = writeSheet((s) => {
      s.setCell(1, 1, atLimit);
      s.setCell(2, 1, overLimit);
    });
    expect(atLimit).toHaveLength(32_767);
    expect(sheet.cell("A1")?.value).toBe(atLimit);
    const cut = sheet.cell("A2")?.value;
    expect(cut).toHaveLength(32_767);
    expect(cut).toBe(`${overLimit.slice(0, KEPT)}${MARKER}`);
    // The cut falls between characters of the text, after `&<` and before
    // the next `"`, so every entity in the XML stays whole.
    const tail = `&amp;&lt;${MARKER}</t></si></sst>`;
    expect(parts.get("xl/sharedStrings.xml")!.slice(-tail.length)).toBe(tail);
    expect(sharedStrings.items).toHaveLength(2);
  });

  it("stores texts that differ only after the cut as one shared string", () => {
    const start = lorem(KEPT);
    const { sheet, sharedStrings } = writeSheet((s) => {
      s.setCell(1, 1, `${start}${" Ende A".repeat(10)}`);
      s.setCell(2, 1, `${start}${" Ende B".repeat(10)}`);
    });
    expect(sharedStrings.items.map((item) => item.text)).toEqual([
      `${start}${MARKER}`,
    ]);
    expect(sheet.cell("A2")?.value).toBe(`${start}${MARKER}`);
  });
});

describe("column widths, merged cells and page layout", () => {
  it("writes column widths in column order; the last width set wins", () => {
    const { sheet } = writeSheet((s) => {
      s.setColumnWidth(3, 20);
      s.setColumnWidth(1, 8.43);
      s.setColumnWidth(27, 0);
      s.setColumnWidth(3, 255);
    });
    const cols = elements(sheet.doc, "col").map((col) =>
      Object.fromEntries(
        [...col.attributes].map((a) => [a.name, a.value] as const),
      ),
    );
    expect(cols).toEqual([
      { min: "1", max: "1", width: "8.43", customWidth: "1" },
      { min: "3", max: "3", width: "255", customWidth: "1" },
      { min: "27", max: "27", width: "0", customWidth: "1" },
    ]);
  });

  it("writes no <cols> without widths", () => {
    const { sheet } = writeSheet((s) => s.setCell(1, 1, 1));
    expect(elements(sheet.doc, "cols")).toEqual([]);
  });

  it.each([-1, 255.5, 256, NaN])("rejects the column width %s", (width) => {
    const sheet = new Workbook().addWorksheet("A");
    expect(() => sheet.setColumnWidth(1, width)).toThrow(
      new RangeError(`Invalid column width ${width}.`),
    );
  });

  it.each([0, 16_385])("rejects a width for column %s", (column) => {
    const sheet = new Workbook().addWorksheet("A");
    expect(() => sheet.setColumnWidth(column, 10)).toThrow(RangeError);
  });

  it("writes merged ranges in the order they were added", () => {
    const { sheet } = writeSheet((s) => {
      s.mergeCells(1, 1, 1, 2);
      s.mergeCells(1, 3, 1, 6);
      s.mergeCells(3, 1, 5, 1);
    });
    expect(sheet.merges).toEqual(["A1:B1", "C1:F1", "A3:A5"]);
    expect(elements(sheet.doc, "mergeCells")[0].getAttribute("count")).toBe(
      "3",
    );
  });

  it("writes no <mergeCells> without merges", () => {
    const { sheet } = writeSheet((s) => s.setCell(1, 1, 1));
    expect(elements(sheet.doc, "mergeCells")).toEqual([]);
  });

  it.each([
    ["a single cell", [2, 2, 2, 2]],
    ["a range upside down", [3, 1, 2, 1]],
    ["a range right to left", [1, 3, 1, 2]],
  ] as const)("rejects merging %s", (_, [top, left, bottom, right]) => {
    const sheet = new Workbook().addWorksheet("A");
    expect(() => sheet.mergeCells(top, left, bottom, right)).toThrow(
      new RangeError("A merged range needs at least two cells."),
    );
  });

  it("rejects a merged range outside the sheet", () => {
    const sheet = new Workbook().addWorksheet("A");
    expect(() => sheet.mergeCells(0, 1, 1, 2)).toThrow(RangeError);
    expect(() => sheet.mergeCells(1, 1, 1, 16_385)).toThrow(RangeError);
  });

  it.each([
    ["the same range", [2, 2, 3, 3]],
    ["a range sharing the bottom-right corner", [3, 3, 4, 4]],
    ["a range sharing the top-left corner", [1, 1, 2, 2]],
    ["a range inside", [2, 2, 2, 3]],
    ["a range around", [1, 1, 5, 5]],
  ] as const)(
    "rejects merging %s as an overlap",
    (_, [top, left, bottom, right]) => {
      const sheet = new Workbook().addWorksheet("A");
      sheet.mergeCells(2, 2, 3, 3);
      expect(() => sheet.mergeCells(top, left, bottom, right)).toThrow(
        new RangeError("Merged ranges must not overlap."),
      );
    },
  );

  it("accepts ranges that touch without overlapping", () => {
    const { sheet } = writeSheet((s) => {
      s.mergeCells(2, 2, 3, 3);
      s.mergeCells(2, 4, 3, 5);
      s.mergeCells(4, 2, 4, 3);
    });
    expect(sheet.merges).toEqual(["B2:C3", "D2:E3", "B4:C4"]);
  });

  it("gives every cell of a merged range the top-left cell's style, but not its value", () => {
    const { sheet } = writeSheet((s) => {
      // Merging first and setting the cell after is the same.
      s.mergeCells(1, 1, 2, 3);
      s.setCell(1, 1, "Titel", {
        font: { bold: true },
        border: { bottom: "thin" },
      });
    });
    expect(sheet.refs).toEqual(["A1", "B1", "C1", "A2", "B2", "C2"]);
    const style = sheet.cell("A1")!.styleIndex;
    expect(style).not.toBe(0);
    for (const ref of ["B1", "C1", "A2", "B2", "C2"]) {
      expect(sheet.cell(ref)).toMatchObject({
        kind: "empty",
        value: null,
        styleIndex: style,
      });
    }
    expect(sheet.cell("A1")?.value).toBe("Titel");
    expect(sheet.dimension).toBe("A1:C2");
  });

  it("keeps a cell set inside a merged range as it is", () => {
    const { sheet } = writeSheet((s) => {
      s.setCell(1, 1, "Titel", { font: { bold: true } });
      s.setCell(1, 2, "versteckt");
      s.mergeCells(1, 1, 1, 3);
    });
    expect(sheet.cell("B1")).toMatchObject({
      value: "versteckt",
      styleIndex: 0,
    });
    expect(sheet.cell("C1")?.styleIndex).toBe(sheet.cell("A1")?.styleIndex);
  });

  it("adds no cells to a merged range whose top-left cell has no style", () => {
    const { sheet } = writeSheet((s) => {
      s.setCell(1, 1, "Titel");
      s.mergeCells(1, 1, 1, 3);
      s.mergeCells(5, 5, 6, 6);
    });
    expect(sheet.refs).toEqual(["A1"]);
    expect(sheet.dimension).toBe("A1:A1");
    expect(sheet.merges).toEqual(["A1:C1", "E5:F6"]);
  });

  // There is no API for row heights or page setup (orientation, paper size,
  // print area): rows get Excel's default height, pages its default margins.
  it("writes the worksheet parts in schema order, with default row height and page margins", () => {
    const { sheet } = writeSheet((s) => {
      s.setColumnWidth(1, 10);
      s.setCell(1, 1, "a");
      s.mergeCells(1, 1, 1, 2);
    });
    const worksheet = sheet.doc.documentElement;
    expect(childNames(worksheet)).toEqual([
      "dimension",
      "sheetFormatPr",
      "cols",
      "sheetData",
      "mergeCells",
      "pageMargins",
    ]);
    expect(
      elements(worksheet, "sheetFormatPr")[0].getAttribute("defaultRowHeight"),
    ).toBe("15");
    expect(elements(worksheet, "row")[0].hasAttribute("ht")).toBe(false);
    const margins = elements(worksheet, "pageMargins")[0];
    expect(
      Object.fromEntries([...margins.attributes].map((a) => [a.name, a.value])),
    ).toEqual({
      left: "0.7",
      right: "0.7",
      top: "0.75",
      bottom: "0.75",
      header: "0.3",
      footer: "0.3",
    });
  });
});

describe("determinism", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function build(): Uint8Array {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet("Mrz 26");
    sheet.setColumnWidth(2, 12);
    sheet.mergeCells(1, 1, 1, 3);
    sheet.setCell(1, 1, "Titel", { font: { bold: true }, fill: "FFD9D9D9" });
    sheet.setCell(2, 1, "Grüße 😀");
    sheet.setCell(2, 2, 4.5, { numFmt: "0.00" });
    sheet.setCell(3, 2, { formula: "SUM(B2:B2)", result: 4.5 });
    workbook.addWorksheet("Apr 26").setCell(1, 1, "Grüße 😀");
    return workbook.toXlsx();
  }

  it("writes the same bytes for the same input, whenever it runs", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-31T23:59:58Z"));
    const first = build();
    vi.setSystemTime(new Date("2031-07-15T12:00:00Z"));
    const second = build();
    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
  });

  it("writes the same bytes when the same workbook is written twice", () => {
    const workbook = new Workbook();
    workbook.addWorksheet("A").setCell(1, 1, "x", { font: { bold: true } });
    const first = workbook.toXlsx();
    expect(Buffer.from(workbook.toXlsx()).equals(Buffer.from(first))).toBe(
      true,
    );
  });

  // A zip's DOS time is local time. CI runs in UTC, where a UTC date and local
  // midnight are the same, so the test sets the time zones where they differ.
  describe.each(["Europe/Berlin", ...NON_BERLIN_TIME_ZONES])(
    "on a device set to %s",
    (timeZone) => {
      runInTimeZone(timeZone);

      it("stamps every zip entry with 1980-01-01 00:00, not the current time", () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-18T10:30:00Z"));
        const bytes = build();
        const view = new DataView(
          bytes.buffer,
          bytes.byteOffset,
          bytes.byteLength,
        );
        const stamps: [number, number][] = [];
        // Walk the local file headers (fflate writes sizes into them).
        for (let offset = 0; view.getUint32(offset, true) === 0x04034b50; ) {
          stamps.push([
            view.getUint16(offset + 10, true),
            view.getUint16(offset + 12, true),
          ]);
          const compressedSize = view.getUint32(offset + 18, true);
          const nameLength = view.getUint16(offset + 26, true);
          const extraLength = view.getUint16(offset + 28, true);
          offset += 30 + nameLength + extraLength + compressedSize;
        }
        expect(stamps).toHaveLength(readXlsx(bytes).entries.length);
        // DOS time 0 = 00:00:00; DOS date (0 << 9) | (1 << 5) | 1 = 1980-01-01.
        for (const [time, date] of stamps) {
          expect([time, date]).toEqual([0, 0x21]);
        }
      });
    },
  );
});
