import { parseIsoDate } from "@/lib/dates";
import { prisma } from "@/lib/prisma";
import { formatDate } from "@/lib/utils";
import { expect, openDay, signIn, signInAsHauptadmin, test } from "../fixtures";
import { addOtherChild, addVertretungByName } from "../seed";
import { OTHER_CHILD_NAME, SCHOOL, SCHULBEGLEITER } from "../test-data";

// Desktop and phone: the Schulbegleiter's Vertretung by a typed name was
// matched to a child on submission (sent by the app's own code; the form is
// e2e/schulbegleiter/vertretung-by-name.spec.ts). Until the Hauptadmin
// checks it in Handlungsbedarf, "Zu prüfen", the Schulbegleiter sees it as
// waiting for the admin; afterwards with the child, as an assigned
// Vertretung.

test("an admin checks a matched Vertretung, and the Schulbegleiter then sees it with the child", async ({
  page,
  phone,
  seeded,
  workDay,
}) => {
  const other = await addOtherChild(seeded);
  const sent = await addVertretungByName(seeded, {
    childNameText: OTHER_CHILD_NAME,
    date: workDay,
    startTime: "13:00",
    endTime: "14:00",
  });
  expect(sent.status).toBe("QUEUED");
  const shownDate = formatDate(parseIsoDate(workDay));

  // The Schulbegleiter's phone: the entry waits for the admin.
  await signIn(phone, SCHULBEGLEITER.email);
  await openDay(phone, workDay);
  await expect(
    phone.getByText("Erfasst, die Verwaltung prüft", { exact: true }),
  ).toBeVisible();
  await expect(
    phone.getByRole("list", { name: "Arbeitseinträge" }),
  ).toHaveCount(0);

  await signInAsHauptadmin(page);
  await page.goto("/admin/handlungsbedarf");
  await expect(
    page.getByRole("heading", { name: "Zu prüfen (1)" }),
  ).toBeVisible();
  const row = page
    .getByRole("listitem")
    .filter({ hasText: `Zugeordnet: ${OTHER_CHILD_NAME}` });
  await expect(row).toContainText(SCHULBEGLEITER.name);
  // The child's school, to check the match against; it has no Zuweisung.
  await expect(row).toContainText(
    `Zugeordnet: ${OTHER_CHILD_NAME} · ${SCHOOL}`,
  );
  await expect(row).toContainText(`${shownDate}, 13:00–14:00`);
  await row
    .getByRole("button", {
      name: `Geprüft: ${OTHER_CHILD_NAME}, ${shownDate}`,
    })
    .click();
  await expect(page.getByText("Eintrag als geprüft markiert.")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Zu prüfen (0)" }),
  ).toBeVisible();
  await expect(page.getByText("Keine Einträge zu prüfen.")).toBeVisible();

  // The Schulbegleiter now sees the entry with the child, and the
  // Vertretung with the child's Stundenplan.
  await phone.reload();
  await openDay(phone, workDay);
  await expect(
    phone.getByText("Erfasst, die Verwaltung prüft", { exact: true }),
  ).toHaveCount(0);
  const entry = phone
    .getByRole("list", { name: "Arbeitseinträge" })
    .getByRole("listitem")
    .filter({ hasText: OTHER_CHILD_NAME });
  await expect(entry).toContainText("13:00–14:00");
  await expect(entry).toContainText("Signiert");

  expect(
    await prisma.pendingVertretungRequest.findMany({
      where: { substituteUserId: seeded.schulbegleiter.id },
      select: { status: true, matchedChildId: true, awaitingAdminCheck: true },
    }),
  ).toEqual([
    { status: "RESOLVED", matchedChildId: other.id, awaitingAdminCheck: false },
  ]);
});
