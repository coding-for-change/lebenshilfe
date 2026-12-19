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

/** Runs the probe with tsx. TSX_TSCONFIG_PATH is set only when given. */
function runTsx(args: string[] = [], tsconfigPathEnv?: string) {
  const env = { ...process.env };
  delete env.TSX_TSCONFIG_PATH;
  if (tsconfigPathEnv) env.TSX_TSCONFIG_PATH = tsconfigPathEnv;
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

/** The instructions of one stage of the Dockerfile, by its `AS` name. */
function dockerStage(name: string): string {
  const dockerfile = readFileSync(path.join(rootDir, "Dockerfile"), "utf8");
  const stage = dockerfile
    .split(/^(?=FROM\s)/m)
    .find((part) =>
      new RegExp(`^FROM\\s+\\S+\\s+AS\\s+${name}\\s*$`, "im").test(part),
    );
  if (!stage) throw new Error(`Dockerfile has no stage "${name}"`);
  return stage;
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

  describe("in the Docker image", () => {
    // The demo runs the tsx seed scripts inside the image on every start,
    // with a command kept outside this repository. TSX_TSCONFIG_PATH makes
    // every tsx call there use the scripts tsconfig without a flag.
    it(
      "tsx uses the tsconfig that TSX_TSCONFIG_PATH names",
      { timeout: 60_000 },
      () => {
        expectServerModulesLoaded(runTsx([], SCRIPTS_TSCONFIG));
      },
    );

    it("the runner stage sets TSX_TSCONFIG_PATH to the scripts tsconfig", () => {
      expect(dockerStage("runner")).toMatch(
        new RegExp(`^ENV\\s+TSX_TSCONFIG_PATH=${SCRIPTS_TSCONFIG}\\s*$`, "m"),
      );
    });
  });
});
