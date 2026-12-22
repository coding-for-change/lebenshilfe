import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { E2E_APP_ENV_NAMES } from "../../playwright.app-env";

// The end-to-end run (npm run test:e2e) gives the app a test value for every
// variable in E2E_APP_ENV_NAMES (e2e/env.ts). A variable the app reads that is
// not in that list is not isolated: `next build` takes it from the
// developer's .env files, so a local run would quietly use their real value.
// This test fails as soon as the app reads a variable the list lacks.
//
// What counts as "read by the app":
// - every process.env.NAME and process.env["NAME"] in src/ (tests aside),
//   next.config.ts and prisma.config.ts (the Prisma CLI's settings, read by
//   prisma migrate deploy in the run); any other use of process.env fails
//   the test, because it cannot tell which variable is read;
// - the variables the libraries read that change what the run does
//   (LIBRARY_VARIABLES below). They are found by reading the libraries, so
//   check this list when one of them is upgraded.

const LIBRARY_VARIABLES: Record<string, string> = {
  BETTER_AUTH_SECRET: "Better Auth: signs sessions, encrypts the TOTP secret",
  BETTER_AUTH_SECRETS: "Better Auth: rotated secrets",
  AUTH_SECRET: "Better Auth: fallback secret",
  BETTER_AUTH_URL: "Better Auth: the app's URL",
  BETTER_AUTH_TRUSTED_ORIGINS: "Better Auth: extra trusted origins",
  BETTER_AUTH_TELEMETRY: "Better Auth: sends usage data when set",
  NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: "Next.js: encrypts Server Action ids",
  NEXT_TELEMETRY_DISABLED: "Next.js: sends usage data unless set",
  PORT: "Next.js standalone server: the port",
  HOSTNAME: "Next.js standalone server: the address",
  CHECKPOINT_DISABLE: "Prisma CLI: sends usage data unless set",
};

const NAME = String.raw`[A-Za-z_][A-Za-z0-9_]*`;
const PROCESS_ENV = /process\.env\b/g;
const NAMED_READ = new RegExp(
  String.raw`^process\.env(?:\.(${NAME})|\[\s*(["'\`])(${NAME})\2\s*\])`,
);

type Read = { name: string; where: string };

/**
 * The variables a source file reads through process.env, and every use of
 * process.env that names no variable (`process.env[key]`, `{ A } =
 * process.env`), as "file:line".
 */
function envReads(path: string, source: string) {
  const reads: Read[] = [];
  const unnamed: string[] = [];
  for (const match of source.matchAll(PROCESS_ENV)) {
    const where = `${path}:${source.slice(0, match.index).split("\n").length}`;
    const named = NAMED_READ.exec(source.slice(match.index));
    const name = named?.[1] ?? named?.[3];
    if (name) reads.push({ name, where });
    else unnamed.push(where);
  }
  return { reads, unnamed };
}

/**
 * The app's source files that git knows of: src/ without tests,
 * next.config.ts and prisma.config.ts.
 */
function appSourceFiles() {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter(
      (path) =>
        (/^src\/.*\.[cm]?[jt]sx?$/.test(path) && !/\.test\./.test(path)) ||
        path === "next.config.ts" ||
        path === "prisma.config.ts",
    );
}

function readByApp() {
  const reads: Read[] = [];
  const unnamed: string[] = [];
  for (const path of appSourceFiles()) {
    const found = envReads(path, readFileSync(path, "utf8"));
    reads.push(...found.reads);
    unnamed.push(...found.unnamed);
  }
  for (const [name, why] of Object.entries(LIBRARY_VARIABLES)) {
    reads.push({ name, where: why });
  }
  return { reads, unnamed };
}

describe("the end-to-end environment", () => {
  const { reads, unnamed } = readByApp();
  const listed = new Set<string>(E2E_APP_ENV_NAMES);

  it("sets every variable the app and its libraries read", () => {
    const missing = reads
      .filter(({ name }) => !listed.has(name))
      .map(({ name, where }) => `${name} (${where})`);
    expect(
      missing,
      "These variables are read but have no test value in the end-to-end " +
        "run, so it would take them from your .env. Add each to " +
        "E2E_APP_ENV_NAMES in playwright.app-env.ts and give it a test " +
        "value in appEnv in e2e/env.ts (empty means not configured).",
    ).toEqual([]);
  });

  it("can tell which variable every use of process.env reads", () => {
    expect(
      unnamed,
      "Read each variable as process.env.NAME, so this test can check " +
        "that the end-to-end run sets it.",
    ).toEqual([]);
  });

  it("finds the app's own reads, so an empty scan cannot pass", () => {
    const names = reads.map(({ name }) => name);
    expect(names).toContain("S3_ENDPOINT"); // src/lib/storage.ts
    expect(names).toContain("NEXT_PUBLIC_APP_URL"); // next.config.ts
    expect(names).toContain("DATABASE_URL"); // src/lib/prisma.ts
    expect(
      reads.filter(({ where }) => where.startsWith("prisma.config.ts:")),
    ).toEqual([{ name: "DATABASE_URL", where: expect.any(String) }]);
  });
});

describe("envReads", () => {
  it("reads process.env.NAME and process.env['NAME'], with the line", () => {
    const source = [
      "const a = process.env.S3_BUCKET;",
      'const b = process.env["SMTP_HOST"] ?? process.env[`SMTP_PORT`];',
    ].join("\n");

    expect(envReads("x.ts", source)).toEqual({
      reads: [
        { name: "S3_BUCKET", where: "x.ts:1" },
        { name: "SMTP_HOST", where: "x.ts:2" },
        { name: "SMTP_PORT", where: "x.ts:2" },
      ],
      unnamed: [],
    });
  });

  it("reports a use of process.env that names no variable", () => {
    const source = [
      "const value = process.env[key];",
      "const { A, B } = process.env;",
      "spawn(cmd, { env: process.env });",
    ].join("\n");

    expect(envReads("x.ts", source)).toEqual({
      reads: [],
      unnamed: ["x.ts:1", "x.ts:2", "x.ts:3"],
    });
  });
});
