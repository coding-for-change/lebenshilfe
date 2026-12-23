import { prisma } from "@/lib/prisma";
import { expect, openDay, signDialog, signIn, test } from "../fixtures";
import { addOtherChild } from "../seed";
import {
  OTHER_CHILD_NAME,
  SCHULBEGLEITER,
  UNKNOWN_CHILD_NAME,
} from "../test-data";

// Phone: the Schulbegleiter records a Vertretung by typing a child's name,
// once for a child they neither support nor have a Vertretung planned for,
// once for a name no child has. Both get the same answer and look the same
// in the day view until an admin has dealt with them (the admin's side is
// e2e/admin/check-typed-name.spec.ts). The first is still matched to the
// child on submission, so it is billed as before.

test("a Vertretung by a child's name and one by an unknown name look the same", async ({
  page,
  seeded,
  workDay,
}) => {
  const other = await addOtherChild(seeded);

  await signIn(page, SCHULBEGLEITER.email);
  for (const name of [OTHER_CHILD_NAME, UNKNOWN_CHILD_NAME]) {
    await openDay(page, workDay);
    await page.getByRole("button", { name: "Neuer Eintrag" }).click();
    const form = page.getByRole("dialog", { name: "Neuer Eintrag" });
    await form.getByRole("button", { name: "Vertretung", exact: true }).click();
    await form.getByLabel("Name des Kindes").fill(name);
    await form.getByLabel("Start").fill("13:00");
    await form.getByLabel("Ende").fill("14:00");
    await expect(form.getByText("Dauer: 1h")).toBeVisible();
    await form.getByRole("button", { name: "Speichern & signieren" }).click();
    await signDialog(page, "Vertretung bestätigen");
    await expect(
      page.getByText("Erfasst, die Verwaltung prüft.", { exact: true }),
    ).toBeVisible();
    await expect(form).toBeHidden();
    // A fresh page for the next name, also without the toast.
    await page.reload();
  }

  await openDay(page, workDay);
  const card = (name: string) =>
    page.locator('[data-slot="card"]').filter({ hasText: name });
  const shown: string[] = [];
  for (const name of [OTHER_CHILD_NAME, UNKNOWN_CHILD_NAME]) {
    await expect(card(name)).toHaveCount(1);
    await expect(card(name)).toContainText("Erfasst, die Verwaltung prüft");
    await expect(card(name)).toContainText("13:00–14:00");
    shown.push((await card(name).innerText()).replace(name, "<Name>"));
  }
  expect(shown[0]).toBe(shown[1]);
  // The matched child shows nowhere else: no entry, no planned Vertretung.
  await expect(page.getByText(OTHER_CHILD_NAME)).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Arbeitseinträge" })).toHaveCount(
    0,
  );

  // In the database: the first name was matched on submission, with its
  // signed entry and the child's Stundenplan as the Vertretung's block; it
  // waits for an admin's check. The second waits to be assigned.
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
      orderBy: { childNameText: "asc" },
    }),
  ).toEqual([
    {
      childNameText: OTHER_CHILD_NAME,
      status: "RESOLVED",
      matchedChildId: other.id,
      awaitingAdminCheck: true,
    },
    {
      childNameText: UNKNOWN_CHILD_NAME,
      status: "PENDING",
      matchedChildId: null,
      awaitingAdminCheck: false,
    },
  ]);
  expect(
    await prisma.event.findMany({
      where: { userId },
      select: {
        type: true,
        childId: true,
        startTime: true,
        endTime: true,
        signatureKey: true,
      },
    }),
  ).toEqual([
    {
      type: "WORK",
      childId: other.id,
      startTime: "13:00",
      endTime: "14:00",
      signatureKey: expect.any(String),
    },
  ]);
  expect(
    await prisma.childVertretung.findMany({
      where: { childId: other.id },
      select: { startTime: true, endTime: true },
    }),
  ).toEqual([{ startTime: "09:00", endTime: "13:00" }]);
});
