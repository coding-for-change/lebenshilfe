import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The tsx scripts (scripts/seed.ts and friends) import src/lib/prisma.ts and
// src/lib/auth.ts, which start with `import "server-only"`. That package throws
// in plain Node, so the scripts run with tsconfig.scripts.json, which maps it to
// an empty stub. These tests run the real tsx both ways: with the scripts
// tsconfig the server modules load and a mail renders; without it the import
// fails, which is why the tsconfig exists.

const rootDir = path.resolve(import.meta.dirname, "../..");
const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");
const probe = "tests/scripts/import-server-modules.ts";
const SERVER_ONLY_ERROR =
  "This module cannot be imported from a Client Component module";
const SCRIPTS_TSCONFIG = "tsconfig.scripts.json";

/**
 * Runs the probe with tsx. A TSX_TSCONFIG_PATH from the environment would make
 * tsx use that tsconfig without a flag, so it is removed.
 */
function runTsx(args: string[] = []) {
  const env = { ...process.env };
  delete env.TSX_TSCONFIG_PATH;
  return spawnSync(process.execPath, [tsxCli, ...args, probe], {
    cwd: rootDir,
    encoding: "utf8",
    env,
    timeout: 60_000,
  });
}

function expectServerModulesLoaded(result: ReturnType<typeof runTsx>) {
  expect(result.stderr).not.toContain(SERVER_ONLY_ERROR);
  expect(result.status).toBe(0);
  const output = result.stdout.trim().split("\n").at(-1) ?? "";
  expect(JSON.parse(output)).toEqual({
    auth: "function",
    prisma: "function",
    mailRendered: true,
  });
}

/** compilerOptions.paths of a tsconfig file (comments allowed). */
function tsconfigPaths(file: string): Record<string, string[]> {
  const { config, error } = ts.readConfigFile(
    path.join(rootDir, file),
    ts.sys.readFile,
  );
  if (error)
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  return config.compilerOptions?.paths ?? {};
}

describe("tsconfig.scripts.json", () => {
  it(
    "lets tsx scripts import the server-only modules and render mails",
    { timeout: 60_000 },
    () => {
      expectServerModulesLoaded(runTsx(["--tsconfig", SCRIPTS_TSCONFIG]));
    },
  );

  it(
    "is needed: without it the server-only marker throws",
    { timeout: 60_000 },
    () => {
      const result = runTsx();
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(SERVER_ONLY_ERROR);
    },
  );

  it("is used by every tsx script in package.json", () => {
    const { scripts } = JSON.parse(
      readFileSync(path.join(rootDir, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    const tsxRuns = Object.values(scripts).flatMap(
      (command) => command.match(/\btsx\b[^&|;]*/g) ?? [],
    );
    expect(tsxRuns.length).toBeGreaterThan(0);
    for (const run of tsxRuns) {
      expect(run).toContain(`--tsconfig ${SCRIPTS_TSCONFIG}`);
    }
  });

  // TypeScript replaces `paths` as a whole in a config that extends another,
  // so tsconfig.scripts.json repeats the aliases of tsconfig.json. An alias
  // added to tsconfig.json alone would work in Next.js and tsc but not in the
  // scripts.
  it("has the same path aliases as tsconfig.json, plus the stub", () => {
    const { "server-only": stub, ...aliases } = tsconfigPaths(SCRIPTS_TSCONFIG);
    expect(stub).toEqual(["./scripts/stubs/server-only.ts"]);
    expect(aliases).toEqual(tsconfigPaths("tsconfig.json"));
  });
});
