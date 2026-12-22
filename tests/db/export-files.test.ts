import { beforeEach, expect, it, vi } from "vitest";
import { EventType, Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { downloadObject } from "@/lib/storage";
import {
  generateCostBearerExportAction,
  generatePoolExportAction,
} from "@/features/kostentraeger-export/actions";
import type { ExportRequest } from "@/features/kostentraeger-export/schemas";
import { actAs, type TestUser } from "../session";
import { csvRows } from "../files";
import { imagesInFile, pageText, readPdf, type PdfImage } from "../pdf";
import { parseRef, readXlsx, type ReadSheet } from "../xlsx";
import {
  assign,
  auditRecords,
  createChild,
  createEntry,
  createPool,
  createUser,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
} from "./helpers";
import {
  NOVEMBER,
  PNG_1X1,
  childExport,
  csvMonth,
  namedAssistant,
} from "./billing-fixtures";

// The Kostenträger export end to end: an admin exports through the Server
// Action, and the test reads the file back the way the cost bearer does
// (CSV with csvRows, XLSX with tests/xlsx.ts, PDF with tests/pdf.ts). Every
// entry falls in November 2026 unless a test says otherwise; 2 November is a
// Monday. Generated test data only: every name is made up.

const CHILD = { firstName: "Mia", lastName: "Testkind" };
const CHILD_NAME = "Mia Testkind";
const SB_NAME = "Sam Beispiel";

/** A sheet's cells as rows of values, by row number (A … F). */
function sheetRows(sheet: ReadSheet): Map<number, (string | number | null)[]> {
  const rows = new Map<number, (string | number | null)[]>();
  for (const ref of sheet.refs) {
    const { row, column } = parseRef(ref);
    const cells = rows.get(row) ?? [];
    cells[column - 1] = sheet.cell(ref)?.value ?? null;
    rows.set(row, cells);
  }
  return rows;
}

describeDb("Kostenträger export: what the cost bearer receives", () => {
  let admin: TestUser;
  let sb: TestUser;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    // Each test chooses what the storage returns; by default every signature
    // downloads as a real PNG.
    vi.mocked(downloadObject).mockReset();
    vi.mocked(downloadObject).mockResolvedValue(PNG_1X1);
    admin = await createUser(Role.ADMIN);
    sb = (await namedAssistant(SB_NAME)).user;
    childId = (await createChild(CHILD)).id;
  });

  it.each([Role.ADMIN, Role.OWNER])(
    "bills only the child's signed, live WORK and INDIRECT entries of the month (%s)",
    async (role) => {
      const caller = await createUser(role);
      const otherChild = await createChild({ lastName: "Anderskind" });
      const entry = { userId: sb.id, childId };
      // Billed: Monday's work and Tuesday's indirect service.
      await signedEntry(entry);
      await signedEntry({
        ...entry,
        type: EventType.INDIRECT,
        date: "2026-11-03",
        startTime: "13:00",
        endTime: "14:30",
      });
      // Not billed: other months, a sick day, another child, deleted.
      await signedEntry({ ...entry, date: "2026-10-31" });
      await signedEntry({ ...entry, date: "2026-12-01" });
      await signedEntry({ ...entry, type: EventType.SICK, date: "2026-11-04" });
      await signedEntry({
        ...entry,
        childId: otherChild.id,
        date: "2026-11-05",
      });
      await signedEntry({ ...entry, date: "2026-11-09", deleted: true });
      // Not billed, but listed as unsigned: an admin's entry, and an admin's
      // correction (the signed original it replaced is deleted).
      await createEntry({ ...entry, date: "2026-11-06" });
      const original = await signedEntry({
        ...entry,
        date: "2026-11-10",
        deleted: true,
      });
      await createEntry({
        ...entry,
        date: "2026-11-10",
        endTime: "13:00",
        replacesEventId: original.id,
      });
      actAs(caller);

      const { files, unsigned } = ok(
        await generateCostBearerExportAction(childExport(childId)),
      );

      expect(files.map((f) => [f.filename, f.mimeType])).toEqual([
        ["Einsatznachweis_Mia_Testkind_2026-11.csv", "text/csv;charset=utf-8"],
      ]);
      const rows = csvRows(files[0]);
      expect(rows.slice(0, 2)).toEqual([
        ["Einsatznachweis Schulbegleitung für:", CHILD_NAME],
        ["Monat / Jahr:", "Nov 26"],
      ]);
      expect(csvMonth(files[0])).toEqual({
        billedDays: [["Mo", "02.11.26", "08:00 - 12:00", "4,00", SB_NAME, ""]],
        indirect: "1,50",
        total: "5,50",
      });
      expect(unsigned).toEqual([
        {
          date: "2026-11-06",
          schulbegleiterName: SB_NAME,
          startTime: "08:00",
          endTime: "12:00",
          type: "WORK",
          isCorrection: false,
        },
        {
          date: "2026-11-10",
          schulbegleiterName: SB_NAME,
          startTime: "08:00",
          endTime: "13:00",
          type: "WORK",
          isCorrection: true,
        },
      ]);
      const [record] = await auditRecords();
      expect(record).toMatchObject({
        actorUserId: caller.id,
        actorRole: role,
        details: { entryCount: 2, schulbegleiterUserIds: [sb.id] },
      });
    },
  );

  it("quotes notes in the CSV so they read back cell for cell, and defuses formulas", async () => {
    const entry = { userId: sb.id, childId };
    await signedEntry({ ...entry, note: 'Ausflug; "Zoo"' });
    await signedEntry({ ...entry, date: "2026-11-03", note: "=1+1" });
    await signedEntry({
      ...entry,
      date: "2026-11-04",
      note: "Zeile eins\nZeile zwei",
    });
    actAs(admin);

    const { files } = ok(
      await generateCostBearerExportAction(childExport(childId)),
    );

    // csvRows also checks the BOM and the CRLF between rows.
    expect(csvMonth(files[0]).billedDays.map((row) => row[5])).toEqual([
      'Ausflug; "Zoo"',
      "'=1+1",
      "Zeile eins\nZeile zwei",
    ]);
  });

  // #413 (B12): text pasted from some programs breaks lines with a carriage
  // return alone. Unquoted, Excel ends the row there.
  it("quotes a note with a lone carriage return, so it reads back as stored", async () => {
    await signedEntry({ userId: sb.id, childId, note: "Pause\rweiter" });
    actAs(admin);

    const { files } = ok(
      await generateCostBearerExportAction(childExport(childId)),
    );

    expect(csvMonth(files[0]).billedDays).toEqual([
      ["Mo", "02.11.26", "08:00 - 12:00", "4,00", SB_NAME, "Pause\rweiter"],
    ]);
  });

  it("delivers one XLSX per Schulbegleiter, named after them, with their own hours", async () => {
    const anna = (await namedAssistant("Anna Zweite")).user;
    await signedEntry({ userId: sb.id, childId });
    await signedEntry({
      userId: anna.id,
      childId,
      date: "2026-11-03",
      startTime: "09:00",
      endTime: "11:30",
    });
    actAs(admin);

    const { files } = ok(
      await generateCostBearerExportAction(
        childExport(childId, { format: "xlsx", scope: "per-assistant" }),
      ),
    );

    // Sorted by the Schulbegleiter's name: Anna before Sam.
    expect(files.map((f) => [f.filename, f.mimeType])).toEqual([
      [
        "Einsatznachweis_Mia_Testkind_Anna_Zweite_2026-11.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ],
      [
        "Einsatznachweis_Mia_Testkind_Sam_Beispiel_2026-11.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ],
    ]);
    const sheets = files.map((file) => {
      const { sheets } = readXlsx(Buffer.from(file.base64, "base64"));
      expect(sheets.map((sheet) => sheet.name)).toEqual(["Nov 26"]);
      return [...sheetRows(sheets[0]).values()];
    });
    const billed = (rows: (string | number | null)[][]) =>
      rows.filter((row) => typeof row[3] === "number" && row[2] !== "Gesamt:");
    const total = (rows: (string | number | null)[][]) =>
      rows.find((row) => row[2] === "Gesamt:")?.[3];

    expect(sheets[0].slice(0, 3).map((row) => row[2])).toEqual([
      CHILD_NAME,
      "Nov 26",
      "Anna Zweite",
    ]);
    expect(billed(sheets[0])).toEqual([
      ["Di", "03.11.26", "09:00 - 11:30", 2.5, "Anna Zweite", ""],
    ]);
    expect(total(sheets[0])).toBe(2.5);
    expect(sheets[1][2][2]).toBe(SB_NAME);
    expect(billed(sheets[1])).toEqual([
      ["Mo", "02.11.26", "08:00 - 12:00", 4, SB_NAME, ""],
    ]);
    expect(total(sheets[1])).toBe(4);
  });

  // #413 (B11): two files with the same name, and the browser keeps or
  // renames only one of them. The second namesake's file gets "_2"; a name
  // that occurs once keeps its plain file name.
  it("gives two Schulbegleiter with the same name their own file names", async () => {
    const namesake = (await namedAssistant(SB_NAME)).user;
    const anna = (await namedAssistant("Anna Zweite")).user;
    await signedEntry({ userId: sb.id, childId });
    await signedEntry({
      userId: namesake.id,
      childId,
      date: "2026-11-03",
      startTime: "09:00",
      endTime: "11:00",
    });
    await signedEntry({ userId: anna.id, childId, date: "2026-11-04" });
    actAs(admin);

    const { files } = ok(
      await generateCostBearerExportAction(
        childExport(childId, { scope: "per-assistant" }),
      ),
    );

    expect(files.map((f) => f.filename)).toEqual([
      "Einsatznachweis_Mia_Testkind_Anna_Zweite_2026-11.csv",
      "Einsatznachweis_Mia_Testkind_Sam_Beispiel_2026-11.csv",
      "Einsatznachweis_Mia_Testkind_Sam_Beispiel_2026-11_2.csv",
    ]);
    // Each Sam's file holds their own hours. Namesakes are ordered by their
    // account id, so the plain name goes to the lower id.
    const samSheets: Record<string, string[][]> = {
      [sb.id]: [["Mo", "02.11.26", "08:00 - 12:00", "4,00", SB_NAME, ""]],
      [namesake.id]: [["Di", "03.11.26", "09:00 - 11:00", "2,00", SB_NAME, ""]],
    };
    const [plain, numbered] = [sb.id, namesake.id].sort();
    expect(files.map((file) => csvMonth(file).billedDays)).toEqual([
      [["Mi", "04.11.26", "08:00 - 12:00", "4,00", "Anna Zweite", ""]],
      samSheets[plain],
      samSheets[numbered],
    ]);
  });

  // Which namesake gets "_2" does not depend on who works first in the
  // month, so the plain file name means the same person in every export.
  it("gives each of two namesakes the same file name in every month, whoever works first", async () => {
    const namesake = (await namedAssistant(SB_NAME)).user;
    // October: Sam works first (2 h); November: the namesake does (3 h).
    await signedEntry({
      userId: sb.id,
      childId,
      date: "2026-10-05",
      endTime: "10:00",
    });
    await signedEntry({
      userId: namesake.id,
      childId,
      date: "2026-10-06",
      endTime: "11:00",
    });
    await signedEntry({
      userId: namesake.id,
      childId,
      date: "2026-11-02",
      endTime: "11:00",
    });
    await signedEntry({
      userId: sb.id,
      childId,
      date: "2026-11-03",
      endTime: "10:00",
    });
    actAs(admin);

    const sheets = async (month: { year: number; month: number }) =>
      ok(
        await generateCostBearerExportAction(
          childExport(childId, {
            scope: "per-assistant",
            from: month,
            to: month,
          }),
        ),
      ).files;
    const october = await sheets({ year: 2026, month: 10 });
    const november = await sheets(NOVEMBER);

    expect(october.map((f) => f.filename)).toEqual([
      "Einsatznachweis_Mia_Testkind_Sam_Beispiel_2026-10.csv",
      "Einsatznachweis_Mia_Testkind_Sam_Beispiel_2026-10_2.csv",
    ]);
    expect(november.map((f) => f.filename)).toEqual([
      "Einsatznachweis_Mia_Testkind_Sam_Beispiel_2026-11.csv",
      "Einsatznachweis_Mia_Testkind_Sam_Beispiel_2026-11_2.csv",
    ]);
    // The same person's hours behind each name in both months: Sam works
    // 2 h a day, the namesake 3 h.
    const hours = (files: { base64: string }[]) =>
      files.map((file) => csvMonth(file).billedDays[0][3]);
    expect(hours(october)).toEqual(hours(november));
  });

  // #413 (B9): the PDF embeds a Unicode font. File names stay ASCII: they
  // spell such letters out, as they do umlauts.
  it("prints names and notes with letters such as Ł, ı, ş, ğ, ć and ř exactly as stored in the PDF", async () => {
    const lucja = (await namedAssistant("Łucja Yılmaz")).user;
    const child = await createChild({
      firstName: "Ayşe",
      lastName: "Doğan-Dvořák",
    });
    await signedEntry({
      userId: lucja.id,
      childId: child.id,
      note: "Ausflug mit Frau Ćwik",
    });
    actAs(admin);

    const { files } = ok(
      await generateCostBearerExportAction(
        childExport(child.id, { format: "pdf", scope: "per-assistant" }),
      ),
    );

    const [page] = await readPdf(files[0]);
    expect(page.lines).toContainEqual(["für:", "Ayşe Doğan-Dvořák"]);
    expect(page.lines).toContainEqual(["SchulbegleiterIn:", "Łucja Yılmaz"]);
    expect(page.lines).toContainEqual([
      "Mo",
      "02.11.26",
      "08:00 - 12:00",
      "4,00",
      "Łucja Yılmaz",
      "Ausflug mit Frau Ćwik",
    ]);
    expect(files.map((f) => f.filename)).toEqual([
      "Einsatznachweis_Ayse_Dogan-Dvorak_Lucja_Yilmaz_2026-11.pdf",
    ]);
  });

  // #411, decided 2026-12-19: the export adds up minutes and turns them into
  // hours once. The files show day rows with two decimals and the exact
  // total; the Excel cells hold the exact values, so Excel's sum matches.
  it("bills exact totals: three 20-minute blocks are 1,00 h, and Excel's sum matches the total", async () => {
    const entry = { userId: sb.id, childId };
    for (const [startTime, endTime] of [
      ["08:00", "08:20"],
      ["09:00", "09:20"],
      ["10:00", "10:20"],
    ]) {
      await signedEntry({ ...entry, startTime, endTime });
    }
    await signedEntry({
      ...entry,
      date: "2026-11-03",
      startTime: "08:00",
      endTime: "12:10",
    });
    actAs(admin);

    const [csv] = ok(
      await generateCostBearerExportAction(childExport(childId)),
    ).files;
    const [xlsx] = ok(
      await generateCostBearerExportAction(
        childExport(childId, { format: "xlsx" }),
      ),
    ).files;

    // Mon: 3 × 20 min = 60 min = 1,00 h (rounded per block: 3 × 0,33 =
    // 0,99). Tue: 250 min = 4,1666… h, shown as 4,17. Month: 310 min =
    // 5,1666… h, shown as 5,17 (rounded per day: 0,99 + 4,17 = 5,16).
    expect(csvMonth(csv)).toEqual({
      billedDays: [
        [
          "Mo",
          "02.11.26",
          "08:00 - 08:20, 09:00 - 09:20, 10:00 - 10:20",
          "1,00",
          SB_NAME,
          "",
        ],
        ["Di", "03.11.26", "08:00 - 12:10", "4,17", SB_NAME, ""],
      ],
      indirect: "",
      total: "5,17",
    });
    const [sheet] = readXlsx(Buffer.from(xlsx.base64, "base64")).sheets;
    const rows = [...sheetRows(sheet).values()];
    const hours = rows
      .filter((row) => typeof row[3] === "number" && row[2] !== "Gesamt:")
      .map((row) => row[3] as number);
    const total = rows.find((row) => row[2] === "Gesamt:")?.[3];
    expect(hours).toEqual([1, 250 / 60]);
    expect(total).toBe(310 / 60);
    // What Excel shows after recalculating its SUM is the cached total.
    expect(hours[0] + hours[1]).toBeCloseTo(310 / 60, 9);
  });

  // Two Schulbegleiter start at the same minute, and the Vorviertelstunde
  // goes to the block listed first (#395). The entries are listed by date,
  // start, then the order they were saved in (and their id), so every
  // export of the same entries gives it to the same Schulbegleiter, in both
  // layouts. The ids run the other way round, so an order by id alone, or
  // the database's own order for a tie, can't pass by chance.
  it("gives a tied first start's quarter hour to the entry saved first, in every export", async () => {
    const anna = (await namedAssistant("Anna Zweite")).user;
    await prisma.child.update({
      where: { id: childId },
      data: { vorviertelstunde: true },
    });
    await signedEntry({
      id: "zz-saved-first",
      userId: sb.id,
      childId,
      startTime: "08:00",
      endTime: "10:00",
      createdAt: new Date("2026-11-02T10:00:00.000Z"),
    });
    await signedEntry({
      id: "aa-saved-second",
      userId: anna.id,
      childId,
      startTime: "08:00",
      endTime: "12:00",
      createdAt: new Date("2026-11-02T10:05:00.000Z"),
    });
    actAs(admin);

    const [combined] = ok(
      await generateCostBearerExportAction(childExport(childId)),
    ).files;
    const sheets = ok(
      await generateCostBearerExportAction(
        childExport(childId, { scope: "per-assistant" }),
      ),
    ).files;

    // Sam saved first: 07:45 → 10:00 = 2.25 h; Anna 08:00 → 12:00 = 4.00 h.
    expect(csvMonth(combined).billedDays).toEqual([
      [
        "Mo",
        "02.11.26",
        "07:45 - 10:00, 08:00 - 12:00",
        "6,25",
        `${SB_NAME}, Anna Zweite`,
        "",
      ],
    ]);
    expect(sheets.map((sheet) => csvMonth(sheet).billedDays)).toEqual([
      [["Mo", "02.11.26", "08:00 - 12:00", "4,00", "Anna Zweite", ""]],
      [["Mo", "02.11.26", "07:45 - 10:00", "2,25", SB_NAME, ""]],
    ]);
  });

  it("renders a PDF over several months with one page per month", async () => {
    await signedEntry({
      userId: sb.id,
      childId,
      date: "2026-10-05",
      endTime: "10:30",
    });
    await signedEntry({ userId: sb.id, childId });
    actAs(admin);

    const { files } = ok(
      await generateCostBearerExportAction(
        childExport(childId, {
          format: "pdf",
          from: { year: 2026, month: 10 },
          to: NOVEMBER,
        }),
      ),
    );

    expect(files.map((f) => [f.filename, f.mimeType])).toEqual([
      [
        "Einsatznachweis_Mia_Testkind_2026-10_bis_2026-11.pdf",
        "application/pdf",
      ],
    ]);
    const pages = await readPdf(files[0]);
    expect(pages).toHaveLength(2);
    const [october, november] = pages;
    expect(october.lines).toContainEqual(["für:", CHILD_NAME]);
    expect(october.lines).toContainEqual(["Monat / Jahr:", "Okt 26"]);
    expect(october.lines).toContainEqual([
      "Mo",
      "05.10.26",
      "08:00 - 10:30",
      "2,50",
      SB_NAME,
    ]);
    expect(october.lines).toContainEqual(["Gesamt:", "2,50"]);
    expect(november.lines).toContainEqual(["Monat / Jahr:", "Nov 26"]);
    expect(november.lines).toContainEqual([
      "Mo",
      "02.11.26",
      "08:00 - 12:00",
      "4,00",
      SB_NAME,
    ]);
    expect(november.lines).toContainEqual(["Gesamt:", "4,00"]);
    // Without signatures: no Unterschrift column and no images.
    expect(pageText(november)).toContain("| Bemerkungen");
    expect(pageText(november)).not.toContain("| Unterschrift");
    expect(pages.map((page) => page.images)).toEqual([0, 0]);
  });

  it("embeds the signature of every billed day in the PDF, and fetches no other", async () => {
    const monday = await signedEntry({ userId: sb.id, childId });
    const tuesday = await signedEntry({
      userId: sb.id,
      childId,
      date: "2026-11-03",
    });
    await signedEntry({
      userId: sb.id,
      childId,
      date: "2026-11-04",
      deleted: true,
    });
    actAs(admin);

    const { files, missingSignatures } = ok(
      await generateCostBearerExportAction(
        childExport(childId, { format: "pdf", embedSignatures: true }),
      ),
    );

    const fetched = vi.mocked(downloadObject).mock.calls.map(([key]) => key);
    expect(fetched.sort()).toEqual(
      [monday.signatureKey, tuesday.signatureKey].sort(),
    );
    expect(missingSignatures).toEqual([]);
    const [page] = await readPdf(files[0]);
    expect(page.lines[3]).toEqual([
      "Tag",
      "Datum",
      "Uhrzeit",
      "Std.",
      "SchulbegleiterIn",
      "Bemerkungen",
      "Unterschrift",
    ]);
    expect(page.images).toBe(2);
  });

  // #413 (B8): on a day two Schulbegleiter share, the row shows each one's
  // signature, side by side in the Unterschrift cell, and one total.
  it("shows the signature of each Schulbegleiter on a shared day, side by side in the day's row", async () => {
    const anna = (await namedAssistant("Anna Zweite")).user;
    const morning = await signedEntry({
      userId: sb.id,
      childId,
      endTime: "10:00",
    });
    const late = await signedEntry({
      userId: anna.id,
      childId,
      startTime: "10:00",
      endTime: "12:00",
    });
    const tuesday = await signedEntry({
      userId: sb.id,
      childId,
      date: "2026-11-03",
    });
    actAs(admin);

    const { files, missingSignatures } = ok(
      await generateCostBearerExportAction(
        childExport(childId, { format: "pdf", embedSignatures: true }),
      ),
    );

    const fetched = vi.mocked(downloadObject).mock.calls.map(([key]) => key);
    expect(fetched.sort()).toEqual(
      [morning.signatureKey, late.signatureKey, tuesday.signatureKey].sort(),
    );
    expect(missingSignatures).toEqual([]);
    const [page] = await readPdf(files[0]);
    const row = (date: string) => page.lines.find((line) => line[1] === date);
    expect(row("02.11.26")?.slice(0, 2)).toEqual(["Mo", "02.11.26"]);
    expect(row("02.11.26")?.[3]).toBe("4,00");
    expect(page.lines).toContainEqual(["Gesamt:", "8,00"]);
    // Monday's two signatures in one row, next to each other; Tuesday's one
    // in the row below, between them, in the same column.
    expect(page.imagesDrawn).toHaveLength(3);
    const [first, second, alone] = page.imagesDrawn;
    const middle = (image: PdfImage) => image.y + image.height / 2;
    const centre = (image: PdfImage) => image.x + image.width / 2;
    expect(middle(first)).toBe(middle(second));
    expect(first.x + first.width).toBeLessThanOrEqual(second.x);
    expect(middle(alone)).toBeLessThan(middle(first));
    expect(centre(first)).toBeLessThan(centre(alone));
    expect(centre(alone)).toBeLessThan(centre(second));
  });

  // Each sheet of "Pro Schulbegleiter" carries only its own Schulbegleiter's
  // signatures, also on a shared day.
  it("puts only the Schulbegleiter's own signatures into their sheet", async () => {
    const anna = (await namedAssistant("Anna Zweite")).user;
    await signedEntry({ userId: sb.id, childId, endTime: "10:00" });
    await signedEntry({
      userId: anna.id,
      childId,
      startTime: "10:00",
      endTime: "12:00",
    });
    actAs(admin);

    const { files } = ok(
      await generateCostBearerExportAction(
        childExport(childId, {
          format: "pdf",
          scope: "per-assistant",
          embedSignatures: true,
        }),
      ),
    );

    expect(files).toHaveLength(2);
    for (const file of files) {
      const [page] = await readPdf(file);
      expect(page.images).toBe(1);
      expect(await imagesInFile(file)).toBe(1);
    }
  });

  // A signature that cannot be loaded warns but does not refuse (decided for
  // #94): the PDF is delivered, still bills every day, and the admin is told
  // which signatures are missing (Schulbegleiter and date), to export again
  // once the storage is reachable.
  it("still delivers every billed day when a signature cannot be downloaded or read, and tells the admin which are missing", async () => {
    for (const date of ["2026-11-02", "2026-11-03", "2026-11-04"]) {
      await signedEntry({ userId: sb.id, childId, date });
    }
    // The first download fails, the second is not a PNG, the third is fine.
    vi.mocked(downloadObject)
      .mockRejectedValueOnce(new Error("Speicher nicht erreichbar"))
      .mockResolvedValueOnce(Buffer.from("kein Bild"));
    actAs(admin);

    const { files, missingSignatures } = ok(
      await generateCostBearerExportAction(
        childExport(childId, { format: "pdf", embedSignatures: true }),
      ),
    );

    expect(missingSignatures).toEqual([
      { date: "2026-11-02", schulbegleiterName: SB_NAME },
      { date: "2026-11-03", schulbegleiterName: SB_NAME },
    ]);
    const [page] = await readPdf(files[0]);
    for (const [weekday, date] of [
      ["Mo", "02.11.26"],
      ["Di", "03.11.26"],
      ["Mi", "04.11.26"],
    ]) {
      expect(page.lines).toContainEqual([
        weekday,
        date,
        "08:00 - 12:00",
        "4,00",
        SB_NAME,
      ]);
    }
    expect(page.lines).toContainEqual(["Gesamt:", "12,00"]);
    expect(page.images).toBe(1);
    expect(await auditRecords()).toHaveLength(1);
  });

  it("widens each day once with both quarter hours and tops the indirect hours up to the approved ones when auffüllen is on", async () => {
    await prisma.child.update({
      where: { id: childId },
      data: {
        vorviertelstunde: true,
        nachviertelstunde: true,
        approvedIndirectHours: 3,
      },
    });
    const entry = { userId: sb.id, childId };
    // Monday in two blocks, Wednesday in one, and 1.5 indirect hours.
    await signedEntry({ ...entry, endTime: "10:00" });
    await signedEntry({ ...entry, startTime: "10:30", endTime: "12:00" });
    await signedEntry({
      ...entry,
      date: "2026-11-04",
      startTime: "09:00",
      endTime: "11:00",
    });
    await signedEntry({
      ...entry,
      type: EventType.INDIRECT,
      date: "2026-11-03",
      startTime: "13:00",
      endTime: "14:30",
    });
    actAs(admin);

    const { files } = ok(
      await generateCostBearerExportAction(
        childExport(childId, { fillWithIndirect: true }),
      ),
    );

    // A quarter hour before the day's first block and after its last one,
    // not around each block; the indirect row reaches the approved 3 hours.
    expect(csvMonth(files[0])).toEqual({
      billedDays: [
        ["Mo", "02.11.26", "07:45 - 10:00, 10:30 - 12:15", "4,00", SB_NAME, ""],
        ["Mi", "04.11.26", "08:45 - 11:15", "2,50", SB_NAME, ""],
      ],
      indirect: "3,00",
      total: "9,50",
    });
  });

  // Decided 2026-12-21: per Schulbegleiter, the top-up is split in whole
  // hundredths of an hour by the largest remainder, so the shares the sheets
  // print add up to what the combined export prints, and each Excel cell
  // holds the number it shows. Exact shares printed 3,33 three times, 9,99.
  it("prints shares of the approved hours that add up to the combined export's: 10 h between three is 3,34 + 3,33 + 3,33", async () => {
    await prisma.child.update({
      where: { id: childId },
      data: { approvedIndirectHours: 10 },
    });
    const alex = (await namedAssistant("Alex Muster")).user;
    const lina = (await namedAssistant("Lina Probe")).user;
    // One hour of indirect service each, so the three weigh the same. Sam
    // works first, so the order of the entries does not decide the tie.
    for (const [userId, date] of [
      [sb.id, "2026-11-02"],
      [lina.id, "2026-11-03"],
      [alex.id, "2026-11-04"],
    ]) {
      await signedEntry({
        userId,
        childId,
        type: EventType.INDIRECT,
        date,
        startTime: "13:00",
        endTime: "14:00",
      });
    }
    actAs(admin);
    const exported = async (overrides: Partial<ExportRequest>) =>
      ok(
        await generateCostBearerExportAction(
          childExport(childId, { fillWithIndirect: true, ...overrides }),
        ),
      ).files;

    const [combinedCsv] = await exported({});
    const sheetsCsv = await exported({ scope: "per-assistant" });
    const sheetsXlsx = await exported({
      scope: "per-assistant",
      format: "xlsx",
    });

    // Logged 3 h, approved 10 h: the combined export prints 10,00. Per
    // Schulbegleiter, 1000 hundredths in three are 333 each and one left
    // over; the remainders are equal, so it goes to the first sheet, Alex's
    // (by name): 3,34 + 3,33 + 3,33 = 10,00.
    expect(csvMonth(combinedCsv)).toMatchObject({
      indirect: "10,00",
      total: "10,00",
    });
    expect(sheetsCsv.map((file) => file.filename)).toEqual([
      "Einsatznachweis_Mia_Testkind_Alex_Muster_2026-11.csv",
      "Einsatznachweis_Mia_Testkind_Lina_Probe_2026-11.csv",
      "Einsatznachweis_Mia_Testkind_Sam_Beispiel_2026-11.csv",
    ]);
    const printed = sheetsCsv.map((file) => csvMonth(file));
    expect(printed.map((month) => [month.indirect, month.total])).toEqual([
      ["3,34", "3,34"],
      ["3,33", "3,33"],
      ["3,33", "3,33"],
    ]);
    const inHundredths = (value: string) => Number(value.replace(",", ""));
    expect(
      printed.reduce((sum, month) => sum + inHundredths(month.indirect), 0),
    ).toBe(inHundredths(csvMonth(combinedCsv).indirect));
    // The Excel cells hold the very numbers the sheets print.
    const cells = sheetsXlsx.map((file) => {
      const [sheet] = readXlsx(Buffer.from(file.base64, "base64")).sheets;
      const rows = [...sheetRows(sheet).values()];
      return ["Indirekte Leistung", "Gesamt:"].map(
        (label) => rows.find((row) => row[2] === label)?.[3],
      );
    });
    expect(cells).toEqual([
      [3.34, 3.34],
      [3.33, 3.33],
      [3.33, 3.33],
    ]);
  });
});

describeDb("pool export: what the cost bearer receives", () => {
  let admin: TestUser;
  let sb: TestUser;
  let profileId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.mocked(downloadObject).mockReset();
    vi.mocked(downloadObject).mockResolvedValue(PNG_1X1);
    admin = await createUser(Role.ADMIN);
    const assistant = await namedAssistant(SB_NAME);
    sb = assistant.user;
    profileId = assistant.profile.id;
  });

  function poolExport(poolId: string, exportWithoutUnsigned: boolean) {
    return {
      poolId,
      format: "csv" as const,
      scope: "combined" as const,
      from: NOVEMBER,
      to: NOVEMBER,
      embedSignatures: false,
      exportWithoutUnsigned,
    };
  }

  it.each([Role.ADMIN, Role.OWNER])(
    "holds the export back while pool entries wait for a signature, then bills only the signed ones (%s)",
    async (role) => {
      const caller = await createUser(role);
      const pool = await createPool({
        name: "Pool Nord",
        profileIds: [profileId],
      });
      const otherPool = await createPool();
      await signedEntry({ userId: sb.id, poolId: pool.id });
      await createEntry({ userId: sb.id, poolId: pool.id, date: "2026-11-03" });
      await signedEntry({
        userId: sb.id,
        poolId: pool.id,
        date: "2026-11-04",
        deleted: true,
      });
      await signedEntry({
        userId: sb.id,
        poolId: otherPool.id,
        date: "2026-11-05",
      });
      actAs(caller);

      const held = ok(
        await generatePoolExportAction(poolExport(pool.id, false)),
      );

      expect(held).toEqual({
        files: [],
        unsigned: [
          {
            date: "2026-11-03",
            schulbegleiterName: SB_NAME,
            startTime: "08:00",
            endTime: "12:00",
            type: "WORK",
            isCorrection: false,
          },
        ],
        missingSignatures: [],
      });
      expect(await auditRecords()).toEqual([]);

      const { files } = ok(
        await generatePoolExportAction(poolExport(pool.id, true)),
      );

      expect(files.map((f) => f.filename)).toEqual([
        "Einsatznachweis_Pool_Nord_2026-11.csv",
      ]);
      expect(csvRows(files[0])[0]).toEqual([
        "Einsatznachweis Schulbegleitung für:",
        "Pool Nord",
      ]);
      expect(csvMonth(files[0])).toEqual({
        billedDays: [["Mo", "02.11.26", "08:00 - 12:00", "4,00", SB_NAME, ""]],
        indirect: "",
        total: "4,00",
      });
      const [record] = await auditRecords();
      expect(record).toMatchObject({
        action: "POOL_EXPORT_GENERATED",
        actorUserId: caller.id,
        details: { entryCount: 1, exportWithoutUnsigned: true },
      });
    },
  );

  it("refuses a child or pool that does not exist, and a per-assistant export of a pool without entries", async () => {
    const pool = await createPool();
    actAs(admin);

    expect(
      await generateCostBearerExportAction(childExport("no-such-child")),
    ).toEqual({ ok: false, error: "Kind nicht gefunden." });
    expect(
      await generatePoolExportAction(poolExport("no-such-pool", false)),
    ).toEqual({ ok: false, error: "Pool nicht gefunden." });
    expect(
      await generatePoolExportAction({
        ...poolExport(pool.id, false),
        scope: "per-assistant",
      }),
    ).toEqual({
      ok: false,
      error: "Im gewählten Zeitraum gibt es keine Einträge für diesen Pool.",
    });
    expect(await auditRecords()).toEqual([]);
  });

  it("refuses both exports to anonymous callers and to a Schulbegleiter, even for their own child and pool", async () => {
    const child = await createChild(CHILD);
    await assign(child.id, profileId);
    const pool = await createPool({ profileIds: [profileId] });
    await signedEntry({ userId: sb.id, childId: child.id });
    await signedEntry({ userId: sb.id, poolId: pool.id, date: "2026-11-03" });
    // PDFs with signatures: an export that runs before it is refused fetches
    // the signatures from the storage.
    const withSignatures = { format: "pdf", embedSignatures: true } as const;
    const attempts = [
      () =>
        generateCostBearerExportAction(childExport(child.id, withSignatures)),
      () =>
        generatePoolExportAction({
          ...poolExport(pool.id, true),
          ...withSignatures,
        }),
    ];

    actAs(sb);
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toThrow("not an admin");
    }
    actAs(null);
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toThrow("not signed in");
    }

    expect(downloadObject).not.toHaveBeenCalled();
    expect(await auditRecords()).toEqual([]);
  });
});
