import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { configDefaults } from "vitest/config";
import config from "../../vitest.config.mjs";

// Vitest runs only the files that a project's `include` in vitest.config.mts
// matches. A test file named another way (x.spec.ts, x.test.mts,
// tests/x.test.tsx) would never run, and the run would still pass. This test
// fails instead, so the file gets renamed or the include extended.

type Matcher = (path: string) => boolean;
const picomatch: (globs: string[], options: object) => Matcher = createRequire(
  createRequire(import.meta.url).resolve("vitest/package.json"),
)("picomatch");

const projectIncludes = (
  (config.test?.projects ?? []) as { test?: { include?: string[] } }[]
).map((project) => project.test?.include ?? []);
const isRun = picomatch(projectIncludes.flat(), { dot: true });
// Named like a test: Vitest's default include.
const isTestFile = picomatch(configDefaults.include, { dot: true });

/** Files tracked by git, and new ones not ignored. */
function repositoryFiles() {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
}

describe("test files", () => {
  it("reads every project's include from vitest.config.mts", () => {
    expect(projectIncludes.length).toBeGreaterThanOrEqual(2);
    expect(projectIncludes.every((include) => include.length > 0)).toBe(true);
  });

  it("are all run by a project", () => {
    const tests = repositoryFiles().filter(isTestFile);
    expect(tests.length).toBeGreaterThan(0);
    expect(tests.filter((path) => !isRun(path))).toEqual([]);
  });

  it.each([
    "src/lib/dates.test.ts",
    "src/components/thing.test.tsx",
    "tests/db/reset-database.test.ts",
    "scripts/check-changed-coverage.test.mjs",
    ".claude/hooks/dependency-guard.test.mjs",
  ])("counts %s as run", (path) => {
    expect(isTestFile(path) && isRun(path)).toBe(true);
  });

  it("tells a test file that no project runs", () => {
    expect(isTestFile("docs/x.test.ts")).toBe(true);
    expect(isRun("docs/x.test.ts")).toBe(false);
  });
});
