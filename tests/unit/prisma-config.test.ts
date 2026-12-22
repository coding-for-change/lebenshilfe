import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

// prisma.config.ts checks DATABASE_URL with the app's own rules
// (connectionSettings in src/lib/database-url.ts). The Docker image starts
// with `prisma migrate deploy && node server.js`, so a URL the app would
// refuse stops the start at the migrations, before the server says it is
// ready. Without the check the migrations ran (the Prisma CLI still reads
// Prisma 6's parameters, such as connection_limit) and every page failed.

const PASSWORD = "secret-pw-4711";

async function loadConfig() {
  vi.resetModules();
  return (await import("../../prisma.config")).default;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("prisma.config.ts", () => {
  it("refuses a DATABASE_URL that the app refuses, without repeating it", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      `mysql://app:${PASSWORD}@db.example.test:3306/lebenshilfe?connection_limit=5`,
    );

    const error = await loadConfig().then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "DATABASE_URL has query parameters that the app does not read: connection_limit. It reads only sslaccept and sslcert (TLS); the other connection settings are in src/lib/database-url.ts.",
    );
    expect((error as Error).message).not.toContain(PASSWORD);
  });

  it("refuses a TLS form that the app refuses", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      `mysql://app:${PASSWORD}@db.example.test:3306/lebenshilfe?sslaccept=accept_invalid_certs&sslcert=/etc/ssl/ca.pem`,
    );

    await expect(loadConfig()).rejects.toThrow(
      "DATABASE_URL: sslcert needs sslaccept=strict.",
    );
  });

  it("hands an accepted DATABASE_URL to the Prisma CLI unchanged", async () => {
    const url = `mysql://app:${PASSWORD}@db.example.test:3306/lebenshilfe?sslaccept=accept_invalid_certs`;
    vi.stubEnv("DATABASE_URL", url);

    const config = await loadConfig();

    expect(config.datasource?.url).toBe(url);
    expect(config.schema).toBe("prisma/schema.prisma");
    expect(config.migrations?.path).toBe("prisma/migrations");
  });

  // `prisma generate` needs no database: CI and the Docker build run it
  // without DATABASE_URL.
  it("loads without DATABASE_URL", async () => {
    vi.stubEnv("DATABASE_URL", undefined);

    const config = await loadConfig();

    expect(config.datasource?.url).toBeUndefined();
  });
});

// The Docker image starts with `prisma migrate deploy`, and the Prisma CLI
// loads prisma.config.ts there. The Dockerfile's runner stage copies
// node_modules whole, but of the repository's own code only the files and
// folders it names. A file that the config loads and the image lacks passes
// every test, `prisma generate` and the image build, and only the started
// container stops, at `migrate deploy`, with "Cannot find module". These
// tests keep the image's migration step loadable.

const rootDir = path.resolve(import.meta.dirname, "../..");

/**
 * The modules that `source` loads when it runs: every import, `export ...
 * from`, dynamic import() and require() that TypeScript finds in it, except
 * `import type`, `export type` and `import("...")` types, which are erased
 * before it runs. An import whose names are all marked `type` one by one
 * (`import { type X } from "..."`) still counts.
 */
function runtimeImports(source: string): string[] {
  const imports = ts
    .preProcessFile(source, true, true)
    .importedFiles.map((file) => file.fileName);
  const typeOnly: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) &&
      node.importClause?.isTypeOnly &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      typeOnly.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      typeOnly.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      typeOnly.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("file.ts", source, ts.ScriptTarget.Latest));
  for (const name of typeOnly) {
    const index = imports.indexOf(name);
    if (index !== -1) imports.splice(index, 1);
  }
  return imports;
}

function runtimeImportsOf(file: string): string[] {
  return runtimeImports(readFileSync(path.join(rootDir, file), "utf8"));
}

const RESOLVED_ENDINGS = ["", ".ts", ".mts", ".cts", ".js", "/index.ts"];

/** The repository path of the file that `specifier`, in `from`, loads. */
function resolveRelative(from: string, specifier: string): string {
  const base = path.posix.join(path.posix.dirname(from), specifier);
  const file = RESOLVED_ENDINGS.map((ending) => base + ending).find(
    (candidate) =>
      statSync(path.join(rootDir, candidate), {
        throwIfNoEntry: false,
      })?.isFile(),
  );
  if (!file) {
    throw new Error(`${from} imports ${specifier}, which names no file.`);
  }
  return file;
}

/**
 * prisma.config.ts and every file it loads through relative imports, directly
 * or through another such file.
 */
function filesTheConfigLoads(): string[] {
  const files = ["prisma.config.ts"];
  // The loop also visits the files that it adds.
  for (const file of files) {
    for (const specifier of runtimeImportsOf(file)) {
      if (!specifier.startsWith(".")) continue;
      const target = resolveRelative(file, specifier);
      if (!files.includes(target)) files.push(target);
    }
  }
  return files;
}

/**
 * The repository paths that the runner stage of `dockerfile` copies from the
 * builder to the same place. Both stages work in /app, and the builder holds
 * the repository there (`COPY . .`).
 */
function pathsCopiedIntoRunner(dockerfile: string): string[] {
  const lines = dockerfile
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((line) => line.trim());
  const start = lines.findIndex((line) =>
    /^FROM\s.*\sAS\s+runner$/i.test(line),
  );
  if (start === -1) throw new Error("The Dockerfile has no runner stage.");
  const next = lines.findIndex(
    (line, index) => index > start && /^FROM\s/i.test(line),
  );
  const inApp = (target: string) =>
    target
      .replace(/^\/app\//, "")
      .replace(/^\.\//, "")
      .replace(/\/$/, "");
  const copied: string[] = [];
  for (const line of lines.slice(start + 1, next === -1 ? undefined : next)) {
    const [instruction, ...words] = line.split(/\s+/);
    if (instruction.toUpperCase() !== "COPY") continue;
    if (!words.includes("--from=builder")) continue;
    const paths = words.filter((word) => !word.startsWith("--"));
    if (paths.length !== 2 || !paths[0].startsWith("/app/")) continue;
    const [source, target] = paths.map(inApp);
    if (source === target) copied.push(source);
  }
  return copied;
}

describe("the Docker image's migration step", () => {
  it("finds every way a file loads a module, and leaves out the type-only ones", () => {
    const source = `
      import a from "./a";
      import "./b";
      import { c, type C } from "./c";
      import { type D } from "./d";
      import type { E } from "./e";
      import type { E2 } from "./e2";
      import { e2 } from "./e2";
      export { f } from "./f";
      export * from "./g";
      export type { H } from "./h";
      type I = typeof import("./i");
      import j = require("./j");
      const k = require("./k");
      const l = () => import("./l");
    `;

    expect(runtimeImports(source).sort()).toEqual([
      "./a",
      "./b",
      "./c",
      "./d",
      "./e2",
      "./f",
      "./g",
      "./j",
      "./k",
      "./l",
    ]);
  });

  it("copies every file that prisma.config.ts loads into the runner stage", () => {
    const copied = pathsCopiedIntoRunner(
      readFileSync(path.join(rootDir, "Dockerfile"), "utf8"),
    );
    const files = filesTheConfigLoads();

    expect(files).toContain("src/lib/database-url.ts");
    const missing = files.filter(
      (file) =>
        !copied.some((copy) => file === copy || file.startsWith(`${copy}/`)),
    );
    expect(missing).toEqual([]);
  });

  // The rule in the file's header: the image copies it alone, so it may load
  // Node's own modules only (types are erased). A relative import such as
  // "./dates" would also need a copy of its own in the image.
  it("src/lib/database-url.ts loads only Node's own modules", () => {
    const imports = runtimeImportsOf("src/lib/database-url.ts");

    expect(imports).toContain("node:fs");
    expect(imports.filter((name) => !name.startsWith("node:"))).toEqual([]);
  });
});
