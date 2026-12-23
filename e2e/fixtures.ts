import {
  test as base,
  devices,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import {
  MONTHS_LONG,
  WEEKDAYS_SHORT,
  addDays,
  isWeekend,
  parseIsoDate,
  startOfWeekUtc,
  todayIsoBerlin,
  weekdayIndex,
} from "@/lib/dates";
import { prisma } from "@/lib/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import { clearMails, receivedMails, type Mail } from "./mail";
import { seed, type Seeded } from "./seed";
import { CHILD_NAME, HAUPTADMIN, PASSWORD } from "./test-data";
import { totp } from "./totp";

export { expect };

/** The first two weekdays of the month before today's (Berlin). */
export function firstWeekdaysOfLastMonth(): [string, string] {
  const today = parseIsoDate(todayIsoBerlin());
  let first = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1),
  );
  while (isWeekend(first)) first = addDays(first, 1);
  let second = addDays(first, 1);
  while (isWeekend(second)) second = addDays(second, 1);
  return [formatIsoDateUtc(first), formatIsoDateUtc(second)];
}

/**
 * The user comes back to the app (another app was in front, or the phone was
 * locked): the page loads its data again (src/components/auto-refresh.tsx),
 * as it also does every 60 s while it is open.
 */
export async function comeBackToTheApp(page: Page) {
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
}

/**
 * The day the flows record and export: today in Berlin, as the app counts
 * "today", or the Friday before when today is a Saturday or Sunday (direct
 * work can only be recorded on weekdays). So it is never in the future, and
 * always in the week the day view opens on (weeks start on Monday). As
 * "YYYY-MM-DD".
 */
export function workDayOf(now: Date): string {
  let day = parseIsoDate(todayIsoBerlin(now));
  while (isWeekend(day)) day = addDays(day, -1);
  return formatIsoDateUtc(day);
}

/** A day's heading in the day view, such as "Freitag, 18. Dezember". */
export function dayHeading(isoDate: string): string {
  return new Intl.DateTimeFormat("de-DE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(parseIsoDate(isoDate));
}

type TestFixtures = {
  /** The seeded rows (e2e/seed.ts). */
  seeded: Seeded;
  workDay: string;
  /**
   * A second browser for the Schulbegleiter, on a phone (as the specs in
   * e2e/schulbegleiter/ run), next to the test's own `page`: for a flow
   * across two roles. Its own context, so its own sign-in. Opened when a
   * test asks for it, closed after the test.
   */
  phone: Page;
};

// Each fixture hands its value to the test with `provide` (Playwright's `use`
// callback, renamed: React's lint rules take any call of `use` for a hook).
export const test = base.extend<TestFixtures, { database: void }>({
  // Every test starts from the same data, whatever ran before it: the seed
  // empties the database first, and the mailbox of the mail catcher
  // (e2e/mail.ts) is emptied with it. The tests share one database, so they
  // run one at a time (workers: 1).
  seeded: [
    async ({}, provide) => {
      await clearMails();
      await provide(await seed());
    },
    { auto: true },
  ],

  phone: async ({ browser, baseURL }, provide) => {
    const context = await browser.newContext({
      ...devices["Pixel 7"],
      baseURL,
      locale: "de-DE",
      timezoneId: "Europe/Berlin",
    });
    try {
      await provide(await context.newPage());
    } finally {
      await context.close();
    }
  },

  // The browser and the server keep the real time: the server renders the
  // time recording for its own "today", and a browser clock set to another
  // day would not move it (src/hooks/use-berlin-today.ts takes the later
  // date). A test that needs the browser on the work day sets its clock
  // itself (e2e/admin/export.spec.ts).
  workDay: async ({}, provide) => {
    await provide(workDayOf(new Date()));
  },

  database: [
    async ({}, provide) => {
      await provide();
      await prisma.$disconnect();
    },
    { scope: "worker", auto: true },
  ],
});

/** Signs in with email and password on the login page. */
export async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("E-Mail").fill(email);
  await page.getByLabel("Passwort").fill(password);
  await page.getByRole("button", { name: "Anmelden" }).click();
}

/**
 * The second step of an admin's sign-in: on /2fa, the current code of the
 * authenticator app; lands on /admin.
 */
export async function enterTotpCode(page: Page, secret: string | Buffer) {
  await expect(page).toHaveURL("/2fa");
  await page.getByLabel("Code").fill(totp(secret));
  await page.getByRole("button", { name: "Bestätigen" }).click();
  await expect(page).toHaveURL("/admin");
}

/** Signs the Hauptadmin in: password, then the authenticator code. */
export async function signInAsHauptadmin(page: Page) {
  await signIn(page, HAUPTADMIN.email);
  await enterTotpCode(page, HAUPTADMIN.totpSecret);
}

/**
 * Opens the seeded child in the admin area (Kinder, the child's row) on the
 * tab Historie. Returns the child's dialog.
 */
export async function openChildHistory(page: Page) {
  await page.getByRole("link", { name: "Kinder", exact: true }).click();
  await page.getByRole("row", { name: new RegExp(CHILD_NAME) }).click();
  const child = page.getByRole("dialog", { name: CHILD_NAME });
  await child.getByRole("tab", { name: "Historie" }).click();
  return child;
}

/**
 * Opens "Eintrag" in the child's Historie and fills in a new entry for the
 * Schulbegleiter named `person` (as the list "Mitarbeiter" names them), from
 * `startTime` to `endTime`. Without a `person`, the entry keeps the one the
 * dialog starts with: the person the child's plan names for the day. The
 * date stays as the dialog starts it, on the browser's date: a test sets the
 * browser's clock to its day first (page.clock.setFixedTime). Returns the
 * dialog, not saved yet.
 */
export async function fillNewHistoryEntry(
  page: Page,
  child: Locator,
  entry: { person?: string; startTime: string; endTime: string },
) {
  await child.getByRole("button", { name: "Eintrag", exact: true }).click();
  const add = page.getByRole("dialog", { name: "Neuen Eintrag hinzufügen" });
  if (entry.person) {
    await add.getByLabel("Mitarbeiter").click();
    await page.getByRole("option", { name: entry.person }).click();
  }
  await add.getByLabel("Von").fill(entry.startTime);
  await add.getByLabel("Bis").fill(entry.endTime);
  return add;
}

/** A month in German, as the pickers name it: "Dezember". */
export function monthName(isoDate: string): string {
  return MONTHS_LONG[parseIsoDate(isoDate).getUTCMonth()];
}

/**
 * Opens "Exportieren" in the child's Historie and fills in the form: the
 * month of `isoDate`, the format and the scope, by their labels. Returns the
 * export dialog. The dialog starts on the browser's month and year and
 * offers no later month: a test whose day may lie in the month before
 * today's fixes the browser's clock on that day first
 * (page.clock.setFixedTime).
 */
export async function fillExportDialog(
  page: Page,
  child: Locator,
  isoDate: string,
  choice: { format: string; scope?: string },
) {
  await child.getByRole("button", { name: "Exportieren" }).click();
  const exportDialog = page.getByRole("dialog", {
    name: "Einsatznachweis exportieren",
  });
  await exportDialog.getByLabel("Monat").click();
  await page.getByRole("option", { name: monthName(isoDate) }).click();
  if (choice.scope) {
    await exportDialog.getByLabel("Aufteilung").click();
    await page.getByRole("option", { name: choice.scope }).click();
  }
  await exportDialog.getByLabel("Format").click();
  await page.getByRole("option", { name: choice.format }).click();
  return exportDialog;
}

/**
 * On the page "Passwort vergessen" (/forgot-password): asks for the reset
 * link for `email`, and returns the link from the mail the app sent. Checks
 * that it leads to this app.
 */
export async function requestResetLink(
  page: Page,
  email: string,
  baseURL: string,
) {
  await expect(page).toHaveURL("/forgot-password");
  await page.getByLabel("E-Mail").fill(email);
  await page.getByRole("button", { name: "Reset-Link senden" }).click();
  await expect(
    page.getByText(
      "Falls diese E-Mail-Adresse bei uns registriert ist, haben Sie soeben einen Reset-Link erhalten.",
    ),
  ).toBeVisible();

  const mail = await mailTo(email);
  expect(mail.subject).toMatch(/^Passwort zurücksetzen/);
  const link = /https?:\/\/\S+\/reset-password\/\S+/.exec(mail.text)?.[0];
  expect(link, "the reset link in the mail").toBeDefined();
  expect(link!.startsWith(`${baseURL}/`), `${link} leads to this app`).toBe(
    true,
  );
  return link!;
}

/**
 * Opens the reset link from the mail and sets `password`; ends on the login
 * page, where the app sends the person afterwards.
 */
export async function setNewPassword(
  page: Page,
  link: string,
  password: string,
) {
  await page.goto(link);
  await expect(page).toHaveURL(/\/reset-password\?token=/);
  await page.getByPlaceholder("Neues Passwort").fill(password);
  await page.getByPlaceholder("Passwort bestätigen").fill(password);
  await page.getByRole("button", { name: "Passwort speichern" }).click();
  await expect(
    page.getByText("Passwort erfolgreich geändert! Sie werden weitergeleitet…"),
  ).toBeVisible();
  await expect(page).toHaveURL("/login");
}

/**
 * Waits for the one mail the app sent to `address` since the test started
 * (the mailbox is emptied with the database) and returns it.
 */
export async function mailTo(address: string): Promise<Mail> {
  const to = async () =>
    (await receivedMails()).filter((mail) => mail.to.includes(address));
  await expect.poll(async () => (await to()).length).toBe(1);
  return (await to())[0];
}

/**
 * Opens a day of the shown week in the Schulbegleiter's day view: taps the
 * day in the week strip (its button reads like "Fr 18"; tapping the selected
 * day changes nothing) and waits for the day's heading.
 */
export async function openDay(page: Page, isoDate: string) {
  const date = parseIsoDate(isoDate);
  const weekday = WEEKDAYS_SHORT[weekdayIndex(date)];
  await page
    .getByRole("button", {
      name: new RegExp(`^${weekday}\\s*${date.getUTCDate()}$`, "i"),
    })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    dayHeading(isoDate),
  );
}

/**
 * Opens a day of an earlier week in the day view, which opens on today
 * (Berlin): back week by week ("Vorherige Woche"), then the day (openDay).
 */
export async function openEarlierDay(page: Page, isoDate: string) {
  let shown = parseIsoDate(todayIsoBerlin());
  const target = startOfWeekUtc(parseIsoDate(isoDate));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    dayHeading(formatIsoDateUtc(shown)),
  );
  while (startOfWeekUtc(shown) > target) {
    await page.getByRole("button", { name: "Vorherige Woche" }).click();
    shown = addDays(shown, -7);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      dayHeading(formatIsoDateUtc(shown)),
    );
  }
  await openDay(page, isoDate);
}

/**
 * Signs with a finger in a signature dialog (title `name`) and confirms it
 * ("Bestätigen").
 */
export async function signDialog(page: Page, name: string) {
  const signing = page.getByRole("dialog", { name, exact: true });
  await drawWithFinger(page, signing.getByTestId("signature-canvas"));
  await signing.getByRole("button", { name: "Bestätigen" }).click();
  return signing;
}

/**
 * Draws a signature with a finger: touch events through the Chrome DevTools
 * Protocol, which the browser turns into pointer events of type "touch", as
 * on a phone. (Playwright's touchscreen only taps.) Chromium only.
 */
export async function drawWithFinger(page: Page, canvas: Locator) {
  // The pad takes strokes once it has started on the canvas, which says so
  // with data-ready; and the touches land where they are aimed once the
  // dialog has stopped moving (scrollIntoViewIfNeeded waits until the canvas
  // is stable).
  await expect(canvas).toHaveAttribute("data-ready", "true");
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("The signature field is not visible.");
  const cdp = await page.context().newCDPSession(page);
  const at = (x: number, y: number) => [
    { x: box.x + box.width * x, y: box.y + box.height * y },
  ];
  // A zig-zag through the middle of the field.
  const path = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].map(
    (x, index) => [x, index % 2 === 0 ? 0.35 : 0.65] as const,
  );
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: at(...path[0]),
  });
  for (const point of path.slice(1)) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: at(...point),
    });
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await cdp.detach();
}
