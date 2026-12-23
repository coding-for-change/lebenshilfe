import { prisma } from "@/lib/prisma";
import type { Page } from "@playwright/test";
import { expect, openDay, signDialog, signIn, test } from "../fixtures";
import { CHILD_NAME, SCHULBEGLEITER } from "../test-data";

// Phone: a tap on the dimmed area above "Neuer Eintrag" closes the form only
// while nothing is entered. Each opening starts afresh, so such a tap would
// lose what was typed (#619). The unit tests in
// src/features/timesheet/components/new-entry-sheet.test.tsx cover each kind
// of input; this proves the tap itself on a touch screen.

/** Taps the dimmed area above the form, which takes at most 92% of the screen. */
async function tapAboveForm(page: Page) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("The phone has no viewport size.");
  await page.touchscreen.tap(viewport.width / 2, 10);
}

test("a tap above the entry form closes it only while nothing is entered", async ({
  page,
  seeded,
  workDay,
}) => {
  await signIn(page, SCHULBEGLEITER.email);
  await openDay(page, workDay);
  const form = page.getByRole("dialog", { name: "Neuer Eintrag" });

  // Nothing entered yet: the tap closes the form.
  await page.getByRole("button", { name: "Neuer Eintrag" }).click();
  await expect(form.getByText(`Kind: ${CHILD_NAME}`)).toBeVisible();
  await tapAboveForm(page);
  await expect(form).toBeHidden();

  // With a note, the tap keeps the form and the note, and the entry is
  // saved with it. (The tap's click can come after the tap returns: saving
  // is what proves the form stayed open.)
  await page.getByRole("button", { name: "Neuer Eintrag" }).click();
  await form.getByLabel("Notiz (optional)").fill("Ausflug");
  await tapAboveForm(page);
  await expect(form.getByLabel("Notiz (optional)")).toHaveValue("Ausflug");
  await form.getByRole("button", { name: "Speichern & signieren" }).click();
  await signDialog(page, "Arbeitszeit bestätigen");
  await expect(page.getByText("Eintrag gespeichert (1 Kind)")).toBeVisible();
  await expect(form).toBeHidden();

  const saved = await prisma.event.findMany({
    where: { userId: seeded.schulbegleiter.id },
    select: { type: true, note: true },
  });
  expect(saved).toEqual([{ type: "WORK", note: "Ausflug" }]);
});
