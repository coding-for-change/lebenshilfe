import type { Page } from "@playwright/test";
import { prisma } from "@/lib/prisma";
import {
  comeBackToTheApp,
  enterTotpCode,
  expect,
  signIn,
  test,
} from "../fixtures";
import { addAdminWithoutTwoFactor } from "../seed";
import { HAUPTADMIN, NEW_ADMIN, PASSWORD } from "../test-data";
import { fromBase32, totp, wrongTotp } from "../totp";

// Desktop: an admin's sign-in needs a second factor. The password alone
// leads to the code; a wrong code keeps the admin there; the right one opens
// the admin area. An admin who has not set up two-factor authentication yet
// is sent to set it up before anything else, and gets in once it is set up.
// The set-up is finished only once the admin confirms that the recovery codes
// are saved: until then the same codes come back, when the page loads its
// data again and after a full reload.

/** Signs out through the account menu at the foot of the sidebar. */
async function signOut(page: Page, email: string) {
  await page.getByRole("button", { name: new RegExp(email) }).click();
  await page.getByRole("menuitem", { name: "Abmelden" }).click();
  await expect(page).toHaveURL("/login");
}

test("the Hauptadmin needs the right code after the password, and signing out ends the session", async ({
  page,
}) => {
  await signIn(page, HAUPTADMIN.email);
  await expect(page).toHaveURL("/2fa");
  // The password alone does not open the admin area.
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login\?error=/);

  await page.goto("/2fa");
  await expect(
    page.getByText("Bestätigung in zwei Schritten", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("Code").fill(wrongTotp(HAUPTADMIN.totpSecret));
  await page.getByRole("button", { name: "Bestätigen" }).click();
  await expect(
    page.getByText(
      "Der Code ist ungültig oder abgelaufen. Bitte versuchen Sie es erneut.",
    ),
  ).toBeVisible();
  await expect(page).toHaveURL("/2fa");

  // The right code opens the admin area.
  await enterTotpCode(page, HAUPTADMIN.totpSecret);
  await expect(
    page.getByRole("link", { name: "Kinder", exact: true }),
  ).toBeVisible();

  await signOut(page, HAUPTADMIN.email);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login\?error=/);
  await expect(page.getByText("Bitte melden Sie sich an.")).toBeVisible();
});

test("an admin without two-factor authentication sets it up first and then gets in", async ({
  page,
}) => {
  const admin = await addAdminWithoutTwoFactor(NEW_ADMIN);

  // The password is enough to sign in, but the admin area is closed until
  // the second factor is set up.
  await signIn(page, NEW_ADMIN.email);
  await expect(page).toHaveURL("/2fa/setup");
  await page.goto("/admin");
  await expect(page).toHaveURL("/2fa/setup");

  const setup = page.getByText("Zwei-Faktor-Authentifizierung einrichten", {
    exact: true,
  });
  await expect(setup).toBeVisible();
  await page.getByLabel("Passwort").fill("Falsches-Passwort-2026!");
  await page.getByRole("button", { name: "Weiter" }).click();
  await expect(
    page.getByText(
      "Das Passwort ist falsch oder die Aktivierung ist fehlgeschlagen.",
    ),
  ).toBeVisible();
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.getByRole("button", { name: "Weiter" }).click();

  // The key an authenticator app would get from the QR code, typed in by
  // hand: the code is computed from it, as the app would.
  const manualKey = page.getByText(/^[A-Z2-7]{16,}=*$/);
  await expect(manualKey).toBeVisible();
  const key = fromBase32((await manualKey.textContent()) ?? "");

  await page.getByLabel("Code aus der App").fill(wrongTotp(key));
  await page.getByRole("button", { name: "Aktivieren" }).click();
  await expect(
    page.getByText(
      "Der Code ist ungültig. Prüfen Sie die Uhrzeit Ihres Geräts und versuchen Sie es erneut.",
    ),
  ).toBeVisible();
  await page.getByLabel("Code aus der App").fill(totp(key));
  await page.getByRole("button", { name: "Aktivieren" }).click();

  // The recovery codes. The admin saves them in another app and comes back:
  // the page loads its data again, now with 2FA set up, and the codes stay.
  const finish = page.getByRole("button", { name: "Fertig" });
  await expect(finish).toBeDisabled();
  const codes = page.getByRole("listitem");
  await expect(codes).toHaveCount(10);
  const shown = await codes.allTextContents();
  const reloaded = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/2fa/setup" &&
      response.request().headers()["rsc"] === "1",
  );
  await comeBackToTheApp(page);
  expect((await reloaded).status()).toBe(200);
  await expect(page).toHaveURL("/2fa/setup");
  await expect(codes).toHaveText(shown);
  await expect(finish).toBeDisabled();

  // A full reload (the phone closed the browser in the background, or the
  // page was loaded anew): the same codes, still to be confirmed.
  await page.reload();
  await expect(page).toHaveURL("/2fa/setup");
  await expect(codes).toHaveText(shown);
  await expect(finish).toBeDisabled();
  // The admin area stays closed until they are confirmed.
  await page.goto("/admin");
  await expect(page).toHaveURL("/2fa/setup");
  await expect(codes).toHaveText(shown);

  // Then into the admin area.
  await page
    .getByLabel(
      "Ich habe die Wiederherstellungscodes an einem sicheren Ort gespeichert.",
    )
    .check();
  await finish.click();
  await expect(page).toHaveURL("/admin");
  await expect(
    page.getByRole("link", { name: "Kinder", exact: true }),
  ).toBeVisible();
  expect(
    await prisma.user.findUniqueOrThrow({
      where: { id: admin.id },
      select: { twoFactorEnabled: true, twoFactorBackupCodesConfirmedAt: true },
    }),
  ).toEqual({
    twoFactorEnabled: true,
    twoFactorBackupCodesConfirmedAt: expect.any(Date),
  });

  // From now on the sign-in asks for the code, and the codes are not shown
  // again.
  await signOut(page, NEW_ADMIN.email);
  await signIn(page, NEW_ADMIN.email);
  await enterTotpCode(page, key);
  await page.goto("/2fa/setup");
  await expect(page).toHaveURL("/admin");
});
