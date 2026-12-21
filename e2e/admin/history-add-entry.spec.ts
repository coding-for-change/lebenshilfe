import {
  expect,
  fillNewHistoryEntry,
  openChildHistory,
  signInAsHauptadmin,
  test,
} from "../fixtures";
import { SCHULBEGLEITER } from "../test-data";

// Desktop: the Hauptadmin adds an entry for a Schulbegleiter in the child's
// Historie ("Eintrag"). It is saved unsigned, as the admin's, and waits for
// the Schulbegleiter's confirmation.

test("the Hauptadmin adds an entry for a Schulbegleiter in the child's Historie", async ({
  page,
  workDay,
}) => {
  // A new entry starts on the browser's date: the work day.
  await page.clock.setFixedTime(new Date(`${workDay}T12:00:00Z`));
  await signInAsHauptadmin(page);
  const child = await openChildHistory(page);

  const add = await fillNewHistoryEntry(page, child, {
    person: SCHULBEGLEITER.name,
    startTime: "14:00",
    endTime: "15:00",
  });
  await expect(add.getByLabel("Datum")).toHaveValue(workDay);
  await add.getByRole("button", { name: "Speichern" }).click();

  await expect(page.getByText("Eintrag hinzugefügt.")).toBeVisible();
  await expect(add).toBeHidden();
  const added = child
    .getByRole("listitem")
    .filter({ hasText: "14:00 – 15:00" });
  await expect(added).toContainText(SCHULBEGLEITER.name);
  await expect(added).toContainText("Admin");
});
