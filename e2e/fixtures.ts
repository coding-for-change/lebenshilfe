import {
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import {
  WEEKDAYS_SHORT,
  addDays,
  isWeekend,
  parseIsoDate,
  todayIsoBerlin,
  weekdayIndex,
} from "@/lib/dates";
import { prisma } from "@/lib/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import { seed, type Seeded } from "./seed";
import { PASSWORD } from "./test-data";

export { expect };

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
};

// Each fixture hands its value to the test with `provide` (Playwright's `use`
// callback, renamed: React's lint rules take any call of `use` for a hook).
export const test = base.extend<TestFixtures, { database: void }>({
  // Every test starts from the same data, whatever ran before it: the seed
  // empties the database first. The tests share one database, so they run
  // one at a time (workers: 1).
  seeded: [
    async ({}, provide) => {
      await provide(await seed());
    },
    { auto: true },
  ],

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
export async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("E-Mail").fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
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
