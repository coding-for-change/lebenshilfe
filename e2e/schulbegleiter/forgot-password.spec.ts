import {
  expect,
  requestResetLink,
  setNewPassword,
  signIn,
  test,
} from "../fixtures";
import { NEW_PASSWORD, SCHULBEGLEITER } from "../test-data";

// Phone: a Schulbegleiter who forgot the password asks for a reset on the
// login page, opens the link from the mail (the mail catcher, e2e/mail.ts,
// keeps what the app sends), and sets a new password. The new one signs in,
// the old one no longer does, and a session signed in before the reset, on
// another device, has ended.

test("a Schulbegleiter sets a new password through the link in the mail", async ({
  page,
  phone: otherDevice,
  baseURL,
}) => {
  await signIn(otherDevice, SCHULBEGLEITER.email);
  await expect(
    otherDevice.getByRole("button", { name: "Neuer Eintrag" }),
  ).toBeVisible();

  await page.goto("/login");
  await page.getByRole("link", { name: "Passwort vergessen?" }).click();
  const link = await requestResetLink(page, SCHULBEGLEITER.email, baseURL!);
  await setNewPassword(page, link, NEW_PASSWORD);

  // The old password no longer signs in; the new one does.
  await signIn(page, SCHULBEGLEITER.email);
  await expect(page.getByText("E-Mail oder Passwort falsch.")).toBeVisible();
  await signIn(page, SCHULBEGLEITER.email, NEW_PASSWORD);
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("button", { name: "Neuer Eintrag" }),
  ).toBeVisible();

  // The reset ended the session on the other device.
  await otherDevice.reload();
  await expect(otherDevice).toHaveURL("/login");

  // The link works once.
  await page.goto(link);
  await expect(
    page.getByText(
      "Kein gültiger Reset-Link gefunden. Bitte fordern Sie einen neuen an.",
    ),
  ).toBeVisible();
});
