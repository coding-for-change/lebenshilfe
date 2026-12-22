import {
  expect,
  fillNewHistoryEntry,
  openChildHistory,
  signInAsHauptadmin,
  test,
} from "../fixtures";
import { addInvitedSchulbegleiter } from "../seed";
import { INVITED_SCHULBEGLEITER, SCHULBEGLEITER } from "../test-data";

// Desktop: the Hauptadmin adds an entry for a Schulbegleiter in the child's
// Historie ("Eintrag"). It is saved unsigned, as the admin's, and waits for
// the Schulbegleiter's confirmation. The dialog starts with the person the
// child's plan names for the day: the seeded Schulbegleiter, assigned to the
// child on every weekday. A Schulbegleiter whose invitation is open is
// listed there, but can't be picked: nobody could confirm the entry (both
// decided 2026-12-22).

test("the Hauptadmin adds an entry for a Schulbegleiter in the child's Historie", async ({
  page,
  workDay,
}) => {
  await addInvitedSchulbegleiter(INVITED_SCHULBEGLEITER);
  // A new entry starts on the browser's date: the work day.
  await page.clock.setFixedTime(new Date(`${workDay}T12:00:00Z`));
  await signInAsHauptadmin(page);
  const child = await openChildHistory(page);

  const add = await fillNewHistoryEntry(page, child, {
    startTime: "14:00",
    endTime: "15:00",
  });
  await expect(add.getByLabel("Datum")).toHaveValue(workDay);
  const person = add.getByLabel("Mitarbeiter");
  await expect(person).toHaveText(SCHULBEGLEITER.name);

  // The list: the invited Schulbegleiter is there, disabled.
  await person.click();
  await expect(
    page.getByRole("option", {
      name: `${INVITED_SCHULBEGLEITER.name} (Einladung offen)`,
    }),
  ).toBeDisabled();
  await page.getByRole("option", { name: SCHULBEGLEITER.name }).click();
  await expect(person).toHaveText(SCHULBEGLEITER.name);

  await add.getByRole("button", { name: "Speichern" }).click();

  await expect(page.getByText("Eintrag hinzugefügt.")).toBeVisible();
  await expect(add).toBeHidden();
  const added = child
    .getByRole("listitem")
    .filter({ hasText: "14:00 – 15:00" });
  await expect(added).toContainText(SCHULBEGLEITER.name);
  await expect(added).toContainText("Admin");
});
