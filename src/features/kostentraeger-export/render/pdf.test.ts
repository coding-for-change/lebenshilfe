import { readFile } from "node:fs/promises";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  imagesInFile,
  pageText,
  pngOfSize,
  readPdf,
  type PdfImage,
} from "../../../../tests/pdf";
import { formatIsoDateUtc } from "@/lib/utils";
import type { DaySignature, ExportDay, ExportDocument } from "../schemas";
import { renderPdf } from "./pdf";

// The PDF renderer on its own (#413), read back with tests/pdf.ts. The export
// end to end, through the Server Action, is in tests/db/export-files.test.ts.
// Generated test data only: every name is made up.

function day(overrides: Partial<ExportDay> = {}): ExportDay {
  return {
    iso: "2026-11-02",
    dateLabel: "02.11.26",
    weekday: "Mo",
    isWeekend: false,
    uhrzeit: "08:00 - 12:00",
    hours: 4,
    schulbegleiter: "Anna Muster",
    bemerkungen: "",
    signatures: [],
    ...overrides,
  };
}

function document(
  days: ExportDay[],
  overrides: Partial<ExportDocument> = {},
): ExportDocument {
  const hours = days.reduce((sum, d) => sum + d.hours, 0);
  return {
    subjectName: "Ben Beispiel",
    schulbegleiterName: null,
    months: [
      {
        year: 2026,
        month: 11,
        label: "Nov 26",
        days,
        directHours: hours,
        indirectHours: 0,
        totalHours: hours,
      },
    ],
    ...overrides,
  };
}

const signature = (key: string, schulbegleiterName: string): DaySignature => ({
  key,
  schulbegleiterName,
});

const middle = (image: PdfImage) => image.y + image.height / 2;
const centre = (image: PdfImage) => image.x + image.width / 2;

describe("renderPdf", () => {
  it("prints names and notes exactly as stored, with letters outside Western European alphabets", async () => {
    const { bytes } = await renderPdf(
      document(
        [
          day({
            schulbegleiter: "Łucja Yılmaz",
            // Typographic dashes, quotes and the ellipsis stay as they are;
            // "ffi" stays three letters for a reader of the text.
            bemerkungen: "Steffi bringt „Äpfel“ – fünf…",
          }),
          day({
            iso: "2026-11-03",
            dateLabel: "03.11.26",
            weekday: "Di",
            schulbegleiter: "Łucja Yılmaz",
            // One line per row: a line break becomes a space.
            bemerkungen: "Zeile eins\r\nZeile\tzwei",
          }),
        ],
        {
          subjectName: "Ayşe Doğan-Dvořák",
          schulbegleiterName: "Łucja Yılmaz",
        },
      ),
    );

    const [page] = await readPdf(bytes);
    expect(page.lines).toContainEqual(["Einsatznachweis Schulbegleitung"]);
    expect(page.lines).toContainEqual(["für:", "Ayşe Doğan-Dvořák"]);
    expect(page.lines).toContainEqual(["SchulbegleiterIn:", "Łucja Yılmaz"]);
    expect(page.lines).toContainEqual([
      "Mo",
      "02.11.26",
      "08:00 - 12:00",
      "4,00",
      "Łucja Yılmaz",
      "Steffi bringt „Äpfel“ – fünf…",
    ]);
    expect(page.lines).toContainEqual([
      "Di",
      "03.11.26",
      "08:00 - 12:00",
      "4,00",
      "Łucja Yılmaz",
      "Zeile eins Zeile zwei",
    ]);
    expect(page.lines).toContainEqual(["Gesamt:", "8,00"]);
    expect(pageText(page)).toContain(
      "Die Ausführung der Leistung wird bestätigt:",
    );
  });

  // Text copied from macOS file names or some PDFs can store "ü" as "u" and
  // a separate diaeresis. pdf-lib places no accents, so drawn that way the
  // dots land on the next letter ("Mul̈ler"). The PDF draws the one letter.
  it("prints a letter stored as base letter and separate accent as the one letter", async () => {
    const { bytes } = await renderPdf(
      document(
        [
          day({
            schulbegleiter: "Müller",
            bemerkungen: "Ausflug mit Dvořák",
          }),
        ],
        {
          subjectName: "Zoë Beispiel",
          schulbegleiterName: "Müller",
        },
      ),
    );

    const [page] = await readPdf(bytes);
    expect(page.lines).toContainEqual(["für:", "Zoë Beispiel"]);
    expect(page.lines).toContainEqual(["SchulbegleiterIn:", "Müller"]);
    expect(page.lines).toContainEqual([
      "Mo",
      "02.11.26",
      "08:00 - 12:00",
      "4,00",
      "Müller",
      "Ausflug mit Dvořák",
    ]);
  });

  // The font has no emoji, arrows, ticks or Chinese. Such a character prints
  // as the font's empty box (its .notdef glyph): the PDF is still made, the
  // row keeps its hours, and the place of the character stays visible.
  it("prints a character the font lacks as an empty box, and still makes the PDF", async () => {
    const { bytes } = await renderPdf(
      document([
        day({
          schulbegleiter: "李 Muster",
          bemerkungen: "Schule → Hort ✓ 😊",
        }),
      ]),
    );

    const [page] = await readPdf(bytes);
    expect(page.lines).toContainEqual([
      "Mo",
      "02.11.26",
      "08:00 - 12:00",
      "4,00",
      "□ Muster",
      "Schule □ Hort □ □",
    ]);
    expect(page.lines).toContainEqual(["Gesamt:", "4,00"]);
  });

  it("cuts a long note to the longest start that fits its cell, followed by ...", async () => {
    const note = "Ausflug in den Tierpark mit Picknick. ".repeat(50).trim();
    const { bytes } = await renderPdf(document([day({ bemerkungen: note })]));

    const [page] = await readPdf(bytes);
    const printed = page.lines.find((line) => line[1] === "02.11.26")?.[5];
    expect(printed).toMatch(/\.\.\.$/);
    const start = printed!.slice(0, -3);
    expect(note.startsWith(start)).toBe(true);
    // Measured in the same font: the Bemerkungen cell is 167.28 pt wide, less
    // 4 pt of padding on each side.
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(
      await readFile(
        join(
          process.cwd(),
          "src/features/kostentraeger-export/render/fonts/NotoSans-Regular.ttf",
        ),
      ),
    );
    const width = (text: string) => font.widthOfTextAtSize(text, 8);
    expect(width(`${start}...`)).toBeLessThanOrEqual(159.28);
    expect(width(`${note.slice(0, start.length + 1)}...`)).toBeGreaterThan(
      159.28,
    );
  });

  it("embeds only the letters it prints, so a month stays small", async () => {
    const days = Array.from({ length: 30 }, (_, index) =>
      day({
        iso: formatIsoDateUtc(new Date(Date.UTC(2026, 10, index + 1))),
        dateLabel: `${String(index + 1).padStart(2, "0")}.11.26`,
        schulbegleiter: "Łucja Yılmaz",
        bemerkungen: index % 4 === 0 ? "Ausflug in den Zoo" : "",
      }),
    );

    const { bytes } = await renderPdf(document(days));

    // The two fonts in full are over 1.2 MB; their subsets a few KB.
    expect(bytes.length).toBeLessThan(60_000);
  });

  it("draws a shared day's signatures side by side in its row, each scaled into its share of the cell", async () => {
    // A wide signature: alone it fills the row's height (75 × 12.5 pt); two
    // of them get half the cell each, so they are drawn smaller.
    const wide = pngOfSize(600, 100);
    const { bytes, missingSignatures } = await renderPdf(
      document([
        day({
          schulbegleiter: "Anna Muster, Cem Beispiel",
          signatures: [
            signature("sig/anna.png", "Anna Muster"),
            signature("sig/cem.png", "Cem Beispiel"),
          ],
        }),
        day({
          iso: "2026-11-03",
          dateLabel: "03.11.26",
          weekday: "Di",
          signatures: [signature("sig/anna-2.png", "Anna Muster")],
        }),
      ]),
      new Map([
        ["sig/anna.png", wide],
        ["sig/cem.png", wide],
        ["sig/anna-2.png", wide],
      ]),
    );

    expect(missingSignatures).toEqual([]);
    const [page] = await readPdf(bytes);
    expect(page.imagesDrawn).toHaveLength(3);
    const [left, right, alone] = page.imagesDrawn;
    expect(alone).toMatchObject({ width: 75, height: 12.5 });
    // The pair: in one row, next to each other, each smaller than alone.
    expect(middle(left)).toBe(middle(right));
    expect(left.x + left.width).toBeLessThanOrEqual(right.x);
    expect(left.width).toBeLessThan(alone.width);
    expect(right.width).toBeLessThan(alone.width);
    // Tuesday's row is below Monday's, and its single signature sits in the
    // middle of the same 90 pt wide Unterschrift column.
    expect(middle(alone)).toBeLessThan(middle(left));
    expect(centre(left)).toBeLessThan(centre(alone));
    expect(centre(alone)).toBeLessThan(centre(right));
    expect(left.x).toBeGreaterThanOrEqual(centre(alone) - 45);
    expect(right.x + right.width).toBeLessThanOrEqual(centre(alone) + 45);
  });

  it("keeps a signature at its size when two fit next to each other", async () => {
    // 3:1, as a phone's signature field: 37.5 × 12.5 pt, alone or in a pair.
    const usual = pngOfSize(300, 100);
    const { bytes } = await renderPdf(
      document([
        day({
          signatures: [
            signature("sig/anna.png", "Anna Muster"),
            signature("sig/cem.png", "Cem Beispiel"),
          ],
        }),
      ]),
      new Map([
        ["sig/anna.png", usual],
        ["sig/cem.png", usual],
      ]),
    );

    const [page] = await readPdf(bytes);
    expect(
      page.imagesDrawn.map(({ width, height }) => [width, height]),
    ).toEqual([
      [37.5, 12.5],
      [37.5, 12.5],
    ]);
  });

  it("reports each signature it could not draw, and still prints every day", async () => {
    const image = pngOfSize(300, 100);
    const { bytes, missingSignatures } = await renderPdf(
      document([
        day({
          schulbegleiter: "Anna Muster, Cem Beispiel",
          signatures: [
            signature("sig/anna.png", "Anna Muster"),
            // Not downloaded: not in the map.
            signature("sig/cem.png", "Cem Beispiel"),
          ],
        }),
        day({
          iso: "2026-11-03",
          dateLabel: "03.11.26",
          weekday: "Di",
          // Downloaded, but not an image.
          signatures: [signature("sig/broken.png", "Anna Muster")],
        }),
      ]),
      new Map([
        ["sig/anna.png", image],
        ["sig/broken.png", Buffer.from("kein Bild")],
      ]),
    );

    expect(missingSignatures).toEqual([
      { date: "2026-11-02", schulbegleiterName: "Cem Beispiel" },
      { date: "2026-11-03", schulbegleiterName: "Anna Muster" },
    ]);
    const [page] = await readPdf(bytes);
    expect(page.images).toBe(1);
    expect(page.lines.map((line) => line.slice(0, 4))).toEqual(
      expect.arrayContaining([
        ["Mo", "02.11.26", "08:00 - 12:00", "4,00"],
        ["Di", "03.11.26", "08:00 - 12:00", "4,00"],
      ]),
    );
  });

  it("holds only the signatures its own days draw", async () => {
    const image = pngOfSize(300, 100);
    const { bytes } = await renderPdf(
      document([
        day({ signatures: [signature("sig/anna.png", "Anna Muster")] }),
      ]),
      // The signatures of the whole export: the other sheet's too.
      new Map([
        ["sig/anna.png", image],
        ["sig/cem.png", image],
      ]),
    );

    expect(await imagesInFile(bytes)).toBe(1);
  });

  it("has no signature column, and reports nothing missing, when signatures are not asked for", async () => {
    const { bytes, missingSignatures } = await renderPdf(
      document([
        day({ signatures: [signature("sig/anna.png", "Anna Muster")] }),
      ]),
    );

    expect(missingSignatures).toEqual([]);
    const [page] = await readPdf(bytes);
    expect(pageText(page)).toContain("Bemerkungen");
    expect(pageText(page)).not.toContain("| Unterschrift");
    expect(page.images).toBe(0);
  });
});
