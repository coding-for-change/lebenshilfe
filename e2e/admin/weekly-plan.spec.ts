import { prisma } from "@/lib/prisma";
import { expect, signInAsHauptadmin, test } from "../fixtures";
import { CHILD, SCHOOL_DAY, SCHULBEGLEITER } from "../test-data";

// An admin plans a Schulbegleiter in the Schulbegleiter's own calendar: the
// weekly schedule ("Wöchentliche Zuweisungen"), with another child on
// Mondays. It is the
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
  await details
    .getByRole("button", { name: "Wöchentliche Zuweisungen" })
    .click();

  const dialog = page.getByRole("dialog", {
    name: "Wöchentliche Zuweisungen",
  });
  const monday = dialog.getByRole("region", { name: "Montag" });
  await expect(
    monday.getByRole("button", { name: "Montag: Einsatz entfernen" }),
  ).toHaveCount(1);
  await monday.getByRole("button", { name: "Kind", exact: true }).click();
  await monday.getByRole("combobox").last().click();
  await page.getByRole("option", { name: "Nele Zweitkind" }).click();
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toBeHidden();

  // The Monday after today: the schedule applies from today on. One block
  // per Zuweisung, with the child's name.
  await details.getByRole("button", { name: "Nächste Woche" }).click();
  await expect(
    details.getByRole("button", {
      name: "Zuweisung Nele Zweitkind 13:00–15:00",
    }),
  ).toBeVisible();
  await expect(
    details
      .getByRole("button", {
        name: `Zuweisung ${CHILD.firstName} ${CHILD.lastName} ${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime}`,
      })
      .first(),
  ).toBeVisible();

  await page.goto(`/admin/children?childId=${other.id}&tab=calendar`);
  await page.getByRole("button", { name: "Nächste Woche" }).click();
  // In the child's calendar: the Schulbegleiter's section of the block.
  await expect(
    page.getByRole("button", {
      name: `Zuweisung ${SCHULBEGLEITER.name} 13:00–15:00`,
    }),
  ).toBeVisible();
  expect(
    await prisma.assignmentPlan.count({
      where: { childId: other.id, profileId: seeded.profile.id },
    }),
  ).toBe(1);
});
