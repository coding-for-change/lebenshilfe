import { prisma } from "@/lib/prisma";
import { expect, openDay, signDialog, signIn, test } from "../fixtures";
import { listKeys } from "../s3";
import { addSignedWorkEntry } from "../seed";
import { CHILD_NAME, SCHOOL_DAY, SCHULBEGLEITER } from "../test-data";

// Phone: the day already has the Schulbegleiter's signed Direkt entry for
// the child (08:00–12:30). A second Direkt entry that overlaps it is refused
// after the signature, with the time of the entry it collides with, and
// stores nothing. An indirect service after it, with its note, is saved.
// (Recording the first entry on the phone is e2e/schulbegleiter/
// record-work.spec.ts.)

test("an overlapping Direkt entry is refused, and an indirect service with a note is saved", async ({
  page,
  seeded,
  workDay,
}) => {
  await addSignedWorkEntry(seeded, workDay);

  await signIn(page, SCHULBEGLEITER.email);
  await openDay(page, workDay);
  const entries = page.getByRole("list", { name: "Arbeitseinträge" });
  await expect(entries.getByRole("listitem")).toHaveCount(1);

  // Direkt from 11:00 to 13:00: half of it is already recorded.
  await page.getByRole("button", { name: "Neuer Eintrag" }).click();
  const form = page.getByRole("dialog", { name: "Neuer Eintrag" });
  await form.getByRole("button", { name: "Direkt", exact: true }).click();
  await expect(form.getByText(`Kind: ${CHILD_NAME}`)).toBeVisible();
  await form.getByLabel("Start").fill("11:00");
  await form.getByLabel("Ende").fill("13:00");
  await expect(form.getByText("Dauer: 2h")).toBeVisible();
  await form.getByRole("button", { name: "Speichern & signieren" }).click();
  const direct = await signDialog(page, "Arbeitszeit bestätigen");
  await expect(
    page.getByText(
      `Für diese Zeit haben Sie bei diesem Kind bereits einen Eintrag (${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime}).`,
    ),
  ).toBeVisible();

  // Nothing was saved; the form is still there to change it.
  await direct.getByRole("button", { name: "Close" }).click();
  await expect(direct).toBeHidden();
  await expect(form).toBeVisible();

  // An indirect service after the school day, with its note.
  await form.getByRole("button", { name: "Indirekt", exact: true }).click();
  await expect(form.getByLabel("Name des Kindes")).toHaveValue(CHILD_NAME);
  const saveButton = form.getByRole("button", {
    name: "Speichern & signieren",
  });
  await form.getByLabel("Start").fill("13:00");
  await form.getByLabel("Ende").fill("14:00");
  // The note is required for an indirect service, and the answer whether the
  // filled-in name is the Schulbegleiter's own child.
  await expect(saveButton).toBeDisabled();
  await form
    .getByLabel("Notiz (Pflicht)")
    .fill("Gespräch mit der Klassenlehrerin");
  await expect(saveButton).toBeDisabled();
  await form
    .getByRole("radiogroup", {
      name: `Meinen Sie das Kind ${CHILD_NAME}, das Sie begleiten?`,
    })
    .getByRole("radio", { name: "Ja" })
    .check();
  await saveButton.click();
  await signDialog(page, "Indirekte Leistung bestätigen");
  await expect(page.getByText("Indirekte Leistung gespeichert")).toBeVisible();
  await expect(form).toBeHidden();

  // After a reload, from the database: the Direkt entry as it was, and the
  // indirect service with its note, signed.
  await page.reload();
  await openDay(page, workDay);
  await expect(entries.getByRole("listitem")).toHaveCount(2);
  const indirect = entries
    .getByRole("listitem")
    .filter({ hasText: `Indirekt — ${CHILD_NAME}` });
  await expect(indirect).toContainText("13:00–14:00");
  await expect(indirect).toContainText("Signiert");
  await expect(indirect).toContainText("Gespräch mit der Klassenlehrerin");
  await expect(
    entries
      .getByRole("listitem")
      .filter({ hasNotText: "Indirekt" })
      .filter({ hasText: `${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime}` }),
  ).toHaveCount(1);

  const userId = seeded.schulbegleiter.id;
  const saved = await prisma.event.findMany({
    where: { userId },
    select: {
      type: true,
      startTime: true,
      endTime: true,
      note: true,
      signatureKey: true,
    },
    orderBy: { startTime: "asc" },
  });
  expect(saved).toEqual([
    {
      type: "WORK",
      ...SCHOOL_DAY,
      note: null,
      signatureKey: expect.any(String),
    },
    {
      type: "INDIRECT",
      startTime: "13:00",
      endTime: "14:00",
      note: "Gespräch mit der Klassenlehrerin",
      signatureKey: expect.any(String),
    },
  ]);
  // The refused entry left no signature behind: the only image in S3 is the
  // indirect service's (the seeded entry has none).
  expect(await listKeys(`signatures/events/${userId}/`)).toEqual([
    saved[1].signatureKey,
  ]);
});
