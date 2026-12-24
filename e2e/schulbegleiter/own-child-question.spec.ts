import type { Page } from "@playwright/test";
import { prisma } from "@/lib/prisma";
import { expect, openDay, signDialog, signIn, test } from "../fixtures";
import { addOtherChild, addPlannedVertretung } from "../seed";
import { CHILD_NAME, OTHER_CHILD_NAME, SCHULBEGLEITER } from "../test-data";

// Phone: the Schulbegleiter types the name of the child they support for a
// Vertretung. The form asks "Meinen Sie das Kind …, das Sie begleiten?"
// before it saves (decided 2026-12-24). "Ja" saves the Vertretung for their
// child at once; "Nein, ein anderes Kind" sends it to the admins as a name
// of none of their children ("Erfasst, die Verwaltung prüft."). A planned
// Vertretung tapped in the form is picked from their own list: no question.

/** Fills in a Vertretung for the child's name, from 13:00 to `end`. */
async function vertretungForOwnChildName(
  page: Page,
  workDay: string,
  end: string,
) {
  await openDay(page, workDay);
  await page.getByRole("button", { name: "Neuer Eintrag" }).click();
  const form = page.getByRole("dialog", { name: "Neuer Eintrag" });
  await form.getByRole("button", { name: "Vertretung", exact: true }).click();
  await form.getByLabel("Name des Kindes").fill(CHILD_NAME);
  await form.getByLabel("Start").fill("13:00");
  await form.getByLabel("Ende").fill(end);
  const question = form.getByRole("radiogroup", {
    name: `Meinen Sie das Kind ${CHILD_NAME}, das Sie begleiten?`,
  });
  await expect(question).toBeVisible();
  // Nothing is saved before the answer.
  await expect(
    form.getByRole("button", { name: "Speichern & signieren" }),
  ).toBeDisabled();
  return { form, question };
}

test('a Vertretung by the own child\'s name: "Ja" saves it for the child', async ({
  page,
  seeded,
  workDay,
}) => {
  await signIn(page, SCHULBEGLEITER.email);
  const { form, question } = await vertretungForOwnChildName(
    page,
    workDay,
    "14:00",
  );

  await question.getByRole("radio", { name: "Ja" }).check();
  await form.getByRole("button", { name: "Speichern & signieren" }).click();
  await signDialog(page, "Vertretung bestätigen");
  await expect(
    page.getByText("Vertretung gespeichert.", { exact: true }),
  ).toBeVisible();
  await expect(form).toBeHidden();

  const userId = seeded.schulbegleiter.id;
  expect(
    await prisma.event.findMany({
      where: { userId },
      select: { type: true, childId: true, startTime: true, endTime: true },
    }),
  ).toEqual([
    {
      type: "WORK",
      childId: seeded.child.id,
      startTime: "13:00",
      endTime: "14:00",
    },
  ]);
  expect(
    await prisma.pendingVertretungRequest.findMany({
      where: { substituteUserId: userId, status: "PENDING" },
    }),
  ).toEqual([]);
});

test('a Vertretung by the own child\'s name: "Nein, ein anderes Kind" goes to the admins', async ({
  page,
  seeded,
  workDay,
}) => {
  await signIn(page, SCHULBEGLEITER.email);
  const { form, question } = await vertretungForOwnChildName(
    page,
    workDay,
    "15:00",
  );

  await question.getByRole("radio", { name: "Nein, ein anderes Kind" }).check();
  await expect(
    form.getByText(
      "Die Verwaltung prüft den Namen und ordnet den Eintrag dem richtigen Kind zu.",
    ),
  ).toBeVisible();
  await form.getByRole("button", { name: "Speichern & signieren" }).click();
  await signDialog(page, "Vertretung bestätigen");
  await expect(
    page.getByText("Erfasst, die Verwaltung prüft.", { exact: true }),
  ).toBeVisible();
  await expect(form).toBeHidden();

  // In the day view: the typed name and times, waiting for the admin.
  await page.reload();
  await openDay(page, workDay);
  const card = page
    .locator('[data-slot="card"]')
    .filter({ hasText: "Erfasst, die Verwaltung prüft" });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(CHILD_NAME);
  await expect(card).toContainText("13:00–15:00");

  // In the database: an open request without a child, and nothing for the
  // child.
  const userId = seeded.schulbegleiter.id;
  expect(
    await prisma.pendingVertretungRequest.findMany({
      where: { substituteUserId: userId },
      select: {
        childNameText: true,
        status: true,
        matchedChildId: true,
        awaitingAdminCheck: true,
      },
    }),
  ).toEqual([
    {
      childNameText: CHILD_NAME,
      status: "PENDING",
      matchedChildId: null,
      awaitingAdminCheck: false,
    },
  ]);
  expect(await prisma.event.count({ where: { userId } })).toBe(0);
  expect(
    await prisma.childVertretung.count({
      where: { childId: seeded.child.id },
    }),
  ).toBe(0);
});

test("a tapped planned Vertretung is saved for its child without the question", async ({
  page,
  seeded,
  workDay,
}) => {
  const other = await addOtherChild(seeded);
  await addPlannedVertretung(seeded, other.id, {
    date: workDay,
    startTime: "13:00",
    endTime: "15:00",
  });

  await signIn(page, SCHULBEGLEITER.email);
  await openDay(page, workDay);
  await page.getByRole("button", { name: "Neuer Eintrag" }).click();
  const form = page.getByRole("dialog", { name: "Neuer Eintrag" });
  await form.getByRole("button", { name: "Vertretung", exact: true }).click();
  await form
    .getByRole("button", {
      name: new RegExp(`${OTHER_CHILD_NAME}.*13:00–15:00`),
    })
    .click();
  await expect(form.getByLabel("Name des Kindes")).toHaveValue(
    OTHER_CHILD_NAME,
  );
  await expect(form.getByLabel("Start")).toHaveValue("13:00");
  await expect(form.getByLabel("Ende")).toHaveValue("15:00");
  await expect(form.getByRole("radiogroup")).toHaveCount(0);

  await form.getByRole("button", { name: "Speichern & signieren" }).click();
  await signDialog(page, "Vertretung bestätigen");
  await expect(
    page.getByText("Vertretung gespeichert.", { exact: true }),
  ).toBeVisible();
  await expect(form).toBeHidden();

  const userId = seeded.schulbegleiter.id;
  expect(
    await prisma.event.findMany({
      where: { userId },
      select: { type: true, childId: true, startTime: true, endTime: true },
    }),
  ).toEqual([
    { type: "WORK", childId: other.id, startTime: "13:00", endTime: "15:00" },
  ]);
  expect(
    await prisma.pendingVertretungRequest.findMany({
      where: { substituteUserId: userId, status: "PENDING" },
    }),
  ).toEqual([]);
});
