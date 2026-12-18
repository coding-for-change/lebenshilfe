import { drawWithFinger, expect, signIn, test } from "../fixtures";
import { CHILD_NAME, SCHOOL_DAY, SCHULBEGLEITER } from "../test-data";

// Phone: a Schulbegleiter records the day's work for the assigned child and
// signs it with a finger. Proves sign-in, the entry form with the times from
// the Stundenplan, the signature upload to S3 and the saved entry together.

test("a Schulbegleiter records the day's work and signs it", async ({
  page,
  workDay,
}) => {
  await signIn(page, SCHULBEGLEITER.email);

  // The day view opens on the work day ("today" for the browser).
  const dayTitle = new Intl.DateTimeFormat("de-DE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${workDay}T00:00:00Z`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(dayTitle);
  await expect(page.getByText("Keine Einträge")).toBeVisible();

  await page.getByRole("button", { name: "Neuer Eintrag" }).click();
  const form = page.getByRole("dialog", { name: "Neuer Eintrag" });
  await form.getByRole("button", { name: "Direkt", exact: true }).click();
  // The only child assigned today, and the times of its Stundenplan.
  await expect(form.getByText(`Kind: ${CHILD_NAME}`)).toBeVisible();
  await expect(form.getByLabel("Start")).toHaveValue(SCHOOL_DAY.startTime);
  await expect(form.getByLabel("Ende")).toHaveValue(SCHOOL_DAY.endTime);
  await form.getByRole("button", { name: "Speichern & signieren" }).click();

  const signature = page.getByRole("dialog", {
    name: "Arbeitszeit bestätigen",
  });
  const confirm = signature.getByRole("button", { name: "Bestätigen" });
  await expect(confirm).toBeDisabled();
  // The field takes strokes once the dialog has finished opening.
  await expect(async () => {
    await drawWithFinger(page, signature.getByTestId("signature-canvas"));
    await expect(confirm).toBeEnabled({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await confirm.click();

  await expect(page.getByText("Eintrag gespeichert (1 Kind)")).toBeVisible();
  await expect(signature).toBeHidden();

  // After a reload the entry comes from the database: signed, with its times.
  await page.reload();
  const entries = page.getByRole("list", { name: "Einträge" });
  await expect(entries.getByRole("listitem")).toHaveCount(1);
  const entry = entries.getByRole("listitem").filter({ hasText: CHILD_NAME });
  await expect(entry).toContainText(
    `${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime}`,
  );
  await expect(entry).toContainText("4h 30m");
  await expect(entry).toContainText("Signiert");
});
