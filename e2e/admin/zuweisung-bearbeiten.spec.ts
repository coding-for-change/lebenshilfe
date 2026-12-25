import {
  addDays,
  parseIsoDate,
  startOfWeekUtc,
  todayIsoBerlin,
} from "@/lib/dates";
import { prisma } from "@/lib/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import type { Page } from "@playwright/test";
import { expect, signInAsHauptadmin, test } from "../fixtures";
import { addSignedWorkEntry, type Seeded } from "../seed";
import { SCHOOL_DAY, SCHULBEGLEITER } from "../test-data";

// "Zuweisung bearbeiten" in the child's calendar: a click on the
// Schulbegleiter's section of the Stundenplan block opens the block's panel
// with their card open, which holds it, with that day's entries. A time beyond the Stundenplan asks first whether the
// Stundenplan changes with it; "Ja" saves both. Both tests work on a Monday
// (the next one, or the last one), so they pass on any day of the week.

/** The Monday of this week, moved by `weeks` weeks, as "YYYY-MM-DD". */
function monday(weeks: number) {
  const thisWeek = startOfWeekUtc(parseIsoDate(todayIsoBerlin()));
  return formatIsoDateUtc(addDays(thisWeek, weeks * 7));
}

/** The child's calendar, moved to the week `weeks` weeks from this one. */
async function openCalendar(page: Page, seeded: Seeded, weeks: number) {
  await signInAsHauptadmin(page);
  await page.goto(`/admin/children?childId=${seeded.child.id}&tab=calendar`);
  const step = weeks > 0 ? "Nächste Woche" : "Vorherige Woche";
  for (let i = 0; i < Math.abs(weeks); i++) {
    await page.getByRole("button", { name: step }).click();
  }
}

/** The Schulbegleiter's section on the week's Monday (the first column). */
const mondaySection = (page: Page) =>
  page
    .getByRole("button", {
      name: `Zuweisung ${SCHULBEGLEITER.name} ${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime}`,
    })
    .first();

test("a Zuweisung longer than the Stundenplan changes the Stundenplan too, after asking", async ({
  page,
  seeded,
}) => {
  const date = monday(1);
  await openCalendar(page, seeded, 1);

  await mondaySection(page).click();
  await page.getByRole("button", { name: "Bearbeiten", exact: true }).click();
  const form = page.getByRole("dialog").filter({
    hasText: `Zuweisung bearbeiten · ${SCHULBEGLEITER.name}`,
  });
  await form.getByLabel("Bis", { exact: true }).fill("13:30");
  await expect(form).toContainText(
    "Die Zuweisung reicht darüber hinaus (12:30–13:30 Uhr).",
  );
  await form
    .getByRole("radio", {
      name: "Ja, Stundenplan für diesen Tag auch auf 08:00–13:30 ändern",
    })
    .check();
  await form.getByRole("button", { name: "Speichern" }).click();

  await expect(
    page.getByText("Der Stundenplan wurde mit geändert."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Stundenplan 08:00–13:30/ }),
  ).toBeVisible();
  const day = { childId: seeded.child.id, date: parseIsoDate(date) };
  const blocks = { select: { startTime: true, endTime: true } };
  expect(
    await prisma.scheduleDay.findUnique({
      where: { childId_date: day },
      select: { blocks },
    }),
  ).toEqual({ blocks: [{ startTime: "08:00", endTime: "13:30" }] });
  expect(
    await prisma.assignmentDay.findFirst({
      where: { ...day, profileId: seeded.profile.id },
      select: { blocks },
    }),
  ).toEqual({ blocks: [{ startTime: "08:00", endTime: "13:30" }] });
});

test("an entry of the day is deleted from the calendar's details, as in the Historie", async ({
  page,
  seeded,
}) => {
  const entry = await addSignedWorkEntry(seeded, monday(-1));
  await openCalendar(page, seeded, -1);

  await mondaySection(page).click();
  // Beside the week, on a wide screen.
  const details = page.getByRole("complementary", {
    name: "Details zum Kalender",
  });
  await expect(details).toContainText("Einträge an diesem Tag");
  await details
    .getByRole("button", {
      name: `Eintrag ${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime} von ${SCHULBEGLEITER.name} löschen`,
    })
    .click();
  // The app's own question, not the browser's.
  const question = page.getByRole("dialog", {
    name: `Eintrag ${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime} von ${SCHULBEGLEITER.name} löschen?`,
  });
  await expect(question).toContainText(
    "Er lässt sich in der Historie des Kindes wiederherstellen.",
  );
  await question.getByRole("button", { name: "Löschen" }).click();

  // The toast shows once the deletion is saved: soft, so restorable.
  await expect(page.getByText("Eintrag gelöscht.")).toBeVisible();
  expect(
    await prisma.event.findUnique({
      where: { id: entry.id },
      select: { deleted: true },
    }),
  ).toEqual({ deleted: true });
});
