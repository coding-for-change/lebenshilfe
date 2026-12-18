import {
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { prisma } from "@/lib/prisma";
import { seed, type Seeded } from "./seed";
import { PASSWORD } from "./test-data";

export { expect };

/**
 * The day the flows record and export: today, or the Friday before when today
 * is a Saturday or Sunday (direct work can only be recorded on weekdays). In
 * UTC, as the app counts "today". As "YYYY-MM-DD".
 */
export function workDayOf(now: Date): string {
  const day = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6) {
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return day.toISOString().slice(0, 10);
}

type TestFixtures = {
  /** The seeded rows (e2e/seed.ts). */
  seeded: Seeded;
  workDay: string;
};

// Each fixture hands its value to the test with `provide` (Playwright's `use`
// callback, renamed: React's lint rules take any call of `use` for a hook).
export const test = base.extend<TestFixtures, { database: void }>({
  // Every test starts from the same data, whatever ran before it. The tests
  // share one database, so they run one at a time (workers: 1).
  seeded: [
    async ({}, provide) => {
      await provide(await seed());
    },
    { auto: true },
  ],

  workDay: async ({}, provide) => {
    await provide(workDayOf(new Date()));
  },

  // The browser's clock shows noon (UTC) of the work day, so "today" in the
  // app is the work day, also on a weekend. Only Date is fixed; timers run.
  page: async ({ page, workDay }, provide) => {
    await page.clock.setFixedTime(new Date(`${workDay}T12:00:00Z`));
    await provide(page);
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
export async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("E-Mail").fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
}

/**
 * Draws a signature with a finger: touch events through the Chrome DevTools
 * Protocol, which the browser turns into pointer events of type "touch", as
 * on a phone. (Playwright's touchscreen only taps.) Chromium only.
 */
export async function drawWithFinger(page: Page, canvas: Locator) {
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
