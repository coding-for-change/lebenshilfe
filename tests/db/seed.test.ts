import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyPassword } from "better-auth/crypto";
import { prisma } from "@/lib/prisma";
import { databaseSnapshot, describeDb, resetDatabase } from "./helpers";

// The development seed (scripts/seed.ts) replaces its own rows and can run
// again. The demo instance runs no seed at all (docs-internal/DEMO.md).

const DEV_PASSWORD = "Lebenshilfe-Dev-2026!";

let exitCode: typeof process.exitCode;

beforeEach(async () => {
  await resetDatabase();
  exitCode = process.exitCode;
  // The seed's progress lines stay out of the test output.
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  // The leaked-password check at every sign-up of the seed calls out.
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(""),
  );
});

afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.resetModules();
});

describeDb("development seed (scripts/seed.ts)", () => {
  /** Runs the seed as `npm run db:seed` does, and waits until it is done. */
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

  /** The tables that hold a row, with their row counts. */
  async function filledTables() {
    return Object.fromEntries(
      Object.entries(await databaseSnapshot())
        .filter(([, rows]) => rows.length > 0)
        .map(([table, rows]) => [table, rows.length]),
    );
  }

  it("seeds its accounts with the development password, and can run again", async () => {
    await seed();
    const afterFirst = await filledTables();
    await seed();

    expect(process.exitCode ?? 0).toBe(0);
    const account = await prisma.account.findFirstOrThrow({
      where: { user: { email: "owner@lebenshilfe.de" } },
      select: { password: true },
    });
    expect(
      await verifyPassword({ hash: account.password!, password: DEV_PASSWORD }),
    ).toBe(true);
    expect(await prisma.user.count()).toBe(5);
    // The second run replaced its rows: the same tables and counts, except
    // the audit records of the sign-ups, which only ever grow.
    const { audit_log: firstAudit, ...firstRest } = afterFirst;
    const { audit_log: secondAudit, ...secondRest } = await filledTables();
    expect(secondRest).toEqual(firstRest);
    expect(secondAudit).toBe(2 * firstAudit);
  });
});
