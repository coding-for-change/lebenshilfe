import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyPassword } from "better-auth/crypto";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { SEED_SKIPPED, seedDemo } from "../../scripts/seed/demo";
import { SeedRefusal } from "../../scripts/seed/engine";
import { DEV_PASSWORD } from "../../scripts/seed/dataset-muenchen";
import {
  createInvitation,
  createSchool,
  createUser,
  databaseSnapshot,
  describeDb,
  resetDatabase,
} from "./helpers";

// The seeds in scripts/. The demo seed runs on every start of the demo's
// container (scripts/seed-demo.ts): it may write only into a completely empty
// database, and must leave a database with any data exactly as it is. The
// development seed (scripts/seed.ts) replaces its own rows and can run again.

const PASSWORD = "ein-langes-demo-passwort-nur-fuer-tests";
const DEMO_ENV = { ALLOW_DEMO_SEED: "true", DEMO_ACCOUNT_PASSWORD: PASSWORD };
const DEMO_DOMAIN = "@demo.codingforchange.com";

/** The tables that hold a row, with their row counts. */
async function filledTables() {
  return Object.fromEntries(
    Object.entries(await databaseSnapshot())
      .filter(([, rows]) => rows.length > 0)
      .map(([table, rows]) => [table, rows.length]),
  );
}

/** Whether `password` is the password of the account with this email. */
async function hasPassword(email: string, password: string) {
  const account = await prisma.account.findFirstOrThrow({
    where: { user: { email } },
    select: { password: true },
  });
  return verifyPassword({ hash: account.password!, password });
}

let exitCode: typeof process.exitCode;
let logged: string[];

beforeEach(async () => {
  await resetDatabase();
  exitCode = process.exitCode;
  logged = [];
  vi.spyOn(console, "log").mockImplementation((...args) => {
    logged.push(args.join(" "));
  });
  vi.spyOn(console, "error").mockImplementation((...args) => {
    logged.push(args.join(" "));
  });
  // Better Auth's leaked-password check calls out at every sign-up.
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(""),
  );
});

afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describeDb("demo seed", () => {
  it("seeds an empty database, with the password from DEMO_ACCOUNT_PASSWORD", async () => {
    await seedDemo(DEMO_ENV);

    const accounts = await prisma.user.findMany({
      where: { email: { endsWith: DEMO_DOMAIN } },
      select: { email: true, role: true },
    });
    expect(accounts.map((a) => a.role).sort()).toEqual([
      Role.ADMIN,
      Role.OWNER,
      Role.SCHOOL_ASSISTANT,
      Role.SCHOOL_ASSISTANT,
      Role.SCHOOL_ASSISTANT,
      Role.SCHOOL_ASSISTANT,
    ]);
    for (const { email } of accounts) {
      expect(await hasPassword(email, PASSWORD)).toBe(true);
    }
    const filled = await filledTables();
    expect(filled.child).toBe(6);
    expect(filled.school).toBe(5);
    expect(filled.event).toBeGreaterThan(0);
    expect(logged).not.toContain(SEED_SKIPPED);
    // The password is a secret: the log lists the accounts without it.
    expect(logged.join("\n")).toContain(`leitung${DEMO_DOMAIN}`);
    expect(logged.join("\n")).not.toContain(PASSWORD);
  });

  it.each([
    {
      table: "invitation",
      add: () => createInvitation({ role: Role.ADMIN }),
    },
    {
      table: "audit_log",
      add: () => prisma.auditLog.create({ data: { action: "USER_INVITED" } }),
    },
    { table: "school", add: () => createSchool() },
    { table: "user", add: () => createUser(Role.SCHOOL_ASSISTANT) },
    {
      table: "rate_limit",
      add: () =>
        prisma.rateLimit.create({
          data: { key: "203.0.113.9/sign-in/email", count: 1 },
        }),
    },
  ])("changes nothing when only $table has a row", async ({ table, add }) => {
    await add();
    expect(await filledTables()).toEqual({ [table]: 1 });
    const before = await databaseSnapshot();

    await seedDemo(DEMO_ENV);

    expect(await databaseSnapshot()).toEqual(before);
    expect(logged).toEqual([SEED_SKIPPED]);
  });

  it("changes nothing without a password when the database has data, as in the live demo", async () => {
    const owner = await createUser(Role.OWNER);
    const before = await databaseSnapshot();

    await seedDemo({ ALLOW_DEMO_SEED: "true" });

    expect(await databaseSnapshot()).toEqual(before);
    expect(await prisma.user.findMany({ select: { id: true } })).toEqual([
      { id: owner.id },
    ]);
    expect(logged).toEqual([SEED_SKIPPED]);
  });

  it.each([
    { case: "without DEMO_ACCOUNT_PASSWORD", password: undefined },
    { case: "with an empty DEMO_ACCOUNT_PASSWORD", password: "" },
    { case: "with a password shorter than 12", password: "zu-kurz-123" },
    { case: "with a password longer than 128", password: "x".repeat(129) },
  ])(
    "refuses an empty database $case and writes nothing",
    async ({ password }) => {
      const seeding = seedDemo({
        ALLOW_DEMO_SEED: "true",
        DEMO_ACCOUNT_PASSWORD: password,
      });

      await expect(seeding).rejects.toThrow(SeedRefusal);
      await expect(seeding).rejects.toThrow(
        "Refusing to seed the empty demo database: set DEMO_ACCOUNT_PASSWORD to the demo accounts' password (12 to 128 characters). Nothing was written.",
      );
      expect(await filledTables()).toEqual({});
    },
  );

  it("refuses without ALLOW_DEMO_SEED=true and writes nothing", async () => {
    await expect(seedDemo({ DEMO_ACCOUNT_PASSWORD: PASSWORD })).rejects.toThrow(
      "Refusing to seed: set ALLOW_DEMO_SEED=true to confirm this is the demo database.",
    );
    expect(await filledTables()).toEqual({});
  });

  it("says that the database is no longer empty when seeding fails halfway", async () => {
    // The leaked-password check finds the password (the range API lists the
    // rest of its SHA-1 hash): the first sign-up fails after its invitation
    // is written.
    const sha1 = await crypto.subtle.digest(
      "SHA-1",
      new TextEncoder().encode(PASSWORD),
    );
    const hex = Buffer.from(sha1).toString("hex").toUpperCase();
    vi.mocked(globalThis.fetch).mockImplementation(
      async () => new Response(`${hex.slice(5)}:42`),
    );

    await expect(seedDemo(DEMO_ENV)).rejects.toThrow(
      "The demo seed failed after it started writing. The database is no longer empty, so the next start skips the seed: empty it again before the next try.",
    );
    expect(await filledTables()).toEqual({ invitation: 1 });
  });
});

describeDb("the demo's start script (scripts/seed-demo.ts)", () => {
  it("skips a database with data and exits with 0, so the server starts", async () => {
    vi.stubEnv("ALLOW_DEMO_SEED", "true");
    vi.stubEnv("DEMO_ACCOUNT_PASSWORD", undefined);
    await createUser(Role.ADMIN);
    const before = await databaseSnapshot();

    const { done } = await import("../../scripts/seed-demo");
    await done;

    expect(process.exitCode ?? 0).toBe(0);
    expect(await databaseSnapshot()).toEqual(before);
    expect(logged).toEqual([SEED_SKIPPED]);
  });

  it("refuses an empty database without the password with exit code 1 and the reason", async () => {
    vi.stubEnv("ALLOW_DEMO_SEED", "true");
    vi.stubEnv("DEMO_ACCOUNT_PASSWORD", undefined);

    const { done } = await import("../../scripts/seed-demo");
    await done;

    expect(process.exitCode).toBe(1);
    expect(logged).toEqual([
      "Refusing to seed the empty demo database: set DEMO_ACCOUNT_PASSWORD to the demo accounts' password (12 to 128 characters). Nothing was written.",
    ]);
    expect(await filledTables()).toEqual({});
  });
});

describeDb("development seed (scripts/seed.ts)", () => {
  it("seeds its accounts with the development password, and can run again", async () => {
    const first = await import("../../scripts/seed");
    await first.done;
    const afterFirst = await filledTables();

    vi.resetModules();
    const second = await import("../../scripts/seed");
    await second.done;

    expect(process.exitCode ?? 0).toBe(0);
    expect(await hasPassword("owner@lebenshilfe.de", DEV_PASSWORD)).toBe(true);
    expect(await prisma.user.count()).toBe(5);
    // The second run replaced its rows: the same tables and counts, except
    // the audit records of the sign-ups, which only ever grow.
    const { audit_log: firstAudit, ...firstRest } = afterFirst;
    const { audit_log: secondAudit, ...secondRest } = await filledTables();
    expect(secondRest).toEqual(firstRest);
    expect(secondAudit).toBe(2 * firstAudit);
  });
});
