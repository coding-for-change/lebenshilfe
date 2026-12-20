import { readFile } from "node:fs/promises";
import { readXlsx } from "../../tests/xlsx";
import { expect, signIn, test } from "../fixtures";
import { addSignedWorkEntry } from "../seed";
import { totp } from "../totp";
import {
  CHILD_NAME,
  HAUPTADMIN,
  SCHOOL_DAY,
  SCHULBEGLEITER,
} from "../test-data";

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

  await signIn(page, HAUPTADMIN.email);

  // The password alone is not enough: the second step asks for the code.
  await expect(page).toHaveURL("/2fa");
  await page.getByLabel("Code").fill(totp(HAUPTADMIN.totpSecret));
  await page.getByRole("button", { name: "Bestätigen" }).click();
  await expect(page).toHaveURL("/admin");

  await page.getByRole("link", { name: "Kinder", exact: true }).click();
  await page.getByRole("row", { name: new RegExp(CHILD_NAME) }).click();
  const child = page.getByRole("dialog", { name: CHILD_NAME });
  await child.getByRole("tab", { name: "Historie" }).click();
  await child.getByRole("button", { name: "Exportieren" }).click();

  const exportDialog = page.getByRole("dialog", {
    name: "Einsatznachweis exportieren",
  });
  const month = new Intl.DateTimeFormat("de-DE", {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${workDay}T00:00:00Z`));
  await exportDialog.getByLabel("Monat").click();
  await page.getByRole("option", { name: month }).click();
  await exportDialog.getByLabel("Format").click();
  await page.getByRole("option", { name: "Excel (.xlsx)" }).click();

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
