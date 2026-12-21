import { crc32, deflateSync } from "node:zlib";
import fontkit from "@pdf-lib/fontkit";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
  type PDFPage,
} from "pdf-lib";

// Reads a PDF export (src/features/kostentraeger-export/render/pdf.ts) back:
// the text on each page, line by line, and the images each page draws.
// It understands what pdf-lib writes: every text piece is one
// `/Font size Tf [leading TL] a b c d x y Tm <hex> Tj`, every image one
// `q <cm>… /Name Do Q`. Text
// in a standard font is decoded as WinAnsi; text in an embedded font through
// the font's ToUnicode map, so a test reads the names in the Unicode font the
// export embeds. For an embedded font it also reads the font file, and throws
// when a character other than a space is drawn with a glyph that has no
// outline: such text reads back but prints as nothing (#413). It is not a
// general PDF text extractor.

/** Where an image is drawn on the page, in points from the bottom left. */
export type PdfImage = { x: number; y: number; width: number; height: number };

export type PdfPage = {
  /**
   * The text pieces of the page, grouped into lines by their baseline: top to
   * bottom, and left to right within a line. A table row is one line, its
   * cells the pieces (empty cells draw nothing, so they are not there).
   */
  lines: string[][];
  /** How many images the page draws (the signatures). */
  images: number;
  /** Each image the page draws, in the order it is drawn. */
  imagesDrawn: PdfImage[];
};

const NUMBER = String.raw`(-?[\d.]+)`;
const SHOW_TEXT = new RegExp(
  String.raw`\/([^\s/]+) ${NUMBER} Tf\s+(?:-?[\d.]+ TL\s+)?(?:${NUMBER} ){4}${NUMBER} ${NUMBER} Tm\s*<([0-9A-Fa-f]*)> Tj`,
  "g",
);
const DRAW_XOBJECT = /\/[^\s/]+ Do\b/g;
// pdf-lib's drawImage: save the state, the matrices (translate, rotate,
// scale, skew), draw, restore.
const DRAW_IMAGE = new RegExp(
  String.raw`\bq\s+((?:(?:${NUMBER} ){6}cm\s+)+)\/[^\s/]+ Do\s+Q`,
  "g",
);
const MATRIX = new RegExp(String.raw`((?:${NUMBER} ){6})cm`, "g");
const BF_CHAR = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
/** The code of glyph 0, .notdef, in an embedded font. */
const NOTDEF = "0000";

type Matrix = [number, number, number, number, number, number];

/** `m` applied after `n`, as `cm` concatenates a matrix to the current one. */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

const round = (value: number) => Math.round(value * 100) / 100;

/** Where each `q … Do Q` puts its image: the unit square through its matrices. */
function imagesDrawn(content: string): PdfImage[] {
  return [...content.matchAll(DRAW_IMAGE)].map((draw) => {
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    for (const [, numbers] of draw[1].matchAll(MATRIX)) {
      ctm = multiply(numbers.trim().split(/\s+/).map(Number) as Matrix, ctm);
    }
    const [a, b, c, d, e, f] = ctm;
    if (b !== 0 || c !== 0) throw new Error("PDF: a rotated or skewed image");
    return { x: round(e), y: round(f), width: round(a), height: round(d) };
  });
}

function decodeStream(stream: unknown): string {
  if (!(stream instanceof PDFRawStream)) {
    throw new Error("PDF: expected a raw stream");
  }
  return Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
}

function contentOf(page: PDFPage): string {
  const contents = page.node.Contents();
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map((ref) => page.doc.context.lookup(ref))
      : [contents];
  return streams.map(decodeStream).join("\n");
}

/** The page's fonts by resource name, each as a decoder of `<hex>` text. */
function fontDecoders(page: PDFPage): Map<string, (hex: string) => string> {
  const decoders = new Map<string, (hex: string) => string>();
  const fonts = page.node.Resources()?.lookupMaybe(PDFName.of("Font"), PDFDict);
  for (const [name, ref] of fonts?.entries() ?? []) {
    const font = page.doc.context.lookup(ref, PDFDict);
    const toUnicode = font.get(PDFName.of("ToUnicode"));
    if (!toUnicode) {
      // A standard font: WinAnsi agrees with Latin-1 for every character the
      // export keeps.
      decoders.set(name.decodeText(), (hex) =>
        Buffer.from(hex, "hex").toString("latin1"),
      );
      continue;
    }
    // An embedded font: two-byte glyph codes, mapped to UTF-16BE by bfchar.
    const unicode = new Map<string, string>();
    const cmap = decodeStream(page.doc.context.lookup(toUnicode));
    const bfChars = cmap.slice(cmap.indexOf("beginbfchar"));
    for (const [, code, text] of bfChars.matchAll(BF_CHAR)) {
      unicode.set(
        code.toLowerCase(),
        Buffer.from(text, "hex").swap16().toString("utf16le"),
      );
    }
    const hasOutline = glyphOutlines(page, font);
    decoders.set(name.decodeText(), (hex) =>
      (hex.toLowerCase().match(/.{4}/g) ?? [])
        .map((code) => {
          // Glyph 0 is the font's .notdef, the empty box it draws for a
          // character it lacks (an emoji, Chinese): it reads as what it shows.
          if (code === NOTDEF) return "□";
          const text = unicode.get(code) ?? "�";
          if (/\S/.test(text) && !hasOutline(code)) {
            throw new Error(
              `PDF: "${text}" is drawn with a glyph that has no outline in /${name.decodeText()}, so it prints as nothing`,
            );
          }
          return text;
        })
        .join(""),
    );
  }
  return decoders;
}

/**
 * Reads the TrueType font embedded for `font` (a Type0 font, as pdf-lib
 * embeds one) and tells whether a glyph code draws an outline. The text
 * reads back through ToUnicode even when the font file itself is broken, so
 * this is what shows that the letters are also visible. It throws when the
 * font file cannot be read at all.
 */
function glyphOutlines(
  page: PDFPage,
  font: PDFDict,
): (code: string) => boolean {
  const { context } = page.doc;
  const [descendant] = font
    .lookup(PDFName.of("DescendantFonts"), PDFArray)
    .asArray()
    .map((ref) => context.lookup(ref, PDFDict));
  const descriptor = descendant.lookup(PDFName.of("FontDescriptor"), PDFDict);
  const file = context.lookup(descriptor.get(PDFName.of("FontFile2")));
  if (!(file instanceof PDFRawStream)) {
    throw new Error("PDF: an embedded font without its TrueType file");
  }
  const embedded = fontkit.create(decodePDFRawStream(file).decode());
  // pdf-lib maps each code to the glyph of that number (CIDToGIDMap Identity).
  return (code) => embedded.getGlyph(parseInt(code, 16)).path.toSVG() !== "";
}

/** Reads every page of a PDF. Takes an action's file (`{ base64 }`) or the bytes. */
export async function readPdf(
  file: { base64: string } | Uint8Array,
): Promise<PdfPage[]> {
  const bytes =
    file instanceof Uint8Array ? file : Buffer.from(file.base64, "base64");
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().map((page) => {
    const content = contentOf(page);
    const decoders = fontDecoders(page);
    const pieces = [...content.matchAll(SHOW_TEXT)].map((match) => {
      const decode = decoders.get(match[1]);
      if (!decode) throw new Error(`PDF: unknown font /${match[1]}`);
      return {
        x: Number(match[4]),
        y: Math.round(Number(match[5]) * 10) / 10,
        text: decode(match[6]),
      };
    });
    const baselines = [...new Set(pieces.map((piece) => piece.y))].sort(
      (a, b) => b - a,
    );
    return {
      lines: baselines.map((y) =>
        pieces
          .filter((piece) => piece.y === y)
          .sort((a, b) => a.x - b.x)
          .map((piece) => piece.text),
      ),
      images: content.match(DRAW_XOBJECT)?.length ?? 0,
      imagesDrawn: imagesDrawn(content),
    };
  });
}

/**
 * How many images the file holds, drawn or not: an image pdf-lib embeds is
 * written into the file even when no page draws it. The transparency of a
 * PNG, which pdf-lib writes as an image of its own (`/SMask`), is not counted.
 */
export async function imagesInFile(
  file: { base64: string } | Uint8Array,
): Promise<number> {
  const bytes =
    file instanceof Uint8Array ? file : Buffer.from(file.base64, "base64");
  const pdf = await PDFDocument.load(bytes);
  const images = pdf.context
    .enumerateIndirectObjects()
    .filter(
      ([, object]) =>
        object instanceof PDFRawStream &&
        object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"),
    );
  const masks = new Set(
    images.map(([, image]) =>
      (image as PDFRawStream).dict.get(PDFName.of("SMask"))?.toString(),
    ),
  );
  return images.filter(([ref]) => !masks.has(ref.toString())).length;
}

/**
 * A blank grey PNG of `width` × `height` pixels, as a stand-in for a
 * signature image of that shape.
 */
export function pngOfSize(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([length, typed, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // 8-bit greyscale, deflate, no filter, no interlace.
  header.writeUInt8(8, 8);
  // Each row: the filter byte 0, then one grey byte per pixel.
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width, 0x80)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** All the text of a page, one line per row, cells separated by " | ". */
export function pageText(page: PdfPage): string {
  return page.lines.map((line) => line.join(" | ")).join("\n");
}
