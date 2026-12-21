import { readFile } from "node:fs/promises";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import {
  PDFDocument,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import { formatHoursDe } from "../format";
import type {
  ExportDay,
  ExportDocument,
  ExportMonth,
  MissingSignature,
} from "../schemas";

const PAGE_WIDTH = 595.28; // A4 portrait
const PAGE_HEIGHT = 841.89;
const MARGIN = 40;
const ROW_HEIGHT = 16.5;
const FONT_SIZE = 8;
const HEADER_FONT_SIZE = 8.5;

type Align = "left" | "right";
type Column = { header: string; width: number; align: Align };

/** Six-column layout (sums to the printable A4 width of 515.28pt). */
const COLUMNS: Column[] = [
  { header: "Tag", width: 34, align: "left" },
  { header: "Datum", width: 56, align: "left" },
  { header: "Uhrzeit", width: 92, align: "left" },
  { header: "Std.", width: 44, align: "right" },
  { header: "SchulbegleiterIn", width: 122, align: "left" },
  { header: "Bemerkungen", width: 167.28, align: "left" },
];

/** Seven-column layout when signatures are embedded (also sums to 515.28pt). */
const COLUMNS_WITH_SIGNATURE: Column[] = [
  { header: "Tag", width: 30, align: "left" },
  { header: "Datum", width: 54, align: "left" },
  { header: "Uhrzeit", width: 82, align: "left" },
  { header: "Std.", width: 38, align: "right" },
  { header: "SchulbegleiterIn", width: 104, align: "left" },
  { header: "Bemerkungen", width: 117.28, align: "left" },
  { header: "Unterschrift", width: 90, align: "left" },
];

const BORDER = rgb(0.6, 0.6, 0.6);
const WEEKEND = rgb(0.95, 0.95, 0.95);
const HEADER_BG = rgb(0.85, 0.85, 0.85);
const TEXT = rgb(0.1, 0.1, 0.1);

/** Space between two signatures in one cell. */
const SIGNATURE_GAP = 2;

/**
 * Noto Sans, regular and bold (SIL Open Font License 1.1, see fonts/OFL.txt).
 * It has the letters of the Latin, Greek and Cyrillic alphabets, so names and
 * notes print as stored (#413); pdf-lib's standard fonts know only the
 * Western European ones. A letter of another script prints as an empty box.
 * Read through `process.cwd()`, which Next.js's file tracing follows into the
 * standalone build; next.config.ts also names the files.
 */
async function readFonts(): Promise<[Buffer, Buffer]> {
  return Promise.all([
    readFile(
      join(
        process.cwd(),
        "src/features/kostentraeger-export/render/fonts/NotoSans-Regular.ttf",
      ),
    ),
    readFile(
      join(
        process.cwd(),
        "src/features/kostentraeger-export/render/fonts/NotoSans-Bold.ttf",
      ),
    ),
  ]);
}

/**
 * Text for one line of a cell: line breaks and tabs become one space, and
 * control and format characters, which print nothing, are dropped. A letter
 * stored as base letter and separate accent ("u" and a diaeresis) becomes the
 * one letter ("ü"): pdf-lib places no accents, so drawn apart the accent
 * would land on the next letter. Every other character prints as stored.
 */
function pdfText(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim();
}

/**
 * Truncates text with "..." so it fits within `maxWidth`: the longest start
 * of the text that fits, at least one character. A binary search, as every
 * measurement lays out the text in the embedded font, and a day's notes can
 * be long (all of the day's entries, joined).
 */
function fit(
  text: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  let fits = 1;
  let tooLong = text.length;
  while (tooLong - fits > 1) {
    const length = Math.floor((fits + tooLong) / 2);
    if (
      font.widthOfTextAtSize(`${text.slice(0, length)}...`, size) <= maxWidth
    ) {
      fits = length;
    } else {
      tooLong = length;
    }
  }
  return `${text.slice(0, fits)}...`;
}

function drawCell(
  page: PDFPage,
  x: number,
  y: number,
  width: number,
  text: string,
  font: PDFFont,
  size: number,
  align: Align,
  fill?: ReturnType<typeof rgb>,
): void {
  page.drawRectangle({
    x,
    y,
    width,
    height: ROW_HEIGHT,
    borderColor: BORDER,
    borderWidth: 0.5,
    ...(fill ? { color: fill } : {}),
  });
  const clean = fit(pdfText(text), font, size, width - 8);
  if (!clean) return;
  const textWidth = font.widthOfTextAtSize(clean, size);
  const textX = align === "right" ? x + width - 4 - textWidth : x + 4;
  page.drawText(clean, {
    x: textX,
    y: y + (ROW_HEIGHT - size) / 2 + 1,
    size,
    font,
    color: TEXT,
  });
}

/**
 * Draws a day's signatures side by side in the cell box (#413). Each gets an
 * equal share of the cell's width, and is scaled down to fit its share and
 * the row's height, centred in it. One signature fills the whole cell.
 */
function drawSignatures(
  page: PDFPage,
  images: PDFImage[],
  x: number,
  y: number,
  cellWidth: number,
): void {
  const share =
    (cellWidth - 6 - SIGNATURE_GAP * (images.length - 1)) / images.length;
  images.forEach((image, index) => {
    const scale = Math.min(
      share / image.width,
      (ROW_HEIGHT - 4) / image.height,
      1,
    );
    const width = image.width * scale;
    const height = image.height * scale;
    const shareX = x + 3 + index * (share + SIGNATURE_GAP);
    page.drawImage(image, {
      x: shareX + (share - width) / 2,
      y: y + (ROW_HEIGHT - height) / 2,
      width,
      height,
    });
  });
}

/** The signatures of a PDF: the images it can draw, and what it can't. */
type SignatureColumn = {
  images: Map<string, PDFImage>;
  /** Filled while the pages are drawn. */
  missing: MissingSignature[];
};

/**
 * The images of a day's signatures that can be drawn. The others go into
 * `missing`, so the admin is told (#94).
 */
function daySignatureImages(
  day: ExportDay,
  signatures: SignatureColumn,
): PDFImage[] {
  const images: PDFImage[] = [];
  for (const signature of day.signatures) {
    const image = signatures.images.get(signature.key);
    if (image) {
      images.push(image);
    } else {
      signatures.missing.push({
        date: day.iso,
        schulbegleiterName: signature.schulbegleiterName,
      });
    }
  }
  return images;
}

function drawMonthPage(
  pdf: PDFDocument,
  doc: ExportDocument,
  month: ExportMonth,
  font: PDFFont,
  bold: PDFFont,
  signatures: SignatureColumn | null,
): void {
  const columns = signatures ? COLUMNS_WITH_SIGNATURE : COLUMNS;
  const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let cursorY = PAGE_HEIGHT - MARGIN;

  page.drawText(pdfText("Einsatznachweis Schulbegleitung"), {
    x: MARGIN,
    y: cursorY - 4,
    size: 13,
    font: bold,
    color: TEXT,
  });
  cursorY -= 24;

  const drawLabelValue = (label: string, value: string) => {
    page.drawText(pdfText(label), {
      x: MARGIN,
      y: cursorY,
      size: 10,
      font: bold,
      color: TEXT,
    });
    const labelWidth = bold.widthOfTextAtSize(pdfText(label), 10);
    page.drawText(pdfText(value), {
      x: MARGIN + labelWidth + 6,
      y: cursorY,
      size: 10,
      font,
      color: TEXT,
    });
    cursorY -= 15;
  };

  drawLabelValue("für:", doc.subjectName);
  drawLabelValue("Monat / Jahr:", month.label);
  if (doc.schulbegleiterName) {
    drawLabelValue("SchulbegleiterIn:", doc.schulbegleiterName);
  }

  // Table header.
  let rowY = cursorY - 6 - ROW_HEIGHT;
  let x = MARGIN;
  for (const column of columns) {
    drawCell(
      page,
      x,
      rowY,
      column.width,
      column.header,
      bold,
      HEADER_FONT_SIZE,
      column.align,
      HEADER_BG,
    );
    x += column.width;
  }

  const drawRow = (
    cells: string[],
    cellFont: PDFFont,
    fill?: ReturnType<typeof rgb>,
  ) => {
    rowY -= ROW_HEIGHT;
    x = MARGIN;
    columns.forEach((column, index) => {
      drawCell(
        page,
        x,
        rowY,
        column.width,
        cells[index] ?? "",
        cellFont,
        FONT_SIZE,
        column.align,
        fill,
      );
      x += column.width;
    });
  };

  const signatureWidth = COLUMNS_WITH_SIGNATURE[6].width;
  const signatureX =
    MARGIN +
    COLUMNS_WITH_SIGNATURE.slice(0, 6).reduce(
      (sum, column) => sum + column.width,
      0,
    );

  for (const day of month.days) {
    drawRow(
      [
        day.weekday,
        day.dateLabel,
        day.uhrzeit,
        day.hours > 0 ? formatHoursDe(day.hours) : "",
        day.schulbegleiter,
        day.bemerkungen,
        "",
      ],
      font,
      day.isWeekend ? WEEKEND : undefined,
    );
    if (signatures) {
      drawSignatures(
        page,
        daySignatureImages(day, signatures),
        signatureX,
        rowY,
        signatureWidth,
      );
    }
  }

  drawRow(
    [
      "",
      "",
      "Indirekte Leistung",
      month.indirectHours > 0 ? formatHoursDe(month.indirectHours) : "",
      "",
      "",
      "",
    ],
    font,
  );
  drawRow(
    ["", "", "Gesamt:", formatHoursDe(month.totalHours), "", "", ""],
    bold,
  );

  // Confirmation footer.
  let footerY = rowY - 32;
  page.drawText(pdfText("Die Ausführung der Leistung wird bestätigt:"), {
    x: MARGIN,
    y: footerY,
    size: 9,
    font: bold,
    color: TEXT,
  });
  footerY -= 28;
  page.drawText(pdfText("Unterschrift Leitung:"), {
    x: MARGIN,
    y: footerY,
    size: 9,
    font,
    color: TEXT,
  });
  page.drawLine({
    start: { x: MARGIN + 110, y: footerY - 2 },
    end: { x: MARGIN + 320, y: footerY - 2 },
    thickness: 0.5,
    color: BORDER,
  });
}

/**
 * Embeds the signature images the document draws, and no others: a sheet of
 * "Pro Schulbegleiter" holds only its Schulbegleiter's signatures. An image
 * that was not downloaded, or is not a readable PNG, is left out; the pages
 * report it as missing.
 */
async function embedSignatureImages(
  pdf: PDFDocument,
  doc: ExportDocument,
  downloaded: Map<string, Buffer>,
): Promise<Map<string, PDFImage>> {
  const images = new Map<string, PDFImage>();
  for (const month of doc.months) {
    for (const day of month.days) {
      for (const { key } of day.signatures) {
        const bytes = downloaded.get(key);
        if (images.has(key) || !bytes) continue;
        try {
          images.set(key, await pdf.embedPng(bytes));
        } catch {
          // Not a readable image: the export goes on without it (#94).
        }
      }
    }
  }
  return images;
}

/** A rendered PDF, and the signatures it should show but doesn't. */
export type RenderedPdf = {
  bytes: Buffer;
  missingSignatures: MissingSignature[];
};

/**
 * Renders the Einsatznachweis as a PDF, one page per month. When `signatures`
 * (the downloaded images, by key) is provided, an extra "Unterschrift"
 * column shows each day's signatures, and `missingSignatures` lists those
 * that could not be drawn.
 */
export async function renderPdf(
  doc: ExportDocument,
  signatures?: Map<string, Buffer>,
): Promise<RenderedPdf> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const [regular, boldBytes] = await readFonts();
  // Subsets: only the letters the file prints are embedded, a few KB instead
  // of the fonts' 620 KB each. The files are Noto's hinted build: fontkit
  // writes a broken subset of the unhinted one, whose letters then print as
  // nothing (tests/pdf.ts checks every letter's outline).
  const font = await pdf.embedFont(regular, { subset: true });
  const bold = await pdf.embedFont(boldBytes, { subset: true });

  const signatureColumn: SignatureColumn | null = signatures
    ? { images: await embedSignatureImages(pdf, doc, signatures), missing: [] }
    : null;

  for (const month of doc.months) {
    drawMonthPage(pdf, doc, month, font, bold, signatureColumn);
  }
  return {
    bytes: Buffer.from(await pdf.save()),
    missingSignatures: signatureColumn?.missing ?? [],
  };
}
