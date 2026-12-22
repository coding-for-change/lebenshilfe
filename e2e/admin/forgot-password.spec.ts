import {
  enterTotpCode,
  expect,
  requestResetLink,
  setNewPassword,
  signIn,
  test,
} from "../fixtures";
import { addAdminWithoutTwoFactor } from "../seed";
import { HAUPTADMIN, NEW_ADMIN, NEW_PASSWORD } from "../test-data";

// Desktop: an admin who forgot the password sets a new one through the link
// in the mail (the mail catcher, e2e/mail.ts, keeps what the app sends). The
// new password replaces only the password: the second factor is still
// required, and an admin who has not set one up yet still has to. The
// "Passwort vergessen?" link on the 2FA setup page leads to the same reset.

test("the Hauptadmin sets a new password, and the sign-in still asks for the code", async ({
  page,
  baseURL,
}) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Passwort vergessen?" }).click();
  const link = await requestResetLink(page, HAUPTADMIN.email, baseURL!);
  await setNewPassword(page, link, NEW_PASSWORD);

  await signIn(page, HAUPTADMIN.email);
  await expect(page.getByText("E-Mail oder Passwort falsch.")).toBeVisible();
  await expect(page).toHaveURL("/login");

  // The new password leads to the code, not past it.
  await signIn(page, HAUPTADMIN.email, NEW_PASSWORD);
  await enterTotpCode(page, HAUPTADMIN.totpSecret);
  await expect(
    page.getByRole("link", { name: "Kinder", exact: true }),
  ).toBeVisible();
});

test("an admin resets the password from the 2FA setup page and still has to set up the second factor", async ({
  page,
  baseURL,
}) => {
  await addAdminWithoutTwoFactor(NEW_ADMIN);
  await signIn(page, NEW_ADMIN.email);
  await expect(page).toHaveURL("/2fa/setup");

  // The setup asks for the password first; forgotten, its link leads to the
  // reset.
  await page.getByRole("link", { name: "Passwort vergessen?" }).click();
  const link = await requestResetLink(page, NEW_ADMIN.email, baseURL!);
  await setNewPassword(page, link, NEW_PASSWORD);

  // The reset ended the session the setup page had.
  await page.goto("/2fa/setup");
  await expect(page).toHaveURL(/\/login\?error=/);

  await signIn(page, NEW_ADMIN.email);
  await expect(page.getByText("E-Mail oder Passwort falsch.")).toBeVisible();
  await signIn(page, NEW_ADMIN.email, NEW_PASSWORD);
  await expect(page).toHaveURL("/2fa/setup");
  // The setup takes the new password.
  await page.getByLabel("Passwort").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Weiter" }).click();
  await expect(page.getByLabel("Code aus der App")).toBeVisible();
});
