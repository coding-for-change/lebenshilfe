import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  changedStatements,
  createScopeMatcher,
  evaluate,
  formatLineRanges,
  formatPercent,
  formatReport,
  globToRegExp,
  isCodeLine,
  main,
  meetsMinimum,
  parseArgs,
  parseDiff,
  UsageError,
} from "./check-changed-coverage.mjs";
import { coverageExclude, coverageInclude } from "./coverage-scope.mjs";

/** coverage-final.json entry: one statement per [line, hits]. */
function fileCoverage(path, statements) {
  const statementMap = {};
  const s = {};
  statements.forEach(([line, hits], id) => {
    statementMap[id] = {
      start: { line, column: 0 },
      end: { line, column: 10 },
    };
    s[id] = hits;
  });
  return { path, statementMap, s, fnMap: {}, f: {}, branchMap: {}, b: {} };
}

const lines = (...numbers) => new Map(numbers.map((n) => [n, `code(${n});`]));

describe("parseDiff", () => {
  it("reads the added lines of a new file", () => {
    const diff = [
      "diff --git a/src/lib/new.ts b/src/lib/new.ts",
      "new file mode 100644",
      "index 0000000..1111111",
      "--- /dev/null",
      "+++ b/src/lib/new.ts",
      "@@ -0,0 +1,3 @@",
      "+export const a = 1;",
      "+",
      "+export const b = 2;",
    ].join("\n");
    expect(parseDiff(diff)).toEqual(
      new Map([
        [
          "src/lib/new.ts",
          new Map([
            [1, "export const a = 1;"],
            [2, ""],
            [3, "export const b = 2;"],
          ]),
        ],
      ]),
    );
  });

  it("numbers the lines of several hunks by the new file", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1111111..2222222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -3 +3 @@ export function a() {",
      "-  return 1;",
      "+  return 2;",
      "@@ -10,0 +11,2 @@ export function b() {",
      "+  one();",
      "+  two();",
      "@@ -20,2 +22 @@",
      "-  gone();",
      "-  gone();",
      "+  kept();",
      "@@ -30,3 +31,0 @@",
      "-  only();",
      "-  removed();",
      "-  here();",
    ].join("\n");
    expect([...parseDiff(diff).get("src/a.ts").keys()]).toEqual([
      3, 11, 12, 22,
    ]);
  });

  it("attributes a renamed file's changes to its new path", () => {
    const diff = [
      "diff --git a/src/old-name.ts b/src/new-name.ts",
      "similarity index 90%",
      "rename from src/old-name.ts",
      "rename to src/new-name.ts",
      "index 1111111..2222222 100644",
      "--- a/src/old-name.ts",
      "+++ b/src/new-name.ts",
      "@@ -5 +5 @@",
      "-old();",
      "+renamed();",
    ].join("\n");
    const changes = parseDiff(diff);
    expect([...changes.keys()]).toEqual(["src/new-name.ts"]);
    expect([...changes.get("src/new-name.ts").keys()]).toEqual([5]);
  });

  it("ignores a pure rename and a deleted file", () => {
    const diff = [
      "diff --git a/src/moved.ts b/src/lib/moved.ts",
      "similarity index 100%",
      "rename from src/moved.ts",
      "rename to src/lib/moved.ts",
      "diff --git a/src/gone.ts b/src/gone.ts",
      "deleted file mode 100644",
      "index 1111111..0000000",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-export const gone = 1;",
      "-export const alsoGone = 2;",
    ].join("\n");
    expect(parseDiff(diff).size).toBe(0);
  });

  it("does not mistake added lines starting with ++ or -- for headers", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,2 @@",
      "--- i;",
      "---- j;",
      "+++ b/src/other.ts",
      "+++i;",
      "\\ No newline at end of file",
    ].join("\n");
    expect(parseDiff(diff)).toEqual(
      new Map([
        [
          "src/a.ts",
          new Map([
            [1, "++ b/src/other.ts"],
            [2, "++i;"],
          ]),
        ],
      ]),
    );
  });

  it("reads paths with spaces and quoted non-ASCII paths", () => {
    const diff = [
      'diff --git "a/src/f\\303\\274r.ts" "b/src/f\\303\\274r.ts"',
      "--- /dev/null",
      '+++ "b/src/f\\303\\274r.ts"',
      "@@ -0,0 +1 @@",
      "+x();",
      "diff --git a/src/with space.ts b/src/with space.ts",
      "--- /dev/null",
      "+++ b/src/with space.ts\t",
      "@@ -0,0 +1 @@",
      "+y();",
    ].join("\n");
    expect([...parseDiff(diff).keys()]).toEqual([
      "src/für.ts",
      "src/with space.ts",
    ]);
  });

  it("finds nothing in an empty diff", () => {
    expect(parseDiff("").size).toBe(0);
  });
});

describe("scope", () => {
  const inScope = createScopeMatcher();

  it.each([
    "src/lib/dates.ts",
    "src/features/children/components/child-form.tsx",
    "src/app/api/health/route.ts",
    "src/app/admin/actions.ts",
    "src/app/admin/some-client-part.tsx",
    "scripts/seed.ts",
    "scripts/check-admin-page-guards.mjs",
    ".claude/hooks/dependency-guard.mjs",
  ])("includes %s", (path) => {
    expect(inScope(path)).toBe(true);
  });

  it.each([
    "README.md",
    "docs/admin/kinder.mdx",
    "prisma/schema.prisma",
    "src/app/globals.css",
    "tests/setup.ts",
    "vitest.config.mts",
    "src/generated/prisma/index.js",
    "src/types/globals.d.ts",
    "src/lib/dates.test.ts",
    "src/components/thing.test.tsx",
    "scripts/check-changed-coverage.test.mjs",
    "src/app/page.tsx",
    "src/app/admin/children/page.tsx",
    "src/app/admin/layout.tsx",
    "src/app/(auth)/login/loading.tsx",
    "src/app/admin/error.tsx",
    "src/app/not-found.tsx",
    "src/app/admin/template.tsx",
    "src/app/@modal/default.tsx",
  ])("excludes %s", (path) => {
    expect(inScope(path)).toBe(false);
  });

  // Vitest's coverage provider matches include/exclude with picomatch
  // (dot: true). The gate has no dependencies, so it has its own matcher;
  // it must agree with picomatch on every file in the repository.
  it("agrees with Vitest's picomatch on every tracked file", () => {
    const requireFromVitest = createRequire(
      createRequire(import.meta.url).resolve("vitest/package.json"),
    );
    const picomatch = requireFromVitest("picomatch");
    const isExcluded = picomatch(coverageExclude, { dot: true });
    const isIncluded = picomatch(coverageInclude, {
      dot: true,
      ignore: coverageExclude,
    });
    const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const samples = [
      ...tracked,
      "src/generated/prisma/runtime/library.js",
      "src/app/x/page.ts",
      "src/app/x/pages.tsx",
      "src/.hidden/file.ts",
      ".claude/hooks/nested/hook.ts",
      ".claude/settings.json",
      "src/types.d.mts",
    ];
    const disagreements = samples.filter(
      (path) => inScope(path) !== (isIncluded(path) && !isExcluded(path)),
    );
    expect(disagreements).toEqual([]);
    expect(tracked.filter(inScope).length).toBeGreaterThan(100);
  });

  it("converts globs", () => {
    expect(globToRegExp("src/**").test("src/a/b.ts")).toBe(true);
    expect(globToRegExp("**/*.d.{ts,mts}").test("a.d.mts")).toBe(true);
    expect(globToRegExp("a/{b,{c,d}}.ts").test("a/d.ts")).toBe(true);
    expect(globToRegExp("a/?.ts").test("a/xy.ts")).toBe(false);
    expect(globToRegExp("a.(b)+.ts").test("a.(b)+.ts")).toBe(true);
    expect(() => globToRegExp("a/{b.ts")).toThrow(/Unbalanced/);
  });
});

describe("changedStatements", () => {
  it("counts only statements that start on a changed line", () => {
    const coverage = fileCoverage("/r/src/a.ts", [
      [1, 1],
      [2, 0],
      [3, 4],
      [4, 0],
      [4, 0],
    ]);
    expect(changedStatements(coverage, lines(2, 3, 4, 9))).toEqual({
      total: 4,
      covered: 1,
      uncoveredLines: [2, 4],
    });
  });

  it("counts a file missing from the report as fully uncovered", () => {
    const added = new Map([
      [1, "// A comment"],
      [2, "/**"],
      [3, " * Docs"],
      [4, " */"],
      [5, ""],
      [6, "export function f() {"],
      [7, "  return 1;"],
      [8, "}"],
    ]);
    expect(changedStatements(undefined, added)).toEqual({
      total: 3,
      covered: 0,
      uncoveredLines: [6, 7, 8],
    });
  });

  it("tells code lines from comments and blank lines", () => {
    expect(isCodeLine("  const a = 1;")).toBe(true);
    expect(isCodeLine("   ")).toBe(false);
    expect(isCodeLine("  // note")).toBe(false);
  });
});

describe("thresholds", () => {
  it.each([
    [80, 100, 80, true],
    [79, 100, 80, false],
    [4, 5, 80, true],
    [3, 4, 80, false],
    [799, 1000, 80, false],
    [2, 3, 66.67, false],
    [2, 3, 66.66, true],
    [0, 7, 0, true],
    [9, 10, 100, false],
    [10, 10, 100, true],
    [0, 0, 80, true],
    [0, 0, 100, true],
  ])("%i of %i statements against %d%% -> %s", (covered, total, min, ok) => {
    expect(meetsMinimum(covered, total, min)).toBe(ok);
  });

  it("never rounds a failing percentage up to the minimum", () => {
    expect(formatPercent(7999, 10000)).toBe("79.9%");
    expect(formatPercent(4, 5)).toBe("80.0%");
    expect(formatPercent(0, 0)).toBe("-");
  });
});

describe("evaluate", () => {
  const inScope = createScopeMatcher();

  it("fails below the minimum and lists the uncovered lines", () => {
    const result = evaluate({
      changes: new Map([["src/lib/a.ts", lines(1, 2, 3, 4, 5)]]),
      coverage: new Map([
        [
          "src/lib/a.ts",
          fileCoverage("/r/src/lib/a.ts", [
            [1, 1],
            [2, 1],
            [3, 1],
            [4, 0],
            [5, 0],
          ]),
        ],
      ]),
      inScope,
      min: 80,
    });
    expect(result).toMatchObject({ total: 5, covered: 3, passed: false });
    const report = formatReport(result, { base: "origin/main" });
    expect(report).toMatch(/src\/lib\/a\.ts\s+5\s+3\s+60\.0%\s+4-5/);
    expect(report).toContain("FAILED: 3/5 changed statements covered (60.0%)");
  });

  it("passes at exactly the minimum", () => {
    const result = evaluate({
      changes: new Map([["src/lib/a.ts", lines(1, 2, 3, 4, 5)]]),
      coverage: new Map([
        [
          "src/lib/a.ts",
          fileCoverage("/r/src/lib/a.ts", [
            [1, 1],
            [2, 1],
            [3, 1],
            [4, 1],
            [5, 0],
          ]),
        ],
      ]),
      inScope,
      min: 80,
    });
    expect(result.passed).toBe(true);
    expect(formatReport(result, { base: "main" })).toContain(
      "PASSED: 4/5 changed statements covered (80.0%).",
    );
  });

  it("counts a changed file in scope but missing from the report as 0%", () => {
    const result = evaluate({
      changes: new Map([["src/lib/untested.ts", lines(10, 11)]]),
      coverage: new Map(),
      inScope,
      min: 0.5,
    });
    expect(result).toMatchObject({ total: 2, covered: 0, passed: false });
    expect(result.files[0]).toMatchObject({
      path: "src/lib/untested.ts",
      missing: true,
      uncoveredLines: [10, 11],
    });
    expect(formatReport(result, { base: "main" })).toContain(
      "src/lib/untested.ts (not in coverage report)",
    );
  });

  it("ignores files outside the scope", () => {
    const result = evaluate({
      changes: new Map([
        ["README.md", lines(1)],
        ["src/app/admin/children/page.tsx", lines(1, 2)],
        ["src/generated/prisma/index.js", lines(1)],
        ["src/lib/dates.test.ts", lines(1)],
      ]),
      coverage: new Map(),
      inScope,
    });
    expect(result).toMatchObject({ total: 0, passed: true, files: [] });
    const report = formatReport(result, { base: "main" });
    expect(report).toContain("No coverable lines changed.");
    expect(report).toContain("Not checked (outside the coverage scope): 4");
    expect(report).toContain("PASSED: no coverable changed lines.");
  });

  it("passes when changed in-scope lines hold no statements", () => {
    const result = evaluate({
      changes: new Map([["src/lib/types.ts", lines(3)]]),
      coverage: new Map([
        ["src/lib/types.ts", fileCoverage("/r/src/lib/types.ts", [])],
      ]),
      inScope,
    });
    expect(result).toMatchObject({ total: 0, passed: true });
  });
});

describe("formatLineRanges", () => {
  it("joins consecutive lines into ranges", () => {
    expect(formatLineRanges([3, 4, 5, 9, 11, 12])).toBe("3-5, 9, 11-12");
    expect(formatLineRanges([])).toBe("");
  });
});

describe("parseArgs", () => {
  it("reads --base, --min and --coverage", () => {
    expect(
      parseArgs([
        "--base",
        "origin/main",
        "--min=90.5",
        "--coverage",
        "c.json",
      ]),
    ).toEqual({ base: "origin/main", min: 90.5, coverageFile: "c.json" });
    expect(parseArgs(["--base=origin/feat/x"])).toEqual({
      base: "origin/feat/x",
      min: 80,
      coverageFile: "coverage/coverage-final.json",
    });
  });

  it.each([
    [[], /--base/],
    [["--base"], /needs a value/],
    [["--base", "--min"], /must be a git ref/],
    [["--base", "main", "--min", "abc"], /from 0 to 100/],
    [["--base", "main", "--min", "101"], /from 0 to 100/],
    [["--base", "main", "--min", ""], /from 0 to 100/],
    [["--base", "main", "--nope"], /Unknown argument/],
  ])("rejects %j", (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
    expect(() => parseArgs(argv)).toThrow(message);
  });
});

// The CLI end to end, on a throwaway git repository.
describe("main", () => {
  let repo;
  let output;
  const io = () => ({
    cwd: repo,
    log: (text) => output.push(text),
    error: (text) => output.push(text),
  });
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const writeCoverage = (entries) =>
    write("coverage/coverage-final.json", JSON.stringify(entries));

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "changed-coverage-"));
    output = [];
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.test");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    write("src/lib/a.ts", "export const a = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
    write("src/lib/a.ts", "export const a = 1;\nexport const b = 2;\n");
    write("README.md", "Docs\n");
    git("add", "src", "README.md");
    git("commit", "-q", "-m", "change");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("fails when the changed line is not covered", () => {
    const path = join(repo, "src/lib/a.ts");
    writeCoverage({
      [path]: fileCoverage(path, [
        [1, 1],
        [2, 0],
      ]),
    });
    expect(main(["--base", "main"], io())).toBe(1);
    expect(output.join("\n")).toMatch(/src\/lib\/a\.ts\s+1\s+0\s+0\.0%\s+2/);
  });

  it("passes when the changed line is covered", () => {
    const path = join(repo, "src/lib/a.ts");
    writeCoverage({
      [path]: fileCoverage(path, [
        [1, 1],
        [2, 3],
      ]),
    });
    expect(main(["--base", "main", "--min", "100"], io())).toBe(0);
    expect(output.join("\n")).toContain("PASSED: 1/1");
  });

  it("stops when the report has files outside the scope", () => {
    const path = join(repo, "tests/helper.ts");
    writeCoverage({ [path]: fileCoverage(path, [[1, 1]]) });
    expect(main(["--base", "main"], io())).toBe(2);
    expect(output.join("\n")).toContain("tests/helper.ts");
  });

  it("stops without a coverage report", () => {
    expect(main(["--base", "main"], io())).toBe(2);
    expect(output.join("\n")).toContain("npm run test:coverage");
  });

  it("stops when the base cannot be diffed", () => {
    writeCoverage({});
    expect(main(["--base", "no-such-branch"], io())).toBe(2);
    expect(output.join("\n")).toContain("Could not diff no-such-branch...HEAD");
  });

  it("stops on bad arguments", () => {
    expect(main(["--min", "80"], io())).toBe(2);
    expect(output.join("\n")).toContain("Usage:");
  });
});
