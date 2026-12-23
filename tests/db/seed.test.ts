import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyPassword } from "better-auth/crypto";
import { prisma } from "@/lib/prisma";
import { databaseSnapshot, describeDb, resetDatabase } from "./helpers";

// The development seed (scripts/seed.ts, the last step of `npm run db:seed`)
// fills a local database with made-up example data for every screen. It
// replaces its own rows, so it can run again. Its accounts and their password
// are listed in the README ("Test accounts").

const DEV_PASSWORD = "Lebenshilfe-Dev-2026!";

// The tables the seed writes its example data to, one or more rows each.
const SEEDED_TABLES = [
  "account",
  "assignment_plan",
  "assignment_plan_block",
  "audit_log",
  "child",
  "child_absence",
  "event",
  "holiday_plan",
  "holiday_plan_entry",
  "invitation",
  "kostentraeger",
  "monthly_report",
  "schedule_plan",
  "schedule_plan_block",
  "school",
  "school_assistant_profile",
  "user",
  "vertretung",
  "workshop",
  "workshop_attendance",
];

let exitCode: typeof process.exitCode;

beforeEach(async () => {
  await resetDatabase();
  exitCode = process.exitCode;
  // The seed's progress lines stay out of the test output. Its errors are
  // checked in the tests, which show them when the seed fails.
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  // The leaked-password check at every sign-up of the seed calls out; an
  // empty answer means "not leaked".
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(""),
  );
});

afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.resetModules();
  vi.useRealTimers();
});

describeDb("development seed (scripts/seed.ts)", () => {
  /**
   * Runs the seed as `npm run db:seed` does, and waits until it is done. The
   * script starts on import and disconnects the Prisma client at its end,
   * whether it failed or not. It shares the client with this test (one per
   * process, src/lib/prisma.ts), so the end is the call to $disconnect.
   */
  async function seed() {
    const done = new Promise<void>((resolveDone) => {
      vi.spyOn(prisma, "$disconnect").mockImplementation(async () => {
        resolveDone();
      });
    });
    vi.resetModules();
    await import("../../scripts/seed");
    await done;
  }

  /** The seed ran to its end: no error logged, and a zero exit code. */
  function expectNoError() {
    expect(console.error).not.toHaveBeenCalled();
    expect(process.exitCode ?? 0).toBe(0);
  }

  /** The tables that hold a row, with their row counts. */
  async function filledTables() {
    return Object.fromEntries(
      Object.entries(await databaseSnapshot())
        .filter(([, rows]) => rows.length > 0)
        .map(([table, rows]) => [table, rows.length]),
    );
  }

  it("fills an empty database with example data for every area", async () => {
    await seed();

    expectNoError();
    expect(Object.keys(await filledTables())).toEqual(
      expect.arrayContaining(SEEDED_TABLES),
    );
  });

  it("signs up an owner, an admin and three Schulbegleiter, each with the development password", async () => {
    await seed();

    expectNoError();
    const users = await prisma.user.findMany({
      select: {
        role: true,
        accounts: {
          where: { providerId: "credential" },
          select: { password: true },
        },
      },
    });
    expect(users.map((user) => user.role).sort()).toEqual([
      "ADMIN",
      "OWNER",
      "SCHOOL_ASSISTANT",
      "SCHOOL_ASSISTANT",
      "SCHOOL_ASSISTANT",
    ]);
    for (const user of users) {
      expect(user.accounts).toHaveLength(1);
      const [{ password }] = user.accounts;
      expect(
        await verifyPassword({ hash: password!, password: DEV_PASSWORD }),
      ).toBe(true);
    }
  });

  it("can run again, and replaces its own rows", async () => {
    // Each run takes "today" from the clock, and some counts depend on the
    // weekday. The clock stands still at the current time, so both runs see
    // the same day, even when midnight passes between them. Only Date is
    // faked: timers, Prisma and MySQL keep running.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date());
    await seed();
    const afterFirst = await filledTables();
    await seed();

    expectNoError();
    // The same tables and counts, except the audit records of the sign-ups,
    // which only ever grow.
    const { audit_log: firstAudit, ...firstRest } = afterFirst;
    const { audit_log: secondAudit, ...secondRest } = await filledTables();
    expect(secondRest).toEqual(firstRest);
    expect(secondAudit).toBe(2 * firstAudit);
  });
});
