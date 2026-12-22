import { readFile } from "node:fs/promises";
import { readXlsx } from "../../tests/xlsx";
import {
  expect,
  fillExportDialog,
  openChildHistory,
  signInAsHauptadmin,
  test,
} from "../fixtures";
import { addSignedWorkEntry } from "../seed";
import { CHILD_NAME, SCHOOL_DAY, SCHULBEGLEITER } from "../test-data";

// Desktop: the Hauptadmin signs in with password and authenticator code and
// downloads the Kostenträger export (Einsatznachweis) of a child's month as
// XLSX. The file is read back with the repository's strict XLSX reader.

test("the Hauptadmin exports a child's month and the day's hours are billed", async ({
  page,
  seeded,
  workDay,
}) => {
  await addSignedWorkEntry(seeded, workDay);
  // The export dialog starts on the browser's month and year and offers no
  // later month. On a weekend early in a month (or a year) the work day is in
  // the one before, so the browser's clock shows the work day. Only Date is
  // fixed; timers run.
  await page.clock.setFixedTime(new Date(`${workDay}T12:00:00Z`));

  // The password, then the code (e2e/admin/sign-in.spec.ts tests both).
  await signInAsHauptadmin(page);

  const child = await openChildHistory(page);
  const exportDialog = await fillExportDialog(page, child, workDay, {
    format: "Excel (.xlsx)",
  });

  const downloading = page.waitForEvent("download");
  await exportDialog.getByRole("button", { name: "Exportieren" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);

  const workbook = readXlsx(await readFile(await download.path()));
  expect(workbook.sheets).toHaveLength(1);
  const [sheet] = workbook.sheets;
  expect(sheet.cell("C1")?.value).toBe(CHILD_NAME);

  // The work day's row (column B holds the date as dd.mm.yy).
  const [year, monthNumber, day] = workDay.split("-");
  const dateLabel = `${day}.${monthNumber}.${year.slice(2)}`;
  const row = sheet.rows.find((r) => sheet.cell(`B${r}`)?.value === dateLabel);
  expect(row, `a row for ${dateLabel}`).toBeDefined();
  expect(sheet.cell(`C${row}`)?.value).toBe(
    `${SCHOOL_DAY.startTime} - ${SCHOOL_DAY.endTime}`,
  );
  expect(sheet.cell(`D${row}`)?.value).toBe(4.5);
  expect(sheet.cell(`E${row}`)?.value).toBe(SCHULBEGLEITER.name);
});
