import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyPassword } from "better-auth/crypto";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  assign,
  createChild,
  createEntry,
  createInvitation,
  createSchool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  resetDatabase,
} from "./helpers";

// The seed scripts in scripts/. The demo instance runs without a seed: its
// start command still runs scripts/seed-demo.ts before the server, and that
// script must write nothing, whatever the database holds, and let the server
// start. The development seed (scripts/seed.ts) replaces its own rows and can
// run again.

const NO_DEMO_SEED = "No demo seed on this instance; the start continues.";
const DEV_PASSWORD = "Lebenshilfe-Dev-2026!";
const TSX = resolve("node_modules/.bin/tsx");
const run = promisify(execFile);

/**
 * Runs scripts/seed-demo.ts in a process of its own, the way the demo's start
 * command does (`ALLOW_DEMO_SEED=true RATE_LIMIT_ENABLED=false npx -y tsx
 * scripts/seed-demo.ts`, with the image's TSX_TSCONFIG_PATH), against this
 * test file's database unless `env` names another. The environment also holds
 * the password the old demo seed read, which must change nothing.
 */
async function startCommandStep(env: Record<string, string> = {}) {
  try {
    const { stdout } = await run(TSX, ["scripts/seed-demo.ts"], {
      env: {
        ...process.env,
        ALLOW_DEMO_SEED: "true",
        RATE_LIMIT_ENABLED: "false",
        TSX_TSCONFIG_PATH: "tsconfig.scripts.json",
        DEMO_ACCOUNT_PASSWORD: "ein-langes-passwort-aus-der-alten-demo",
        ...env,
      },
    });
    return { exitCode: 0, stdout };
  } catch (err) {
    const { code, stdout } = err as { code: number; stdout: string };
    return { exitCode: code, stdout };
  }
}

/** The data people put into the demo: accounts, an invitation, a child with an entry. */
async function someonesData() {
  await createUser(Role.OWNER);
  await createUser(Role.ADMIN);
  await createInvitation({ role: Role.ADMIN });
  const { user, profile } = await createSchoolAssistant();
  const school = await createSchool();
  const child = await createChild({ schoolId: school.id });
  await assign(child.id, profile.id);
  await createEntry({ userId: user.id, childId: child.id });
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
  // The leaked-password check at every sign-up of the development seed calls
  // out; the demo's script must call out to nothing.
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(""),
  );
});

afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.resetModules();
});

describeDb("the demo's start step (scripts/seed-demo.ts)", () => {
  it.each([
    { database: "an empty database", fill: async () => {} },
    { database: "a database with people's data", fill: someonesData },
  ])(
    "writes nothing to $database and exits with 0, so the server starts",
    async ({ fill }) => {
      await fill();
      const before = await databaseSnapshot();

      const { exitCode, stdout } = await startCommandStep();

      expect(exitCode).toBe(0);
      expect(stdout).toBe(`${NO_DEMO_SEED}\n`);
      expect(await databaseSnapshot()).toEqual(before);
    },
  );

  it("does not connect to the database at all: it exits with 0 even when there is none", async () => {
    const { exitCode, stdout } = await startCommandStep({
      DATABASE_URL: "mysql://nobody@127.0.0.1:1/unused_test",
    });

    expect(exitCode).toBe(0);
    expect(stdout).toBe(`${NO_DEMO_SEED}\n`);
  });

  it("logs only its one line and calls out to nothing", async () => {
    await someonesData();
    const before = await databaseSnapshot();

    await import("../../scripts/seed-demo");

    expect(logged).toEqual([NO_DEMO_SEED]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(process.exitCode ?? 0).toBe(0);
    expect(await databaseSnapshot()).toEqual(before);
  });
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
