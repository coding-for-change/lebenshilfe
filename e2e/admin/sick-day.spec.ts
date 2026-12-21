import { devices } from "@playwright/test";
import { MONTHS_LONG, todayIsoBerlin } from "@/lib/dates";
import { prisma } from "@/lib/prisma";
import { drawWithFinger, expect, signIn, test } from "../fixtures";
import { totp } from "../totp";
import { HAUPTADMIN, SCHULBEGLEITER } from "../test-data";

// An admin enters a Schulbegleiter's own sick day, and the Schulbegleiter
// signs it (decided 2026-12-21). Desktop for the admin: Schulbegleiter →
// the person's details → Krankheitstage → Krankheitstag eintragen. Then a
// phone for the Schulbegleiter: the sick day waits in "Änderungen
// bestätigen" and holds back the hand-over of its month until they sign it;
// signed, the month can be handed over.

/** The first day of the month before today's (Berlin), as "YYYY-MM-DD". */
function firstOfLastMonth(): { iso: string; year: number; month: number } {
  const [year, month] = todayIsoBerlin().split("-").map(Number);
  const last =
    month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  return {
    ...last,
    iso: `${last.year}-${String(last.month).padStart(2, "0")}-01`,
  };
}

test("a sick day the admin enters waits for the Schulbegleiter's signature, then the month can be handed over", async ({
  page,
  browser,
  baseURL,
  seeded,
}) => {
  const day = firstOfLastMonth();
  const monthName = `${MONTHS_LONG[day.month - 1]} ${day.year}`;

  // The admin (the Hauptadmin, with the authenticator code) enters it.
  await signIn(page, HAUPTADMIN.email);
  await expect(page).toHaveURL("/2fa");
  await page.getByLabel("Code").fill(totp(HAUPTADMIN.totpSecret));
  await page.getByRole("button", { name: "Bestätigen" }).click();
  await expect(page).toHaveURL("/admin");

  await page.getByRole("link", { name: "Schulbegleiter", exact: true }).click();
  await page
    .getByRole("row", { name: new RegExp(SCHULBEGLEITER.name) })
    .click();
  const details = page.getByRole("dialog", { name: SCHULBEGLEITER.name });
  const sickDays = details.getByRole("region", { name: "Krankheitstage" });
  await sickDays
    .getByRole("button", { name: "Krankheitstag eintragen" })
    .click();
  const enter = page.getByRole("dialog", { name: "Krankheitstag eintragen" });
  await enter.getByLabel("Datum").fill(day.iso);
  await enter.getByLabel("Hinweis (optional)").fill("Anruf am Morgen");
  await enter.getByRole("button", { name: "Speichern" }).click();
  await expect(enter).toBeHidden();
  const entered = sickDays
    .getByRole("list", { name: `Krankheitstage ${day.year}` })
    .getByRole("listitem");
  await expect(entered).toHaveCount(1);
  await expect(entered).toContainText("Bestätigung ausstehend");
  await expect(entered).toContainText("Anruf am Morgen");

  // The Schulbegleiter, on a phone.
  const phone = await browser.newContext({
    ...devices["Pixel 7"],
    baseURL,
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
  });
  try {
    const sb = await phone.newPage();
    await signIn(sb, SCHULBEGLEITER.email);

    // The start page asks to confirm it at once; put it off for now.
    const toConfirm = sb.getByRole("dialog", { name: "Änderungen bestätigen" });
    const sickDay = toConfirm.getByRole("listitem");
    await expect(sickDay).toHaveCount(1);
    await expect(sickDay).toContainText(
      `Krankheitstag am 1. ${monthName} (von der Verwaltung eingetragen)`,
    );
    await toConfirm.getByRole("button", { name: "Später" }).click();
    await expect(toConfirm).toBeHidden();

    // Its month can't be handed over while it waits.
    await sb.getByRole("button", { name: "Lehrer" }).click();
    await sb.getByRole("button", { name: "Vorheriger Monat" }).click();
    await expect(sb.getByRole("heading", { level: 1 })).toHaveText(monthName);
    await sb.getByRole("button", { name: "An Lehrkraft übergeben" }).click();
    const handover = sb.getByRole("dialog", {
      name: `Freigabe — ${monthName}`,
    });
    await expect(handover.getByRole("alert")).toContainText(
      "Es gibt noch 1 offene Korrektur in diesem Monat.",
    );
    await handover.getByLabel("Name Lehrkraft").fill("Frau Meier");
    await expect(
      handover.getByRole("button", { name: "Weiter zur Unterschrift" }),
    ).toBeDisabled();

    // It leads to the confirmation, where the Schulbegleiter signs it.
    await handover.getByRole("button", { name: "Korrekturen prüfen" }).click();
    await expect(toConfirm).toBeVisible();
    await toConfirm.getByRole("button", { name: "Signieren" }).click();
    const signing = sb.getByRole("dialog", { name: "Änderungen signieren" });
    await drawWithFinger(sb, signing.getByTestId("signature-canvas"));
    await signing.getByRole("button", { name: "Bestätigen" }).click();
    await expect(sb.getByText("Änderungen bestätigt.")).toBeVisible();
    await expect(signing).toBeHidden();

    // Signed, the month can be handed over.
    await sb.getByRole("button", { name: "An Lehrkraft übergeben" }).click();
    await expect(handover.getByRole("alert")).toHaveCount(0);
    await handover.getByLabel("Name Lehrkraft").fill("Frau Meier");
    await handover
      .getByRole("button", { name: "Weiter zur Unterschrift" })
      .click();
    const teacher = sb.getByRole("dialog", { name: monthName, exact: true });
    await drawWithFinger(sb, teacher.getByTestId("signature-canvas"));
    await teacher.getByRole("button", { name: "Bestätigen" }).click();
    await expect(sb.getByText("Monat freigegeben.")).toBeVisible();
  } finally {
    await phone.close();
  }

  // On record: the sick day is signed by the Schulbegleiter, and the month
  // is handed over.
  const stored = await prisma.event.findMany({
    where: { userId: seeded.schulbegleiter.id },
    select: { type: true, signatureKey: true, deleted: true },
  });
  expect(stored).toEqual([
    { type: "SICK", signatureKey: expect.any(String), deleted: false },
  ]);
  expect(
    await prisma.monthlyReport.count({
      where: {
        userId: seeded.schulbegleiter.id,
        year: day.year,
        month: day.month,
      },
    }),
  ).toBe(1);
});
