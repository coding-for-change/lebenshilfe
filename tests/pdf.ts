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
// the text on each page, line by line, and how many images each page draws.
// It understands what pdf-lib writes: every text piece is one
// `/Font size Tf [leading TL] a b c d x y Tm <hex> Tj`, every image one
// `/Name Do`. Text
// in a standard font is decoded as WinAnsi; text in an embedded font through
// the font's ToUnicode map, so a test still reads the names when the export
// moves to a Unicode font. It is not a general PDF text extractor.

export type PdfPage = {
  /**
   * The text pieces of the page, grouped into lines by their baseline: top to
   * bottom, and left to right within a line. A table row is one line, its
   * cells the pieces (empty cells draw nothing, so they are not there).
   */
  lines: string[][];
  /** How many images the page draws (the signatures). */
  images: number;
};

const NUMBER = String.raw`(-?[\d.]+)`;
const SHOW_TEXT = new RegExp(
  String.raw`\/([^\s/]+) ${NUMBER} Tf\s+(?:-?[\d.]+ TL\s+)?(?:${NUMBER} ){4}${NUMBER} ${NUMBER} Tm\s*<([0-9A-Fa-f]*)> Tj`,
  "g",
);
const DRAW_XOBJECT = /\/[^\s/]+ Do\b/g;
const BF_CHAR = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;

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
    decoders.set(name.decodeText(), (hex) =>
      (hex.toLowerCase().match(/.{4}/g) ?? [])
        .map((code) => unicode.get(code) ?? "�")
        .join(""),
    );
  }
  return decoders;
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
    };
  });
}

/** All the text of a page, one line per row, cells separated by " | ". */
export function pageText(page: PdfPage): string {
  return page.lines.map((line) => line.join(" | ")).join("\n");
}
