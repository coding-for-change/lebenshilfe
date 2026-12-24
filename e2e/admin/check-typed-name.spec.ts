import { parseIsoDate } from "@/lib/dates";
import { prisma } from "@/lib/prisma";
import { formatDate } from "@/lib/utils";
import type { Page } from "@playwright/test";
import { expect, openDay, signIn, signInAsHauptadmin, test } from "../fixtures";
import { addOtherChild, addVertretungByName, type Seeded } from "../seed";
import {
  COST_BEARER,
  OTHER_CHILD_NAME,
  SCHOOL,
  SCHULBEGLEITER,
} from "../test-data";

// Desktop and phone: the Schulbegleiter's Vertretung by a typed name was
// matched to a child on submission (sent by the app's own code; the form is
// e2e/schulbegleiter/vertretung-by-name.spec.ts). Until the Hauptadmin deals
// with it in Handlungsbedarf, where it is in the list of Vertretungs-Anträge
// marked "Zugeordnet", the Schulbegleiter sees it as waiting for the admin.
// Confirmed, they see it with the child, as an assigned Vertretung; with
// another child chosen, with that child.

/** The Vertretung by OTHER_CHILD_NAME, matched to that child. */
async function sendMatched(seeded: Seeded, workDay: string) {
  const other = await addOtherChild(seeded);
  const sent = await addVertretungByName(seeded, {
    childNameText: OTHER_CHILD_NAME,
    date: workDay,
    startTime: "13:00",
    endTime: "14:00",
  });
  expect(sent.status).toBe("QUEUED");
  return other;
}

/** The Schulbegleiter's day: the entry waits for the admin. */
async function expectWaiting(phone: Page, workDay: string) {
  await signIn(phone, SCHULBEGLEITER.email);
  await openDay(phone, workDay);
  await expect(
    phone.getByText("Erfasst, die Verwaltung prüft", { exact: true }),
  ).toBeVisible();
  await expect(
    phone.getByRole("list", { name: "Arbeitseinträge" }),
  ).toHaveCount(0);
}

/** The Schulbegleiter's day, reloaded: the entry, signed, with the child. */
async function expectAssigned(phone: Page, workDay: string, childName: string) {
  await phone.reload();
  await openDay(phone, workDay);
  await expect(
    phone.getByText("Erfasst, die Verwaltung prüft", { exact: true }),
  ).toHaveCount(0);
  const entry = phone
    .getByRole("list", { name: "Arbeitseinträge" })
    .getByRole("listitem")
    .filter({ hasText: childName });
  await expect(entry).toContainText("13:00–14:00");
  await expect(entry).toContainText("Unterschrieben");
}

/** The matched row in Handlungsbedarf, with what tells the child apart. */
async function matchedRow(page: Page, shownDate: string) {
  await signInAsHauptadmin(page);
  await page.goto("/admin/handlungsbedarf");
  await expect(
    page.getByRole("heading", { name: "Vertretungs-Anträge (1)" }),
  ).toBeVisible();
  const row = page
    .getByRole("listitem")
    .filter({ hasText: `Zugeordnet: ${OTHER_CHILD_NAME}` });
  await expect(row).toContainText(`${shownDate}, 13:00–14:00`);
  await expect(row).toContainText(SCHULBEGLEITER.name);
  await expect(row).toContainText(`Eingegebener Name: „${OTHER_CHILD_NAME}“`);
  // The child's school and cost bearer; it has no Zuweisung.
  await expect(row).toContainText(
    `Zugeordnet: ${OTHER_CHILD_NAME} · ${SCHOOL} · Kostenträger: ${COST_BEARER}`,
  );
  return row;
}

test("an admin confirms a matched Vertretung, and the Schulbegleiter then sees it with the child", async ({
  page,
  phone,
  seeded,
  workDay,
}) => {
  const other = await sendMatched(seeded, workDay);
  const shownDate = formatDate(parseIsoDate(workDay));
  await expectWaiting(phone, workDay);

  const row = await matchedRow(page, shownDate);
  await row
    .getByRole("button", {
      name: `Bestätigen: „${OTHER_CHILD_NAME}“, ${shownDate}`,
    })
    .click();
  await expect(page.getByText("Zuordnung bestätigt.")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Vertretungs-Anträge (0)" }),
  ).toBeVisible();
  await expect(
    page.getByText("Keine offenen Vertretungs-Anträge."),
  ).toBeVisible();

  // The Schulbegleiter now sees the entry with the child.
  await expectAssigned(phone, workDay, OTHER_CHILD_NAME);
  expect(
    await prisma.pendingVertretungRequest.findMany({
      where: { substituteUserId: seeded.schulbegleiter.id },
      select: { status: true, matchedChildId: true, awaitingAdminCheck: true },
    }),
  ).toEqual([
    { status: "RESOLVED", matchedChildId: other.id, awaitingAdminCheck: false },
  ]);
});

test("an admin chooses another child for a matched Vertretung, and the Schulbegleiter then sees that child", async ({
  page,
  phone,
  seeded,
  workDay,
}) => {
  await sendMatched(seeded, workDay);
  // The child meant: made up, at another school, with nothing else in common.
  const meant = await prisma.child.create({
    data: {
      firstName: "Jona",
      lastName: "Gemeint",
      school: { create: { name: "Schule am Feldrand" } },
    },
  });
  const shownDate = formatDate(parseIsoDate(workDay));
  await expectWaiting(phone, workDay);

  const row = await matchedRow(page, shownDate);
  await row
    .getByRole("button", {
      name: `Anderes Kind: „${OTHER_CHILD_NAME}“, ${shownDate}`,
    })
    .click();
  await row.getByRole("combobox").click();
  await page.getByPlaceholder(/Vor- oder Nachname/).fill("Jona");
  await page
    .getByRole("option")
    .filter({ hasText: "Schule am Feldrand" })
    .click();
  await row
    .getByRole("button", {
      name: `Zuordnen: „${OTHER_CHILD_NAME}“, ${shownDate}`,
    })
    .click();
  await expect(page.getByText("Anderes Kind zugeordnet.")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Vertretungs-Anträge (0)" }),
  ).toBeVisible();

  await expectAssigned(phone, workDay, "Jona Gemeint");
  // The matched child's entry went; the meant child has it.
  expect(
    await prisma.event.findMany({
      where: {
        userId: seeded.schulbegleiter.id,
        date: parseIsoDate(workDay),
        startTime: "13:00",
        deleted: false,
      },
      select: { childId: true },
    }),
  ).toEqual([{ childId: meant.id }]);
});
