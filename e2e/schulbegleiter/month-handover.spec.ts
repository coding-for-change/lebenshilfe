import {
  MONTHS_LONG,
  addDays,
  isWeekend,
  parseIsoDate,
  todayIsoBerlin,
} from "@/lib/dates";
import { prisma } from "@/lib/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import { HANDOVER_OUTDATED } from "@/features/timesheet/handover-as-shown";
import { expect, openEarlierDay, signDialog, signIn, test } from "../fixtures";
import { addAdminCorrection, addSignedWorkEntry, deleteAsAdmin } from "../seed";
import { CHILD_NAME, SCHOOL_DAY, SCHULBEGLEITER } from "../test-data";

// Phone: the hand-over of last month to the teacher (Monatsabschluss). While
// an admin's correction of one of its entries waits for the Schulbegleiter,
// the hand-over is refused and says why. Once they sign the correction, the
// teacher signs the month, and the month is locked: the day view offers no
// new entry and no delete, and the server refuses both, also from a page
// that was open before the hand-over. (A sick day the admin entered holds
// the hand-over back the same way: e2e/admin/sick-day.spec.ts.) And the
// teacher signs only the month as the dialog showed it: when an entry
// changes while the dialog is open, the signature is refused, and the
// dialog, opened again, shows the new total (#524).

/** The first two weekdays of the month before today's (Berlin). */
function firstWeekdaysOfLastMonth(): [string, string] {
  const today = parseIsoDate(todayIsoBerlin());
  let first = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1),
  );
  while (isWeekend(first)) first = addDays(first, 1);
  let second = addDays(first, 1);
  while (isWeekend(second)) second = addDays(second, 1);
  return [formatIsoDateUtc(first), formatIsoDateUtc(second)];
}

const MONTH_LOCKED =
  "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.";

test("the month is handed over once the correction is signed, and is locked then", async ({
  page,
  seeded,
}) => {
  const [workDay, nextWorkDay] = firstWeekdaysOfLastMonth();
  const date = parseIsoDate(workDay);
  const month = `${MONTHS_LONG[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
  const signed = await addSignedWorkEntry(seeded, workDay);
  await addAdminCorrection(seeded, signed, { endTime: "13:00" });
  const corrected = `${SCHOOL_DAY.startTime}–13:00`;

  await signIn(page, SCHULBEGLEITER.email);
  const toConfirm = page.getByRole("dialog", { name: "Änderungen bestätigen" });
  await expect(toConfirm.getByRole("listitem")).toContainText(corrected);
  await toConfirm.getByRole("button", { name: "Später" }).click();
  await expect(toConfirm).toBeHidden();

  // The hand-over waits for the correction, and says so.
  await page.getByRole("button", { name: "Lehrer" }).click();
  await page.getByRole("button", { name: "Vorheriger Monat" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(month);
  const handOver = page.getByRole("button", { name: "An Lehrkraft übergeben" });
  await handOver.click();
  const handover = page.getByRole("dialog", { name: `Freigabe — ${month}` });
  await expect(handover.getByRole("alert")).toContainText(
    "Es gibt noch 1 offene Korrektur in diesem Monat.",
  );
  await handover.getByLabel("Name Lehrkraft").fill("Frau Meier");
  await expect(
    handover.getByRole("button", { name: "Weiter zur Unterschrift" }),
  ).toBeDisabled();

  // The Schulbegleiter signs the correction from there.
  await handover.getByRole("button", { name: "Korrekturen prüfen" }).click();
  await expect(toConfirm).toBeVisible();
  await toConfirm.getByRole("button", { name: "Signieren" }).click();
  await signDialog(page, "Änderungen signieren");
  await expect(page.getByText("Änderungen bestätigt.")).toBeVisible();
  await expect(toConfirm).toBeHidden();

  // A second tab, opened now, still shows the month open: its entry with
  // "Löschen".
  const earlier = await page.context().newPage();
  await earlier.goto("/");
  await openEarlierDay(earlier, workDay);
  const staleEntry = earlier
    .getByRole("list", { name: "Arbeitseinträge" })
    .getByRole("listitem");
  await expect(staleEntry).toContainText(corrected);
  await expect(
    staleEntry.getByRole("button", { name: "Löschen" }),
  ).toBeVisible();

  // Now the teacher signs the month. The dialog's form is there first: no
  // alert in a dialog that is still opening would prove nothing.
  await handOver.click();
  const supervisor = handover.getByLabel("Name Lehrkraft");
  await expect(supervisor).toBeVisible();
  await expect(handover.getByRole("alert")).toHaveCount(0);
  await supervisor.fill("Frau Meier");
  const toSignature = handover.getByRole("button", {
    name: "Weiter zur Unterschrift",
  });
  await expect(toSignature).toBeEnabled();
  await toSignature.click();
  await signDialog(page, month);
  await expect(page.getByText("Monat freigegeben.")).toBeVisible();
  const done = page.getByRole("dialog", { name: "Monat freigegeben" });
  await expect(done).toContainText(`${month} freigegeben`);
  await done.getByRole("button", { name: "Fertig" }).click();
  await expect(done).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Bereits an Lehrkraft übergeben" }),
  ).toBeDisabled();

  // The month's day: locked, with neither a new entry nor a delete.
  await page.getByRole("button", { name: "Tag" }).click();
  await openEarlierDay(page, workDay);
  await expect(page.getByText("gesperrt")).toBeVisible();
  const entry = page
    .getByRole("list", { name: "Arbeitseinträge" })
    .getByRole("listitem");
  await expect(entry).toContainText(corrected);
  await expect(entry).toContainText("Signiert");
  await expect(entry.getByRole("button", { name: "Löschen" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Neuer Eintrag" })).toHaveCount(
    0,
  );

  // The tab from before tries the delete: the server refuses it.
  await staleEntry.getByRole("button", { name: "Löschen" }).click();
  await expect(earlier.getByText(MONTH_LOCKED)).toBeVisible();

  // A new entry for another day of the month, from today's form: refused.
  await page.getByRole("button", { name: "Heute" }).click();
  await page.getByRole("button", { name: "Neuer Eintrag" }).click();
  const form = page.getByRole("dialog", { name: "Neuer Eintrag" });
  await form.getByLabel("Datum").fill(nextWorkDay);
  await form.getByRole("button", { name: "Direkt", exact: true }).click();
  await expect(form.getByText(`Kind: ${CHILD_NAME}`)).toBeVisible();
  await expect(form.getByLabel("Start")).toHaveValue(SCHOOL_DAY.startTime);
  await form.getByRole("button", { name: "Speichern & signieren" }).click();
  await signDialog(page, "Arbeitszeit bestätigen");
  await expect(page.getByText(MONTH_LOCKED)).toBeVisible();

  // On record: the handed-over month, its signed correction still live, and
  // nothing new.
  const userId = seeded.schulbegleiter.id;
  expect(
    await prisma.event.findMany({
      where: { userId, deleted: false },
      select: { date: true, endTime: true, signatureKey: true },
    }),
  ).toEqual([
    {
      date: parseIsoDate(workDay),
      endTime: "13:00",
      signatureKey: expect.any(String),
    },
  ]);
  expect(
    await prisma.monthlyReport.findMany({
      where: { userId },
      select: { year: true, month: true, supervisorName: true },
    }),
  ).toEqual([
    {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      supervisorName: "Frau Meier",
    },
  ]);
});

test("the teacher's signature is refused when an entry changed after the hand-over opened, and the month is signed with its new total", async ({
  page,
  seeded,
}) => {
  const [workDay, nextWorkDay] = firstWeekdaysOfLastMonth();
  const date = parseIsoDate(workDay);
  const month = `${MONTHS_LONG[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
  // Two school days of 4h 30m each.
  await addSignedWorkEntry(seeded, workDay);
  const second = await addSignedWorkEntry(seeded, nextWorkDay);

  await signIn(page, SCHULBEGLEITER.email);
  await page.getByRole("button", { name: "Lehrer" }).click();
  await page.getByRole("button", { name: "Vorheriger Monat" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(month);
  const handOver = page.getByRole("button", { name: "An Lehrkraft übergeben" });
  await handOver.click();
  const handover = page.getByRole("dialog", { name: `Freigabe — ${month}` });
  await handover.getByLabel("Name Lehrkraft").fill("Frau Meier");
  const toSignature = handover.getByRole("button", {
    name: "Weiter zur Unterschrift",
  });
  await toSignature.click();
  const signing = page.getByRole("dialog", { name: month, exact: true });
  await expect(signing).toHaveAccessibleDescription(
    "2 Einträge · 9h Arbeit · 0 Krankentage",
  );

  // While the teacher signs, an admin deletes the second day's entry.
  await deleteAsAdmin(seeded, second);
  await signDialog(page, month);

  // Nothing is signed; the dialog closes and asks to open it again.
  await expect(page.getByText(HANDOVER_OUTDATED)).toBeVisible();
  await expect(handover).toBeHidden();
  const userId = seeded.schulbegleiter.id;
  expect(await prisma.monthlyReport.count({ where: { userId } })).toBe(0);

  // Opened again, it shows the month as it is now, still with the teacher's
  // name, and the teacher signs that.
  await handOver.click();
  await expect(handover.getByLabel("Name Lehrkraft")).toHaveValue("Frau Meier");
  await toSignature.click();
  await expect(signing).toHaveAccessibleDescription(
    "1 Eintrag · 4h 30m Arbeit · 0 Krankentage",
  );
  await signDialog(page, month);
  await expect(page.getByText("Monat freigegeben.")).toBeVisible();
  expect(
    await prisma.monthlyReport.findMany({
      where: { userId },
      select: { year: true, month: true, supervisorName: true },
    }),
  ).toEqual([
    {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      supervisorName: "Frau Meier",
    },
  ]);
});
