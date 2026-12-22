import { expect, mailTo, signInAsHauptadmin, test } from "../fixtures";
import { REFUSE_FIRST_MAIL_PREFIX, receivedMails } from "../mail";

// Desktop: the Hauptadmin creates a Schulbegleiter, and the invitation mail
// can't be sent (#435, decided 2026-12-22). The person is saved anyway: the
// admin reads so, the list shows them as „Eingeladen“, and „Einladung erneut
// senden“ then sends a link that works. The mail catcher (e2e/mail.ts)
// refuses the first mail to this address, as a mail server that is down for
// a moment, and accepts the resend.

const PERSON = {
  name: "Erika Beispiel",
  email: `${REFUSE_FIRST_MAIL_PREFIX}erika@example.test`,
} as const;

const NOT_SENT = `${PERSON.name} wurde gespeichert, aber die Einladung konnte nicht gesendet werden. Bitte „Einladung erneut senden“ nutzen.`;

test("a Schulbegleiter whose invitation mail failed is kept, and the resend sends a working link", async ({
  page,
  phone,
  baseURL,
}) => {
  await signInAsHauptadmin(page);
  await page.getByRole("link", { name: "Schulbegleiter", exact: true }).click();
  await page
    .getByRole("button", { name: "Neuen Schulbegleiter anlegen" })
    .click();
  const wizard = page.getByRole("dialog", {
    name: "Neuen Schulbegleiter anlegen",
  });
  await wizard.getByLabel(/^Name/).fill(PERSON.name);
  await wizard.getByLabel(/^E-Mail/).fill(PERSON.email);
  for (const step of ["2 von 4 · Vertrag", "3 von 4 · Workshops", "4 von 4"]) {
    await wizard.getByRole("button", { name: "Weiter" }).click();
    await expect(wizard.getByText(`Schritt ${step}`)).toBeVisible();
  }
  await wizard.getByRole("button", { name: "Einladung senden" }).click();

  await expect(page.getByText(NOT_SENT)).toBeVisible();
  // The catcher refused the mail: nothing reached the person.
  expect(
    (await receivedMails()).filter((mail) => mail.to.includes(PERSON.email)),
  ).toEqual([]);

  // Behind the wizard, the list already shows the person.
  await page.keyboard.press("Escape");
  await expect(wizard).toBeHidden();
  const row = page.getByRole("row", { name: new RegExp(PERSON.name) });
  await expect(row).toContainText(PERSON.email);
  await expect(row).toContainText("Eingeladen");

  await row.getByRole("button", { name: "Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Einladung erneut senden" }).click();
  await expect(page.getByText("Einladung erneut gesendet.")).toBeVisible();

  const mail = await mailTo(PERSON.email);
  expect(mail.subject).toMatch(/^Einladung/);
  const link = /https?:\/\/[^\s\]]+\/onboard\?token=[0-9a-f]+/.exec(
    mail.text,
  )?.[0];
  expect(link, "the invitation link in the mail").toBeDefined();
  expect(link!.startsWith(`${baseURL}/`), `${link} leads to this app`).toBe(
    true,
  );

  // The person opens the link on their phone: the sign-up, with their
  // address and the name the admin entered.
  await phone.goto(link!);
  await expect(phone.getByText("Willkommen")).toBeVisible();
  await expect(phone.getByLabel("E-Mail (verifiziert)")).toHaveValue(
    PERSON.email,
  );
  await expect(phone.getByLabel("Name", { exact: true })).toHaveValue(
    PERSON.name,
  );
});
