import { prisma } from "@/lib/prisma";
import { expect, signIn, test } from "../fixtures";
import { SCHULBEGLEITER } from "../test-data";

// Phone: a Schulbegleiter signs in and out. A wrong password keeps them on
// the login page; the right one opens the time recording at once, without a
// second factor (two-factor authentication is required only for admins,
// src/lib/auth-guards.ts); signing out ends the session on the server, not
// only in this browser.

test("a Schulbegleiter signs in with the password alone and signs out again", async ({
  page,
  seeded,
}) => {
  await signIn(page, SCHULBEGLEITER.email, "Falsches-Passwort-2026!");
  await expect(page.getByText("E-Mail oder Passwort falsch.")).toBeVisible();
  await expect(page).toHaveURL("/login");

  // The right password: straight to the time recording, no code asked.
  await signIn(page, SCHULBEGLEITER.email);
  await expect(
    page.getByRole("button", { name: "Neuer Eintrag" }),
  ).toBeVisible();
  await expect(page).toHaveURL("/");
  // The session is complete: the second step has nothing to ask.
  await page.goto("/2fa");
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("button", { name: "Neuer Eintrag" }),
  ).toBeVisible();

  // The session cookie as it is now, to try it again after signing out.
  const signedIn = await page.context().cookies();

  await page.getByRole("button", { name: "Einstellungen" }).click();
  const settings = page.getByRole("dialog", { name: "Einstellungen" });
  await settings.getByRole("button", { name: "Konto" }).click();
  await settings.getByRole("button", { name: "Abmelden" }).click();
  await expect(page).toHaveURL("/login");

  await page.goto("/");
  await expect(page).toHaveURL("/login");

  // The old cookie no longer opens anything: the server ended the session.
  await page.context().addCookies(signedIn);
  await page.goto("/");
  await expect(page).toHaveURL("/login");
  expect(
    await prisma.session.count({ where: { userId: seeded.schulbegleiter.id } }),
  ).toBe(0);
});
