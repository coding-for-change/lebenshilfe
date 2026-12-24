import { EventType } from "@/generated/prisma";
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
import { addSchulbegleiter, type Seeded } from "../seed";
import {
  CHILD_NAME,
  SCHOOL_DAY,
  SCHULBEGLEITER,
  SECOND_SCHULBEGLEITER,
} from "../test-data";

// Choose, then tap (decided by the developer 2026-12-24): the day's "+"
// asks what to add and for whom, then the admin taps the section of the
// Stundenplan it is for, and the card there saves it. Both tests work on next
// week's Monday, so they pass on any day of the week.

const ADD = "Zuweisung, Vertretung oder Krankheit hinzufügen";

/** The calendar's live region, which says what to tap while placing. */
const instruction = (page: Page) =>
  page.getByRole("status").filter({ hasText: "Tippen Sie auf den Abschnitt" });
const TIME = `${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime}`;

/** Next week's Monday, as "YYYY-MM-DD". */
function nextMonday() {
  const thisWeek = startOfWeekUtc(parseIsoDate(todayIsoBerlin()));
  return formatIsoDateUtc(addDays(thisWeek, 7));
}

/** The child's calendar on next week, with "+" chosen for Monday. */
async function addOnNextMonday(page: Page, seeded: Seeded, kind: string) {
  await signInAsHauptadmin(page);
  await page.goto(`/admin/children?childId=${seeded.child.id}&tab=calendar`);
  await page.getByRole("button", { name: "Nächste Woche" }).click();
  // The first column is Monday.
  await page.getByRole("button", { name: ADD }).first().click();
  await page.getByRole("button", { name: kind, exact: true }).click();
  const menu = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Weiter" }) });
  await menu.getByRole("combobox").click();
  await page.getByRole("option", { name: SECOND_SCHULBEGLEITER.name }).click();
  await menu.getByRole("button", { name: "Weiter" }).click();
}

test("+ → Zuweisung → a tap on someone's section → Anlegen gives the day to the person chosen", async ({
  page,
  seeded,
}) => {
  const robin = await addSchulbegleiter(SECOND_SCHULBEGLEITER);
  await addOnNextMonday(page, seeded, "Zuweisung");

  await expect(instruction(page)).toContainText(
    `Zuweisung für ${SECOND_SCHULBEGLEITER.name}: Tippen Sie auf den Abschnitt im Stundenplan, für den sie gilt.`,
  );
  await page
    .getByRole("button", {
      name: `Zuweisung ${SCHULBEGLEITER.name} ${TIME}: hier eintragen`,
    })
    .click();
  const card = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Anlegen" }) });
  // Someone is there already: replacing them is preselected.
  await expect(
    card.getByRole("radio", {
      name: new RegExp(`^${SCHULBEGLEITER.name} ersetzen`),
    }),
  ).toBeChecked();
  await card.getByRole("button", { name: "Anlegen" }).click();

  await expect(instruction(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: `Zuweisung ${SECOND_SCHULBEGLEITER.name} ${TIME}`,
    }),
  ).toBeVisible();
  const profile = await prisma.schoolAssistantProfile.findUniqueOrThrow({
    where: { userId: robin.id },
    select: { id: true },
  });
  expect(
    await prisma.assignmentDay.findFirst({
      where: {
        childId: seeded.child.id,
        profileId: profile.id,
        date: parseIsoDate(nextMonday()),
      },
      select: { blocks: { select: { startTime: true, endTime: true } } },
    }),
  ).toEqual({ blocks: [{ ...SCHOOL_DAY }] });
});

test("+ → Vertretung → a tap on the sick person's section → Anlegen books the Vertretung", async ({
  page,
  seeded,
}) => {
  const robin = await addSchulbegleiter(SECOND_SCHULBEGLEITER);
  await prisma.event.create({
    data: {
      userId: seeded.schulbegleiter.id,
      type: EventType.SICK,
      date: parseIsoDate(nextMonday()),
    },
  });
  await addOnNextMonday(page, seeded, "Vertretung");

  await expect(instruction(page)).toContainText(
    `Vertretung durch ${SECOND_SCHULBEGLEITER.name}: Tippen Sie auf den Abschnitt der Person, die ausfällt.`,
  );
  await page
    .getByRole("button", {
      name: `Schulbegleiter krank: ${SCHULBEGLEITER.name} ${TIME}: hier eintragen`,
    })
    .click();
  await expect(
    page.getByText(
      `${SECOND_SCHULBEGLEITER.name} vertritt ${SCHULBEGLEITER.name} · ${TIME}`,
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Anlegen" }).click();

  await expect(page.getByText("Vertretung gespeichert.")).toBeVisible();
  const profile = await prisma.schoolAssistantProfile.findUniqueOrThrow({
    where: { userId: robin.id },
    select: { id: true },
  });
  expect(
    await prisma.vertretung.findMany({
      where: { childId: seeded.child.id, date: parseIsoDate(nextMonday()) },
      select: {
        substituteProfileId: true,
        replacedProfileId: true,
        startTime: true,
        endTime: true,
      },
    }),
  ).toEqual([
    {
      substituteProfileId: profile.id,
      replacedProfileId: seeded.profile.id,
      startTime: SCHOOL_DAY.startTime,
      endTime: SCHOOL_DAY.endTime,
    },
  ]);
});

test("Esc ends choose-then-tap inside the child's sheet, and only a second Esc closes the sheet", async ({
  page,
  seeded,
}) => {
  await addSchulbegleiter(SECOND_SCHULBEGLEITER);
  await addOnNextMonday(page, seeded, "Zuweisung");
  await expect(instruction(page)).toContainText(
    `Zuweisung für ${SECOND_SCHULBEGLEITER.name}`,
  );
  const sheet = page.getByRole("dialog", { name: CHILD_NAME });
  await expect(sheet).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(instruction(page)).toHaveCount(0);
  await expect(sheet).toBeVisible();
  // The calendar can be used again: the other days take taps.
  await expect(page.getByRole("button", { name: ADD }).nth(1)).toBeEnabled();

  // The "+" menu stays in the page while it fades out after "Weiter", and
  // an Esc meanwhile is the menu's (the first one ends the placing all the
  // same). The second Esc is for the sheet once the menu is gone.
  await expect(page.getByRole("group", { name: "Hinzufügen" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});

// A Zuweisung needs a Stundenplan (decided by the developer 2026-12-24): for a
// child without one, "+" says so up front and leads to the Wochenstundenplan.
test("+ → Zuweisung for a child without a Stundenplan says one is needed and opens the Wochenstundenplan", async ({
  page,
  seeded,
}) => {
  await prisma.schedulePlan.deleteMany({ where: { childId: seeded.child.id } });
  await prisma.scheduleDay.deleteMany({ where: { childId: seeded.child.id } });
  await signInAsHauptadmin(page);
  await page.goto(`/admin/children?childId=${seeded.child.id}&tab=calendar`);
  await page.getByRole("button", { name: "Nächste Woche" }).click();
  await page.getByRole("button", { name: ADD }).first().click();
  await page.getByRole("button", { name: "Zuweisung", exact: true }).click();

  await expect(
    page.getByText(`Für ${CHILD_NAME} gibt es noch keinen Stundenplan.`),
  ).toContainText("Eine Zuweisung braucht einen Stundenplan.");
  await expect(page.getByRole("button", { name: "Weiter" })).toHaveCount(0);
  await page.getByRole("button", { name: "Stundenplan anlegen" }).click();
  await expect(
    page.getByRole("dialog", { name: "Wochenstundenplan" }),
  ).toBeVisible();
});
