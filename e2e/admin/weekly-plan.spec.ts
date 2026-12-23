import { prisma } from "@/lib/prisma";
import { expect, signInAsHauptadmin, test } from "../fixtures";
import { CHILD, SCHULBEGLEITER } from "../test-data";

// An admin plans a Schulbegleiter in the Schulbegleiter's own calendar: the
// weekly schedule ("Wochenplan"), with another child on Mondays. It is the
// same Zuweisung as in the child's calendar, so it shows there too.

test("a child added to the Schulbegleiter's weekly schedule shows in both calendars", async ({
  page,
  seeded,
}) => {
  const other = await prisma.child.create({
    data: {
      firstName: "Nele",
      lastName: "Zweitkind",
      schedulePlans: {
        create: {
          weekday: 0,
          validFrom: new Date("1900-01-01T00:00:00.000Z"),
          blocks: { create: { startTime: "13:00", endTime: "15:00" } },
        },
      },
    },
  });

  await signInAsHauptadmin(page);
  await page.getByRole("link", { name: "Schulbegleiter", exact: true }).click();
  await page
    .getByRole("row", { name: new RegExp(SCHULBEGLEITER.name) })
    .click();
  const details = page.getByRole("dialog", { name: SCHULBEGLEITER.name });
  await details.getByRole("tab", { name: "Kalender" }).click();
  await details.getByRole("button", { name: "Wochenplan" }).click();

  const dialog = page.getByRole("dialog", { name: "Wochenplan" });
  const monday = dialog.getByRole("region", { name: "Montag" });
  await expect(
    monday.getByRole("button", { name: "Montag: Einsatz entfernen" }),
  ).toHaveCount(1);
  await monday.getByRole("button", { name: "Kind", exact: true }).click();
  await monday.getByRole("combobox").last().click();
  await page.getByRole("option", { name: "Nele Zweitkind" }).click();
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toBeHidden();

  // The Monday after today: the schedule applies from today on.
  await details.getByRole("button", { name: "Nächste Woche" }).click();
  await expect(
    details.getByRole("button", {
      name: "Stundenplan 13:00–15:00, Nele Zweitkind",
    }),
  ).toBeVisible();
  await expect(
    details
      .getByRole("button", {
        name: new RegExp(`${CHILD.firstName} ${CHILD.lastName}$`),
      })
      .first(),
  ).toBeVisible();

  await page.goto(`/admin/children?childId=${other.id}&tab=calendar`);
  await page.getByRole("button", { name: "Nächste Woche" }).click();
  await expect(
    page.getByRole("button", { name: SCHULBEGLEITER.name }).first(),
  ).toBeVisible();
  expect(
    await prisma.assignmentPlan.count({
      where: { childId: other.id, profileId: seeded.profile.id },
    }),
  ).toBe(1);
});
