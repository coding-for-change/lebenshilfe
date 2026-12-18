import { describe, expect, it } from "vitest";
import { childNames, elements, parseXml, readXlsx } from "../../../tests/xlsx";
import { Workbook } from "./index";
import { StyleTable, type BorderStyle, type CellStyle } from "./styles";

/** styles.xml of a table, parsed (throws if malformed). */
function stylesheet(table: StyleTable): Element {
  return parseXml(table.toXml()).documentElement;
}

/** The attributes of an element as an object. */
function attributes(element: Element): Record<string, string> {
  return Object.fromEntries(
    [...element.attributes].map((a) => [a.name, a.value] as const),
  );
}

/** The `<xf>` of cellXfs at `index`. */
function cellXf(table: StyleTable, index: number): Element {
  return [...elements(stylesheet(table), "cellXfs")[0].children][index];
}

/** The children of a styles.xml list (fonts, fills, …) as XML strings. */
function listItems(table: StyleTable, list: string): string[] {
  const container = elements(stylesheet(table), list)[0];
  expect(container.getAttribute("count")).toBe(
    String(container.children.length),
  );
  return [...container.children].map((child) =>
    // Serialised without the inherited namespace, for readable assertions.
    child.outerHTML.replace(/ xmlns="[^"]*"/g, ""),
  );
}

describe("StyleTable defaults", () => {
  it("writes the default stylesheet Excel needs", () => {
    const table = new StyleTable();
    const root = stylesheet(table);
    expect(childNames(root)).toEqual([
      "fonts",
      "fills",
      "borders",
      "cellStyleXfs",
      "cellXfs",
      "cellStyles",
    ]);
    expect(listItems(table, "fonts")).toEqual([
      '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>',
    ]);
    // Fill 0 and 1 are reserved by Excel and must be exactly these.
    expect(listItems(table, "fills")).toEqual([
      '<fill><patternFill patternType="none"/></fill>',
      '<fill><patternFill patternType="gray125"/></fill>',
    ]);
    expect(listItems(table, "borders")).toEqual([
      "<border><left/><right/><top/><bottom/><diagonal/></border>",
    ]);
    expect(listItems(table, "cellStyleXfs")).toEqual([
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>',
    ]);
    expect(listItems(table, "cellXfs")).toEqual([
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    ]);
    expect(listItems(table, "cellStyles")).toEqual([
      '<cellStyle name="Normal" xfId="0" builtinId="0"/>',
    ]);
  });

  it.each<[string, CellStyle | undefined]>([
    ["no style", undefined],
    ["an empty style", {}],
    ["an empty font", { font: {} }],
    ["bold: false", { font: { bold: false } }],
    ["the default font size", { font: { size: 11 } }],
    ["an empty border", { border: {} }],
    ["an empty alignment", { alignment: {} }],
    ["the General number format", { numFmt: "General" }],
    ["an empty fill colour", { fill: "" }],
  ])("gives %s the default style 0", (_, style) => {
    const table = new StyleTable();
    expect(table.indexOf(style)).toBe(0);
    expect(listItems(table, "cellXfs")).toHaveLength(1);
  });
});

describe("StyleTable.indexOf", () => {
  it("numbers distinct styles from 1 in first-use order and reuses equal ones", () => {
    const table = new StyleTable();
    const bold: CellStyle = { font: { bold: true } };
    expect(table.indexOf(bold)).toBe(1);
    expect(table.indexOf({ fill: "FFD9D9D9" })).toBe(2);
    expect(table.indexOf({ font: { bold: true } })).toBe(1);
    expect(table.indexOf({ numFmt: "0.00" })).toBe(3);
    expect(table.indexOf(bold)).toBe(1);
    expect(table.indexOf({})).toBe(0);
    expect(listItems(table, "cellXfs")).toHaveLength(4);
  });

  it("treats styles with the same content as equal, whatever the key order", () => {
    const table = new StyleTable();
    const first = table.indexOf({
      font: { bold: true, size: 12 },
      border: { top: "thin", left: "medium" },
      alignment: { horizontal: "center", vertical: "top" },
      fill: "FFF2F2F2",
      numFmt: "0.00",
    });
    const second = table.indexOf({
      numFmt: "0.00",
      fill: "fff2f2f2",
      alignment: { vertical: "top", horizontal: "center" },
      border: { left: "medium", top: "thin" },
      font: { size: 12, bold: true },
    });
    expect(second).toBe(first);
    expect(listItems(table, "cellXfs")).toHaveLength(2);
    expect(listItems(table, "fonts")).toHaveLength(2);
    expect(listItems(table, "fills")).toHaveLength(3);
    expect(listItems(table, "borders")).toHaveLength(2);
  });

  it("writes a bold font and a font size, sharing fonts between styles", () => {
    const table = new StyleTable();
    const bold = table.indexOf({ font: { bold: true } });
    const large = table.indexOf({ font: { size: 14 } });
    const boldLarge = table.indexOf({ font: { bold: true, size: 14 } });
    const boldFilled = table.indexOf({
      font: { bold: true },
      fill: "FFD9D9D9",
    });
    expect(listItems(table, "fonts")).toEqual([
      '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>',
      '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>',
      '<font><sz val="14"/><name val="Calibri"/><family val="2"/></font>',
      '<font><b/><sz val="14"/><name val="Calibri"/><family val="2"/></font>',
    ]);
    expect(attributes(cellXf(table, bold))).toMatchObject({
      fontId: "1",
      applyFont: "1",
    });
    expect(cellXf(table, large).getAttribute("fontId")).toBe("2");
    expect(cellXf(table, boldLarge).getAttribute("fontId")).toBe("3");
    expect(cellXf(table, boldFilled).getAttribute("fontId")).toBe("1");
  });

  it.each([1, 0.5, 10.5, 409])("accepts the font size %s", (size) => {
    const table = new StyleTable();
    table.indexOf({ font: { size } });
    expect(listItems(table, "fonts")[1]).toContain(`<sz val="${size}"/>`);
  });

  it.each([0, -1, 409.5, 410, NaN, Infinity])(
    "rejects the font size %s",
    (size) => {
      expect(() => new StyleTable().indexOf({ font: { size } })).toThrow(
        new RangeError(`Invalid font size ${size}.`),
      );
    },
  );

  it("writes a solid fill from fill 2 on, in upper case, sharing equal colours", () => {
    const table = new StyleTable();
    const grey = table.indexOf({ fill: "ffd9d9d9" });
    const greyAgain = table.indexOf({ fill: "FFD9D9D9" });
    const light = table.indexOf({ fill: "FFF2F2F2" });
    expect(greyAgain).toBe(grey);
    expect(listItems(table, "fills").slice(2)).toEqual([
      '<fill><patternFill patternType="solid"><fgColor rgb="FFD9D9D9"/></patternFill></fill>',
      '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/></patternFill></fill>',
    ]);
    expect(attributes(cellXf(table, grey))).toMatchObject({
      fillId: "2",
      applyFill: "1",
    });
    expect(cellXf(table, light).getAttribute("fillId")).toBe("3");
  });

  it.each([
    "FFF",
    "#FFD9D9D9",
    "FFD9D9D",
    "FFD9D9D9FF",
    "GGD9D9D9",
    " FFD9D9D9",
  ])("rejects the fill colour %j", (fill) => {
    expect(() => new StyleTable().indexOf({ fill })).toThrow(
      new RangeError(`Invalid ARGB colour "${fill}".`),
    );
  });

  it("writes border sides in schema order: left, right, top, bottom, diagonal", () => {
    const table = new StyleTable();
    const all = table.indexOf({
      border: { bottom: "thick", top: "thin", right: "medium", left: "thin" },
    });
    const bottomOnly = table.indexOf({ border: { bottom: "thin" } });
    expect(listItems(table, "borders").slice(1)).toEqual([
      '<border><left style="thin"/><right style="medium"/><top style="thin"/><bottom style="thick"/><diagonal/></border>',
      '<border><left/><right/><top/><bottom style="thin"/><diagonal/></border>',
    ]);
    expect(attributes(cellXf(table, all))).toMatchObject({
      borderId: "1",
      applyBorder: "1",
    });
    expect(cellXf(table, bottomOnly).getAttribute("borderId")).toBe("2");
  });

  it.each<[string, CellStyle["alignment"], Record<string, string>]>([
    ["horizontal", { horizontal: "center" }, { horizontal: "center" }],
    ["vertical", { vertical: "top" }, { vertical: "top" }],
    [
      "both",
      { horizontal: "right", vertical: "bottom" },
      { horizontal: "right", vertical: "bottom" },
    ],
  ])("writes a %s alignment into the xf", (_, alignment, expected) => {
    const table = new StyleTable();
    const xf = cellXf(table, table.indexOf({ alignment }));
    expect(xf.getAttribute("applyAlignment")).toBe("1");
    expect(childNames(xf)).toEqual(["alignment"]);
    expect(attributes(xf.children[0])).toEqual(expected);
  });

  it.each([
    ["0", 1],
    ["0.00", 2],
    ["#,##0", 3],
    ["#,##0.00", 4],
    ["0%", 9],
    ["0.00%", 10],
  ])("uses Excel's built-in id for the number format %s", (numFmt, id) => {
    const table = new StyleTable();
    const xf = cellXf(table, table.indexOf({ numFmt }));
    expect(attributes(xf)).toMatchObject({
      numFmtId: String(id),
      applyNumberFormat: "1",
    });
    expect(elements(stylesheet(table), "numFmts")).toEqual([]);
  });

  it("numbers custom number formats from 164 and escapes them", () => {
    const table = new StyleTable();
    const hours = table.indexOf({ numFmt: '0.00 "Std."' });
    const odd = table.indexOf({ numFmt: '[<=9]0;"<>&"' });
    const hoursAgain = table.indexOf({
      numFmt: '0.00 "Std."',
      fill: "FFF2F2F2",
    });
    const root = stylesheet(table);
    expect(childNames(root)[0]).toBe("numFmts");
    expect(elements(root, "numFmts")[0].getAttribute("count")).toBe("2");
    expect(elements(root, "numFmt").map(attributes)).toEqual([
      { numFmtId: "164", formatCode: '0.00 "Std."' },
      { numFmtId: "165", formatCode: '[<=9]0;"<>&"' },
    ]);
    expect(cellXf(table, hours).getAttribute("numFmtId")).toBe("164");
    expect(cellXf(table, odd).getAttribute("numFmtId")).toBe("165");
    expect(cellXf(table, hoursAgain).getAttribute("numFmtId")).toBe("164");
  });

  // Regression: the built-in table was a plain object, so these codes found
  // Object.prototype members and were written as numFmtId="function
  // toString() { [native code] }" and the like.
  it.each(["toString", "constructor", "__proto__", "hasOwnProperty"])(
    "gives the number format code %j a custom id",
    (numFmt) => {
      const table = new StyleTable();
      const xf = cellXf(table, table.indexOf({ numFmt }));
      expect(xf.getAttribute("numFmtId")).toBe("164");
      expect(elements(stylesheet(table), "numFmt").map(attributes)).toEqual([
        { numFmtId: "164", formatCode: numFmt },
      ]);
    },
  );

  it("writes every part of a full style into one xf", () => {
    const table = new StyleTable();
    const index = table.indexOf({
      font: { bold: true },
      fill: "FFD9D9D9",
      border: { top: "thin", left: "thin", bottom: "thin", right: "thin" },
      alignment: { horizontal: "center" },
      numFmt: "0.00",
    });
    const xf = cellXf(table, index);
    expect(attributes(xf)).toEqual({
      numFmtId: "2",
      fontId: "1",
      fillId: "2",
      borderId: "1",
      xfId: "0",
      applyNumberFormat: "1",
      applyFont: "1",
      applyFill: "1",
      applyBorder: "1",
      applyAlignment: "1",
    });
    expect(attributes(xf.children[0])).toEqual({ horizontal: "center" });
  });

  // Open hardening item (runtime validation of style values): font size and
  // fill colour are checked at runtime, border styles and alignments only by
  // TypeScript. A value outside the types reaches styles.xml unchanged.
  // TypeScript only checks these at compile time; the casts stand for a value
  // that slipped past it (a cast, or data from outside the code).
  it.each([
    [
      "an unknown border style",
      { border: { top: "dashed" as unknown as BorderStyle } },
      'Invalid border style "dashed"; expected one of: thin, medium, thick.',
    ],
    [
      "a border style that would break the XML",
      { border: { left: 'thin" x="1' as unknown as BorderStyle } },
      'Invalid border style "thin\\" x=\\"1"; expected one of: thin, medium, thick.',
    ],
    [
      "an unknown horizontal alignment",
      { alignment: { horizontal: "justify" as unknown as "left" } },
      'Invalid horizontal alignment "justify"; expected one of: left, center, right.',
    ],
    [
      "an unknown vertical alignment",
      { alignment: { vertical: "middle" as unknown as "top" } },
      'Invalid vertical alignment "middle"; expected one of: top, center, bottom.',
    ],
  ] satisfies [string, CellStyle, string][])(
    "rejects %s",
    (_, style, message) => {
      const table = new StyleTable();
      expect(() => table.indexOf(style)).toThrow(new RangeError(message));
      // Nothing half-written is left behind: only the default style exists.
      expect(listItems(table, "borders")).toHaveLength(1);
      expect(listItems(table, "cellXfs")).toHaveLength(1);
    },
  );

  it("accepts every allowed border style and alignment", () => {
    const table = new StyleTable();
    for (const style of ["thin", "medium", "thick"] as const) {
      table.indexOf({ border: { top: style } });
    }
    for (const horizontal of ["left", "center", "right"] as const) {
      for (const vertical of ["top", "center", "bottom"] as const) {
        table.indexOf({ alignment: { horizontal, vertical } });
      }
    }
    // 1 default + 3 borders; 1 default + 3 border xfs + 9 alignment xfs.
    expect(listItems(table, "borders")).toHaveLength(4);
    expect(listItems(table, "cellXfs")).toHaveLength(13);
  });
});

describe("styles in a written workbook", () => {
  it("points each cell at the xf of its style", () => {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet("Stile");
    sheet.setCell(1, 1, "Kopf", {
      font: { bold: true, size: 12 },
      fill: "FFD9D9D9",
      border: { bottom: "medium" },
      alignment: { horizontal: "center", vertical: "center" },
    });
    sheet.setCell(2, 1, 4.5, { numFmt: "0.00" });
    sheet.setCell(3, 1, 0.25, { numFmt: "0.0%" });
    sheet.setCell(4, 1, 2, { numFmt: "0.00" });
    sheet.setCell(5, 1, "plain");
    const read = readXlsx(workbook.toXlsx());
    const cell = (ref: string) => read.sheets[0].cell(ref)!;

    expect(cell("A1").style).toEqual({
      bold: true,
      fontSize: 12,
      fontName: "Calibri",
      fill: "FFD9D9D9",
      border: { left: null, right: null, top: null, bottom: "medium" },
      numFmt: "General",
      horizontal: "center",
      vertical: "center",
    });
    expect(cell("A2").style.numFmt).toBe("0.00");
    expect(cell("A3").style.numFmt).toBe("0.0%");
    expect(cell("A4").styleIndex).toBe(cell("A2").styleIndex);
    expect(cell("A5").styleIndex).toBe(0);
    expect(read.cellXfsCount).toBe(4);
  });
});
