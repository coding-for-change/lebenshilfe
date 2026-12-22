import { readFile } from "node:fs/promises";
import type { Download, Locator, Page } from "@playwright/test";
import { WEEKDAYS_SHORT, parseIsoDate, weekdayIndex } from "@/lib/dates";
import { pageText, readPdf, type PdfPage } from "../../tests/pdf";
import {
  expect,
  fillExportDialog,
  fillNewHistoryEntry,
  openChildHistory,
  signInAsHauptadmin,
  test,
} from "../fixtures";
import { addSchulbegleiter, addSignedWorkEntry } from "../seed";
import {
  CHILD_NAME,
  SCHOOL_DAY,
  SCHULBEGLEITER,
  SECOND_SCHULBEGLEITER,
} from "../test-data";

// Desktop: the Kostenträger export of a month with an entry nobody signed
// yet. Two Schulbegleiter signed their work on the day; the Hauptadmin adds
// a third entry in the child's Historie, which waits for its
// Schulbegleiter's signature (e2e/admin/history-add-entry.spec.ts). The export
// says so first and bills it only once signed: "Ohne diese Einträge
// exportieren" bills the signed work alone. As one PDF for the child, and as
// one PDF per Schulbegleiter. The files are read back with the repository's
// PDF reader (tests/pdf.ts).

/**
 * Starts the export in the open dialog, answers the warning about the
 * unsigned entry with "Ohne diese Einträge exportieren", and returns the
 * downloaded files: `count` of them.
 */
async function exportWithoutUnsigned(
  page: Page,
  exportDialog: Locator,
  count: number,
) {
  await exportDialog.getByRole("button", { name: "Exportieren" }).click();
  await expect(exportDialog).toContainText(
    "1 Eintrag in diesem Zeitraum ist noch nicht unterschrieben und wird deshalb nicht abgerechnet.",
  );
  const unsigned = exportDialog.getByRole("listitem");
  await expect(unsigned).toHaveCount(1);
  await expect(unsigned).toContainText("14:00–15:00");
  await expect(unsigned).toContainText(
    `${SCHULBEGLEITER.name} · von einem Admin angelegt oder wiederhergestellt`,
  );

  // Several files download one after the other.
  const downloads: Download[] = [];
  const onDownload = (download: Download) => downloads.push(download);
  page.on("download", onDownload);
  await exportDialog
    .getByRole("button", { name: "Ohne diese Einträge exportieren" })
    .click();
  await expect.poll(() => downloads.length).toBe(count);
  page.off("download", onDownload);
  await expect(exportDialog).toBeHidden();
  return Promise.all(
    downloads.map(async (download) => ({
      name: download.suggestedFilename(),
      pages: await readPdf(await readFile(await download.path())),
    })),
  );
}

test("an export with an unsigned entry warns first and bills only the signed work, as one PDF and per Schulbegleiter", async ({
  page,
  seeded,
  workDay,
}) => {
  const second = await addSchulbegleiter(SECOND_SCHULBEGLEITER);
  await addSignedWorkEntry(seeded, workDay);
  await addSignedWorkEntry(seeded, workDay, {
    userId: second.id,
    startTime: "13:00",
    endTime: "14:00",
  });
  // The export dialog offers the browser's month at most (fillExportDialog),
  // and a new entry starts on the browser's date (fillNewHistoryEntry).
  await page.clock.setFixedTime(new Date(`${workDay}T12:00:00Z`));

  await signInAsHauptadmin(page);
  const child = await openChildHistory(page);

  // The Hauptadmin's entry on the work day, unsigned.
  const add = await fillNewHistoryEntry(page, child, {
    person: SCHULBEGLEITER.name,
    startTime: "14:00",
    endTime: "15:00",
  });
  await expect(add.getByLabel("Datum")).toHaveValue(workDay);
  await add.getByRole("button", { name: "Speichern" }).click();
  await expect(add).toBeHidden();

  // The work day's row starts with the weekday and the date (dd.mm.yy).
  const date = parseIsoDate(workDay);
  const [year, month, day] = workDay.split("-");
  const dayCells = [
    WEEKDAYS_SHORT[weekdayIndex(date)],
    `${day}.${month}.${year.slice(2)}`,
  ];
  const dayRow = (page: PdfPage) =>
    page.lines.find(
      (line) => line[0] === dayCells[0] && line[1] === dayCells[1],
    );
  // The file names: "Einsatznachweis_<child>[_<Schulbegleiter>]_<YYYY-MM>".
  const fileName = (...names: string[]) =>
    `${["Einsatznachweis", ...names].join("_").replace(/ /g, "_")}_${year}-${month}.pdf`;

  // One PDF for the child: both people's signed work, 4.5 h + 1 h; the
  // unsigned hour is not in it.
  const [combined] = await exportWithoutUnsigned(
    page,
    await fillExportDialog(page, child, workDay, { format: "PDF" }),
    1,
  );
  expect(combined.name).toBe(fileName(CHILD_NAME));
  expect(combined.pages).toHaveLength(1);
  const [sheet] = combined.pages;
  expect(sheet.lines).toContainEqual(["für:", CHILD_NAME]);
  const row = dayRow(sheet);
  expect(row?.slice(3)).toEqual([
    "5,50",
    `${SCHULBEGLEITER.name}, ${SECOND_SCHULBEGLEITER.name}`,
  ]);
  expect(row?.[2]).toMatch(/^08:00 - 12:30, 13:00 -/);
  expect(sheet.lines).toContainEqual(["Gesamt:", "5,50"]);
  expect(pageText(sheet)).not.toContain("15:00");

  // One PDF per Schulbegleiter, each with only their own signed work.
  const perAssistant = await exportWithoutUnsigned(
    page,
    await fillExportDialog(page, child, workDay, {
      format: "PDF",
      scope: "Pro Schulbegleiter (eine Datei je SB)",
    }),
    2,
  );
  const files = Object.fromEntries(
    perAssistant.map((file) => [file.name, file.pages]),
  );
  expect(Object.keys(files).sort()).toEqual(
    [
      fileName(CHILD_NAME, SCHULBEGLEITER.name),
      fileName(CHILD_NAME, SECOND_SCHULBEGLEITER.name),
    ].sort(),
  );
  const [first] = files[fileName(CHILD_NAME, SCHULBEGLEITER.name)];
  expect(first.lines).toContainEqual([
    "SchulbegleiterIn:",
    SCHULBEGLEITER.name,
  ]);
  expect(dayRow(first)).toEqual([
    ...dayCells,
    `${SCHOOL_DAY.startTime} - ${SCHOOL_DAY.endTime}`,
    "4,50",
    SCHULBEGLEITER.name,
  ]);
  expect(first.lines).toContainEqual(["Gesamt:", "4,50"]);
  expect(pageText(first)).not.toContain("15:00");
  const [secondSheet] = files[fileName(CHILD_NAME, SECOND_SCHULBEGLEITER.name)];
  expect(secondSheet.lines).toContainEqual([
    "SchulbegleiterIn:",
    SECOND_SCHULBEGLEITER.name,
  ]);
  expect(dayRow(secondSheet)).toEqual([
    ...dayCells,
    "13:00 - 14:00",
    "1,00",
    SECOND_SCHULBEGLEITER.name,
  ]);
  expect(secondSheet.lines).toContainEqual(["Gesamt:", "1,00"]);
});
