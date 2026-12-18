import { isDeepStrictEqual } from "node:util";
import { beforeEach, expect, it, vi } from "vitest";
import { EventType, Role } from "@/generated/prisma";
import { downloadObject } from "@/lib/storage";
import {
  generateCostBearerExportAction,
  generatePoolExportAction,
} from "@/features/kostentraeger-export/actions";
import type { ActionResult } from "@/lib/action-result";
import { actAs, type TestUser } from "../session";
import { csvRows } from "../files";
import { pageText, readPdf } from "../pdf";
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

/** What the admin sees of an export besides the files themselves. */
function besidesFiles(
  result: ActionResult<{ files: unknown[] }>,
): Record<string, unknown> {
  return result.ok
    ? { ok: true, ...result.data, files: result.data.files.length }
    : result;
}

/**
 * The fields of what the admin sees of two exports, besides the files, that
 * `a` and `b` disagree on.
 */
function differingFields(
  a: ActionResult<{ files: unknown[] }>,
  b: ActionResult<{ files: unknown[] }>,
): string[] {
  const [left, right] = [besidesFiles(a), besidesFiles(b)];
  const fields = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...fields].filter(
    (field) => !isDeepStrictEqual(left[field], right[field]),
  );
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

  // Known bug B12 (#413): a note with a lone carriage return is written unquoted, so Excel splits the row there. Remove .fails when fixed.
  it.fails("quotes a note with a lone carriage return", async () => {
    await signedEntry({ userId: sb.id, childId, note: "Pause\rweiter" });
    actAs(admin);

    const { files } = ok(
      await generateCostBearerExportAction(childExport(childId)),
    );

    expect(csvMonth(files[0]).billedDays[0][5]).toBe("Pause\rweiter");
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
    expect(pageText(november)).not.toContain("Unterschrift |");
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

    const { files } = ok(
      await generateCostBearerExportAction(
        childExport(childId, { format: "pdf", embedSignatures: true }),
      ),
    );

    const fetched = vi.mocked(downloadObject).mock.calls.map(([key]) => key);
    expect(fetched.sort()).toEqual(
      [monday.signatureKey, tuesday.signatureKey].sort(),
    );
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

  // #94 asks that a missing signature "fail loudly", and leaves open whether
  // the export is then refused or delivered with a warning (pin B8a below).
  // Today it is delivered without a word. Either way the export must not
  // crash, and a PDF it delivers still bills every day.
  it("refuses the export with a message, or still delivers every billed day, when a signature cannot be downloaded or read", async () => {
    for (const date of ["2026-11-02", "2026-11-03", "2026-11-04"]) {
      await signedEntry({ userId: sb.id, childId, date });
    }
    // The first download fails, the second is not a PNG, the third is fine.
    vi.mocked(downloadObject)
      .mockRejectedValueOnce(new Error("Speicher nicht erreichbar"))
      .mockResolvedValueOnce(Buffer.from("kein Bild"));
    actAs(admin);

    const result = await generateCostBearerExportAction(
      childExport(childId, { format: "pdf", embedSignatures: true }),
    );

    if (!result.ok) {
      // A refusal names the problem, and no file left, so none is recorded.
      expect(result.error).toMatch(/Unterschrift/);
      expect(await auditRecords()).toEqual([]);
      return;
    }
    const [page] = await readPdf(result.data.files[0]);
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

  // Known bug B8a (#94): when a signature cannot be downloaded, the PDF leaves the cell empty and the admin is not told. Remove .fails when fixed.
  it.fails(
    "tells the admin when a signature is missing from the PDF",
    async () => {
      await signedEntry({ userId: sb.id, childId });
      const request = childExport(childId, {
        format: "pdf",
        embedSignatures: true,
      });
      actAs(admin);
      const complete = await generateCostBearerExportAction(request);
      const completeAgain = await generateCostBearerExportAction(request);

      vi.mocked(downloadObject).mockRejectedValueOnce(
        new Error("Speicher nicht erreichbar"),
      );
      const incomplete = await generateCostBearerExportAction(request);

      // #94 leaves open whether this is a refusal or a warning: either way
      // the answer differs from the complete export's. A field that differs
      // between two complete exports too (a time stamp, an id) does not
      // count: it says nothing about the signature.
      const changesAnyway = differingFields(complete, completeAgain);
      expect(
        differingFields(incomplete, complete).filter(
          (field) => !changesAnyway.includes(field),
        ),
        "the answer is the same as with every signature in the file",
      ).not.toEqual([]);
    },
  );

  // Known bug B8b (#413): on a day two Schulbegleiter share, the combined PDF shows only the first entry's signature. Remove .fails when fixed.
  it.fails(
    "shows the signature of each Schulbegleiter on a shared day",
    async () => {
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
      actAs(admin);

      const { files } = ok(
        await generateCostBearerExportAction(
          childExport(childId, { format: "pdf", embedSignatures: true }),
        ),
      );

      const fetched = vi.mocked(downloadObject).mock.calls.map(([key]) => key);
      expect(fetched.sort()).toEqual(
        [morning.signatureKey, late.signatureKey].sort(),
      );
      const [page] = await readPdf(files[0]);
      expect(page.lines).toContainEqual(["Gesamt:", "4,00"]);
      expect(page.images).toBe(2);
    },
  );

  // Known bug B9 (#413): the PDF drops letters outside Latin-1 from names, so "Łucja Yılmaz" is printed as "ucja Ylmaz". Remove .fails when fixed.
  it.fails(
    "prints a Schulbegleiter's name with letters outside Latin-1 intact",
    async () => {
      const lucja = (await namedAssistant("Łucja Yılmaz")).user;
      await signedEntry({ userId: lucja.id, childId });
      actAs(admin);

      const { files } = ok(
        await generateCostBearerExportAction(
          childExport(childId, { format: "pdf", scope: "per-assistant" }),
        ),
      );

      const [page] = await readPdf(files[0]);
      expect(page.lines).toContainEqual(["SchulbegleiterIn:", "Łucja Yılmaz"]);
    },
  );

  // Known bug B11 (#413): two Schulbegleiter with the same name get the same file name, so their two files cannot be told apart. Remove .fails when fixed.
  it.fails(
    "gives two Schulbegleiter with the same name different file names",
    async () => {
      const namesake = (await namedAssistant(SB_NAME)).user;
      await signedEntry({ userId: sb.id, childId });
      await signedEntry({ userId: namesake.id, childId, date: "2026-11-03" });
      actAs(admin);

      const { files } = ok(
        await generateCostBearerExportAction(
          childExport(childId, { scope: "per-assistant" }),
        ),
      );

      expect(files).toHaveLength(2);
      expect(new Set(files.map((f) => f.filename)).size).toBe(2);
    },
  );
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
