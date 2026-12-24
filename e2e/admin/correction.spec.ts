import { readFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { readXlsx } from "../../tests/xlsx";
import {
  expect,
  fillExportDialog,
  openChildHistory,
  openDay,
  signDialog,
  signIn,
  signInAsHauptadmin,
  test,
} from "../fixtures";
import { addSignedWorkEntry } from "../seed";
import { CHILD_NAME, SCHOOL_DAY, SCHULBEGLEITER } from "../test-data";

// Two roles, two browsers: the Hauptadmin on a desktop corrects the end of a
// signed entry in the child's Historie (12:30 → 13:00). The correction waits
// for the Schulbegleiter, on a phone, in "Änderungen bestätigen": signed, the
// export bills the new time; rejected ("Ablehnen"), the signed entry counts
// again and the export bills it, as it does when the admin takes the
// correction back ("Korrektur zurücknehmen"). Both questions are the app's
// own dialog, never the browser's box. In e2e/admin/ because the admin
// starts it.

const CORRECTED_END = "13:00";

/**
 * In the open Historie: "Eintrag bearbeiten" on the signed entry of the
 * school day, and a new end. Waits until the list shows the correction.
 */
async function correctEnd(page: Page, child: Locator, endTime: string) {
  const original = child
    .getByRole("listitem")
    .filter({ hasText: `${SCHOOL_DAY.startTime} – ${SCHOOL_DAY.endTime}` });
  await expect(original).toContainText("Unterschrieben");
  await original.getByRole("button", { name: "Eintrag bearbeiten" }).click();

  const edit = page.getByRole("dialog", { name: "Eintrag bearbeiten" });
  await expect(edit.getByLabel("Mitarbeiter")).toHaveValue(SCHULBEGLEITER.name);
  await expect(edit.getByLabel("Bis")).toHaveValue(SCHOOL_DAY.endTime);
  await edit.getByLabel("Bis").fill(endTime);
  await edit.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Eintrag aktualisiert.")).toBeVisible();
  await expect(edit).toBeHidden();

  // The signed entry stays on record, struck through; the correction is
  // the admin's until the Schulbegleiter signs it.
  await expect(original).toContainText("Gelöscht/Bearbeitet");
  const correction = child
    .getByRole("listitem")
    .filter({ hasText: `${SCHOOL_DAY.startTime} – ${endTime}` });
  await expect(correction).toContainText(
    "Von der VerwaltungUnterschrift ausstehend",
  );
}

/**
 * Exports the child's month of `workDay` as XLSX from the open Historie and
 * returns the cells of the work day's rows: times (C), hours (D) and the
 * Schulbegleiter (E).
 */
async function exportedDay(page: Page, child: Locator, workDay: string) {
  const exportDialog = await fillExportDialog(page, child, workDay, {
    format: "Excel (.xlsx)",
  });
  const downloading = page.waitForEvent("download");
  await exportDialog.getByRole("button", { name: "Exportieren" }).click();
  const download = await downloading;
  const [sheet] = readXlsx(await readFile(await download.path())).sheets;
  // Column B holds the date as dd.mm.yy.
  const [year, month, day] = workDay.split("-");
  const dateLabel = `${day}.${month}.${year.slice(2)}`;
  return sheet.rows
    .filter((r) => sheet.cell(`B${r}`)?.value === dateLabel)
    .map((r) => ({
      times: sheet.cell(`C${r}`)?.value,
      hours: sheet.cell(`D${r}`)?.value,
      schulbegleiter: sheet.cell(`E${r}`)?.value,
    }));
}

test("the Schulbegleiter signs the admin's correction, and the export bills the new time", async ({
  page,
  phone,
  seeded,
  workDay,
}) => {
  await addSignedWorkEntry(seeded, workDay);
  // The export dialog offers the browser's month at most (fillExportDialog).
  await page.clock.setFixedTime(new Date(`${workDay}T12:00:00Z`));

  await signInAsHauptadmin(page);
  const child = await openChildHistory(page);
  await correctEnd(page, child, CORRECTED_END);

  // The Schulbegleiter is asked at once, and signs.
  await signIn(phone, SCHULBEGLEITER.email);
  const toConfirm = phone.getByRole("dialog", {
    name: "Änderungen bestätigen",
  });
  const corrected = toConfirm.getByRole("listitem");
  await expect(corrected).toHaveCount(1);
  await expect(corrected).toContainText(CHILD_NAME);
  await expect(corrected).toContainText(
    `${SCHOOL_DAY.startTime}–${CORRECTED_END}`,
  );
  await toConfirm.getByRole("button", { name: "Signieren" }).click();
  const signing = await signDialog(phone, "Änderungen signieren");
  await expect(phone.getByText("Änderungen bestätigt.")).toBeVisible();
  await expect(signing).toBeHidden();
  await expect(toConfirm).toBeHidden();

  await openDay(phone, workDay);
  const entry = phone
    .getByRole("list", { name: "Arbeitseinträge" })
    .getByRole("listitem");
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(`${SCHOOL_DAY.startTime}–${CORRECTED_END}`);
  await expect(entry).toContainText("5h");
  await expect(entry).toContainText("Unterschrieben");

  // The export bills the corrected time, once.
  expect(await exportedDay(page, child, workDay)).toEqual([
    {
      times: `${SCHOOL_DAY.startTime} - ${CORRECTED_END}`,
      hours: 5,
      schulbegleiter: SCHULBEGLEITER.name,
    },
  ]);
});

test("the Schulbegleiter rejects the admin's correction, and the export bills the signed entry", async ({
  page,
  phone,
  seeded,
  workDay,
}) => {
  await addSignedWorkEntry(seeded, workDay);
  await page.clock.setFixedTime(new Date(`${workDay}T12:00:00Z`));

  await signInAsHauptadmin(page);
  const child = await openChildHistory(page);
  await correctEnd(page, child, CORRECTED_END);

  await signIn(phone, SCHULBEGLEITER.email);
  const toConfirm = phone.getByRole("dialog", {
    name: "Änderungen bestätigen",
  });
  const corrected = toConfirm.getByRole("listitem");
  await expect(corrected).toContainText(
    `${SCHOOL_DAY.startTime}–${CORRECTED_END}`,
  );
  // "Ablehnen" asks first, in the app's own dialog over the list, never in
  // the browser's box; the question says what happens.
  await corrected.getByRole("button", { name: "Ablehnen" }).click();
  const question = phone.getByRole("dialog", { name: "Korrektur ablehnen?" });
  await expect(question).toBeVisible();
  await expect(question).toHaveAccessibleDescription(
    "Die Änderung der Verwaltung wird verworfen. Ihr ursprünglicher, unterschriebener Eintrag gilt wieder.",
  );
  await question.getByRole("button", { name: "Ablehnen" }).click();
  await expect(
    phone.getByText(
      "Korrektur abgelehnt. Ihr ursprünglicher Eintrag gilt wieder.",
    ),
  ).toBeVisible();
  await expect(question).toBeHidden();
  await expect(toConfirm).toBeHidden();

  // The signed entry is back, as it was.
  await openDay(phone, workDay);
  const entry = phone
    .getByRole("list", { name: "Arbeitseinträge" })
    .getByRole("listitem");
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(
    `${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime}`,
  );
  await expect(entry).toContainText("4h 30m");
  await expect(entry).toContainText("Unterschrieben");

  expect(await exportedDay(page, child, workDay)).toEqual([
    {
      times: `${SCHOOL_DAY.startTime} - ${SCHOOL_DAY.endTime}`,
      hours: 4.5,
      schulbegleiter: SCHULBEGLEITER.name,
    },
  ]);
});

test("the admin takes the correction back after asking, and the export bills the signed entry", async ({
  page,
  seeded,
  workDay,
}) => {
  await addSignedWorkEntry(seeded, workDay);
  await page.clock.setFixedTime(new Date(`${workDay}T12:00:00Z`));

  await signInAsHauptadmin(page);
  const child = await openChildHistory(page);
  await correctEnd(page, child, CORRECTED_END);

  // "Korrektur zurücknehmen" asks first, in the app's own dialog, never in
  // the browser's box. "Abbrechen" changes nothing.
  const correction = child
    .getByRole("listitem")
    .filter({ hasText: `${SCHOOL_DAY.startTime} – ${CORRECTED_END}` });
  const takeBack = correction.getByRole("button", {
    name: "Korrektur zurücknehmen",
  });
  await takeBack.click();
  const question = page.getByRole("dialog", {
    name: "Korrektur zurücknehmen?",
  });
  await expect(question).toHaveAccessibleDescription(
    `Die Korrektur wird zurückgenommen. Der ursprüngliche, unterschriebene Eintrag gilt wieder; ${SCHULBEGLEITER.name} muss nichts neu bestätigen.`,
  );
  await question.getByRole("button", { name: "Abbrechen" }).click();
  await expect(question).toBeHidden();
  await expect(correction).toContainText(
    "Von der VerwaltungUnterschrift ausstehend",
  );
  await expect(correction).not.toContainText("Gelöscht/Bearbeitet");

  await takeBack.click();
  await question.getByRole("button", { name: "Zurücknehmen" }).click();
  await expect(
    page.getByText(
      "Korrektur zurückgenommen. Der ursprüngliche, unterschriebene Eintrag gilt wieder.",
    ),
  ).toBeVisible();
  await expect(question).toBeHidden();

  // The signed entry counts again, with its signature.
  const original = child
    .getByRole("listitem")
    .filter({ hasText: `${SCHOOL_DAY.startTime} – ${SCHOOL_DAY.endTime}` });
  await expect(original).toContainText("Unterschrieben");
  await expect(original).not.toContainText("Gelöscht/Bearbeitet");
  expect(await exportedDay(page, child, workDay)).toEqual([
    {
      times: `${SCHOOL_DAY.startTime} - ${SCHOOL_DAY.endTime}`,
      hours: 4.5,
      schulbegleiter: SCHULBEGLEITER.name,
    },
  ]);
});
