import { expect, signIn, test } from "../fixtures";
import { SCHULBEGLEITER } from "../test-data";

// Who may see what: the start page needs a sign-in, and the admin area is
// closed to a Schulbegleiter.

test("an anonymous visit to the start page lands on the login page", async ({
  page,
}) => {
  await page.goto("/");

  await expect(page).toHaveURL("/login");
  await expect(page.getByLabel("E-Mail")).toBeVisible();
  await expect(page.getByRole("button", { name: "Anmelden" })).toBeVisible();
});

test("a signed-in Schulbegleiter is turned away from the admin area", async ({
  page,
}) => {
  await signIn(page, SCHULBEGLEITER.email);
  await expect(
    page.getByRole("button", { name: "Neuer Eintrag" }),
  ).toBeVisible();

  await page.goto("/admin");

  await expect(page).toHaveURL(/\/login\?error=/);
  await expect(page.getByText("Admin-Rechte erforderlich.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Kinder" })).toHaveCount(0);
});
