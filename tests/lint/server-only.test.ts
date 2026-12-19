import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Every facade, every file under a feature's services/ and the src/lib modules
// listed below must start with `import "server-only"`. Then `next build` fails
// when browser code imports one of them, directly or through another module,
// instead of shipping database code or server secrets to the client.
//
// Facades and services are found on disk, so a new feature or services file is
// checked without changing this test. Tests use an empty stub for the package
// (vitest.config.mts), so only this check and `next build` see the marker.

const rootDir = path.resolve(import.meta.dirname, "../..");
const featuresDir = path.join(rootDir, "src/features");

// src/lib modules that read server secrets or talk to the database, mail or
// storage. Listed by hand: the rest of src/lib (utils, dates, roles, logger,
// auth-client, invite-token, maps/*, run-action, ...) is also imported by client
// components and must stay loadable in the browser.
const SERVER_ONLY_LIB_FILES = [
  "src/lib/audit.ts", // writes the audit log
  "src/lib/auth-audit.ts", // reads users and writes the sign-in audit log
  "src/lib/auth.ts", // better-auth server: secret, database adapter, mails
  "src/lib/auth-guards.ts", // reads the session from cookies and the database
  "src/lib/child-matching.ts", // queries the database
  "src/lib/mail.ts", // SMTP and Resend credentials
  "src/lib/prisma.ts", // the database client
  "src/lib/storage.ts", // S3 credentials
];
// Every code file below these directories.
const SERVER_ONLY_LIB_DIRS = [
  "src/lib/email", // renders the mails that src/lib/mail.ts sends
];

const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const NOT_SHIPPED = /\.test\.|\.d\.(ts|mts|cts)$/;

const toRepoPath = (file: string) =>
  path.relative(rootDir, file).split(path.sep).join("/");

/** Absolute paths of the shipped code files below `dir`. */
function codeFilesIn(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        CODE_FILE.test(entry.name) &&
        !NOT_SHIPPED.test(entry.name),
    )
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** Repository-relative paths of every file that must carry the marker. */
function serverOnlyFiles(): string[] {
  const files = SERVER_ONLY_LIB_FILES.map((file) => path.join(rootDir, file));
  for (const dir of SERVER_ONLY_LIB_DIRS) {
    const libDir = path.join(rootDir, dir);
    if (existsSync(libDir)) files.push(...codeFilesIn(libDir));
  }
  for (const feature of readdirSync(featuresDir, { withFileTypes: true })) {
    if (!feature.isDirectory()) continue;
    const featureDir = path.join(featuresDir, feature.name);
    const facade = path.join(featureDir, "facade.ts");
    if (existsSync(facade)) files.push(facade);
    const servicesDir = path.join(featureDir, "services");
    if (existsSync(servicesDir)) files.push(...codeFilesIn(servicesDir));
  }
  return files.map(toRepoPath).sort();
}

/**
 * Whether the first statement of the source is `import "server-only"`.
 * Comments before it are fine; anything else (another import, a directive,
 * `import x from "server-only"`) is not.
 */
function startsWithServerOnly(source: string, fileName = "file.ts") {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    false,
    fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const first = sourceFile.statements[0];
  return (
    first !== undefined &&
    ts.isImportDeclaration(first) &&
    first.importClause === undefined &&
    ts.isStringLiteral(first.moduleSpecifier) &&
    first.moduleSpecifier.text === "server-only"
  );
}

describe("server-only markers", () => {
  const files = serverOnlyFiles();

  it("finds facades, services and the listed lib modules", () => {
    expect(files.some((file) => file.endsWith("/facade.ts"))).toBe(true);
    expect(files.some((file) => file.includes("/services/"))).toBe(true);
    for (const dir of SERVER_ONLY_LIB_DIRS) {
      expect(files.some((file) => file.startsWith(`${dir}/`))).toBe(true);
    }
  });

  it("lists only lib modules that exist", () => {
    // A renamed or deleted module must be updated here, not silently skipped.
    const missing = [...SERVER_ONLY_LIB_FILES, ...SERVER_ONLY_LIB_DIRS].filter(
      (file) => !existsSync(path.join(rootDir, file)),
    );
    expect(missing).toEqual([]);
  });

  it('every one starts with import "server-only"', () => {
    const missing = files.filter(
      (file) =>
        !startsWithServerOnly(
          readFileSync(path.join(rootDir, file), "utf8"),
          file,
        ),
    );
    expect(
      missing,
      'Add `import "server-only";` as the first statement of these files',
    ).toEqual([]);
  });

  describe("the check itself", () => {
    it.for([
      ['import "server-only";\nimport { prisma } from "@/lib/prisma";'],
      ["import 'server-only'\nexport const x = 1;"],
      [
        '// Data access for pools.\nimport "server-only";\nexport * from "./a";',
      ],
    ])("accepts %j", ([source]) => {
      expect(startsWithServerOnly(source)).toBe(true);
    });

    it.for([
      [""],
      ['import { prisma } from "@/lib/prisma";'],
      ['import { prisma } from "@/lib/prisma";\nimport "server-only";'],
      ['"use client";\nimport "server-only";'],
      ['import marker from "server-only";'],
      ['import "client-only";'],
      ['export * from "./pools";'],
    ])("rejects %j", ([source]) => {
      expect(startsWithServerOnly(source)).toBe(false);
    });
  });
});
