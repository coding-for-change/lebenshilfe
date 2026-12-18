import { describe, expect, it } from "vitest";
import { decodeExcelText, parseXml } from "../../../tests/xlsx";
import {
  CELL_TEXT_CUT_MARKER,
  MAX_CELL_TEXT_LENGTH,
  MAX_COLUMNS,
  MAX_ROWS,
  assertCellPosition,
  cellRef,
  columnName,
  escapeCellText,
  escapeXml,
  limitCellText,
} from "./xml";

describe("escapeXml", () => {
  it.each([
    ["an ampersand", "Tom & Jerry", "Tom &amp; Jerry"],
    ["a less-than sign", "a < b", "a &lt; b"],
    ["a greater-than sign", "a > b", "a &gt; b"],
    ["a double quote", 'say "hi"', "say &quot;hi&quot;"],
    ["an entity, again", "&amp;", "&amp;amp;"],
    [
      "markup",
      '<a href="x">&</a>',
      "&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;",
    ],
  ])("escapes %s", (_, input, expected) => {
    expect(escapeXml(input)).toBe(expected);
  });

  // The writer double-quotes every attribute, so an apostrophe needs no
  // escape; the round-trip test below parses one inside an attribute.
  it("leaves an apostrophe as it is", () => {
    expect(escapeXml("it's")).toBe("it's");
  });

  it.each([
    ["plain text", "Grüße aus Köln"],
    ["an empty string", ""],
  ])("leaves %s unchanged", (_, input) => {
    expect(escapeXml(input)).toBe(input);
  });

  it.each([
    ["NUL", "\u0000"],
    ["U+0001", "\u0001"],
    ["backspace", "\b"],
    ["vertical tab", "\u000B"],
    ["form feed", "\f"],
    ["U+000E", "\u000E"],
    ["U+001F", "\u001F"],
    ["U+FFFE", "￾"],
    ["U+FFFF", "￿"],
  ])("drops %s, which XML 1.0 cannot carry", (_, char) => {
    expect(escapeXml(`a${char}b${char}`)).toBe("ab");
  });

  it.each([
    ["tab", "\t"],
    ["line feed", "\n"],
    ["carriage return", "\r"],
    ["DEL", "\u007F"],
    ["a C1 control", "\u0085"],
    ["a private-use character", ""],
    ["the replacement character", "�"],
  ])("keeps %s, which XML 1.0 allows", (_, char) => {
    expect(escapeXml(`a${char}b`)).toBe(`a${char}b`);
  });

  it.each([
    ["a lone high surrogate", "a\uD800b", "a�b"],
    ["a lone low surrogate", "a\uDC00b", "a�b"],
    ["a high surrogate at the end", "a\uD83D", "a�"],
    ["a low surrogate at the start", "\uDE00a", "�a"],
    ["a pair in the wrong order", "\uDE00\uD83D", "��"],
    ["a high surrogate before a valid pair", "\uD83D😀", "�😀"],
  ])("replaces %s with U+FFFD", (_, input, expected) => {
    expect(escapeXml(input)).toBe(expected);
  });

  it.each([
    ["an emoji", "😀"],
    ["an emoji sequence with joiners", "👨‍👩‍👧"],
    ["a musical symbol", "𝄞"],
    ["a CJK extension B character", "𠀀"],
  ])("keeps the surrogate pair of %s", (_, input) => {
    expect(escapeXml(`a${input}b`)).toBe(`a${input}b`);
  });

  it("gives text that a strict XML parser reads back, in an element and an attribute", () => {
    const input = `Q&A <"x"> it's \u0001\uD800 😀 ￿`;
    const cleaned = `Q&A <"x"> it's � 😀 `;
    const escaped = escapeXml(input);
    const root = parseXml(`<r a="${escaped}">${escaped}</r>`).documentElement;
    expect(root.textContent).toBe(cleaned);
    expect(root.getAttribute("a")).toBe(cleaned);
  });
});

describe("escapeCellText", () => {
  it.each([
    ["a literal _xHHHH_", "_x0041_", "_x005F_x0041_"],
    ["lower-case hex digits", "_x00e9_", "_x005F_x00e9_"],
    ["one inside other text", "Ref_x0041_end", "Ref_x005F_x0041_end"],
    ["two in a row", "_x0041__x0042_", "_x005F_x0041__x005F_x0042_"],
    // Both _x005F_ and _x0041_ are escapes, so both are escaped.
    [
      "an already escaped literal",
      "_x005F_x0041_",
      "_x005F_x005F_x005F_x0041_",
    ],
  ])("escapes %s as _x005F_xHHHH_", (_, input, expected) => {
    expect(escapeCellText(input)).toBe(expected);
  });

  it.each([
    ["three hex digits", "_x041_"],
    ["non-hex digits", "_xGGGG_"],
    ["no closing underscore", "_x0041"],
    ["an upper-case X", "_X0041_"],
    ["a plain underscore", "snake_case"],
  ])("leaves %s alone", (_, input) => {
    expect(escapeCellText(input)).toBe(input);
  });

  it.each([
    ["CRLF", "a\r\nb", "a\nb"],
    ["a lone CR", "a\rb", "a\nb"],
    ["CR CR LF", "a\r\r\nb", "a\n\nb"],
    ["LF", "a\nb", "a\nb"],
  ])("writes %s as LF", (_, input, expected) => {
    expect(escapeCellText(input)).toBe(expected);
  });

  it("also escapes and cleans like escapeXml", () => {
    expect(escapeCellText('<_x0041_ & "\u0001\uD800">')).toBe(
      "&lt;_x005F_x0041_ &amp; &quot;�&quot;&gt;",
    );
  });

  it.each([
    "_x0041_",
    "_x005F_x0041_",
    "Preis_x0020_netto & <brutto>",
    "Zeile 1\r\nZeile 2",
    "Grüße 😀",
  ])(
    "round-trips %j through an XML parser and Excel's _xHHHH_ decoding",
    (input) => {
      const parsed = parseXml(`<t>${escapeCellText(input)}</t>`);
      expect(decodeExcelText(parsed.documentElement.textContent ?? "")).toBe(
        input.replace(/\r\n?/g, "\n"),
      );
    },
  );
});

describe("limitCellText", () => {
  const MARKER = "… (gekürzt)";
  // What is left of a cut text before the marker: 32,767 − 11 code units.
  const KEPT = 32_756;
  /** Text of `length` code units, so that a cut shows where it was made. */
  const textOf = (length: number) =>
    "abcdefghij".repeat(Math.ceil(length / 10)).slice(0, length);

  it("uses Excel's limit of 32,767 characters and a visible marker", () => {
    expect(MAX_CELL_TEXT_LENGTH).toBe(32_767);
    expect(CELL_TEXT_CUT_MARKER).toBe(MARKER);
    expect(MAX_CELL_TEXT_LENGTH - MARKER.length).toBe(KEPT);
  });

  it.each([
    ["an empty string", ""],
    ["short text", "Ausflug"],
    ["text of exactly 32,767 characters", textOf(32_767)],
    // An emoji counts as two, so this is 32,767 too.
    ["32,767 code units ending in an emoji", `${textOf(32_765)}😀`],
  ])("leaves %s unchanged", (_, text) => {
    expect(limitCellText(text)).toBe(text);
  });

  it.each([
    ["one character", 32_768],
    ["far", 1_000_000],
  ])(
    "cuts text %s over the limit to 32,767 characters, ending with the marker",
    (_, length) => {
      const text = textOf(length);
      const cut = limitCellText(text);
      expect(cut).toHaveLength(32_767);
      expect(cut).toBe(`${text.slice(0, KEPT)}${MARKER}`);
    },
  );

  it("counts an emoji as two characters, as Excel stores it", () => {
    // 16,384 emoji: 16,384 characters, but 32,768 UTF-16 code units.
    const cut = limitCellText("😀".repeat(16_384));
    expect(cut).toHaveLength(32_767);
    expect(cut).toBe(`${"😀".repeat(KEPT / 2)}${MARKER}`);
  });

  it("drops a surrogate pair that the cut would split, leaving no lone half", () => {
    // The emoji's high surrogate is the last code unit that fits, its low
    // surrogate the first one cut off.
    const text = `${textOf(KEPT - 1)}😀${textOf(100)}`;
    expect(text.charCodeAt(KEPT - 1)).toBe(0xd83d);
    const cut = limitCellText(text);
    expect(cut).toBe(`${textOf(KEPT - 1)}${MARKER}`);
    expect(cut).toHaveLength(32_766);
    expect(cut.isWellFormed()).toBe(true);
  });

  it("keeps a surrogate pair that ends right at the cut", () => {
    const text = `${textOf(KEPT - 2)}😀${textOf(100)}`;
    const cut = limitCellText(text);
    expect(cut).toBe(`${textOf(KEPT - 2)}😀${MARKER}`);
    expect(cut).toHaveLength(32_767);
  });

  it("counts the text, not its escaped XML", () => {
    // Escaping makes the XML about five times longer than the text.
    const atLimit = '&<"'.repeat(10_922) + "x";
    expect(atLimit).toHaveLength(32_767);
    expect(escapeCellText(atLimit).length).toBeGreaterThan(160_000);
    expect(limitCellText(atLimit)).toBe(atLimit);

    const overLimit = `${atLimit}&`;
    expect(limitCellText(overLimit)).toBe(
      `${overLimit.slice(0, KEPT)}${MARKER}`,
    );
  });
});

describe("columnName and cellRef", () => {
  it.each([
    [1, "A"],
    [2, "B"],
    [26, "Z"],
    [27, "AA"],
    [28, "AB"],
    [52, "AZ"],
    [53, "BA"],
    [702, "ZZ"],
    [703, "AAA"],
    [MAX_COLUMNS, "XFD"],
  ])("names column %i %s", (column, name) => {
    expect(columnName(column)).toBe(name);
  });

  it.each([
    [1, 1, "A1"],
    [5, 4, "D5"],
    [12, 27, "AA12"],
    [MAX_ROWS, MAX_COLUMNS, "XFD1048576"],
  ])("refers to row %i, column %i as %s", (row, column, ref) => {
    expect(cellRef(row, column)).toBe(ref);
  });
});

describe("assertCellPosition", () => {
  it("uses Excel's sheet size", () => {
    expect(MAX_ROWS).toBe(1_048_576);
    expect(MAX_COLUMNS).toBe(16_384);
  });

  it.each([
    [1, 1],
    [MAX_ROWS, MAX_COLUMNS],
  ])("accepts row %i, column %i", (row, column) => {
    expect(() => assertCellPosition(row, column)).not.toThrow();
  });

  it.each([0, -1, 1.5, NaN, Infinity, MAX_ROWS + 1])(
    "rejects row %s",
    (row) => {
      expect(() => assertCellPosition(row, 1)).toThrow(
        new RangeError(`Invalid row ${row}: must be 1–${MAX_ROWS}.`),
      );
    },
  );

  it.each([0, -1, 1.5, NaN, Infinity, MAX_COLUMNS + 1])(
    "rejects column %s",
    (column) => {
      expect(() => assertCellPosition(1, column)).toThrow(
        new RangeError(`Invalid column ${column}: must be 1–${MAX_COLUMNS}.`),
      );
    },
  );
});
