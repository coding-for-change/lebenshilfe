import { MONTHS_LONG, parseIsoDate } from "@/lib/dates";
import { prisma } from "@/lib/prisma";
import { CONFIRMATION_OUTDATED } from "@/features/timesheet/entries-awaiting-confirmation";
import { HANDOVER_OUTDATED } from "@/features/timesheet/handover-as-shown";
import {
  comeBackToTheApp,
  expect,
  firstWeekdaysOfLastMonth,
  signDialog,
  signIn,
  test,
} from "../fixtures";
import {
  addAdminCorrection,
  addAdminEntry,
  addSignedWorkEntry,
  deleteAsAdmin,
} from "../seed";
import { SCHULBEGLEITER } from "../test-data";

// Phone: the page loads its data again when the Schulbegleiter comes back to
// the app, and every 60 s, also while a signature pad is open. A signature
// covers exactly what was shown when the pad opened: an entry an admin added,
// changed or deleted meanwhile is never signed unseen. The server refuses,
// nothing is signed, and the Schulbegleiter or the teacher checks the new
// list and signs that (DECISIONS.md, "A refresh never costs typed input").

test("a confirmation signs only the entries shown: one an admin added while the pad was open is refused, then shown and signed", async ({
  page,
  seeded,
}) => {
  const [workDay, nextWorkDay] = firstWeekdaysOfLastMonth();
  const signed = await addSignedWorkEntry(seeded, workDay);
  await addAdminCorrection(seeded, signed, { endTime: "13:00" });
  const userId = seeded.schulbegleiter.id;
  const awaiting = () =>
    prisma.event.count({
      where: { userId, deleted: false, signatureKey: null },
    });

  await signIn(page, SCHULBEGLEITER.email);
  const toConfirm = page.getByRole("dialog", { name: "Änderungen bestätigen" });
  await expect(toConfirm.getByRole("listitem")).toHaveCount(1);
  await toConfirm.getByRole("button", { name: "Signieren" }).click();
  await expect(
    page.getByRole("dialog", { name: "Änderungen signieren" }),
  ).toBeVisible();

  // While the pad is open, an admin adds an entry, and the page loads its
  // data again: the list behind the pad has it now.
  await addAdminEntry(seeded, nextWorkDay);
  await comeBackToTheApp(page);
  await expect(
    page
      .getByRole("dialog", {
        name: "Änderungen bestätigen",
        includeHidden: true,
      })
      .getByRole("listitem", { includeHidden: true }),
  ).toHaveCount(2);

  // The signature covers the one entry shown: refused, nothing signed.
  await signDialog(page, "Änderungen signieren");
  await expect(page.getByText(CONFIRMATION_OUTDATED)).toBeVisible();
  expect(await awaiting()).toBe(2);

  // The list shows both now, and one signature confirms both.
  await expect(toConfirm.getByRole("listitem")).toHaveCount(2);
  await toConfirm.getByRole("button", { name: "Signieren" }).click();
  await signDialog(page, "Änderungen signieren");
  await expect(page.getByText("Änderungen bestätigt.")).toBeVisible();
  expect(await awaiting()).toBe(0);
});

test("the teacher signs the month as shown: when an entry is deleted while they sign, it is refused, and the new total is signed next", async ({
  page,
  seeded,
}) => {
  const [workDay, nextWorkDay] = firstWeekdaysOfLastMonth();
  const date = parseIsoDate(workDay);
  const month = `${MONTHS_LONG[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
  // Two school days of 4h 30m each.
  await addSignedWorkEntry(seeded, workDay);
  const second = await addSignedWorkEntry(seeded, nextWorkDay);
  const userId = seeded.schulbegleiter.id;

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

  // While the teacher signs, an admin deletes the second day's entry, and
  // the page loads its data again: the month behind the pad has one entry.
  await deleteAsAdmin(seeded, second);
  await comeBackToTheApp(page);
  await expect(
    page
      .getByRole("dialog", { name: `Freigabe — ${month}`, includeHidden: true })
      .getByText("Direkt", { exact: true })
      .locator("xpath=following-sibling::p[1]"),
  ).toHaveText("4h 30m");

  // The pad still says what the teacher checked, and that is refused.
  await expect(signing).toHaveAccessibleDescription(
    "2 Einträge · 9h Arbeit · 0 Krankentage",
  );
  await signDialog(page, month);
  await expect(page.getByText(HANDOVER_OUTDATED)).toBeVisible();
  await expect(handover).toBeHidden();
  expect(await prisma.monthlyReport.count({ where: { userId } })).toBe(0);

  // Opened again, it shows the month as it is now, and the teacher signs
  // that.
  await handOver.click();
  await toSignature.click();
  await expect(signing).toHaveAccessibleDescription(
    "1 Eintrag · 4h 30m Arbeit · 0 Krankentage",
  );
  await signDialog(page, month);
  await expect(page.getByText("Monat freigegeben.")).toBeVisible();
  expect(await prisma.monthlyReport.count({ where: { userId } })).toBe(1);
});
