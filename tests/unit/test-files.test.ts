import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { configDefaults } from "vitest/config";
import config from "../../vitest.config.mjs";
import { E2E_PROJECT_DIRS, E2E_TEST_MATCH } from "../../playwright.projects";

// Vitest runs only the files that a project's `include` in vitest.config.mts
// matches. A test file named another way (x.spec.ts, x.test.mts,
// tests/x.test.mjs) would never run, and the run would still pass. This test
// fails instead, so the file gets renamed or the include extended.
// The end-to-end specs are Playwright's: they count as run when they sit in a
// project's folder and match its testMatch (playwright.projects.ts, shared
// with playwright.config.ts).

type Matcher = (path: string) => boolean;
const picomatch: (globs: string[], options: object) => Matcher = createRequire(
  createRequire(import.meta.url).resolve("vitest/package.json"),
)("picomatch");

const projectIncludes = (
  (config.test?.projects ?? []) as { test?: { include?: string[] } }[]
).map((project) => project.test?.include ?? []);
const isRunByVitest = picomatch(projectIncludes.flat(), { dot: true });
const isRunByPlaywright = picomatch(
  Object.values(E2E_PROJECT_DIRS).map((dir) => `${dir}/${E2E_TEST_MATCH}`),
  { dot: true },
);
const isRun = (path: string) => isRunByVitest(path) || isRunByPlaywright(path);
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

  it("counts an end-to-end spec as run only when a Playwright project matches it", () => {
    expect(isRun("e2e/admin/export.spec.ts")).toBe(true);
    expect(isRun("e2e/schulbegleiter/record-work.spec.ts")).toBe(true);
    // Outside every project's folder, or not a spec: Playwright skips it.
    expect(isTestFile("e2e/other/x.spec.ts")).toBe(true);
    expect(isRun("e2e/other/x.spec.ts")).toBe(false);
    expect(isTestFile("e2e/admin/x.test.ts")).toBe(true);
    expect(isRun("e2e/admin/x.test.ts")).toBe(false);
  });

  // Playwright matches testMatch against the absolute path of each file in
  // the project's testDir. A folder in testMatch ("admin/**/*.spec.ts") also
  // matched the phone specs of a checkout under /Users/admin/, so the desktop
  // project ran them too. The folder must come from testDir alone.
  it("gives every Playwright project its own folder under e2e/, and file names only to testMatch", () => {
    const dirs = Object.values(E2E_PROJECT_DIRS);
    expect(dirs.length).toBeGreaterThanOrEqual(2);
    for (const dir of dirs) {
      expect(dir).toMatch(/^e2e\/[^/]+$/);
    }
    expect(new Set(dirs).size).toBe(dirs.length);
    expect(E2E_TEST_MATCH).toMatch(/^(\*\*\/)?[^/]+$/);
  });
});
