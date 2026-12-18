import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Every facade, every file under a feature's services/ and src/lib/prisma.ts
// must start with `import "server-only"`. Then `next build` fails when browser
// code imports one of them, directly or through another module, instead of
// shipping database code to the client.
//
// The files are found on disk, so a new feature or services file is checked
// without changing this test. Tests use an empty stub for the package
// (vitest.config.mts), so only this check and `next build` see the marker.

const rootDir = path.resolve(import.meta.dirname, "../..");
const featuresDir = path.join(rootDir, "src/features");

const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const NOT_SHIPPED = /\.test\.|\.d\.(ts|mts|cts)$/;

const toRepoPath = (file: string) =>
  path.relative(rootDir, file).split(path.sep).join("/");

/** Repository-relative paths of every file that must carry the marker. */
function serverOnlyFiles(): string[] {
  const files: string[] = [path.join(rootDir, "src/lib/prisma.ts")];
  for (const feature of readdirSync(featuresDir, { withFileTypes: true })) {
    if (!feature.isDirectory()) continue;
    const featureDir = path.join(featuresDir, feature.name);
    const facade = path.join(featureDir, "facade.ts");
    if (existsSync(facade)) files.push(facade);
    const servicesDir = path.join(featureDir, "services");
    if (!existsSync(servicesDir)) continue;
    for (const entry of readdirSync(servicesDir, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile()) continue;
      if (!CODE_FILE.test(entry.name) || NOT_SHIPPED.test(entry.name)) continue;
      files.push(path.join(entry.parentPath, entry.name));
    }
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

  it("finds facades, services and the Prisma client", () => {
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain("src/lib/prisma.ts");
    expect(files.some((file) => file.endsWith("/facade.ts"))).toBe(true);
    expect(files.some((file) => file.includes("/services/"))).toBe(true);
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
