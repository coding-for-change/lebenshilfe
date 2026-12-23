import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configDefaults } from "vitest/config";
import { createScopeMatcher } from "./check-changed-coverage.mjs";
import { ADDED_STEP_RULE } from "./check-dependency-policy.mjs";
import {
  AGGREGATOR_CANONICAL,
  aggregatorDifference,
  approvalTemplate,
  approvedDifference,
  baseCanonicalCopies,
  berlinDay,
  CANONICAL_JOBS,
  canonicalViolations,
  CI_JOB_CHANGES,
  FROZEN_KEYS,
  jobChangeApprovals,
  jobChangeProblems,
  KEY_CHANGES,
  NEUTRAL_CHANGE_RULE,
  NO_ROUTE,
  E2E_JOB_CANONICAL,
  e2eCodeViolations,
  e2eConfigViolations,
  e2eJobViolations,
  e2eScriptViolations,
  E2E_SETTINGS,
  E2E_SETTINGS_RULE,
  E2E_REPORTER,
  e2eCodeTimeout,
  PLAYWRIGHT_CONFIG,
  playwrightConfigViolations,
  aggregatorViolations,
  allows,
  applyExceptions,
  blankLiterals,
  changedLinesMin,
  checkQualityGates,
  coverageSection,
  EXCEPTIONS,
  exceptionKey,
  FAILS_OR_TODO_RULE,
  FROZEN_JOB_RULE,
  formatResult,
  hasFailsOrTodo,
  hasIgnoreHint,
  hasSkip,
  isCodeFile,
  isOtherVitestConfig,
  isTestFile,
  jobCount,
  jobDifference,
  jobEnv,
  jobNeeds,
  jobSteps,
  lineViolations,
  loadScope,
  main,
  MAX_REVIEW_DAYS,
  minViolations,
  notRunViolations,
  objectEntries,
  otherConfigViolations,
  parseArgs,
  parseRenames,
  renamedTestViolations,
  REQUIRED_TEST_GLOBS,
  RULES,
  SELF,
  SKIP_RULE,
  STRICTER,
  STRICTER_MIN,
  scopeSourceViolations,
  scopeViolations,
  skippedTestViolations,
  testIncludePatterns,
  testScriptOf,
  testSelection,
  testSelectionGlobs,
  testScriptViolations,
  TESTS_JOB_CANONICAL,
  TEST_MODE_RULE,
  testModeViolations,
  testsJobViolations,
  thresholdsOf,
  thresholdViolations,
  unreadableJobLines,
  UsageError,
  workflowJobs,
} from "./check-quality-gates.mjs";

const SCRIPT = fileURLToPath(
  new URL("./check-quality-gates.mjs", import.meta.url),
);
const REPO = fileURLToPath(new URL("..", import.meta.url));
const TODAY = new Date("2026-06-15");
const day = (days) =>
  new Date(TODAY.getTime() + days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

// --- Fixtures ----------------------------------------------------------------

const CONFIG = `import { defineConfig } from "vitest/config";
import { coverageExclude, coverageInclude } from "./scripts/coverage-scope.mjs";

export default defineConfig({
  resolve: { alias: { "@": "./src" } },
  test: {
    // The coverage: { ... } below is what counts.
    coverage: {
      provider: "v8",
      // Shared with the changed-lines gate.
      include: coverageInclude,
      exclude: coverageExclude,
      reporter: ["text-summary", "json"],
      thresholds: {
        statements: 3,
        branches: 3,
        functions: 1,
        lines: 3,
      },
    },
  },
});
`;

// The test job as ci.yml has it: its canonical copy, with comments and blank
// lines, which do not count.
const TEST_JOB = TESTS_JOB_CANONICAL.replace(
  "    services:\n",
  "\n    # A throwaway database for the tests.\n    services:\n",
)
  .replaceAll("\n      - name: ", "\n\n      - name: ")
  .replace(
    "      - name: Check coverage of changed lines\n",
    "      # The lines a pull request changes.   \n      - name: Check coverage of changed lines\n",
  );

// The e2e job as ci.yml has it: its canonical copy, with comments and blank
// lines, which do not count.
const E2E_TEST_JOB = E2E_JOB_CANONICAL.replace(
  "    steps:\n",
  "\n    # Builds the app and runs the browser tests.\n    steps:\n",
).replaceAll("\n      - name: ", "\n\n      - name: ");

const CI = `name: CI

on:
  pull_request:

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: npm run lint

${TEST_JOB}

${E2E_TEST_JOB}

  # Required by branch protection.
  all-required:
    name: All required CI passed
    if: always()
    needs: [lint, test, e2e]
    runs-on: ubuntu-latest

    steps:
      - name: Check that every job succeeded
        env:
          NEEDS: \${{ toJSON(needs) }}
        shell: bash
        run: |
          set -euo pipefail
          echo "$NEEDS" | jq -r 'to_entries[] | "\\(.key): \\(.value.result)"'
          if ! echo "$NEEDS" | jq -e 'length > 0 and all(.[]; .result == "success")' > /dev/null; then
            echo "::error::Not every required job succeeded (see above)."
            exit 1
          fi
          echo "Every required job succeeded."
`;

// A new browser test: a spec file below e2e/ that the Playwright projects run.
// The repository's own Playwright config: its settings pass rule 9.
const PLAYWRIGHT = readFileSync(join(REPO, "playwright.config.ts"), "utf8");
/** "line N" of the first line of `text` that holds `needle`. */
const lineOf = (text, needle) => {
  expect(text).toContain(needle);
  return `line ${text.slice(0, text.indexOf(needle)).split("\n").length}`;
};

const SPEC_PATH = "e2e/admin/new-flow.spec.ts";
const SPEC = `import { expect, test } from "@playwright/test";

test("shows the sign-in page", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Anmelden" })).toBeVisible();
});
`;

const PACKAGE_JSON = JSON.stringify({
  scripts: { test: "vitest run", "test:coverage": "vitest run --coverage" },
});
const SCOPE = {
  coverageInclude: ["src/**/*.ts", "scripts/**/*.mjs"],
  coverageExclude: ["**/*.test.*"],
};
const inScope = createScopeMatcher(
  SCOPE.coverageInclude,
  SCOPE.coverageExclude,
);

// The pinned database image of the frozen jobs, whichever server and release
// series it runs.
const PINNED_MYSQL =
  /(?:mysql|percona\/percona-server):\d+\.\d+@sha256:[0-9a-f]{64}/;
// What the setup-node steps of the frozen jobs say, and another value of it,
// which an approval may allow.
const NODE_LINE = "node-version-file: .nvmrc";
const OTHER_NODE_LINE = "node-version-file: .node-version";

/** `text` with `from` replaced by `to`, asserting that `from` is there. */
function replace(text, from, to) {
  expect(text).toContain(from);
  return text.replace(from, to);
}

/** An exception entry that passes every rule, for `key`. */
const exception = (key, patch = {}) => ({
  ...key,
  reason: "The code these tests covered was deleted in this pull request.",
  removeWhen: "When the coverage is back above the old threshold.",
  reviewBy: day(30),
  ...patch,
});

/** An exceptions file with `entries`. */
const file = (...entries) => ({ $comment: "x", exceptions: entries });

/**
 * checkQualityGates() for a base and a head that differ by `head` (and
 * `base`). `files`: the head's files by path (also the repository's files,
 * unless `repoFiles` says otherwise); `changed`: the added lines per path
 * (all lines of a file when `true`).
 */
function check({
  base = {},
  head = {},
  files = {},
  changed = {},
  exceptions = null,
  testReport,
  testModes,
  databaseUrl,
  testFiles,
  repoFiles = Object.keys(files),
  renames,
  mustRun = createScopeMatcher(REQUIRED_TEST_GLOBS, []),
  exact,
  canonical,
  baseCanonical,
  baseName = "main",
  jobChanges,
  baseJobChanges,
  day,
} = {}) {
  const readFile = (path) => files[path] ?? null;
  const changes = new Map(
    Object.entries(changed).map(([path, lines]) => [
      path,
      new Map(
        (lines === true
          ? files[path].split("\n").map((_, i) => i + 1)
          : lines
        ).map((n) => [n, files[path].split("\n")[n - 1]]),
      ),
    ]),
  );
  const state = {
    vitestConfig: CONFIG,
    ci: CI,
    packageJson: PACKAGE_JSON,
    scope: SCOPE,
  };
  return checkQualityGates({
    base: { ...state, ...base },
    head: { ...state, readFile, ...head },
    changes,
    inScope,
    exceptions,
    today: TODAY,
    testReport,
    testModes,
    testFiles,
    files: repoFiles,
    renames,
    mustRun,
    repoRoot: "/repo",
    databaseUrl,
    exact,
    canonical,
    baseCanonical,
    baseName,
    jobChanges,
    baseJobChanges,
    day,
  });
}

/** CANONICAL_JOBS with the canonical copy of the test job changed by `change`. */
const withTestJob = (change) => ({
  ...CANONICAL_JOBS,
  test: change(TESTS_JOB_CANONICAL),
});

const keys = (result) => result.violations.map(exceptionKey);
const key = (rule, target, value) =>
  JSON.stringify(
    value === undefined ? { rule, target } : { rule, target, value },
  );

// --- Reading source ------------------------------------------------------------

describe("blankLiterals", () => {
  it("blanks strings and comments, keeping lines and columns", () => {
    const text = 'a("x.y") // c\nb(`t\nu`) /* d */ e';
    const blanked = blankLiterals(text);
    expect(blanked).toBe('a("   ")     \nb(` \n `)         e');
    expect(blanked.length).toBe(text.length);
  });

  it("keeps comments or strings on request", () => {
    expect(blankLiterals("a('x') // c", { keepComments: true })).toBe(
      "a(' ') // c",
    );
    expect(blankLiterals("a('x') // c", { keepStrings: true })).toBe(
      "a('x')     ",
    );
  });

  it("handles escapes and unterminated strings", () => {
    expect(blankLiterals('"a\\"b" c')).toBe('"    " c');
    expect(blankLiterals("'open\nnext")).toBe("'    \nnext");
    expect(blankLiterals("/* open")).toBe("       ");
  });
});

describe("hasSkip", () => {
  const code = (line) => hasSkip(blankLiterals(line, { keepKeys: true }));

  it.each([
    ['it.skip("x", () => {});'],
    ['test.skip("x", () => {});'],
    ['describe.skip("x", () => {});'],
    ['it.only("x", () => {});'],
    ['describe.only("x", () => {});'],
    ['it.todo("x");'],
    ['it.fails("x", () => {});'],
    ["describe.skipIf(process.platform === 'win32')('x', () => {});"],
    ["it.runIf(isLinux)('x', () => {});"],
    ['describe.concurrent.only("x", () => {});'],
    ['xit("x", () => {});'],
    ['xdescribe("x", () => {});'],
    ['fit("x", () => {});'],
    ["it('x', (ctx) => { ctx.skip(); });"],
    ["it('x', ({ skip }) => { skip(); });"],
    ["const maybe = flaky ? it.skip : it;"],
    ['it["skip"]("x", () => {});'],
    ["describeDb.skip('x', () => {});"],
    ["const dbTest = it; dbTest.only('x', () => {});"],
    // The database tests' old skip (describeDb before it failed instead).
    [
      "export const describeDb = describe.skipIf(!process.env.TEST_DATABASE_URL);",
    ],
    ["const itDb = it.runIf(process.env.TEST_DATABASE_URL);"],
  ])("finds %s", (line) => {
    expect(code(line)).toBe(true);
  });

  it.each([
    ['it("x", () => {});'],
    ['describe.each([1])("x", () => {});'],
    ['const label = "it.skip(x)";'],
    ["// it.only for debugging"],
    ["findMany({ skip: 10 });"],
    ["benefit(1); exit(0);"],
    // Properties of other objects (final review of #392): only what is read
    // from a test function counts.
    ["expect(page.skip).toBe(20);"],
    ["expect(filters.only).toBe(true);"],
    ["expect(result.todo).toHaveLength(2);"],
    ['expect(row["skip"]).toBe(1);'],
    ["findMany({ skip: 10, only: false });"],
    ["const items = list.only;"],
  ])("ignores %s", (line) => {
    expect(code(line)).toBe(false);
  });
});

// The repository never uses `.fails` or `.todo`: a bug's test comes in the
// pull request that fixes it. They are refused with no exception.
describe("hasFailsOrTodo", () => {
  const blanked = (line) => blankLiterals(line, { keepKeys: true });
  const code = (line) => hasFailsOrTodo(blanked(line));

  it.each([
    ['it.fails("x", () => {});'],
    ['test.fails("x", () => {});'],
    ['it.todo("x");'],
    ['test.todo("x");'],
    ['describe.todo("x");'],
    ['bench.todo("x");'],
    ['it.concurrent.fails("x", () => {});'],
    ['test.fails.each([1])("x %i", () => {});'],
    ["it . fails('x', () => {});"],
    // Vitest's options form and the bracket spelling (final review of #392,
    // F1); the run-time check sees the others.
    ['it("x", { fails: true }, () => {});'],
    ['describe("x", { todo: true }, () => {});'],
    ['it["fails"]("x", () => {});'],
    ["test[`todo`]('x');"],
    ['it.concurrent["fails"]("x", () => {});'],
  ])("finds %s", (line) => {
    expect(code(line)).toBe(true);
    // A line that skips tests too, so the agent guard notices it either way.
    expect(hasSkip(blanked(line))).toBe(true);
  });

  it.each([
    ['it.skip("x", () => {});'],
    ['it.only("x", () => {});'],
    ['it("fails when the input is empty", () => {});'],
    ['const label = "it.todo(x)";'],
    ["// it.fails for later"],
    ["expect(failsCount).toBe(1);"],
    ["expect(result.todo).toHaveLength(2);"],
    ['expect(row["fails"]).toBe(1);'],
    ["expect(counts).toEqual({ passes: 2, fails: 1 });"],
    ['const label = "it[\"fails\"]";'],
  ])("ignores %s", (line) => {
    expect(code(line)).toBe(false);
  });
});

describe("hasIgnoreHint", () => {
  const withComments = (line) =>
    hasIgnoreHint(blankLiterals(line, { keepComments: true }));

  it.each([
    ["/* v8 ignore next */"],
    ["/* v8 ignore start */"],
    ["// c8 ignore next 3"],
    ["/* istanbul ignore else */"],
    ["/* node:coverage ignore next */"],
    ["/* node:coverage disable */"],
    ["  /* V8 IGNORE NEXT -- @preserve */ if (x) {"],
  ])("finds %s", (line) => {
    expect(withComments(line)).toBe(true);
  });

  it.each([
    ['const hint = "/* v8 ignore next */";'],
    ["// v8 coverage, ignored files"],
    ["ignore(v8);"],
  ])("ignores %s", (line) => {
    expect(withComments(line)).toBe(false);
  });
});

describe("isTestFile and isCodeFile", () => {
  it.each([
    ["src/lib/a.test.ts", true],
    ["src/lib/a.spec.tsx", true],
    ["scripts/check.test.mjs", true],
    ["tests/db/helpers.ts", true],
    ["src/__tests__/a.ts", true],
    ["src/lib/a.ts", false],
    ["src/lib/testing.ts", false],
    ["tests/fixture.json", false],
  ])("%s is a test file: %s", (path, expected) => {
    expect(isTestFile(path)).toBe(expected);
  });

  it("knows code files by their extension", () => {
    expect(
      ["a.ts", "a.tsx", "a.mjs", "a.cjs", "a.js", "a.jsx", "a.mts"].every(
        isCodeFile,
      ),
    ).toBe(true);
    expect(isCodeFile("a.json")).toBe(false);
  });
});

describe("coverageSection, objectEntries and thresholdsOf", () => {
  it("reads the coverage options and their thresholds", () => {
    const section = coverageSection(CONFIG);
    expect(section.startsWith("{\n      provider")).toBe(true);
    expect([...objectEntries(section).keys()]).toEqual([
      "provider",
      "include",
      "exclude",
      "reporter",
      "thresholds",
    ]);
    expect(objectEntries(section).get("include")).toBe("coverageInclude");
    expect(thresholdsOf(CONFIG)).toEqual({
      statements: 3,
      branches: 3,
      functions: 1,
      lines: 3,
    });
  });

  it("reads the repository's own config", () => {
    const config = readFileSync(join(REPO, "vitest.config.mts"), "utf8");
    expect(Object.keys(thresholdsOf(config))).toEqual([
      "statements",
      "branches",
      "functions",
      "lines",
    ]);
    expect(scopeSourceViolations(config)).toEqual([]);
  });

  it("reads quoted keys, shorthands, nested objects and decimals", () => {
    expect([
      ...objectEntries(
        "{ 'a': 1, b, ...c, d: { e: 2, f: [3, 4] }, g: \"x,y\" }",
      ),
    ]).toEqual([
      ["a", "1"],
      ["b", "b"],
      ["...c", "...c"],
      ["d", "{ e: 2, f: [3, 4] }"],
      ["g", '"x,y"'],
    ]);
    expect(
      thresholdsOf(
        "x({ coverage: { thresholds: { lines: 80.5, perFile: true, 'src/**': { lines: 100 } } } })",
      ),
    ).toEqual({ lines: 80.5 });
  });

  it("is null without coverage or plain thresholds", () => {
    expect(coverageSection(null)).toBeNull();
    expect(coverageSection("export default {};")).toBeNull();
    expect(thresholdsOf("x({ coverage: { thresholds: LIMITS } })")).toBeNull();
    expect(thresholdsOf("x({ coverage: { provider: 'v8' } })")).toBeNull();
  });
});

describe("workflow helpers", () => {
  const jobs = workflowJobs(CI);

  it("lists the jobs and their steps", () => {
    expect([...jobs.keys()]).toEqual(["lint", "test", "e2e", "all-required"]);
    const steps = jobSteps(jobs.get("test"));
    expect(steps.map((step) => step.get("name"))).toEqual([
      "Checkout repository",
      "Setup Node.js",
      "Install dependencies",
      "Generate Prisma Client",
      "Apply migrations to the test database",
      "Run tests with coverage",
      "Check coverage of changed lines",
      "Check that the test gates are not weakened",
      "Upload coverage report",
    ]);
    expect(steps[6].env("BASE_REF")).toBe("${{ github.base_ref }}");
    expect(steps[0].env("BASE_REF")).toBeUndefined();
    expect(jobEnv(jobs.get("test"), "TEST_DATABASE_URL")).toMatch(/^mysql:/);
    expect(jobEnv(jobs.get("lint"), "TEST_DATABASE_URL")).toBeUndefined();
    expect(jobSteps(["    runs-on: x"])).toEqual([]);
    expect(workflowJobs("name: x\n").size).toBe(0);
  });

  it("counts how often a job is defined", () => {
    expect(jobCount(CI, "test")).toBe(1);
    expect(jobCount(`${CI}\n${TEST_JOB}\n`, "test")).toBe(2);
    expect(jobCount(CI, "docs")).toBe(0);
    expect(jobCount(null, "test")).toBe(0);
  });

  it("reads needs as an inline list, one id or a block list", () => {
    expect(jobNeeds(jobs.get("all-required"))).toEqual(["lint", "test", "e2e"]);
    expect(jobNeeds(["    needs: lint"])).toEqual(["lint"]);
    expect(
      jobNeeds(["    needs:", "      - lint", "      - test", "    steps:"]),
    ).toEqual(["lint", "test"]);
    expect(jobNeeds(["    runs-on: x"])).toEqual([]);
  });

  it("reads the --min of the changed-lines gate", () => {
    expect(changedLinesMin(CI)).toBe(80);
    expect(changedLinesMin(replace(CI, "--min 80", "--min 92.5"))).toBe(92.5);
    expect(changedLinesMin(replace(CI, " --min 80", ""))).toBeNull();
  });

  it("reads the test:coverage script", () => {
    expect(testScriptOf(PACKAGE_JSON)).toBe("vitest run --coverage");
    expect(testScriptOf("{}")).toBeNull();
    expect(testScriptOf("{ nope")).toBeNull();
  });
});

// --- The rules -----------------------------------------------------------------

describe("the fixtures", () => {
  it("pass every rule", () => {
    expect(check()).toEqual({ violations: [], problems: [], allowed: 0 });
  });

  it("include the repository's own workflow", () => {
    const ci = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
    expect([
      ...testsJobViolations(ci),
      ...aggregatorViolations(ci),
      ...e2eJobViolations(ci),
    ]).toEqual([]);
  });
});

describe("coverage thresholds", () => {
  const lower = (to) => replace(CONFIG, "branches: 3,", to);

  it("may go up, and new ones may come", () => {
    expect(
      check({ head: { vitestConfig: lower("branches: 4,") } }).violations,
    ).toEqual([]);
    expect(
      check({
        head: {
          vitestConfig: lower(
            "branches: 3,\n        perFile: true,\n        newOne: 9,",
          ),
        },
      }).violations,
    ).toEqual([]);
  });

  it("may not go down", () => {
    const result = check({ head: { vitestConfig: lower("branches: 2.5,") } });
    expect(keys(result)).toEqual([key("coverage-threshold", "branches", 2.5)]);
    expect(result.violations[0].message).toBe(
      'vitest.config.mts: the "branches" coverage threshold drops from 3 to 2.5.',
    );
  });

  it("may not go away or become something other than a number", () => {
    expect(keys(check({ head: { vitestConfig: lower("") } }))).toEqual([
      key("coverage-threshold", "branches", null),
    ]);
    const hidden = check({
      head: {
        vitestConfig: CONFIG.replace(
          /thresholds: \{[^}]*\}/,
          "thresholds: LIMITS",
        ),
      },
    });
    expect(hidden.violations).toHaveLength(4);
    expect(hidden.violations[0].message).toContain(
      "is gone or no longer a plain number",
    );
    expect(thresholdViolations(CONFIG, null)).toHaveLength(4);
  });

  it("are not compared when the base has none", () => {
    expect(thresholdViolations(null, CONFIG)).toEqual([]);
    expect(thresholdViolations("export default {};", CONFIG)).toEqual([]);
  });
});

describe("the coverage scope", () => {
  it("must come from coverage-scope.mjs", () => {
    const result = check({
      head: {
        vitestConfig: replace(
          CONFIG,
          "exclude: coverageExclude,",
          'exclude: [...coverageExclude, "src/legacy/**"],',
        ),
      },
    });
    expect(keys(result)).toEqual([key("coverage-scope-source", "exclude")]);
    expect(result.violations[0].message).toBe(
      'vitest.config.mts: coverage.exclude must be `coverageExclude` from scripts/coverage-scope.mjs, so that the coverage and the changed-lines gate cover the same files; it is `[...coverageExclude, "src/legacy/**"]`.',
    );
    expect(
      keys(
        check({
          head: {
            vitestConfig: replace(CONFIG, "include: coverageInclude,", ""),
          },
        }),
      ),
    ).toEqual([key("coverage-scope-source", "include")]);
    expect(scopeSourceViolations(null)).toHaveLength(2);
  });

  it("may not gain exclude patterns", () => {
    const result = check({
      head: {
        scope: {
          ...SCOPE,
          coverageExclude: [...SCOPE.coverageExclude, "src/legacy/**"],
        },
      },
    });
    expect(keys(result)).toEqual([key("coverage-exclude", "src/legacy/**")]);
    expect(result.violations[0].message).toBe(
      'scripts/coverage-scope.mjs: the new exclude pattern "src/legacy/**" takes files out of the coverage.',
    );
  });

  it("may not lose or narrow include patterns", () => {
    const result = check({
      head: {
        scope: {
          ...SCOPE,
          coverageInclude: ["src/lib/**/*.ts", "scripts/**/*.mjs"],
        },
      },
    });
    expect(keys(result)).toEqual([key("coverage-include", "src/**/*.ts")]);
    expect(result.violations[0].message).toBe(
      'scripts/coverage-scope.mjs: the include pattern "src/**/*.ts" is gone, so those files no longer count for coverage.',
    );
    expect(scopeViolations(SCOPE, null)).toHaveLength(2);
  });

  it("may grow", () => {
    expect(
      check({
        head: {
          scope: {
            coverageInclude: [...SCOPE.coverageInclude, "lib/**"],
            coverageExclude: [],
          },
        },
      }).violations,
    ).toEqual([]);
    expect(scopeViolations(null, SCOPE)).toEqual([]);
  });
});

describe("the test:coverage script", () => {
  it("may not change", () => {
    const result = check({
      head: {
        packageJson: JSON.stringify({
          scripts: { "test:coverage": "vitest run" },
        }),
      },
    });
    expect(keys(result)).toEqual([
      key("test-script", "test:coverage", "vitest run"),
    ]);
    expect(result.violations[0].message).toBe(
      'package.json: the "test:coverage" script changes from `vitest run --coverage` to `vitest run`; CI runs it for the tests and the coverage.',
    );
    expect(testScriptViolations(PACKAGE_JSON, null)).toHaveLength(1);
  });

  it("is not compared when the base has none, and other scripts may change", () => {
    expect(testScriptViolations("{}", PACKAGE_JSON)).toEqual([]);
    expect(testScriptViolations(null, PACKAGE_JSON)).toEqual([]);
    expect(
      check({
        head: {
          packageJson: JSON.stringify({
            scripts: {
              test: "vitest",
              "test:coverage": "vitest run --coverage",
            },
          }),
        },
      }).violations,
    ).toEqual([]);
  });
});

describe("the test job", () => {
  const ci = (from, to) => keys(check({ head: { ci: replace(CI, from, to) } }));
  const definition = key("tests-job", "definition");
  const DATABASE_URL =
    "      TEST_DATABASE_URL: mysql://root:lebenshilfe@127.0.0.1:3306/lebenshilfe_test\n";
  const TEST_STEP =
    "      - name: Run tests with coverage\n        run: npm run test:coverage\n        shell: bash\n";
  const CHANGED_LINES_STEP =
    '        run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80\n        shell: bash\n';
  const GATE_STEP =
    '        run: node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json\n        shell: bash\n';

  // Code review of #392: an empty TEST_DATABASE_URL on the test step skipped
  // the database tests; the same on the gate step hid it.
  it("may not set TEST_DATABASE_URL in a step", () => {
    const result = check({
      head: {
        ci: replace(
          CI,
          "        run: npm run test:coverage\n",
          '        run: npm run test:coverage\n        env:\n          TEST_DATABASE_URL: ""\n',
        ),
      },
    });
    expect(keys(result)).toEqual([
      definition,
      key("tests-job", "Run tests with coverage TEST_DATABASE_URL"),
    ]);
    expect(result.violations[1].message).toBe(
      '.github/workflows/ci.yml: the step "Run tests with coverage" sets its own TEST_DATABASE_URL; only the job\'s env may, so the tests and the checks see the same database.',
    );
    expect(
      ci(
        "          BASE_REF: ${{ github.base_ref }}\n        run: node scripts/check-quality-gates.mjs",
        "          BASE_REF: ${{ github.base_ref }}\n          TEST_DATABASE_URL: x\n        run: node scripts/check-quality-gates.mjs",
      ),
    ).toEqual([
      definition,
      key(
        "tests-job",
        "Check that the test gates are not weakened TEST_DATABASE_URL",
      ),
    ]);
  });

  it("must exist, once", () => {
    expect(ci("  test:\n", "  tests:\n")).toContain(
      key("tests-job", "missing"),
    );
    expect(testsJobViolations(null)[0].message).toBe(
      '.github/workflows/ci.yml: the "test" job is missing, so no tests run.',
    );
    // A weakened copy above the canonical one, which this check reads.
    const twice = replace(
      CI,
      "  test:\n",
      `${TEST_JOB.replace(TEST_STEP, "")}\n\n  test:\n`,
    );
    expect(testsJobViolations(twice)).toEqual([
      expect.objectContaining({ rule: "tests-job", target: "duplicate" }),
    ]);
    expect(testsJobViolations(twice)[0].message).toBe(
      '.github/workflows/ci.yml: the "test" job is defined more than once; this check reads only the last one.',
    );
  });

  it("may not be conditional or allowed to fail", () => {
    expect(ci("    name: Tests\n", "    name: Tests\n    if: false\n")).toEqual(
      [definition, key("tests-job", "if")],
    );
    const result = check({
      head: {
        ci: replace(
          CI,
          "    name: Tests\n",
          "    name: Tests\n    continue-on-error: true\n",
        ),
      },
    });
    expect(keys(result)).toEqual([
      definition,
      key("tests-job", "continue-on-error"),
    ]);
    expect(result.violations[1].message).toBe(
      '.github/workflows/ci.yml: the "test" job has `continue-on-error:`; it must always run and fail the build.',
    );
  });

  it("must keep TEST_DATABASE_URL", () => {
    expect(ci(DATABASE_URL, "      OTHER: x\n")).toEqual([
      definition,
      key("tests-job", "TEST_DATABASE_URL"),
    ]);
    expect(ci(`    env:\n${DATABASE_URL}`, "")).toEqual([
      definition,
      key("tests-job", "TEST_DATABASE_URL"),
    ]);
    const missing = check({
      head: { ci: replace(CI, DATABASE_URL, "      OTHER: x\n") },
    }).violations.find((found) => found.target === "TEST_DATABASE_URL");
    expect(missing?.message).toBe(
      '.github/workflows/ci.yml: the "test" job must set TEST_DATABASE_URL in its env: in CI the database tests use the job\'s MySQL service, and without it the run fails.',
    );
  });

  it("must run npm run test:coverage, unconditionally", () => {
    expect(ci("run: npm run test:coverage", "run: npm test")).toEqual([
      definition,
      key("tests-job", "npm run test:coverage"),
    ]);
    expect(
      ci("run: npm run test:coverage", "run: npm run test:coverage || true"),
    ).toEqual([definition, key("tests-job", "npm run test:coverage")]);
    expect(
      ci(
        "        run: npm run test:coverage\n",
        "        run: npm run test:coverage\n        continue-on-error: true\n",
      ),
    ).toEqual([
      definition,
      key("tests-job", "npm run test:coverage continue-on-error"),
    ]);
    expect(
      ci(
        "      - name: Run tests with coverage\n",
        "      - name: Run tests with coverage\n        if: github.event_name == 'push'\n",
      ),
    ).toEqual([definition, key("tests-job", "npm run test:coverage if")]);
  });

  // Code review of #392 (N1): keys that no rule named switched the tests and
  // both gates off, and CI stayed green.
  describe("must be its canonical copy", () => {
    const shellTrue = (step) =>
      replace(step, "shell: bash", 'shell: "true {0}"');

    it.each([
      [
        'shell: "true {0}" on the test, changed-lines and gate steps',
        (text) =>
          [TEST_STEP, CHANGED_LINES_STEP, GATE_STEP].reduce(
            (changed, step) => replace(changed, step, shellTrue(step)),
            text,
          ),
      ],
      [
        'a job-level defaults: run: shell: "true {0}"',
        (text) =>
          replace(
            text,
            "    runs-on: ubuntu-latest\n\n    # A throwaway",
            '    runs-on: ubuntu-latest\n    defaults:\n      run:\n        shell: "true {0}"\n\n    # A throwaway',
          ),
      ],
      [
        "an added step that empties the gate before it runs",
        (text) =>
          replace(
            text,
            "      - name: Check that the test gates are not weakened\n",
            "      - run: cd scripts && echo > check-quality-gates.mjs\n\n      - name: Check that the test gates are not weakened\n",
          ),
      ],
      [
        "working-directory: on the gate step",
        (text) =>
          replace(
            text,
            GATE_STEP,
            `        working-directory: /tmp\n${GATE_STEP}`,
          ),
      ],
      [
        "another env key in the job",
        (text) =>
          replace(
            text,
            DATABASE_URL,
            `${DATABASE_URL}      NODE_OPTIONS: --require ./x.js\n`,
          ),
      ],
      [
        "the gate moved before the tests",
        (text) => {
          const gate = text.slice(
            text.indexOf("      - name: Check that the test gates"),
            text.indexOf("      - name: Upload coverage report"),
          );
          return replace(
            replace(text, gate, ""),
            "      - name: Run tests with coverage\n",
            `${gate}      - name: Run tests with coverage\n`,
          );
        },
      ],
      [
        "timeout-minutes on the job",
        (text) =>
          replace(
            text,
            "    name: Tests\n",
            "    name: Tests\n    timeout-minutes: 1\n",
          ),
      ],
      [
        "a trailing comment on a run line",
        (text) =>
          replace(
            text,
            "        run: npm run test:coverage\n",
            "        run: npm run test:coverage # x\n",
          ),
      ],
      [
        "another services image",
        (text) => text.replace(PINNED_MYSQL, "mysql:8.0"),
      ],
      [
        "a raised --min with anything else changed in the command",
        (text) =>
          replace(
            text,
            '--base "origin/$BASE_REF" --min 80',
            '--base "origin/main" --min 85',
          ),
      ],
      [
        "a check step added before the existing ones",
        (text) =>
          replace(
            text,
            "      - name: Checkout repository\n",
            "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n\n      - name: Checkout repository\n",
          ),
      ],
      [
        "a check step added between the tests and the gates",
        (text) =>
          replace(
            text,
            "      - name: Check coverage of changed lines\n",
            "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n      - name: Check coverage of changed lines\n",
          ),
      ],
      [
        "a key added to the last step",
        (text) =>
          replace(
            text,
            "          path: coverage/\n",
            "          path: coverage/\n          retention-days: 1\n",
          ),
      ],
    ])("refuses %s", (what, change) => {
      const result = check({ head: { ci: change(CI) } });
      expect(keys(result)).toContain(definition);
      const { message } = result.violations.find(
        (v) => v.target === "definition",
      );
      expect(message).toMatch(
        /^\.github\/workflows\/ci\.yml: the "test" job differs from its canonical copy in scripts\/check-quality-gates\.mjs: expected .*, found .*\. Any other key or value \(such as a shell other than `shell: bash`, working-directory:, defaults: or env:\), step or order of steps could switch the tests or the gates off; only comments, blank lines and the versions of actions may differ\. What only makes the job stricter \(a higher --min, up to 100, and steps added after the last one that only run a command\) needs the same change to the canonical copy\. /,
      );
      expect(message).toContain(
        `copy. ${NEUTRAL_CHANGE_RULE} Anything else has no route, not even with a person's yes: no exception can allow it, and it needs a deliberate change to how this check compares, approved by the code owner. `,
      );
      // Of these, only another value of a line that does not decide whether
      // or how a step runs has a route: an approval.
      expect(message).toMatch(
        what === "another services image"
          ? / A person may approve this change: record it in \.github\/ci-job-changes\.json \(\{ "job": "test", "change": \{ "from": "image: (?:mysql|percona\/percona-server):\d+\.\d+@sha256:[0-9a-f]+", "to": "image: mysql:8\.0" \}, .*\}\), and make the same change in the job and its canonical copy\.$/
          : / This change has no route( \(expected .*, found .*\))?: (?:[^.]|\.nvmrc)+\.$/,
      );
    });

    // Without a shell of its own, a step takes the shell of a `defaults:` of
    // the job or the workflow; with `shell: "true {0}"` there, it passes
    // without running (see "the shell of the steps that run the checks").
    it.each([
      ["npm ci"],
      ["npx prisma generate"],
      ["npx prisma migrate deploy"],
      ["npm run test:coverage"],
      [
        'node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80',
      ],
      [
        'node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json',
      ],
    ])("refuses `%s` without `shell: bash`, or with another shell", (run) => {
      const step = `        run: ${run}\n        shell: bash\n`;
      for (const shell of [
        "",
        '        shell: "true {0}"\n',
        "        shell: sh\n",
      ]) {
        const [found] = testsJobViolations(
          replace(CI, step, `        run: ${run}\n${shell}`),
        );
        expect(found).toMatchObject({
          rule: "tests-job",
          target: "definition",
        });
        expect(found.message).toContain("expected `shell: bash`, found `");
      }
    });

    it("names the first line that differs", () => {
      const [found] = testsJobViolations(
        replace(CI, GATE_STEP, shellTrue(GATE_STEP)),
      );
      expect(found.message).toContain(
        'expected `shell: bash`, found `shell: "true {0}"`',
      );
      const canonical = TESTS_JOB_CANONICAL.split("\n");
      expect(
        jobDifference(canonical.slice(1, -1), TESTS_JOB_CANONICAL),
      ).toEqual({ expected: "path: coverage/", found: null });
      expect(
        jobDifference(
          [...canonical.slice(1), "      - run: echo more"],
          TESTS_JOB_CANONICAL,
        ),
      ).toEqual({ expected: null, found: "- run: echo more" });
      expect(jobDifference(canonical.slice(1), TESTS_JOB_CANONICAL)).toBeNull();
    });

    it("says when a line is missing or one too many", () => {
      const message = (text) =>
        testsJobViolations(text).find((v) => v.target === "definition").message;
      expect(
        message(
          replace(
            CI,
            "          path: coverage/\n",
            "          path: coverage/\n      - run: echo more\n",
          ),
        ),
      ).toContain(
        `expected no more lines, found \`- run: echo more\` (${ADDED_STEP_RULE}).`,
      );
      expect(
        message(
          replace(
            CI,
            "          path: coverage/\n",
            "          path: coverage/\n    timeout-minutes: 1\n",
          ),
        ),
      ).toContain("expected no more lines, found `timeout-minutes: 1`.");
      const upload = TEST_JOB.slice(
        TEST_JOB.indexOf("      - name: Upload coverage report"),
      );
      expect(message(replace(CI, upload, ""))).toContain(
        "expected `- name: Upload coverage report`, found nothing.",
      );
    });

    it("lets comments, blank lines and action versions change", () => {
      expect(
        ci(
          "      # The lines a pull request changes.   \n",
          "\n      # Which lines count, and why.\n\n",
        ),
      ).toEqual([]);
      expect(
        ci(
          "        uses: actions/checkout@v7\n",
          "        uses: actions/checkout@8f4b7f84864484a7bf31766abe9204da3cbe65b3 # v8\n",
        ),
      ).toEqual([]);
      expect(
        ci(
          "        uses: actions/checkout@v7\n",
          "        uses: someone/checkout@v7\n",
        ),
      ).toEqual([definition]);
    });

    it("is the repository's own test job", () => {
      const ciYml = readFileSync(
        join(REPO, ".github/workflows/ci.yml"),
        "utf8",
      );
      expect(
        jobDifference(workflowJobs(ciYml).get("test"), TESTS_JOB_CANONICAL),
      ).toBeNull();
    });
  });
});

// --- How GitHub Actions runs a `run:` step ------------------------------------
// On a Linux runner a step's own `shell:` wins over the `defaults: run:
// shell:` of its job, which wins over the workflow's. `bash` stands for
// `bash --noprofile --norc -eo pipefail {0}`; a step without any shell runs
// with `bash -e {0}`; any other value with `{0}` is a command line that gets
// the path of a file with the step's script in place of `{0}`. See
// `defaults.run` and `jobs.<job_id>.steps[*].shell` in GitHub's workflow
// syntax reference.
const GITHUB_BASH = "bash --noprofile --norc -eo pipefail {0}";
const GITHUB_NO_SHELL = "bash -e {0}";

const unquote = (value) => value?.replace(/^(["'])(.*)\1$/, "$2");

/** The `shell:` of the `defaults:` at `indent` spaces among `lines`, or undefined. */
function defaultsShell(lines, indent) {
  const start = lines.indexOf(`${" ".repeat(indent)}defaults:`);
  if (start === -1) return undefined;
  const pattern = new RegExp(`^ {${indent + 4}}shell:\\s*(.*?)\\s*$`);
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= indent) break;
    const value = pattern.exec(line)?.[1];
    if (value) return unquote(value);
  }
  return undefined;
}

/** The command line GitHub runs `step` (a jobSteps() entry) of the job `job` with. */
function githubShell(workflow, job, step) {
  const shell =
    unquote(step.get("shell")) ??
    defaultsShell(workflowJobs(workflow).get(job), 4) ??
    defaultsShell(workflow.split("\n"), 0);
  if (shell === undefined) return GITHUB_NO_SHELL;
  return shell === "bash" ? GITHUB_BASH : shell;
}

/** The script of a step: its `run:` line, or the lines of a `run: |` block. */
function scriptOf(step) {
  const run = step.get("run");
  if (run !== "|") return run;
  const start = step.lines.findIndex((line) => /^ {8}run: \|$/.test(line));
  const block = [];
  for (const line of step.lines.slice(start + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= 8) break;
    block.push(line.slice(10));
  }
  return block.join("\n");
}

/** Runs `script` in `cwd` as GitHub runs a step with the command line `shell`. */
function runStep(shell, script, cwd) {
  const file = join(cwd, "step-script");
  writeFileSync(file, `${script}\n`);
  const [command, ...args] = shell
    .split(" ")
    .map((part) => (part === "{0}" ? file : part));
  const env = { ...process.env };
  delete env.NEEDS;
  return spawnSync(command, args, { cwd, encoding: "utf8", env });
}

// The canonical copies refuse a job-level `defaults:`, and the dependency
// policy check refuses a workflow-level one. Neither helps if the steps that
// run the checks take the no-op shell of the `defaults:` and pass without
// running.
describe("the shell of the steps that run the checks", () => {
  const ci = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
  const NO_OP = 'shell: "true {0}"';
  const DEFAULTS = {
    "the workflow": (text) =>
      replace(
        text,
        "\njobs:\n",
        `\ndefaults:\n  run:\n    ${NO_OP}\n\njobs:\n`,
      ),
    'the "test" job': (text) =>
      replace(
        text,
        "    name: Tests\n",
        `    name: Tests\n    defaults:\n      run:\n        ${NO_OP}\n`,
      ),
    'the "all-required" job': (text) =>
      replace(
        text,
        "    name: All required CI passed\n",
        `    name: All required CI passed\n    defaults:\n      run:\n        ${NO_OP}\n`,
      ),
    'the "e2e" job': (text) =>
      replace(
        text,
        "    name: E2E\n",
        `    name: E2E\n    defaults:\n      run:\n        ${NO_OP}\n`,
      ),
  };
  /** The steps of the frozen jobs that run a command, as [job, step]. */
  const runSteps = (text) =>
    ["test", "e2e", "all-required"].flatMap((job) =>
      jobSteps(workflowJobs(text).get(job))
        .filter((step) => step.get("run") !== undefined)
        .map((step) => [job, step]),
    );
  // The steps that run the gates: they fail in a folder without the
  // repository, unless they do not run.
  const CHECKS = [
    "Check coverage of changed lines",
    "Check that the test gates are not weakened",
    "Check that every job succeeded",
  ];
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "quality-gates-shell-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is bash, named on every step of the test, e2e and all-required jobs that runs a command", () => {
    const steps = runSteps(ci);
    expect(steps.map(([, step]) => step.get("name"))).toEqual([
      "Install dependencies",
      "Generate Prisma Client",
      "Apply migrations to the test database",
      "Run tests with coverage",
      ...CHECKS.slice(0, 2),
      "Install dependencies",
      "Generate Prisma Client",
      "Install Chromium and its system dependencies",
      "Build the app and run the E2E tests",
      CHECKS[2],
    ]);
    for (const [job, step] of steps) {
      expect(step.get("shell")).toBe("bash");
      expect(githubShell(ci, job, step)).toBe(GITHUB_BASH);
    }
    for (const canonical of [
      TESTS_JOB_CANONICAL,
      AGGREGATOR_CANONICAL,
      E2E_JOB_CANONICAL,
    ]) {
      const steps = jobSteps(canonical.split("\n").slice(1)).filter(
        (step) => step.get("run") !== undefined,
      );
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) expect(step.get("shell")).toBe("bash");
    }
  });

  it.each(Object.keys(DEFAULTS))(
    "stays bash with a no-op shell in the defaults of %s, so the checks run and can fail",
    (where) => {
      const text = DEFAULTS[where](ci);
      for (const [job, step] of runSteps(text)) {
        expect(githubShell(text, job, step)).toBe(GITHUB_BASH);
        if (!CHECKS.includes(step.get("name"))) continue;
        const result = runStep(
          githubShell(text, job, step),
          scriptOf(step),
          dir,
        );
        expect(result.status).not.toBe(0);
      }
    },
  );

  // How it was before each step named its shell.
  it.each(Object.keys(DEFAULTS))(
    "would be the no-op shell of the defaults of %s without the step's own, and the checks would pass without running",
    (where) => {
      const text = DEFAULTS[where](ci.replaceAll("        shell: bash\n", ""));
      const affected = runSteps(text).filter(
        ([job]) => where === "the workflow" || where.includes(`"${job}"`),
      );
      expect(affected.length).toBeGreaterThan(0);
      for (const [job, step] of affected) {
        expect(githubShell(text, job, step)).toBe("true {0}");
        if (!CHECKS.includes(step.get("name"))) continue;
        expect(runStep("true {0}", scriptOf(step), dir)).toMatchObject({
          status: 0,
          stdout: "",
          stderr: "",
        });
      }
    },
  );

  it("runs a step without any shell with bash -e, and reads a run: block", () => {
    const text = ci.replaceAll("        shell: bash\n", "");
    const [[job, step]] = runSteps(text).slice(-1);
    expect(githubShell(text, job, step)).toBe(GITHUB_NO_SHELL);
    expect(scriptOf(step)).toMatch(
      /^set -euo pipefail\n[^]*\necho "Every required job succeeded\."$/,
    );
    expect(runStep(GITHUB_BASH, scriptOf(step), dir)).toMatchObject({
      status: 1,
      stderr: expect.stringContaining("NEEDS: unbound variable"),
    });
  });
});

describe("the changed-lines gate", () => {
  const ci = (from, to) => keys(check({ head: { ci: replace(CI, from, to) } }));
  const definition = key("tests-job", "definition");
  const step = (to) =>
    ci(
      'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80',
      to,
    );

  it("must exist", () => {
    expect(
      ci(
        '        run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80\n',
        "",
      ),
    ).toEqual([definition, key("changed-lines-step", "missing")]);
  });

  it("may not lower --min", () => {
    const result = check({ head: { ci: replace(CI, "--min 80", "--min 70") } });
    expect(keys(result)).toEqual([
      definition,
      key("changed-lines-min", "--min", 70),
    ]);
    expect(result.violations[0].message).toContain(
      'expected `run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80`, found `run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 70` (--min may only stay 80 or go up, to at most 100).',
    );
    expect(result.violations[1].message).toBe(
      ".github/workflows/ci.yml: the changed-lines gate drops from --min 80 to --min 70.",
    );
    expect(minViolations(null, CI)).toEqual([]);
  });

  // A higher --min only makes the gate stricter, so it passes in one pull
  // request, with the same change to the canonical copy, which becomes the
  // floor (AGENTS.md, section 7). Without that change it passed before.
  it.each([["85"], ["80.5"], ["100"], ["080"]])(
    "may raise --min with the same change to the canonical copy: %s",
    (min) => {
      const raised = replace(CI, "--min 80", `--min ${min}`);
      const canonical = withTestJob((text) =>
        replace(text, "--min 80", `--min ${min}`),
      );
      expect(keys(check({ head: { ci: raised } }))).toEqual([
        key("canonical-copy", "test"),
      ]);
      expect(check({ head: { ci: raised } }).violations[0].message).toBe(
        `.github/workflows/ci.yml: the "test" job is stricter than its canonical copy in scripts/check-quality-gates.mjs: expected \`run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80\`, found \`run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min ${min}\`. Make the same change to the canonical copy in this pull request, so that the stricter job becomes the floor, which a later pull request cannot undo.`,
      );
      expect(
        check({
          head: { ci: raised },
          canonical,
          baseCanonical: CANONICAL_JOBS,
        }),
      ).toEqual({ violations: [], problems: [], allowed: 0 });
      // The base branch's copy, with its older canonical copy, lets it pass.
      expect(keys(check({ head: { ci: raised }, exact: false }))).toEqual([]);
      expect(minViolations(CI, raised)).toEqual([]);
    },
  );

  it("may not raise --min above 100, which the gate refuses", () => {
    const result = check({
      head: { ci: replace(CI, "--min 80", "--min 101") },
    });
    expect(keys(result)).toEqual([definition]);
    expect(result.violations[0].message).toContain(
      "(--min may only stay 80 or go up, to at most 100)",
    );
  });

  it("may not lower a raised --min again, though the canonical copy has a lower one", () => {
    const raised = replace(CI, "--min 80", "--min 90");
    const result = check({
      base: { ci: raised },
      head: { ci: replace(CI, "--min 80", "--min 85") },
      exact: false,
    });
    expect(keys(result)).toEqual([key("changed-lines-min", "--min", 85)]);
    expect(result.violations[0].message).toBe(
      ".github/workflows/ci.yml: the changed-lines gate drops from --min 90 to --min 85.",
    );
  });

  it("knows only numbers up to 100 as stricter", () => {
    const { stricter, rule } = STRICTER_MIN;
    expect(stricter("80", "80")).toBe(true);
    expect(stricter("99.9", "80")).toBe(true);
    expect(stricter("79.9", "80")).toBe(false);
    expect(stricter("100.1", "80")).toBe(false);
    expect(rule("80")).toBe("--min may only stay 80 or go up, to at most 100");
    expect(STRICTER).toEqual({
      test: { stricter: [STRICTER_MIN], steps: true },
      "all-required": { stricter: [], steps: true },
      e2e: { stricter: [], steps: true },
    });
  });

  it("must run exactly the gate", () => {
    expect(
      step(
        'run: node scripts/check-changed-coverage.mjs --base "origin/main" --min 80',
      ),
    ).toEqual([definition, key("changed-lines-step", "run")]);
    expect(
      step(
        'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF"',
      ),
    ).toEqual([definition, key("changed-lines-step", "run")]);
    expect(
      step(
        'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80 || true',
      ),
    ).toEqual([definition, key("changed-lines-step", "run")]);
  });

  it("must keep its if:, BASE_REF and no continue-on-error", () => {
    expect(
      ci(
        "      - name: Check coverage of changed lines\n        if: ${{ !cancelled() && github.event_name == 'pull_request' }}",
        "      - name: Check coverage of changed lines\n        if: false",
      ),
    ).toEqual([definition, key("changed-lines-step", "if")]);
    expect(
      ci(
        "          BASE_REF: ${{ github.base_ref }}\n        run: node scripts/check-changed",
        "          BASE_REF: main\n        run: node scripts/check-changed",
      ),
    ).toEqual([definition, key("changed-lines-step", "BASE_REF")]);
    expect(
      step(
        'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80\n        continue-on-error: true',
      ),
    ).toEqual([definition, key("changed-lines-step", "continue-on-error")]);
  });
});

describe("the quality-gate step", () => {
  const ci = (from, to) => keys(check({ head: { ci: replace(CI, from, to) } }));
  const definition = key("tests-job", "definition");

  it("must exist and run exactly this check", () => {
    expect(
      ci(
        '        run: node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json\n',
        "",
      ),
    ).toEqual([definition, key("quality-gates-step", "missing")]);
    expect(ci(" --test-report coverage/test-report.json", "")).toEqual([
      definition,
      key("quality-gates-step", "run"),
    ]);
  });

  it("must keep its if: and no continue-on-error", () => {
    expect(
      ci(
        "      - name: Check that the test gates are not weakened\n        if: ${{ !cancelled() && github.event_name == 'pull_request' }}",
        "      - name: Check that the test gates are not weakened\n        if: ${{ github.event_name == 'pull_request' }}\n        continue-on-error: true",
      ),
    ).toEqual([
      definition,
      key("quality-gates-step", "if"),
      key("quality-gates-step", "continue-on-error"),
    ]);
  });
});

describe("the all-required job", () => {
  const ci = (from, to) => keys(check({ head: { ci: replace(CI, from, to) } }));

  it("must list every job in its needs", () => {
    const result = check({
      head: {
        ci: replace(
          CI,
          "  test:\n",
          "  docs:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo docs\n\n  test:\n",
        ),
      },
    });
    expect(keys(result)).toEqual([key("required-jobs", "docs")]);
    expect(result.violations[0].message).toBe(
      '.github/workflows/ci.yml: the "docs" job is missing from the needs of "all-required", so it can fail without blocking the merge.',
    );
    expect(ci("needs: [lint, test, e2e]", "needs: [test, e2e]")).toEqual([
      key("required-jobs", "lint"),
    ]);
    expect(
      ci(
        "needs: [lint, test, e2e]",
        "needs:\n      - lint\n      - test\n      - e2e",
      ),
    ).toEqual([]);
  });

  it("must always run", () => {
    expect(ci("    if: always()\n", "")).toEqual([
      key("required-jobs", "if"),
      key("required-jobs", "definition"),
    ]);
    expect(ci("    if: always()\n", "    if: success()\n")).toEqual([
      key("required-jobs", "if"),
      key("required-jobs", "definition"),
    ]);
    // Equivalent, but not the canonical copy.
    expect(ci("    if: always()\n", "    if: ${{ always() }}\n")).toEqual([
      key("required-jobs", "definition"),
    ]);
  });

  // Code review of #392: `!= "failure"` let skipped and cancelled jobs pass,
  // and the check did not notice.
  it.each([
    ['.result == "success"', '.result != "failure"'],
    ["            exit 1\n", "            exit 0\n"],
    ["          set -euo pipefail\n", ""],
    [
      "    runs-on: ubuntu-latest\n\n    steps:\n      - name: Check that every job succeeded",
      "    runs-on: ubuntu-latest\n    continue-on-error: true\n\n    steps:\n      - name: Check that every job succeeded",
    ],
    [
      "      - name: Check that every job succeeded\n",
      "      - run: exit 0\n      - name: Check that every job succeeded\n",
    ],
    ["          NEEDS: ${{ toJSON(needs) }}\n", "          NEEDS: '{}'\n"],
    // Without its own shell, a `defaults: run: shell: "true {0}"` of the job
    // or the workflow would make the script pass without running.
    ["        shell: bash\n        run: |\n", "        run: |\n"],
    [
      "        shell: bash\n        run: |\n",
      '        shell: "true {0}"\n        run: |\n',
    ],
    [
      "        shell: bash\n        run: |\n",
      "        shell: sh\n        run: |\n",
    ],
  ])("must keep its canonical script: refuses %j changed", (from, to) => {
    const result = check({ head: { ci: replace(CI, from, to) } });
    expect(keys(result)).toEqual([key("required-jobs", "definition")]);
    expect(result.violations[0].message).toMatch(
      /^\.github\/workflows\/ci\.yml: the "all-required" job differs from its canonical copy in scripts\/check-quality-gates\.mjs: expected .*, found .*\. Its script decides whether every required job passed/,
    );
  });

  it("names the first line that differs", () => {
    const [found] = aggregatorViolations(
      replace(CI, '.result == "success"', '.result != "failure"'),
    ).filter((v) => v.target === "definition");
    expect(found.message).toContain(
      `expected \`if ! echo "$NEEDS" | jq -e 'length > 0 and all(.[]; .result == "success")' > /dev/null; then\`, found \`if ! echo "$NEEDS" | jq -e 'length > 0 and all(.[]; .result != "failure")' > /dev/null; then\``,
    );
    expect(aggregatorDifference(["    name: x"])).toEqual({
      expected: "name: All required CI passed",
      found: "name: x",
    });
    expect(
      aggregatorDifference(AGGREGATOR_CANONICAL.split("\n").slice(1, -1)),
    ).toEqual({
      expected: 'echo "Every required job succeeded."',
      found: null,
    });
    expect(
      aggregatorDifference([
        ...AGGREGATOR_CANONICAL.split("\n").slice(1),
        "      - run: echo more",
      ]),
    ).toEqual({
      expected: null,
      found: "- run: echo more",
      reason: ADDED_STEP_RULE,
    });
  });

  it("may list its needs in any form, and have comments", () => {
    expect(
      ci(
        "    needs: [lint, test, e2e]\n",
        "    # Every job.\n    needs: [e2e, test, lint]   \n",
      ),
    ).toEqual([]);
  });

  // Final review of #392: a job whose id line had a comment after it was not
  // seen as a job, so it could be left out of the needs unnoticed.
  it("must need a job whose id line has a comment after it", () => {
    const commented = replace(CI, "  lint:\n", "  lint: # the linter\n");
    expect(workflowJobs(commented).has("lint")).toBe(true);
    expect(aggregatorViolations(commented)).toEqual([]);
    expect(
      aggregatorViolations(
        replace(commented, "needs: [lint, test, e2e]", "needs: [test, e2e]"),
      ),
    ).toEqual([
      expect.objectContaining({ rule: "required-jobs", target: "lint" }),
    ]);
  });

  it("refuses a line at a job's indent that is not a job id as it reads it", () => {
    for (const line of ['  "lint":', "  lint: {runs-on: x}", "  lint:x"]) {
      const text = replace(CI, "  lint:\n", `${line}\n`);
      expect(unreadableJobLines(text)).toEqual([line]);
      expect(aggregatorViolations(text)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rule: "required-jobs",
            target: line.trim(),
            message: expect.stringContaining(
              "is not a job id as this check reads it",
            ),
          }),
        ]),
      );
    }
    expect(unreadableJobLines(CI)).toEqual([]);
  });

  it("must be defined once", () => {
    const aggregator = CI.slice(CI.indexOf("  all-required:\n"));
    const twice = replace(
      CI,
      "  all-required:\n",
      `${aggregator.replace('.result == "success"', '.result != "failure"')}\n  all-required:\n`,
    );
    expect(aggregatorViolations(twice)).toEqual([
      expect.objectContaining({
        rule: "required-jobs",
        target: "duplicate",
        message:
          '.github/workflows/ci.yml: the "all-required" job is defined more than once; this check reads only the last one.',
      }),
    ]);
  });

  it("must exist", () => {
    expect(
      aggregatorViolations(replace(CI, "  all-required:\n", "  required:\n")),
    ).toEqual([
      expect.objectContaining({
        rule: "required-jobs",
        target: "all-required",
      }),
    ]);
  });
});

// Changes that only make the test or the all-required job stricter pass in
// one pull request, with the same change to the canonical copy, which then is
// the floor (AGENTS.md, section 7). Without that change they fail; they
// passed before, and a later pull request could undo them unnoticed. A job
// added to the needs needs no change to the canonical copy, which stands for
// every job there.
describe("the e2e job", () => {
  const ci = (from, to) => keys(check({ head: { ci: replace(CI, from, to) } }));
  const definition = key("e2e-job", "definition");
  const E2E_STEP = "        run: npm run test:e2e\n        shell: bash\n";
  const LAST = "          retention-days: 14\n";
  const STEP =
    "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n";

  it("passes as its canonical copy, with comments and blank lines", () => {
    expect(e2eJobViolations(CI)).toEqual([]);
  });

  it("must be there, once", () => {
    const targets = (text) =>
      e2eJobViolations(text).map((found) => found.target);
    expect(targets(replace(CI, "  e2e:\n", "  browser:\n"))).toEqual([
      "missing",
    ]);
    expect(targets(`${CI}\n${E2E_TEST_JOB}\n`)).toEqual(["duplicate"]);
  });

  // Each line is the first that is refused, and no exception can allow it.
  it.each([
    [
      "continue-on-error on the job",
      "    name: E2E\n",
      "    name: E2E\n    continue-on-error: true\n",
      ["continue-on-error"],
    ],
    [
      "an if: on the job",
      "    name: E2E\n",
      "    name: E2E\n    if: github.event_name == 'push'\n",
      ["if"],
    ],
    [
      "continue-on-error on the test step",
      E2E_STEP,
      `${E2E_STEP}        continue-on-error: true\n`,
      ["npm run test:e2e continue-on-error"],
    ],
    [
      "an if: on the test step",
      E2E_STEP,
      `${E2E_STEP}        if: false\n`,
      ["npm run test:e2e if"],
    ],
    [
      "more retries on the command line",
      "        run: npm run test:e2e\n",
      "        run: npm run test:e2e -- --retries=5\n",
      ["npm run test:e2e"],
    ],
    [
      "no shell on the test step",
      E2E_STEP,
      "        run: npm run test:e2e\n",
      [],
    ],
    [
      "a longer time limit",
      "    timeout-minutes: 15\n",
      "    timeout-minutes: 60\n",
      [],
    ],
    [
      "another database",
      "E2E_DATABASE_URL: mysql://",
      "E2E_DATABASE_URL: mysqlx://",
      [],
    ],
  ])("fails: %s", (_, from, to, targets) => {
    expect(ci(from, to)).toEqual([
      definition,
      ...targets.map((target) => key("e2e-job", target)),
    ]);
    const entry = { rule: "e2e-job", target: "definition" };
    const result = check({
      head: { ci: replace(CI, from, to) },
      exceptions: file(exception(entry)),
    });
    expect(result.allowed).toBe(0);
    expect(result.problems).toEqual([
      `${EXCEPTIONS}: exception 1 ${exceptionKey(entry)}: no exception is possible for this rule. ${FROZEN_JOB_RULE}`,
    ]);
  });

  it("fails without the step that runs the browser tests", () => {
    expect(
      ci(
        "      - name: Build the app and run the E2E tests\n        timeout-minutes: 10\n        run: npm run test:e2e\n        shell: bash\n",
        "",
      ),
    ).toEqual([definition, key("e2e-job", "npm run test:e2e")]);
  });

  it("passes a check step added after the last one, with the canonical copy", () => {
    const text = replace(CI, LAST, `${LAST}${STEP}`);
    expect(ci(LAST, `${LAST}${STEP}`)).toEqual([key("canonical-copy", "e2e")]);
    const canonical = {
      ...CANONICAL_JOBS,
      e2e: `${E2E_JOB_CANONICAL}\n${STEP.replace(/\n$/, "")}`,
    };
    expect(
      check({ head: { ci: text }, canonical, baseCanonical: CANONICAL_JOBS }),
    ).toEqual({ violations: [], problems: [], allowed: 0 });
    // The base branch's copy compares with its older canonical copy.
    expect(keys(check({ head: { ci: text }, exact: false }))).toEqual([]);
  });

  it("needs no change for a new spec file, which passes every rule", () => {
    expect(
      check({
        files: { [SPEC_PATH]: SPEC },
        changed: { [SPEC_PATH]: true },
        baseCanonical: CANONICAL_JOBS,
      }),
    ).toEqual({ violations: [], problems: [], allowed: 0 });
  });
});

describe("the browser tests' settings", () => {
  const targets = (config) =>
    e2eConfigViolations(config).map((found) => found.target);
  const changed = (from, to) => replace(PLAYWRIGHT, from, to);
  const RETRIES = "retries: isCI ? <0 to 2> : 0,";

  it("pass as the repository has them", () => {
    expect(E2E_SETTINGS).toHaveLength(11);
    expect(targets(PLAYWRIGHT)).toEqual([]);
    const packageJson = readFileSync(join(REPO, "package.json"), "utf8");
    expect(e2eScriptViolations(packageJson, packageJson)).toEqual([]);
    const files = execFileSync("git", ["ls-files", "e2e"], {
      cwd: REPO,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(0);
    expect(
      e2eCodeViolations(files, (path) =>
        readFileSync(join(REPO, path), "utf8"),
      ),
    ).toEqual([]);
  });

  it.each([
    ["fewer retries", "retries: isCI ? 2 : 0", "retries: isCI ? 1 : 0"],
    [
      "the flaky rule also locally",
      "failOnFlakyTests: isCI,",
      "failOnFlakyTests: true,",
    ],
    ["a shorter test limit", "  timeout: 60_000,", "  timeout: 30_000,"],
    [
      "a shorter expect limit",
      "expect: { timeout: 10_000 }",
      "expect: { timeout: 5_000 }",
    ],
    ["a shorter run limit", "isCI ? 9 * 60_000 : 0", "isCI ? 5 * 60_000 : 0"],
    [
      "a shorter action limit",
      "actionTimeout: 15_000",
      "actionTimeout: 10_000",
    ],
    [
      "a comment that names a setting",
      "  // One database for the whole run",
      "  // retries: isCI ? 5 : 0, one database for the whole run",
    ],
  ])("pass: %s", (_, from, to) => {
    expect(targets(changed(from, to))).toEqual([]);
  });

  // `needle`: the line that is refused (null for none); `missing`: the
  // forms that are then missing or twice there.
  it.each([
    [
      "more retries",
      "retries: isCI ? 2 : 0",
      "retries: isCI ? 3 : 0",
      "retries: isCI ? 3",
      [],
    ],
    [
      "retries from a variable",
      "retries: isCI ? 2 : 0",
      "retries: RETRIES",
      "retries: RETRIES",
      [RETRIES],
    ],
    [
      "retries in a project",
      '      use: { ...devices["Pixel 7"] },\n',
      '      use: { ...devices["Pixel 7"] },\n      retries: 5,\n',
      "      retries: 5,",
      [],
    ],
    [
      "the flaky rule off",
      "failOnFlakyTests: isCI,",
      "failOnFlakyTests: false,",
      "failOnFlakyTests: false",
      ["failOnFlakyTests: isCI,"],
    ],
    [
      "the flaky rule gone",
      "  failOnFlakyTests: isCI,\n",
      "",
      null,
      ["failOnFlakyTests: isCI,"],
    ],
    [
      "isCI that is never true",
      "const isCI = !!process.env.CI;",
      "const isCI = false;",
      "const isCI = false;",
      ["const isCI = !!process.env.CI;"],
    ],
    [
      "a longer test limit",
      "  timeout: 60_000,",
      "  timeout: 120_000,",
      "  timeout: 120_000,",
      [],
    ],
    [
      "no test limit",
      "  timeout: 60_000,",
      "  timeout: 0,",
      "  timeout: 0,",
      [],
    ],
    [
      "a longer expect limit",
      "expect: { timeout: 10_000 }",
      "expect: { timeout: 20_000 }",
      "expect: { timeout: 20_000 }",
      [],
    ],
    [
      "a second, longer expect limit",
      "  expect: { timeout: 10_000 },\n",
      "  expect: { timeout: 10_000 },\n  expect: { timeout: 60_000 },\n",
      "expect: { timeout: 60_000 }",
      ["expect: { timeout: <1 to 10_000> },"],
    ],
    [
      "a longer run limit",
      "isCI ? 9 * 60_000 : 0",
      "isCI ? 20 * 60_000 : 0",
      "isCI ? 20 * 60_000",
      [],
    ],
    [
      "no navigation limit",
      "navigationTimeout: 30_000",
      "navigationTimeout: 0",
      "navigationTimeout: 0",
      [],
    ],
  ])("fail: %s", (_, from, to, needle, missing) => {
    const text = changed(from, to);
    expect(targets(text)).toEqual([
      ...(needle === null ? [] : [lineOf(text, needle)]),
      ...missing,
    ]);
  });

  // Every browser test runs: no line leaves tests out, and the summary
  // reporter, which fails a run with a skipped test or a spec file that
  // produced no test, stays in the reporter list once.
  it.each([
    ["testIgnore", '  testIgnore: "**/record-work.spec.ts",\n', true, []],
    ["grep", "  grep: /access/,\n", true, []],
    ["grepInvert", "  grepInvert: /export/,\n", true, []],
    ["shard", "  shard: { total: 2, current: 1 },\n", true, []],
    ["a shorthand testIgnore", "  testIgnore,\n", true, []],
    [
      "a second reporter list",
      '  reporter: [\n    ["list"],\n  ],\n',
      false,
      ["reporter: ["],
    ],
  ])("fail: %s in the config", (_, line, refusedLine, missing) => {
    const text = changed(
      "  forbidOnly: true,\n",
      `  forbidOnly: true,\n${line}`,
    );
    expect(targets(text)).toEqual([
      ...(refusedLine ? [lineOf(text, line.trimEnd())] : []),
      ...missing,
    ]);
  });

  it("fail: a project that runs other specs", () => {
    const text = changed(
      "testMatch: E2E_TEST_MATCH,",
      'testMatch: "**/access.spec.ts",',
    );
    expect(targets(text)).toEqual([lineOf(text, "testMatch: ")]);
  });

  it("fail: the summary reporter gone, or there twice", () => {
    const line = `${E2E_REPORTER}\n`;
    expect(targets(changed(line, ""))).toEqual(["summary reporter"]);
    expect(targets(changed(line, `${line}${line}`))).toEqual([
      "summary reporter",
    ]);
    expect(
      e2eConfigViolations(changed(line, "")).map((found) => found.message),
    ).toEqual([
      `playwright.config.ts: the summary reporter line \`${E2E_REPORTER.trim()}\` is there 0 times; it must be in the reporter list once, as it fails a run with a skipped test or a spec file that produced no test.`,
    ]);
  });

  it("let code below e2e/ set a shorter time limit than the config's expect limit", () => {
    expect(e2eCodeTimeout(PLAYWRIGHT)).toBe(10_000);
    expect(e2eCodeTimeout(null)).toBe(10_000);
    const tighter = changed(
      "expect: { timeout: 10_000 }",
      "expect: { timeout: 5_000 }",
    );
    expect(e2eCodeTimeout(tighter)).toBe(5_000);
    const path = "e2e/admin/flow.spec.ts";
    const text = 'await page.goto("/", { timeout: 8_000 });\n';
    expect(e2eCodeViolations([path], () => text)).toEqual([]);
    expect(
      e2eCodeViolations([path], () => text, { maxTimeout: 5_000 }).map(
        (found) => found.target,
      ),
    ).toEqual([`${path}:1`]);
    // Through checkQualityGates(), with the config's expect limit.
    const result = check({
      head: { playwrightConfig: tighter },
      files: { [path]: text },
    });
    expect(keys(result)).toEqual([key("e2e-settings", `${path}:1`)]);
  });

  it("fail when playwright.config.ts goes", () => {
    expect(
      playwrightConfigViolations(PLAYWRIGHT, null).map((found) => found.target),
    ).toEqual([PLAYWRIGHT_CONFIG]);
    expect(playwrightConfigViolations(null, null)).toEqual([]);
    expect(playwrightConfigViolations(null, PLAYWRIGHT)).toEqual([]);
  });

  it("hold the test:e2e script to `playwright test`", () => {
    const packageJson = (script) =>
      JSON.stringify({
        scripts: script === undefined ? {} : { "test:e2e": script },
      });
    expect(e2eScriptViolations(packageJson(), packageJson())).toEqual([]);
    expect(
      e2eScriptViolations(packageJson(), packageJson("playwright test")),
    ).toEqual([]);
    expect(
      e2eScriptViolations(
        packageJson("playwright test"),
        packageJson("playwright test --retries=3"),
      ).map((found) => found.message),
    ).toEqual([
      'package.json: the "test:e2e" script is `playwright test --retries=3`; it must be exactly `playwright test`, so the browser tests run with the retries and time limits of playwright.config.ts (a flag such as --retries would override them).',
    ]);
    expect(
      e2eScriptViolations(packageJson("playwright test"), packageJson()).map(
        (found) => found.target,
      ),
    ).toEqual(["test:e2e"]);
    // A package.json that is gone or can't be read has no script.
    expect(
      e2eScriptViolations(packageJson("playwright test"), null).map(
        (found) => found.target,
      ),
    ).toEqual(["test:e2e"]);
    expect(e2eScriptViolations("{", "{")).toEqual([]);
  });

  it.each([
    "test.describe.configure({ retries: 3 });",
    "test.describe.configure({ timeout: 120_000 });",
    "test.setTimeout(120_000);",
    "testInfo.setTimeout(0);",
    "test.slow();",
    "test.fixme();",
    "test.fail();",
    'test["fixme"]();',
    'await expect(page.getByRole("button")).toBeVisible({ timeout: 30_000 });',
    "test.use({ actionTimeout: 0 });",
    "test.skip();",
    'test["skip"]();',
    "testInfo.skip(true);",
    "const retries = 3; test.describe.configure({ retries });",
    "test.describe.configure({ timeout });",
    'await expect(page.getByRole("button")).toBeVisible({ timeout: 20_000 });',
    'await page.goto("/", { timeout: 0 });',
    'await page.goto("/", { timeout: LONG });',
    "export const options = { testIgnore: /export/ };",
    "export const options = { testIgnore };",
    "export const options = { testMatch: /access/ };",
    "export const options = { grep: /access/ };",
    "export const options = { grepInvert: /export/ };",
    "export const options = { shard: { total: 2, current: 1 } };",
  ])("refuse in code below e2e/: %s", (line) => {
    const path = "e2e/admin/flow.spec.ts";
    const text = `import { expect, test } from "@playwright/test";\n\n${line}\n`;
    // The same line outside e2e/ is not a browser test.
    const found = e2eCodeViolations([path, "src/lib/a.ts"], (file) =>
      file === path ? text : `${line}\n`,
    );
    expect(found.map((entry) => entry.target)).toEqual([`${path}:3`]);
  });

  it("let the rest of e2e/ through: a global setTimeout, comments, strings and shorter time limits", () => {
    const text = [
      "await new Promise((resolve) => setTimeout(resolve, 500));",
      "// test.slow() would hide it",
      'const flag = "timeout: 5";',
      'await expect(page.getByRole("button")).toBeVisible({ timeout: 2_000 });',
      'await page.goto("/", { timeout: 10_000 });',
      "",
    ].join("\n");
    expect(e2eCodeViolations(["e2e/global-setup.ts"], () => text)).toEqual([]);
    // A file that is gone has nothing to check.
    expect(e2eCodeViolations(["e2e/gone.spec.ts"], () => null)).toEqual([]);
  });

  it("have no exception, through checkQualityGates()", () => {
    const path = "e2e/admin/flow.spec.ts";
    const config = changed("retries: isCI ? 2 : 0", "retries: isCI ? 3 : 0");
    const entry = { rule: "e2e-settings", target: `${path}:1` };
    const result = check({
      head: {
        playwrightConfig: config,
        packageJson: JSON.stringify({
          scripts: {
            ...JSON.parse(PACKAGE_JSON).scripts,
            "test:e2e": "playwright test --retries=3",
          },
        }),
      },
      files: { [path]: "test.slow();\n" },
      exceptions: file(exception(entry)),
    });
    expect(keys(result)).toEqual([
      key("e2e-settings", lineOf(config, "retries: isCI ? 3")),
      key("e2e-settings", "test:e2e"),
      key("e2e-settings", `${path}:1`),
    ]);
    expect(result.allowed).toBe(0);
    expect(result.problems).toEqual([
      `${EXCEPTIONS}: exception 1 ${exceptionKey(entry)}: no exception is possible for this rule. ${E2E_SETTINGS_RULE}`,
    ]);
  });
});

describe("stricter changes to the frozen jobs", () => {
  const ci = (text) => keys(check({ head: { ci: text } }));
  const definition = key("tests-job", "definition");
  const aggregatorDefinition = key("required-jobs", "definition");
  const UPLOAD_END = "          path: coverage/\n";
  const STEP =
    "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n";
  /** CI with `lines` added after the last step of the test job. */
  const testJobWith = (lines) =>
    replace(CI, UPLOAD_END, `${UPLOAD_END}${lines}`);
  /** CI with `lines` added after the last step of the aggregator (the last job). */
  const aggregatorWith = (lines) => `${CI}${lines}`;
  /** A canonical copy with `lines` added after its last step. */
  const added = (lines) => (text) => `${text}\n${lines.replace(/\n$/, "")}`;
  const notInCopy = (id) => key("canonical-copy", id);

  it.each([
    ["a check step", STEP],
    [
      "a step with a run: block, comments and blank lines",
      "\n      # Also the schema.\n      - shell: bash\n        run: |\n          set -euo pipefail\n\n          npx prisma validate\n",
    ],
    ["two steps", `${STEP}      - run: echo done\n        shell: bash\n`],
  ])(
    "pass: %s added after the last step of either job, with the canonical copy",
    (_, lines) => {
      // (The aggregator is the last job.)
      const both = `${testJobWith(lines)}${lines}`;
      // Without the same change to the canonical copies.
      expect(ci(testJobWith(lines))).toEqual([notInCopy("test")]);
      expect(ci(aggregatorWith(lines))).toEqual([notInCopy("all-required")]);
      expect(ci(both)).toEqual([notInCopy("test"), notInCopy("all-required")]);
      // With it, also against the base branch's canonical copies.
      const canonical = {
        test: added(lines)(TESTS_JOB_CANONICAL),
        "all-required": added(lines)(AGGREGATOR_CANONICAL),
      };
      expect(
        check({
          head: { ci: both },
          canonical,
          baseCanonical: CANONICAL_JOBS,
        }),
      ).toEqual({ violations: [], problems: [], allowed: 0 });
      // The base branch's copy compares with its older canonical copies.
      expect(keys(check({ head: { ci: both }, exact: false }))).toEqual([]);
    },
  );

  it("pass: a higher --min and a step at the end together, with the canonical copy", () => {
    const text = testJobWith(STEP).replace("--min 80", "--min 90");
    expect(ci(text)).toEqual([notInCopy("test")]);
    const canonical = withTestJob((job) =>
      added(STEP)(job).replace("--min 80", "--min 90"),
    );
    expect(
      check({ head: { ci: text }, canonical, baseCanonical: CANONICAL_JOBS }),
    ).toEqual({ violations: [], problems: [], allowed: 0 });
    expect(keys(check({ head: { ci: text }, exact: false }))).toEqual([]);
  });

  it("pass: a job added to the needs, with the job, and no change to the canonical copy", () => {
    const text = replace(
      replace(CI, "needs: [lint, test, e2e]", "needs: [lint, test, e2e, docs]"),
      "  test:\n",
      "  docs:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run docs\n\n  test:\n",
    );
    expect(ci(text)).toEqual([]);
  });

  it("fail: a job taken out of the needs", () => {
    expect(
      ci(replace(CI, "needs: [lint, test, e2e]", "needs: [lint, e2e]")),
    ).toEqual([key("required-jobs", "test")]);
  });

  // Each line is the first that is refused.
  it.each([
    [
      "`continue-on-error:`",
      "      - run: echo x\n        shell: bash\n        continue-on-error: true\n",
      "continue-on-error: true",
    ],
    [
      "`if:`",
      "      - run: echo x\n        if: always()\n        shell: bash\n",
      "if: always()",
    ],
    ["no `shell: bash`", "      - run: echo x\n", "- run: echo x"],
    [
      "a no-op shell",
      '      - run: echo x\n        shell: "true {0}"\n',
      'shell: "true {0}"',
    ],
    [
      "its own TEST_DATABASE_URL",
      '      - run: echo x\n        shell: bash\n        env:\n          TEST_DATABASE_URL: ""\n',
      "env:",
    ],
    [
      "`uses:`",
      "      - uses: actions/upload-artifact@v7\n        with:\n          name: x\n",
      "- uses: actions/upload-artifact@<version>",
    ],
    [
      "`id:`",
      "      - id: extra\n        run: echo x\n        shell: bash\n",
      "- id: extra",
    ],
  ])("fail: a step added at the end with %s", (_, lines, found) => {
    const reason = `(${ADDED_STEP_RULE})`;
    const tests = check({ head: { ci: testJobWith(lines) } });
    expect(keys(tests)).toContain(definition);
    expect(
      tests.violations.find((v) => v.target === "definition").message,
    ).toContain(`expected no more lines, found \`${found}\` ${reason}.`);
    const aggregator = check({ head: { ci: aggregatorWith(lines) } });
    expect(keys(aggregator)).toEqual([aggregatorDefinition]);
    expect(aggregator.violations[0].message).toContain(
      `expected no more lines, found \`${found}\` ${reason}.`,
    );
    // Also in the canonical copy, against the base branch's.
    expect(
      canonicalViolations(CANONICAL_JOBS, "main", {
        test: added(lines)(TESTS_JOB_CANONICAL),
        "all-required": added(lines)(AGGREGATOR_CANONICAL),
      }).map(({ target, message }) => [
        target,
        message.includes(
          `expected no more lines, found \`${found}\` ${reason}.`,
        ),
      ]),
    ).toEqual([
      ["test", true],
      ["all-required", true],
    ]);
  });

  it("fail: a step before or between the existing ones of the aggregator", () => {
    expect(
      ci(
        replace(
          CI,
          "      - name: Check that every job succeeded\n",
          `${STEP}      - name: Check that every job succeeded\n`,
        ),
      ),
    ).toEqual([aggregatorDefinition]);
  });

  it("fail: a line added to the aggregator's script", () => {
    expect(
      ci(
        replace(
          CI,
          '          echo "Every required job succeeded."\n',
          '          echo "Every required job succeeded."\n          exit 0\n',
        ),
      ),
    ).toEqual([aggregatorDefinition]);
  });
});

// Rule 4: the canonical copies are the floor. Before, a pull request could
// make a job stricter without changing its canonical copy, and a later one
// could undo it, or change the canonical copy back, and pass.
describe("the canonical copies against the base branch's", () => {
  const STEP =
    "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash";
  /** The base: a pull request made both jobs stricter, with their canonical copies. */
  const STRICTER_BASE = {
    test: `${TESTS_JOB_CANONICAL.replace("--min 80", "--min 85")}\n${STEP}`,
    "all-required": `${AGGREGATOR_CANONICAL}\n${STEP}`,
  };
  /** The message for a canonical copy that got weaker; `why`: why it has no route. */
  const floor = (id, expected, found, reason, why) =>
    `scripts/check-quality-gates.mjs: the canonical copy of the "${id}" job is neither the same as on main nor only stricter: expected ${expected === null ? "no more lines" : `\`${expected}\``}, found ${found === null ? "nothing" : `\`${found}\``}${reason === undefined ? "" : ` (${reason})`}. The canonical copy is the floor, so that no pull request undoes what an earlier one made stricter: it may only get stricter (a higher --min, up to 100, and steps added after the last one that only run a command), or change one line of the test or e2e job with a person's approval recorded in .github/ci-job-changes.json. Any other change to it fails here, and no exception can allow it; it needs a deliberate change to this comparison, approved by the code owner. This change has no route: ${why}.`;
  const AGGREGATOR_NO_ROUTE =
    'the "all-required" job decides whether every required job passed, so no approval can change it';
  const messages = (base, own) =>
    canonicalViolations(base, "main", own).map((found) => found.message);

  it("pass when they are the same or only stricter, and are not compared without the base's", () => {
    expect(canonicalViolations(CANONICAL_JOBS, "main")).toEqual([]);
    expect(messages(CANONICAL_JOBS, STRICTER_BASE)).toEqual([]);
    expect(canonicalViolations(undefined, "main", {})).toEqual([]);
  });

  it("leave out the e2e job while the base's copy predates its freeze, and hold it once the base has one", () => {
    const before = {
      test: TESTS_JOB_CANONICAL,
      "all-required": AGGREGATOR_CANONICAL,
    };
    expect(canonicalViolations(before, "main")).toEqual([]);
    const stricter = {
      ...CANONICAL_JOBS,
      e2e: `${E2E_JOB_CANONICAL}\n${STEP}`,
    };
    expect(messages(stricter, stricter)).toEqual([]);
    expect(messages(stricter, CANONICAL_JOBS)).toEqual([
      floor(
        "e2e",
        "- name: Check licenses",
        null,
        undefined,
        NO_ROUTE.addedOrRemoved,
      ),
    ]);
  });

  it("fail when a later pull request removes a step an earlier one added, also from the canonical copy", () => {
    const removed = {
      test: STRICTER_BASE.test.replace(`\n${STEP}`, ""),
      "all-required": AGGREGATOR_CANONICAL,
    };
    expect(messages(STRICTER_BASE, removed)).toEqual([
      floor(
        "test",
        "- name: Check licenses",
        null,
        undefined,
        NO_ROUTE.addedOrRemoved,
      ),
      floor(
        "all-required",
        "- name: Check licenses",
        null,
        undefined,
        AGGREGATOR_NO_ROUTE,
      ),
    ]);
  });

  it("fail when a later pull request lowers a raised --min, also in the canonical copy", () => {
    const lowered = {
      ...STRICTER_BASE,
      test: STRICTER_BASE.test.replace("--min 85", "--min 80"),
    };
    expect(messages(STRICTER_BASE, lowered)).toEqual([
      floor(
        "test",
        'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 85',
        'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80',
        "--min may only stay 85 or go up, to at most 100",
        NO_ROUTE.frozenKey("run"),
      ),
    ]);
  });

  it.each([
    [
      "another MySQL image",
      "test",
      (text) => text.replace(PINNED_MYSQL, "mysql:8.0"),
      /^image: (?:mysql|percona\/percona-server):\d+\.\d+@sha256:/,
      "image: mysql:8.0",
    ],
    [
      "a renamed step",
      "test",
      (text) =>
        replace(text, "- name: Run tests with coverage", "- name: Run tests"),
      /^- name: Run tests with coverage$/,
      "- name: Run tests",
    ],
    [
      "another key on the job",
      "test",
      (text) =>
        replace(
          text,
          "    name: Tests\n",
          "    name: Tests\n    timeout-minutes: 30\n",
        ),
      /^runs-on: ubuntu-latest$/,
      "timeout-minutes: 30",
    ],
    [
      "a line added to the aggregator's script",
      "all-required",
      (text) =>
        replace(
          text,
          '          echo "Every required job succeeded."',
          '          echo "Every required job succeeded."\n          exit 0',
        ),
      null,
      "exit 0",
    ],
  ])(
    "fail on a change that is not stricter: %s",
    (_, id, change, expected, found) => {
      const own = { ...CANONICAL_JOBS, [id]: change(CANONICAL_JOBS[id]) };
      const [violation, ...rest] = canonicalViolations(
        CANONICAL_JOBS,
        "main",
        own,
      );
      expect(rest).toEqual([]);
      expect(violation).toMatchObject({ rule: "canonical-copy", target: id });
      expect(violation.message).toContain(`found \`${found}\``);
      if (expected) {
        expect(violation.message).toMatch(
          new RegExp(
            `expected \`${expected.source.slice(1, -1).replace(/\$$/, "")}`,
          ),
        );
      }
    },
  );

  it("fail when the base's copy of the check has no canonical copy of a job", () => {
    expect(messages({ test: TESTS_JOB_CANONICAL }, CANONICAL_JOBS)).toEqual([
      'scripts/check-quality-gates.mjs on main has no canonical copy of the "all-required" job to compare this one with, so this check cannot tell whether it got weaker.',
    ]);
  });

  it("are part of the check, and no exception allows a violation", () => {
    const own = withTestJob((text) => text.replace("--min 80", "--min 75"));
    const ciWith75 = replace(CI, "--min 80", "--min 75");
    const result = check({
      head: { ci: ciWith75 },
      canonical: own,
      baseCanonical: CANONICAL_JOBS,
      exceptions: file(
        exception({ rule: "canonical-copy", target: "test" }),
        exception({
          rule: "changed-lines-min",
          target: "--min",
          value: 75,
        }),
      ),
    });
    expect(keys(result)).toEqual([key("canonical-copy", "test")]);
    expect(result.problems).toEqual([
      `${EXCEPTIONS}: exception 1 {"rule":"canonical-copy","target":"test"}: no exception is possible for this rule. ${RULES["canonical-copy"].refused}`,
    ]);
  });
});

// Rule 4, the route for a neutral change: a person's approval of one line,
// recorded in .github/ci-job-changes.json in the pull request that makes it.
describe("neutral changes to the frozen jobs, with a person's approval", () => {
  const DIGEST = PINNED_MYSQL;
  const OLD_IMAGE = `image: ${TESTS_JOB_CANONICAL.match(DIGEST)[0]}`;
  const NEW_IMAGE = `image: mysql:8.4@sha256:${"ab".repeat(32)}`;
  /** `text` with its first MySQL image (in CI the test job's) replaced. */
  const mysql84 = (text) => {
    expect(text).toMatch(DIGEST);
    return text.replace(DIGEST, NEW_IMAGE.slice("image: ".length));
  };
  /** An approval that passes every rule: the line `from` of `job` replaced by `to`. */
  const approval = (job, from, to, patch = {}) => ({
    job,
    change: { from, to },
    reason: "Production runs MySQL 8.4, so the database tests should too.",
    approvedBy: "@code-owner",
    approvedOn: day(-1),
    ...patch,
  });
  const IMAGE_APPROVAL = approval("test", OLD_IMAGE, NEW_IMAGE);
  /** An approvals file with `entries`. */
  const approvals = (...entries) => ({ $comment: "x", changes: entries });
  /** CANONICAL_JOBS with the canonical copy of the job `id` changed by `change`. */
  const withJob = (id, change) => ({
    ...CANONICAL_JOBS,
    [id]: change(CANONICAL_JOBS[id]),
  });
  /** This branch's copy: ci.yml changed by `change`, the canonical copies `canonical`, against the base's. */
  const own = (change, canonical, options = {}) =>
    check({
      head: { ci: change(CI) },
      canonical,
      baseCanonical: CANONICAL_JOBS,
      ...options,
    });
  /** The base branch's copy: ci.yml changed by `change`, against its own canonical copies. */
  const baseCopy = (change, options = {}) =>
    check({ head: { ci: change(CI) }, exact: false, ...options });
  const PASS = { violations: [], problems: [], allowed: 0 };
  /** How the check names an entry in its problems. */
  const label = (entry, index = 1) =>
    `${CI_JOB_CHANGES}: change ${index} ${JSON.stringify({ job: entry.job, from: entry.change?.from, to: entry.change?.to })}`;
  const unused = (entry, index = 1) =>
    `${label(entry, index)} approves no change: no line of the "${entry.job}" job differs from the base branch's canonical copy in exactly this way. "from" and "to" must be the lines this check prints (expected and found), and an approval is for the pull request that makes the change.`;

  it("pass: another MySQL image, approved, on this branch's copy and on the base branch's", () => {
    const jobChanges = approvals(IMAGE_APPROVAL);
    const approved = { ...PASS, approvedChanges: 1 };
    expect(own(mysql84, withJob("test", mysql84), { jobChanges })).toEqual(
      approved,
    );
    expect(baseCopy(mysql84, { jobChanges })).toEqual(approved);
    expect(formatResult(approved, { base: "main", testReport: {} })).toEqual([
      "Quality gates: nothing weakened against main; 1 line of a frozen job changed with the approval in .github/ci-job-changes.json; no test was skipped.",
    ]);
  });

  it("pass: another file for the Node version in the e2e job and a renamed step in the test job, with one entry each", () => {
    const otherNodeFile = (text) => replace(text, NODE_LINE, OTHER_NODE_LINE);
    const rename = (text) =>
      replace(
        text,
        "- name: Run tests with coverage",
        "- name: Run the tests with coverage",
      );
    const ci = rename(replace(CI, E2E_TEST_JOB, otherNodeFile(E2E_TEST_JOB)));
    const canonical = {
      ...CANONICAL_JOBS,
      test: rename(TESTS_JOB_CANONICAL),
      e2e: otherNodeFile(E2E_JOB_CANONICAL),
    };
    const entries = [
      approval("e2e", NODE_LINE, OTHER_NODE_LINE, {
        reason: "More of the tools we use read the Node version from it.",
      }),
      approval(
        "test",
        "- name: Run tests with coverage",
        "- name: Run the tests with coverage",
        { reason: "The new name reads better in the list of checks." },
      ),
    ];
    const both = approvals(...entries);
    const ownCopy = (jobChanges) =>
      check({
        head: { ci },
        canonical,
        baseCanonical: CANONICAL_JOBS,
        jobChanges,
      });
    const theirs = (jobChanges) =>
      check({ head: { ci }, exact: false, jobChanges });
    expect(ownCopy(both)).toEqual({ ...PASS, approvedChanges: 2 });
    expect(theirs(both)).toEqual({ ...PASS, approvedChanges: 2 });
    expect(
      formatResult({ ...PASS, approvedChanges: 2 }, { base: "main" }),
    ).toEqual([
      "Quality gates: nothing weakened against main; 2 lines of a frozen job changed with the approval in .github/ci-job-changes.json.",
    ]);
    // An entry approves one line: without the second, the rename fails.
    const one = approvals(entries[0]);
    expect(keys(ownCopy(one))).toEqual([key("canonical-copy", "test")]);
    expect(keys(theirs(one))).toEqual([key("tests-job", "definition")]);
    // Without any, each job names the entries it needs.
    const [test, e2e] = ownCopy(null).violations.map((found) => found.message);
    expect(test).toContain(
      ` A person may approve this change: record it in ${CI_JOB_CHANGES} (${approvalTemplate("test", "- name: Run tests with coverage", "- name: Run the tests with coverage")}), and make the same change in the job and its canonical copy.`,
    );
    expect(e2e).toContain(approvalTemplate("e2e", NODE_LINE, OTHER_NODE_LINE));
  });

  it("fail: a neutral change without an approval, and name the entry that would allow it", () => {
    const template = approvalTemplate("test", OLD_IMAGE, NEW_IMAGE);
    const hint = ` A person may approve this change: record it in ${CI_JOB_CHANGES} (${template}), and make the same change in the job and its canonical copy.`;
    const mine = own(mysql84, withJob("test", mysql84));
    expect(keys(mine)).toEqual([key("canonical-copy", "test")]);
    expect(mine.violations[0].message).toContain(
      `expected \`${OLD_IMAGE}\`, found \`${NEW_IMAGE}\`. `,
    );
    expect(mine.violations[0].message.endsWith(hint)).toBe(true);
    const theirs = baseCopy(mysql84);
    expect(keys(theirs)).toEqual([key("tests-job", "definition")]);
    expect(theirs.violations[0].message.endsWith(hint)).toBe(true);
    // Two lines: one entry each.
    const twice = (text) => mysql84(replace(text, NODE_LINE, OTHER_NODE_LINE));
    expect(baseCopy(twice).violations[0].message).toContain(
      ` A person may approve these changes: record each line in ${CI_JOB_CHANGES} (${approvalTemplate("test", OLD_IMAGE, NEW_IMAGE)}, ${approvalTemplate("test", NODE_LINE, OTHER_NODE_LINE)}), and make`,
    );
  });

  it("fail: an approved change in the job without the same change to its canonical copy", () => {
    const result = own(mysql84, CANONICAL_JOBS, {
      jobChanges: approvals(IMAGE_APPROVAL),
    });
    expect(keys(result)).toEqual([key("tests-job", "definition")]);
    expect(result.problems).toEqual([unused(IMAGE_APPROVAL)]);
  });

  it.each([
    [
      "the old line with its indentation",
      { change: { from: `        ${OLD_IMAGE}`, to: NEW_IMAGE } },
    ],
    [
      "another new line",
      { change: { from: OLD_IMAGE, to: "image: mysql:8.4" } },
    ],
    ["the lines swapped", { change: { from: NEW_IMAGE, to: OLD_IMAGE } }],
    ["another job", { job: "e2e" }],
  ])(
    "fail: an entry that does not match the change exactly: %s",
    (_, patch) => {
      const entry = { ...IMAGE_APPROVAL, ...patch };
      const jobChanges = approvals(entry);
      for (const result of [
        own(mysql84, withJob("test", mysql84), { jobChanges }),
        baseCopy(mysql84, { jobChanges }),
      ]) {
        expect(result.violations).toHaveLength(1);
        expect(result.problems).toContain(unused(entry));
        expect(result.approvedChanges).toBeUndefined();
      }
    },
  );

  // The one key an approval may change (KEY_CHANGES): a setup-node step that
  // named its Node version reads it from .nvmrc. A base whose jobs name it,
  // and a branch whose jobs read it, whichever the canonical copies have now.
  describe("a setup-node step that reads the Node version from .nvmrc", () => {
    const NAMED = 'node-version: "22"';
    const READS = "node-version-file: .nvmrc";
    const named = (text) => text.replaceAll(READS, NAMED);
    const reads = (text) => named(text).replaceAll(NAMED, READS);
    const jobs = (change) => ({
      ...CANONICAL_JOBS,
      test: change(TESTS_JOB_CANONICAL),
      e2e: change(E2E_JOB_CANONICAL),
    });
    const NAMING = jobs(named);
    const READING = jobs(reads);
    const reason =
      "CI runs the Node major of .nvmrc, which the runtime-versions check holds to the Dockerfile.";
    const BOTH = approvals(
      approval("test", NAMED, READS, { reason }),
      approval("e2e", NAMED, READS, { reason }),
    );
    /** This branch's copy (`exact`) or the base's, for ci.yml `ci` against canonical copies that name the version. */
    const run = (ci, jobChanges, exact = true) =>
      check({
        head: { ci },
        jobChanges,
        ...(exact
          ? {
              canonical: jobs((text) =>
                ci.includes(READS) ? reads(text) : named(text),
              ),
              baseCanonical: NAMING,
            }
          : { exact, canonical: NAMING }),
      });

    it("is the only key change", () => {
      expect(KEY_CHANGES).toEqual([
        { from: "node-version", to: "node-version-file", value: ".nvmrc" },
      ]);
      expect(NEUTRAL_CHANGE_RULE).toContain(
        "; or `node-version:` into `node-version-file: .nvmrc`)",
      );
    });

    it("pass: approved, one entry per job, on this branch's copy and on the base branch's", () => {
      expect(NAMING.test).toContain(NAMED);
      expect(READING.e2e).toContain(READS);
      const approved = { ...PASS, approvedChanges: 2 };
      expect(run(reads(CI), BOTH)).toEqual(approved);
      expect(run(reads(CI), BOTH, false)).toEqual(approved);
      expect(
        check({
          head: { ci: reads(CI) },
          canonical: READING,
          baseCanonical: NAMING,
          jobChanges: BOTH,
        }),
      ).toEqual(approved);
    });

    it("fail: without an approval, and name the entries that would allow it", () => {
      for (const result of [
        run(reads(CI), null),
        run(reads(CI), null, false),
      ]) {
        expect(result.violations).toHaveLength(2);
        expect(result.violations[0].message).toContain(
          ` A person may approve this change: record it in ${CI_JOB_CHANGES} (${approvalTemplate("test", NAMED, READS)}), and make the same change in the job and its canonical copy.`,
        );
        expect(result.violations[1].message).toContain(
          approvalTemplate("e2e", NAMED, READS),
        );
      }
    });

    it.each([
      ["back to a named version", READS, NAMED],
      ["to another file", NAMED, "node-version-file: package.json"],
      ["to another key", NAMED, 'node-version-spec: "22"'],
    ])("fail: no approval can change the key %s", (_, from, to) => {
      const was = named(TESTS_JOB_CANONICAL).replace(NAMED, from);
      const now = was.replace(from, to);
      expect(now).not.toBe(was);
      const approvals = jobChangeApprovals({
        changes: [approval("test", from, to)],
      });
      const difference = approvedDifference(
        "test",
        now.split("\n").slice(1),
        was,
        approvals,
      );
      expect(difference).toMatchObject({ route: { why: NO_ROUTE.keyOrPlace } });
      expect(NO_ROUTE.keyOrPlace).toContain(
        "(and one key: `node-version:` into `node-version-file: .nvmrc`)",
      );
      expect(
        jobChangeProblems(approvals, { ci: CI, day: day(0) }).join("\n"),
      ).toContain(`no approval can allow this change: ${NO_ROUTE.keyOrPlace}.`);
    });

    it("fail: the key changed at another indentation", () => {
      const was = NAMING.test;
      const now = was.replace(`          ${NAMED}`, `            ${READS}`);
      expect(
        approvedDifference(
          "test",
          now.split("\n").slice(1),
          was,
          jobChangeApprovals(approvals(approval("test", NAMED, READS))),
        ),
      ).toMatchObject({ route: { why: NO_ROUTE.keyOrPlace } });
    });
  });

  it("fail: one entry for the same line changed in two jobs", () => {
    const both = (text) =>
      text.replaceAll(
        new RegExp(DIGEST.source, "g"),
        NEW_IMAGE.slice("image: ".length),
      );
    const canonical = {
      ...CANONICAL_JOBS,
      test: both(TESTS_JOB_CANONICAL),
      e2e: both(E2E_JOB_CANONICAL),
    };
    const run = (jobChanges, exact) =>
      check({
        head: { ci: both(CI) },
        ...(exact === false
          ? { exact }
          : { canonical, baseCanonical: CANONICAL_JOBS }),
        jobChanges,
      });
    const one = approvals(IMAGE_APPROVAL);
    expect(keys(run(one))).toEqual([key("canonical-copy", "e2e")]);
    expect(keys(run(one, false))).toEqual([key("e2e-job", "definition")]);
    const two = approvals(IMAGE_APPROVAL, { ...IMAGE_APPROVAL, job: "e2e" });
    expect(run(two)).toEqual({ ...PASS, approvedChanges: 2 });
    expect(run(two, false)).toEqual({ ...PASS, approvedChanges: 2 });
  });

  it("fail: an entry whose change is not there", () => {
    expect(
      check({
        baseCanonical: CANONICAL_JOBS,
        jobChanges: approvals(IMAGE_APPROVAL),
      }),
    ).toEqual({ ...PASS, problems: [unused(IMAGE_APPROVAL)] });
  });

  it("fail: an entry merged before does not approve the change again", () => {
    const result = own(mysql84, withJob("test", mysql84), {
      jobChanges: approvals(IMAGE_APPROVAL),
      baseJobChanges: approvals(IMAGE_APPROVAL),
    });
    expect(keys(result)).toEqual([key("canonical-copy", "test")]);
    expect(result.approvedChanges).toBeUndefined();
  });

  describe("after a pull request with an approved change", () => {
    // The base has the new image in the job and its canonical copy, and the
    // approval.
    const BASE_JOBS = withJob("test", mysql84);
    const NEWER_IMAGE = `image: mysql:8.4@sha256:${"cd".repeat(32)}`;
    const newer = (text) =>
      replace(
        text,
        NEW_IMAGE.slice("image: ".length),
        NEWER_IMAGE.slice("image: ".length),
      );
    const NEXT = approval("test", NEW_IMAGE, NEWER_IMAGE);
    /** A later pull request: ci.yml and the canonical copies changed by `change`. */
    const later = (jobChanges, change = (text) => text, exact = true) =>
      check({
        base: { ci: mysql84(CI) },
        head: { ci: change(mysql84(CI)) },
        ...(exact
          ? {
              canonical: { ...BASE_JOBS, test: change(BASE_JOBS.test) },
              baseCanonical: BASE_JOBS,
            }
          : { exact, canonical: BASE_JOBS }),
        jobChanges,
        baseJobChanges: approvals(IMAGE_APPROVAL),
      });
    const gone = `${CI_JOB_CHANGES}: the approval ${JSON.stringify({ job: "test", from: OLD_IMAGE, to: NEW_IMAGE })} of the base branch is gone or changed, while the "test" job still has \`${NEW_IMAGE}\`. Keep it as it was: it records who approved that change, and why.`;

    it.each([true, false])(
      "pass while the record stays (exact: %s)",
      (exact) => {
        expect(later(approvals(IMAGE_APPROVAL), undefined, exact)).toEqual(
          PASS,
        );
      },
    );

    it.each([true, false])(
      "fail when the record goes or changes while the job keeps its line (exact: %s)",
      (exact) => {
        expect(later(approvals(), undefined, exact).problems).toEqual([gone]);
        expect(later(null, undefined, exact).problems).toEqual([gone]);
        const changed = { ...IMAGE_APPROVAL, approvedBy: "@someone-else" };
        expect(later(approvals(changed), undefined, exact).problems).toEqual([
          unused(changed),
          gone,
        ]);
      },
    );

    it.each([true, false])(
      "need the record removed with the next change of the line (exact: %s)",
      (exact) => {
        expect(later(approvals(IMAGE_APPROVAL, NEXT), newer, exact)).toEqual({
          ...PASS,
          problems: [
            `${label(IMAGE_APPROVAL)} no longer applies: the "test" job no longer has \`${NEW_IMAGE}\`. Remove it in the pull request that replaces that line.`,
          ],
          approvedChanges: 1,
        });
        expect(later(approvals(NEXT), newer, exact)).toEqual({
          ...PASS,
          approvedChanges: 1,
        });
        // Undone with the old record: that approves nothing.
        const undo = (text) =>
          replace(
            text,
            NEW_IMAGE.slice("image: ".length),
            OLD_IMAGE.slice("image: ".length),
          );
        const undone = later(approvals(IMAGE_APPROVAL), undo, exact);
        expect(keys(undone)).toEqual([
          exact
            ? key("canonical-copy", "test")
            : key("tests-job", "definition"),
        ]);
      },
    );
  });

  // A record names its line by its text: a new line that the job has on
  // another line too, or had before the change, has no route, so that the
  // check always knows which line a record is for (review, row 23).
  describe("a new line that the job has on another line", () => {
    const JOB_LIMIT = "    timeout-minutes: 15\n";
    const STEP_LIMIT = "        timeout-minutes: 10\n";
    /** The e2e job's own time limit set to `minutes`. */
    const jobLimit = (minutes) => (text) =>
      replace(text, JOB_LIMIT, `    timeout-minutes: ${minutes}\n`);
    /** The time limit of its browser-test step set to `minutes`. */
    const stepLimit = (minutes) => (text) =>
      replace(text, STEP_LIMIT, `        timeout-minutes: ${minutes}\n`);
    const limit = (from, to) =>
      approval("e2e", `timeout-minutes: ${from}`, `timeout-minutes: ${to}`);
    const why = ` This change has no route: ${NO_ROUTE.elsewhere}.`;

    it("fail: the job's time limit set to the one its step has (review, row 23)", () => {
      const change = jobLimit(10);
      const entry = limit(15, 10);
      const jobChanges = approvals(entry);
      const mine = own(change, withJob("e2e", change), { jobChanges });
      expect(keys(mine)).toEqual([key("canonical-copy", "e2e")]);
      expect(mine.violations[0].message).toContain(
        "expected `timeout-minutes: 15`, found `timeout-minutes: 10`. ",
      );
      expect(mine.violations[0].message.endsWith(why)).toBe(true);
      expect(mine.problems).toEqual([unused(entry)]);
      const theirs = baseCopy(change, { jobChanges });
      expect(keys(theirs)).toEqual([key("e2e-job", "definition")]);
      expect(theirs.violations[0].message.endsWith(why)).toBe(true);
      expect(theirs.approvedChanges).toBeUndefined();
      // Without an entry it names no entry: none could allow it.
      const plain = own(change, withJob("e2e", change)).violations[0].message;
      expect(plain.endsWith(why)).toBe(true);
    });

    it("fail: the step's time limit set to the job's; pass: set to one the job does not have", () => {
      const same = stepLimit(15);
      const mine = own(same, withJob("e2e", same), {
        jobChanges: approvals(limit(10, 15)),
      });
      expect(keys(mine)).toEqual([key("canonical-copy", "e2e")]);
      expect(mine.violations[0].message.endsWith(why)).toBe(true);
      const other = stepLimit(12);
      const jobChanges = approvals(limit(10, 12));
      const approved = { ...PASS, approvedChanges: 1 };
      expect(own(other, withJob("e2e", other), { jobChanges })).toEqual(
        approved,
      );
      expect(baseCopy(other, { jobChanges })).toEqual(approved);
    });

    it("fail: a line set to what another line had before the change", () => {
      // The job now has `timeout-minutes: 10` once, but the base had it on
      // the step's line: a record could not say which of them it is for.
      const change = (text) => stepLimit(12)(jobLimit(10)(text));
      const entries = [limit(15, 10), limit(10, 12)];
      const jobChanges = approvals(...entries);
      const mine = own(change, withJob("e2e", change), { jobChanges });
      expect(keys(mine)).toEqual([key("canonical-copy", "e2e")]);
      expect(mine.violations[0].message).toContain(
        "expected `timeout-minutes: 15`, found `timeout-minutes: 10`. ",
      );
      expect(mine.violations[0].message.endsWith(why)).toBe(true);
      expect(mine.problems).toEqual([
        unused(entries[0]),
        unused(entries[1], 2),
      ]);
      const theirs = baseCopy(change, { jobChanges });
      expect(keys(theirs)).toEqual([key("e2e-job", "definition")]);
      expect(theirs.violations[0].message.endsWith(why)).toBe(true);
    });

    it("fail: two lines set to the same new text, one entry each", () => {
      const change = (text) => stepLimit(12)(jobLimit(12)(text));
      const entries = [limit(15, 12), limit(10, 12)];
      const jobChanges = approvals(...entries);
      const mine = own(change, withJob("e2e", change), { jobChanges });
      expect(keys(mine)).toEqual([key("canonical-copy", "e2e")]);
      expect(mine.violations[0].message.endsWith(why)).toBe(true);
      expect(mine.problems).toEqual([
        unused(entries[0]),
        unused(entries[1], 2),
      ]);
      const theirs = baseCopy(change, { jobChanges });
      expect(keys(theirs)).toEqual([key("e2e-job", "definition")]);
      expect(theirs.violations[0].message.endsWith(why)).toBe(true);
    });

    it.each([true, false])(
      "pass: a line set back with its record removed; fail: the record kept (exact: %s)",
      (exact) => {
        // An earlier pull request set the job's limit to 20, with E.
        const E = limit(15, 20);
        const BASE_JOBS = withJob("e2e", jobLimit(20));
        const back = (...entries) =>
          check({
            base: { ci: jobLimit(20)(CI) },
            head: { ci: CI },
            ...(exact
              ? { canonical: CANONICAL_JOBS, baseCanonical: BASE_JOBS }
              : { exact, canonical: BASE_JOBS }),
            jobChanges: approvals(...entries),
            baseJobChanges: approvals(E),
          });
        expect(back(limit(20, 15))).toEqual({ ...PASS, approvedChanges: 1 });
        expect(back(E, limit(20, 15))).toEqual({
          ...PASS,
          problems: [
            `${label(E)} no longer applies: the "e2e" job no longer has \`timeout-minutes: 20\`. Remove it in the pull request that replaces that line.`,
          ],
          approvedChanges: 1,
        });
      },
    );

    it.each([true, false])(
      "pass: the review's mirror, which changes the step's line, keeps the record of the job's line (exact: %s)",
      (exact) => {
        // A base that a record of the job's 10 and the step's own 10 share,
        // as before this rule: the step's line set to 15 leaves the job's
        // line, so its record stays.
        const E = limit(15, 10);
        const BASE_JOBS = withJob("e2e", jobLimit(10));
        const mirror = (...entries) =>
          check({
            base: { ci: jobLimit(10)(CI) },
            head: { ci: stepLimit(15)(jobLimit(10)(CI)) },
            ...(exact
              ? {
                  canonical: withJob("e2e", (text) =>
                    stepLimit(15)(jobLimit(10)(text)),
                  ),
                  baseCanonical: BASE_JOBS,
                }
              : { exact, canonical: BASE_JOBS }),
            jobChanges: approvals(...entries),
            baseJobChanges: approvals(E),
          });
        expect(mirror(E, limit(10, 15))).toEqual({
          ...PASS,
          approvedChanges: 1,
        });
        expect(mirror(limit(10, 15)).problems).toEqual([
          `${CI_JOB_CHANGES}: the approval ${JSON.stringify({ job: "e2e", from: "timeout-minutes: 15", to: "timeout-minutes: 10" })} of the base branch is gone or changed, while the "e2e" job still has \`timeout-minutes: 10\`. Keep it as it was: it records who approved that change, and why.`,
        ]);
      },
    );
  });

  const MIN_LINE =
    'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80';
  const PR_IF =
    "if: ${{ !cancelled() && github.event_name == 'pull_request' }}";
  // NEL (U+0085): a line break for YAML parsers of the libyaml family, but
  // not for this check, which splits lines at \n only.
  const NEL = String.fromCharCode(0x85);
  const TAB = String.fromCharCode(0x09);
  const VERTICAL_TAB = String.fromCharCode(0x0b);
  const CHANGED_LINES_NAME = "- name: Check coverage of changed lines";
  const E2E_TESTS_NAME = "- name: Build the app and run the E2E tests";
  const HIDDEN_KEEP_GOING = `${CHANGED_LINES_NAME}${NEL}        continue-on-error: true`;
  const HIDDEN_NEVER = `${E2E_TESTS_NAME}${NEL}        if: ` + "${{ false }}";

  // An approval cannot cover a weakening, nor any change but another value
  // of one line: [what, job, change of ci.yml and the canonical copy, the
  // entry's change, why the entry has no route (null when the entry alone
  // cannot tell), why the line has none].
  it.each([
    [
      "a gate step's name that hides `continue-on-error: true` after a NEL",
      "test",
      (text) => replace(text, CHANGED_LINES_NAME, HIDDEN_KEEP_GOING),
      { from: CHANGED_LINES_NAME, to: HIDDEN_KEEP_GOING },
      NO_ROUTE.notOneValue,
      NO_ROUTE.notOneValue,
    ],
    [
      "the browser-test step's name that hides `if: ${{ false }}` after a NEL",
      "e2e",
      (text) => replace(text, E2E_TESTS_NAME, HIDDEN_NEVER),
      { from: E2E_TESTS_NAME, to: HIDDEN_NEVER },
      NO_ROUTE.notOneValue,
      NO_ROUTE.notOneValue,
    ],
    [
      "a lower --min",
      "test",
      (text) => replace(text, "--min 80", "--min 75"),
      { from: MIN_LINE, to: MIN_LINE.replace("--min 80", "--min 75") },
      NO_ROUTE.frozenKey("run"),
      NO_ROUTE.frozenKey("run"),
    ],
    [
      "another shell for the tests",
      "test",
      (text) =>
        replace(
          text,
          "run: npm run test:coverage\n        shell: bash",
          'run: npm run test:coverage\n        shell: "true {0}"',
        ),
      { from: "shell: bash", to: 'shell: "true {0}"' },
      NO_ROUTE.frozenKey("shell"),
      NO_ROUTE.frozenKey("shell"),
    ],
    [
      "`continue-on-error:` in place of a line",
      "test",
      (text) =>
        replace(
          text,
          "run: npm run test:coverage\n        shell: bash",
          "run: npm run test:coverage\n        continue-on-error: true",
        ),
      { from: "shell: bash", to: "continue-on-error: true" },
      NO_ROUTE.keyOrPlace,
      NO_ROUTE.keyOrPlace,
    ],
    [
      "another condition for a gate",
      "test",
      (text) => replace(text, PR_IF, "if: ${{ false }}"),
      { from: PR_IF, to: "if: ${{ false }}" },
      NO_ROUTE.frozenKey("if"),
      NO_ROUTE.frozenKey("if"),
    ],
    [
      "another action",
      "test",
      (text) =>
        replace(text, "uses: actions/checkout@v7", "uses: someone/checkout@v7"),
      {
        from: "uses: actions/checkout@<version>",
        to: "uses: someone/checkout@<version>",
      },
      NO_ROUTE.frozenKey("uses"),
      NO_ROUTE.frozenKey("uses"),
    ],
    [
      "a line inside a block",
      "test",
      (text) => replace(text, "--health-retries=20", "--health-retries=200"),
      { from: "--health-retries=20", to: "--health-retries=200" },
      NO_ROUTE.notKeyValue,
      NO_ROUTE.block,
    ],
    [
      "a value turned into a block",
      "test",
      (text) =>
        replace(text, "path: coverage/", "path: |\n            coverage/"),
      { from: "path: coverage/", to: "path: |" },
      NO_ROUTE.opensBlock,
      NO_ROUTE.opensBlock,
    ],
    [
      "a value turned into a block, with a comment",
      "test",
      (text) =>
        replace(
          text,
          "path: coverage/",
          "path: | # the report\n            coverage/",
        ),
      { from: "path: coverage/", to: "path: | # the report" },
      NO_ROUTE.opensBlock,
      NO_ROUTE.opensBlock,
    ],
    [
      "a value turned into a block, with an indentation indicator",
      "test",
      (text) =>
        replace(text, "path: coverage/", "path: |2\n            coverage/"),
      { from: "path: coverage/", to: "path: |2" },
      NO_ROUTE.opensBlock,
      NO_ROUTE.opensBlock,
    ],
    [
      "an alias, whose value another job holds",
      "test",
      (text) =>
        replace(
          text,
          "name: Tests\n    runs-on: ubuntu-latest",
          "name: Tests\n    runs-on: *runner",
        ),
      { from: "runs-on: ubuntu-latest", to: "runs-on: *runner" },
      NO_ROUTE.notOneValue,
      NO_ROUTE.notOneValue,
    ],
    [
      "a value for a key with lines below it",
      "test",
      (text) =>
        replace(
          text,
          "with:\n          fetch-depth: 0",
          "with: {}\n          fetch-depth: 0",
        ),
      { from: "with:", to: "with: {}" },
      NO_ROUTE.notOneValue,
      NO_ROUTE.notOneValue,
    ],
    [
      "a plain value for a key with lines below it",
      "test",
      (text) =>
        replace(
          text,
          "with:\n          fetch-depth: 0",
          "with: defaults\n          fetch-depth: 0",
        ),
      { from: "with:", to: "with: defaults" },
      NO_ROUTE.notOneValue,
      NO_ROUTE.notOneValue,
    ],
    [
      "a value taken away",
      "e2e",
      (text) =>
        replace(text, "    timeout-minutes: 15\n", "    timeout-minutes:\n"),
      { from: "timeout-minutes: 15", to: "timeout-minutes:" },
      NO_ROUTE.notOneValue,
      NO_ROUTE.notOneValue,
    ],
    [
      "a step's line at another indentation",
      "e2e",
      (text) =>
        replace(
          text,
          "        timeout-minutes: 10\n",
          "    timeout-minutes: 20\n",
        ),
      { from: "timeout-minutes: 10", to: "timeout-minutes: 20" },
      null,
      NO_ROUTE.keyOrPlace,
    ],
    [
      "a step's first line without its `- `",
      "test",
      (text) =>
        replace(
          text,
          "      - name: Run tests with coverage",
          "      name: Run the tests with coverage",
        ),
      {
        from: "- name: Run tests with coverage",
        to: "name: Run the tests with coverage",
      },
      NO_ROUTE.keyOrPlace,
      NO_ROUTE.keyOrPlace,
    ],
  ])(
    "fail: an approval for %s, which has no route",
    (_, id, change, entryChange, entryWhy, lineWhy) => {
      const entry = approval(id, entryChange.from, entryChange.to);
      const jobChanges = approvals(entry);
      const mine = own(change, withJob(id, change), { jobChanges });
      expect(keys(mine)).toContain(key("canonical-copy", id));
      expect(
        mine.violations.find((found) => found.rule === "canonical-copy")
          .message,
      ).toContain(` This change has no route: ${lineWhy}.`);
      expect(mine.problems).toEqual([
        ...(entryWhy === null
          ? []
          : [
              `${label(entry)}: no approval can allow this change: ${entryWhy}.`,
            ]),
        unused(entry),
      ]);
      const theirs = baseCopy(change, { jobChanges });
      const definition = theirs.violations.find(
        (found) => found.target === "definition",
      );
      expect(definition.message).toMatch(
        new RegExp(
          ` This change has no route( \\(expected .*, found .*\\))?: ${lineWhy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.$`,
        ),
      );
      expect(theirs.approvedChanges).toBeUndefined();
    },
  );

  it("fail: two step names that share a quote, which could merge the steps between them", () => {
    // Parsers of the libyaml family close the quote opened in the first name
    // at the end of the second, so the step that runs the browser tests
    // would become part of one long name.
    const BUILD = "- name: Build the app and run the E2E tests";
    const UPLOAD = "- name: Upload the Playwright report and traces";
    const OPENED = BUILD.replace("name: ", 'name: "');
    const CLOSED = `${UPLOAD}"`;
    const quoted = (text) =>
      replace(replace(text, BUILD, OPENED), UPLOAD, CLOSED);
    const entries = [
      approval("e2e", BUILD, OPENED),
      approval("e2e", UPLOAD, CLOSED),
    ];
    const jobChanges = approvals(...entries);
    const why = ` This change has no route: ${NO_ROUTE.notOneValue}.`;
    const mine = own(quoted, withJob("e2e", quoted), { jobChanges });
    expect(keys(mine)).toEqual([key("canonical-copy", "e2e")]);
    expect(mine.violations[0].message).toContain(
      `expected \`${BUILD}\`, found \`${OPENED}\`. `,
    );
    expect(mine.violations[0].message.endsWith(why)).toBe(true);
    expect(mine.problems).toEqual([
      `${label(entries[0])}: no approval can allow this change: ${NO_ROUTE.notOneValue}.`,
      unused(entries[0]),
      unused(entries[1], 2),
    ]);
    const theirs = baseCopy(quoted, { jobChanges });
    expect(keys(theirs)).toEqual([key("e2e-job", "definition")]);
    expect(theirs.violations[0].message.endsWith(why)).toBe(true);
    expect(theirs.approvedChanges).toBeUndefined();
  });

  // `runs-on:` of the test job with another value, and its entry.
  const RUNS_ON = "name: Tests\n    runs-on: ubuntu-latest";
  const runsOn = (value) => (text) =>
    replace(text, RUNS_ON, `name: Tests\n    runs-on: ${value}`);
  const runsOnApproval = (value) =>
    approval("test", "runs-on: ubuntu-latest", `runs-on: ${value}`);

  it.each([
    ["an alias", "*runner"],
    ["an alias after more spaces", " *runner"],
    ["an anchor", "&runner ubuntu-24.04"],
    ["a tag", "!!str ubuntu-24.04"],
    ["a flow mapping", "{ group: linux }"],
    ["a flow sequence", "[self-hosted, linux]"],
    ["a double quote that does not close", '"ubuntu-24.04'],
    ["a single quote that does not close", "'ubuntu-24.04"],
    ["a double quote that closes before the end", '"ubuntu"-24.04'],
    ["an escaped double quote at the end", '"ubuntu-24.04\\"'],
    ["a single quote that closes before the end", "'ubuntu'-24.04"],
    ["a comment only", "# ubuntu-24.04"],
    ["a list item", "- ubuntu-24.04"],
    ["a key", "? ubuntu-24.04"],
    ["a reserved character", "@ubuntu-24.04"],
    ["a directive", "%ubuntu-24.04"],
    ["a flow separator", ",ubuntu-24.04"],
    ["a NEL, a line break for YAML", `ubuntu-24.04${NEL}    if: false`],
    ["a tab", `ubuntu${TAB}24.04`],
    ["another control character", `ubuntu${VERTICAL_TAB}24.04`],
  ])(
    "fail: an approved value that YAML could read as more than one value: %s",
    (_, value) => {
      const entry = runsOnApproval(value);
      const jobChanges = approvals(entry);
      const change = runsOn(value);
      const why = ` This change has no route: ${NO_ROUTE.notOneValue}.`;
      const mine = own(change, withJob("test", change), { jobChanges });
      expect(keys(mine)).toEqual([key("canonical-copy", "test")]);
      expect(mine.violations[0].message.endsWith(why)).toBe(true);
      expect(mine.problems).toEqual([
        `${label(entry)}: no approval can allow this change: ${NO_ROUTE.notOneValue}.`,
        unused(entry),
      ]);
      const theirs = baseCopy(change, { jobChanges });
      expect(keys(theirs)).toEqual([key("tests-job", "definition")]);
      expect(theirs.violations[0].message.endsWith(why)).toBe(true);
    },
  );

  it.each([
    "ubuntu-24.04",
    '"ubuntu-24.04"',
    "'ubuntu-24.04'",
    '"ubuntu \\"24.04\\""',
    "'ubuntu ''24.04'''",
    "${{ vars.RUNNER }}",
  ])("pass: an approved value that YAML reads as one value: %s", (value) => {
    const jobChanges = approvals(runsOnApproval(value));
    const change = runsOn(value);
    const approved = { ...PASS, approvedChanges: 1 };
    expect(own(change, withJob("test", change), { jobChanges })).toEqual(
      approved,
    );
    expect(baseCopy(change, { jobChanges })).toEqual(approved);
  });

  it.each(["| # a comment", "|2", ">-2", " |"])(
    "fail: a line inside a block opened with `%s`",
    (opener) => {
      const canonical = [
        "  test:",
        "    steps:",
        "      - name: Say hello",
        "        uses: actions/github-script@v8",
        "        with:",
        `          script: ${opener}`,
        "            name: hello",
      ].join("\n");
      const lines = [
        ...canonical.split("\n").slice(1, -1),
        "            name: goodbye",
      ];
      const named = jobChangeApprovals(
        approvals(approval("test", "name: hello", "name: goodbye")),
      );
      expect(approvedDifference("test", lines, canonical, named)).toEqual({
        expected: "name: hello",
        found: "name: goodbye",
        route: { why: NO_ROUTE.block },
      });
      expect(named.used.size).toBe(0);
    },
  );

  it("fail: a step removed, whatever the entries say", () => {
    // An entry can only replace a line, and the first line of the next step,
    // which would stand for the removed one, was in the job before the
    // change (as that step's first line), so it has no route either.
    const generate = (text) =>
      replace(
        text,
        text.slice(
          text.indexOf("      - name: Generate Prisma Client"),
          text.indexOf("      - name: Apply migrations"),
        ),
        "",
      );
    const entry = approval(
      "test",
      "- name: Generate Prisma Client",
      "- name: Apply migrations to the test database",
    );
    const name =
      "expected `- name: Generate Prisma Client`, found `- name: Apply migrations to the test database`. ";
    const why = ` This change has no route: ${NO_ROUTE.elsewhere}.`;
    const jobChanges = approvals(entry);
    const mine = own(generate, withJob("test", generate), { jobChanges });
    expect(keys(mine)).toEqual([key("canonical-copy", "test")]);
    expect(mine.violations[0].message).toContain(name);
    expect(mine.violations[0].message.endsWith(why)).toBe(true);
    expect(mine.problems).toEqual([unused(entry)]);
    const theirs = baseCopy(generate, { jobChanges });
    expect(keys(theirs)).toEqual([key("tests-job", "definition")]);
    expect(theirs.violations[0].message).toContain(name);
    expect(theirs.violations[0].message.endsWith(why)).toBe(true);
    // Without the entry, the same: no entry could allow it.
    const plain = own(generate, withJob("test", generate)).violations[0]
      .message;
    expect(plain).toContain(name);
    expect(plain.endsWith(why)).toBe(true);
    // The last step, which no entry can name.
    const upload = (text) => {
      const start = text.indexOf("      - name: Upload coverage report");
      const end =
        text.indexOf("path: coverage/", start) + "path: coverage/".length;
      return `${text.slice(0, start)}${text.slice(end).replace(/^\n/, "")}`;
    };
    const last = own(upload, withJob("test", upload));
    expect(keys(last)).toEqual([key("canonical-copy", "test")]);
    expect(last.violations[0].message).toContain(
      ` This change has no route: ${NO_ROUTE.addedOrRemoved}.`,
    );
  });

  it("fail: an approval for the all-required job, which has no route", () => {
    const change = (text) =>
      text.replace(/(needs: .*\n {4}runs-on: )ubuntu-latest/, "$1ubuntu-24.04");
    expect(change(CI)).not.toBe(CI);
    const entry = approval(
      "all-required",
      "runs-on: ubuntu-latest",
      "runs-on: ubuntu-24.04",
    );
    const jobChanges = approvals(entry);
    const mine = own(change, withJob("all-required", change), { jobChanges });
    expect(keys(mine)).toEqual([key("canonical-copy", "all-required")]);
    expect(mine.violations[0].message).toContain(
      ' This change has no route: the "all-required" job decides whether every required job passed, so no approval can change it.',
    );
    expect(mine.problems).toEqual([
      `${label(entry)}: the "all-required" job decides whether every required job passed, so no approval can change it.`,
      unused(entry),
    ]);
    expect(keys(baseCopy(change, { jobChanges }))).toEqual([
      key("required-jobs", "definition"),
    ]);
  });

  it("name the first line that has no route, also after one that has", () => {
    const change = (text) =>
      replace(
        replace(
          text,
          "- name: Generate Prisma Client",
          "- name: Generate the Prisma Client",
        ),
        "run: npx prisma generate",
        "run: npx prisma generate --no-hints",
      );
    const lines = change(TESTS_JOB_CANONICAL).split("\n").slice(1);
    const RUN = {
      expected: "run: npx prisma generate",
      found: "run: npx prisma generate --no-hints",
    };
    expect(
      approvedDifference(
        "test",
        lines,
        TESTS_JOB_CANONICAL,
        null,
        STRICTER.test,
      ),
    ).toEqual({
      expected: "- name: Generate Prisma Client",
      found: "- name: Generate the Prisma Client",
      route: { why: NO_ROUTE.frozenKey("run"), line: RUN },
    });
    expect(baseCopy(change).violations[0].message).toContain(
      ` This change has no route (expected \`${RUN.expected}\`, found \`${RUN.found}\`): ${NO_ROUTE.frozenKey("run")}.`,
    );
    // With the name approved, the run: line is the difference.
    const named = jobChangeApprovals(
      approvals(
        approval(
          "test",
          "- name: Generate Prisma Client",
          "- name: Generate the Prisma Client",
        ),
      ),
    );
    expect(
      approvedDifference(
        "test",
        lines,
        TESTS_JOB_CANONICAL,
        named,
        STRICTER.test,
      ),
    ).toEqual({ ...RUN, route: { why: NO_ROUTE.frozenKey("run") } });
    expect([...named.used]).toEqual([0]);
    expect(FROZEN_KEYS).toEqual([
      "run",
      "shell",
      "if",
      "continue-on-error",
      "uses",
      "needs",
    ]);
  });

  it("leave the stricter changes as they were: no entry needed, also next to an approved one", () => {
    const stricter = (text) => replace(text, "--min 80", "--min 90");
    expect(own(stricter, withJob("test", stricter))).toEqual(PASS);
    expect(baseCopy(stricter)).toEqual(PASS);
    const both = (text) => mysql84(stricter(text));
    const jobChanges = approvals(IMAGE_APPROVAL);
    expect(own(both, withJob("test", both), { jobChanges })).toEqual({
      ...PASS,
      approvedChanges: 1,
    });
    expect(baseCopy(both, { jobChanges })).toEqual({
      ...PASS,
      approvedChanges: 1,
    });
  });

  describe("check their entries like the other approvals", () => {
    const problemsOf = (patch, options = {}) =>
      own(mysql84, withJob("test", mysql84), {
        jobChanges: approvals({ ...IMAGE_APPROVAL, ...patch }),
        ...options,
      }).problems;
    const of = (patch) => `${label({ ...IMAGE_APPROVAL, ...patch })}: `;

    it.each([
      [
        { reason: "too short" },
        '"reason" must explain it in at least a sentence.',
      ],
      [
        { reason: undefined },
        '"reason" must explain it in at least a sentence.',
      ],
      [
        { approvedBy: "code-owner" },
        '"approvedBy" must be the GitHub login of the person who approved it, as "@login".',
      ],
      [
        { approvedBy: "@-x" },
        '"approvedBy" must be the GitHub login of the person who approved it, as "@login".',
      ],
      [
        { approvedOn: "2026-02-30" },
        '"approvedOn" must be the day of the approval (YYYY-MM-DD).',
      ],
      [
        { approvedOn: undefined },
        '"approvedOn" must be the day of the approval (YYYY-MM-DD).',
      ],
      [
        { approvedOn: day(1) },
        `"approvedOn" is ${day(1)}, after today (${day(0)}).`,
      ],
    ])("%j", (patch, problem) => {
      expect(problemsOf(patch)).toEqual([`${of(patch)}${problem}`]);
    });

    it("date them by the day in Berlin", () => {
      expect(berlinDay(new Date("2026-12-20T23:30:00Z"))).toBe("2026-12-21");
      expect(berlinDay(new Date("2026-06-15T21:59:00Z"))).toBe("2026-06-15");
      // Approved today in Berlin, while it is still yesterday in UTC.
      expect(problemsOf({ approvedOn: day(1) }, { day: day(1) })).toEqual([]);
    });

    it("job and change", () => {
      expect(problemsOf({ job: "lint" })).toEqual([
        `${of({ job: "lint" })}"job" must be "test" or "e2e", a frozen job whose lines an approval may change.`,
        unused({ ...IMAGE_APPROVAL, job: "lint" }),
      ]);
      const malformed =
        '"change" must have "from" and "to", each a line of the job as this check prints it (without its indentation), and they must differ.';
      for (const change of [
        undefined,
        "image: mysql:8.4",
        { from: OLD_IMAGE },
        { from: OLD_IMAGE, to: OLD_IMAGE },
        { from: OLD_IMAGE, to: `${NEW_IMAGE}\n` },
      ]) {
        const entry = { ...IMAGE_APPROVAL, change };
        expect([change, problemsOf({ change })]).toEqual([
          change,
          [`${label(entry)}: ${malformed}`, unused(entry)],
        ]);
      }
    });

    it("the file's shape", () => {
      expect(check({ jobChanges: { changes: {} } }).problems).toEqual([
        `${CI_JOB_CHANGES}: "changes" must be a list.`,
      ]);
      expect(check({ jobChanges: approvals("x") }).problems).toEqual([
        `${CI_JOB_CHANGES}: change 1 must be an object.`,
      ]);
      expect(check({ jobChanges: {} }).problems).toEqual([
        `${CI_JOB_CHANGES}: "changes" must be a list.`,
      ]);
      expect(check({ jobChanges: approvals() })).toEqual(PASS);
    });

    it("find no problem without a file", () => {
      expect(
        jobChangeProblems(jobChangeApprovals(null), { ci: CI, day: day(0) }),
      ).toEqual([]);
    });
  });
});

describe("added lines", () => {
  const TEST = 'it("works", () => {\n  expect(1).toBe(1);\n});\n';

  it("may not skip or focus tests in test files", () => {
    const files = {
      "src/lib/a.test.ts": `${TEST}it.skip("later", () => {});\n`,
      "tests/db/helpers.ts": "export const x = describe.only;\n",
    };
    const result = check({
      files,
      changed: { "src/lib/a.test.ts": [4], "tests/db/helpers.ts": true },
    });
    expect(keys(result)).toEqual([
      key("test-skip", "src/lib/a.test.ts", 'it.skip("later", () => {});'),
      key(
        "test-skip",
        "tests/db/helpers.ts",
        "export const x = describe.only;",
      ),
    ]);
    expect(result.violations[0].message).toBe(
      `src/lib/a.test.ts:4: this skips or focuses tests, so tests stop running: it.skip("later", () => {}); ${SKIP_RULE}`,
    );
  });

  // The decision: never `.fails` or `.todo`, with no exception. Before, they
  // counted as "test-skip", which an exception entry could allow.
  it.each([
    ['it.fails("known bug", () => {});'],
    ['test.fails("known bug", () => {});'],
    ['it.todo("later");'],
    ['describe.todo("later");'],
    ['it.concurrent.fails("known bug", () => {});'],
  ])("may not mark a test .fails or .todo: %s", (line) => {
    const result = check({
      files: { "src/lib/a.test.ts": `${TEST}${line}\n` },
      changed: { "src/lib/a.test.ts": [4] },
    });
    expect(keys(result)).toEqual([
      key("test-fails-todo", "src/lib/a.test.ts", line),
    ]);
    expect(result.violations[0].message).toBe(
      `src/lib/a.test.ts:4: this marks a test as failing or to do: ${line} ${FAILS_OR_TODO_RULE}`,
    );
    expect(FAILS_OR_TODO_RULE).toBe(
      "`.fails` and `.todo` (it.fails, test.todo, describe.todo, ...) are never allowed, and no exception can allow them: a bug's test comes in the same pull request as its fix, as an ordinary test that passes.",
    );
  });

  it("refuse the database tests' old skip too", () => {
    const line =
      "export const describeDb = describe.skipIf(!process.env.TEST_DATABASE_URL);";
    const files = {
      "tests/db/helpers.ts": `import { describe } from "vitest";\n${line}\n`,
    };
    const result = check({ files, changed: { "tests/db/helpers.ts": true } });
    expect(keys(result)).toEqual([
      key("test-skip", "tests/db/helpers.ts", line),
    ]);
    expect(result.violations[0].message).toBe(
      `tests/db/helpers.ts:2: this skips or focuses tests, so tests stop running: ${line} ${SKIP_RULE}`,
    );
  });

  it("let normal tests and skip words in strings or outside test files through", () => {
    const files = {
      "src/lib/a.test.ts": `${TEST}it("names it.skip(x)", () => {}); // not .only\n`,
      "src/lib/c.ts": "export const skip = (x) => x.skip(1);\n",
    };
    expect(
      check({
        files,
        changed: { "src/lib/a.test.ts": true, "src/lib/c.ts": true },
      }).violations,
    ).toEqual([]);
  });

  // Code review of #392 (O2): only added lines counted, so a line from an
  // earlier pull request went unnoticed in each later one.
  it("count the lines that were already there too, those first", () => {
    const files = {
      "src/lib/b.test.ts":
        'it.skip("new", () => {});\nit.skip("old", () => {});\n',
      "src/lib/c.test.ts": 'it.todo("old");\n',
    };
    const result = check({ files, changed: { "src/lib/b.test.ts": [1] } });
    expect(keys(result)).toEqual([
      key("test-skip", "src/lib/b.test.ts", 'it.skip("old", () => {});'),
      key("test-skip", "src/lib/b.test.ts", 'it.skip("new", () => {});'),
      key("test-fails-todo", "src/lib/c.test.ts", 'it.todo("old");'),
    ]);
    expect(result.violations.map((found) => found.message)).toEqual([
      `src/lib/b.test.ts:2: this skips or focuses tests, so tests stop running: it.skip("old", () => {}); ${SKIP_RULE}`,
      `src/lib/b.test.ts:1: this skips or focuses tests, so tests stop running: it.skip("new", () => {}); ${SKIP_RULE}`,
      `src/lib/c.test.ts:1: this marks a test as failing or to do: it.todo("old"); ${FAILS_OR_TODO_RULE}`,
    ]);
  });

  it("may not bring coverage ignore hints into covered code", () => {
    const files = {
      "src/lib/a.ts":
        "export function a(x) {\n  /* v8 ignore next */\n  if (x) return 1;\n  return 2;\n}\n",
    };
    const result = check({ files, changed: { "src/lib/a.ts": [2] } });
    expect(keys(result)).toEqual([
      key("coverage-hint", "src/lib/a.ts", "/* v8 ignore next */"),
    ]);
    expect(result.violations[0].message).toBe(
      "src/lib/a.ts:2: a coverage ignore hint hides code from the coverage instead of testing it: /* v8 ignore next */",
    );
  });

  it("let hints outside the coverage scope or in strings through", () => {
    const files = {
      "src/lib/a.test.ts": "/* v8 ignore next */\n",
      "docs/a.ts": "/* istanbul ignore next */\n",
      "src/lib/b.ts": 'const hint = "/* c8 ignore next */";\nx();\n',
      "src/lib/gone.ts": null,
    };
    expect(
      check({
        files,
        changed: {
          "src/lib/a.test.ts": [1],
          "docs/a.ts": [1],
          "src/lib/b.ts": [1, 2],
        },
      }).violations,
    ).toEqual([]);
    expect(
      lineViolations(
        ["src/lib/gone.ts"],
        new Map([["src/lib/gone.ts", new Map([[1, "x"]])]]),
        { readFile: () => null, inScope },
      ),
    ).toEqual([]);
  });

  it("count hints that were already there too", () => {
    const files = { "src/lib/b.ts": "x();\n/* v8 ignore next */\ny();\n" };
    const result = check({ files, changed: { "src/lib/b.ts": [1, 3] } });
    expect(keys(result)).toEqual([
      key("coverage-hint", "src/lib/b.ts", "/* v8 ignore next */"),
    ]);
    expect(result.violations[0].message).toBe(
      "src/lib/b.ts:2: a coverage ignore hint hides code from the coverage instead of testing it: /* v8 ignore next */ The line was already there, but every such line in the file needs its own entry.",
    );
    // The whole repository, also files this change does not touch.
    expect(keys(check({ files }))).toEqual(keys(result));
  });
});

describe("skipped tests", () => {
  const report = (...tests) => ({
    testResults: [
      {
        name: "/repo/tests/db/a.test.ts",
        assertionResults: tests.map(([fullName, status]) => ({
          fullName,
          status,
        })),
      },
    ],
  });

  it("fail, with or without TEST_DATABASE_URL", () => {
    const result = check({
      testReport: report(
        ["a works", "passed"],
        ["a db", "skipped"],
        ["a later", "todo"],
        ["a broken", "failed"],
      ),
      databaseUrl: "mysql://x/app_test",
    });
    expect(keys(result)).toEqual([
      key("skipped-test", "tests/db/a.test.ts", "a db"),
      key("skipped-test", "tests/db/a.test.ts", "a later"),
    ]);
    expect(result.violations[0].message).toBe(
      'tests/db/a.test.ts: "a db" was skipped; every test must run, and no exception can allow a skipped one.',
    );
    // The database tests never skip, so a skipped test fails also when the
    // check cannot see a test database.
    expect(
      skippedTestViolations(report(["a db", "skipped"]), { repoRoot: "/repo" }),
    ).toEqual([
      expect.objectContaining({
        rule: "skipped-test",
        target: "tests/db/a.test.ts",
      }),
    ]);
  });

  // Code review of #392: an empty TEST_DATABASE_URL at the gate step made it
  // report "not checked" and pass, while the database tests were skipped.
  // Now the skipped tests are reported either way.
  it("fail without TEST_DATABASE_URL too, which fails on its own", () => {
    for (const databaseUrl of [undefined, ""]) {
      const result = check({
        testReport: report(["a db", "skipped"]),
        databaseUrl,
      });
      expect(keys(result)).toEqual([
        key("test-database", "TEST_DATABASE_URL"),
        key("skipped-test", "tests/db/a.test.ts", "a db"),
      ]);
      expect(result.violations[0].message).toBe(
        "TEST_DATABASE_URL is not set where this check runs, so it cannot tell whether the database tests ran. In CI the test job's env sets it for every step.",
      );
    }
    expect(skippedTestViolations({}, { repoRoot: "/repo" })).toEqual([]);
    // Without a report (a local run) nothing is checked at run time.
    expect(check({}).violations).toEqual([]);
  });

  it("need the report", () => {
    const result = check({ testReport: null, databaseUrl: "mysql://x/t" });
    expect(keys(result)).toEqual([key("test-report", "missing")]);
    expect(result.violations[0].message).toContain(
      "The Vitest JSON report is missing",
    );
  });
});

// Final review of #392 (F1): a test marked `fails` in another spelling than
// `.fails` ({ fails: true }, it["fails"], a line break after the dot, a
// unicode escape, a helper) was reported as passed, and the gate passed.
// The test-modes report shows the flag Vitest collected for every test.
describe("tests marked fails, skipped, focused or to do at run time", () => {
  const FILE = "/repo/src/lib/a.test.ts";
  const report = (...names) => ({
    testResults: [
      {
        name: FILE,
        assertionResults: names.map((fullName) => ({
          fullName,
          status: "passed",
        })),
      },
    ],
  });
  const modes = (...tests) => ({
    tests: tests.map(([name, mode = "run", fails = false, file = FILE]) => ({
      file,
      name,
      mode,
      fails,
    })),
  });
  const databaseUrl = "mysql://x/app_test";

  it("fail for a test marked fails, whatever its status, with no exception", () => {
    const entry = exception({
      rule: "test-mode",
      target: "src/lib/a.test.ts",
      value: "a known bug",
    });
    const result = check({
      testReport: report("a works", "a known bug"),
      testModes: modes(["a works"], ["a known bug", "run", true]),
      databaseUrl,
      exceptions: file(entry),
    });
    expect(keys(result)).toEqual([
      key("test-mode", "src/lib/a.test.ts", "a known bug"),
    ]);
    expect(result.violations[0].message).toBe(
      `src/lib/a.test.ts: "a known bug" is marked \`fails\`, so it passes while it fails. ${TEST_MODE_RULE}`,
    );
    expect(result.problems).toEqual([
      `${EXCEPTIONS}: exception 1 ${exceptionKey(entry)}: no exception is possible for this rule. ${TEST_MODE_RULE}`,
    ]);
  });

  it("fail for a test skipped, focused or to do", () => {
    const found = testModeViolations(
      modes(["a"], ["b", "skip"], ["c", "todo"], ["d", "only"]),
      report("a", "b", "c", "d"),
      { repoRoot: "/repo" },
    );
    expect(found.map(exceptionKey)).toEqual([
      key("test-mode", "src/lib/a.test.ts", "b"),
      key("test-mode", "src/lib/a.test.ts", "c"),
      key("test-mode", "src/lib/a.test.ts", "d"),
    ]);
    expect(found[0].message).toBe(
      `src/lib/a.test.ts: "b" has the mode "skip", so it did not run. ${TEST_MODE_RULE}`,
    );
  });

  it("fail for skipped database tests, also without a test database", () => {
    const db = "/repo/tests/db/a.test.ts";
    const dbModes = modes(
      ["a db", "skip", false, db],
      ["a later", "todo", false, db],
    );
    const dbReport = {
      testResults: [
        {
          name: db,
          assertionResults: [
            { fullName: "a db", status: "skipped" },
            { fullName: "a later", status: "todo" },
          ],
        },
      ],
    };
    expect(
      testModeViolations(dbModes, dbReport, { repoRoot: "/repo" }).map(
        exceptionKey,
      ),
    ).toEqual([
      key("test-mode", "tests/db/a.test.ts", "a db"),
      key("test-mode", "tests/db/a.test.ts", "a later"),
    ]);
  });

  it("need the report, with every test of the JSON report", () => {
    for (const missing of [null, {}, { tests: "x" }]) {
      const result = check({
        testReport: report("a"),
        testModes: missing,
        databaseUrl,
      });
      expect(keys(result)).toEqual([key("test-mode", "report", "missing")]);
      expect(result.violations[0].message).toContain(
        "The report of the tests' modes (test-modes.json next to the Vitest JSON report, written by scripts/test-modes-reporter.mjs, a reporter in vitest.config.mts) is missing",
      );
    }
    const result = check({
      testReport: report("a", "b"),
      testModes: modes(["a"]),
      databaseUrl,
    });
    expect(keys(result)).toEqual([key("test-mode", "report", "incomplete")]);
    expect(result.violations[0].message).toContain(
      "lists 1 tests, the Vitest JSON report 2",
    );
  });

  it("pass when every test runs as written", () => {
    expect(
      check({
        testReport: report("a", "b"),
        testModes: modes(["a"], ["b"]),
        databaseUrl,
      }),
    ).toEqual({ violations: [], problems: [], allowed: 0 });
  });
});

// Code review of #392: tests could be taken out of the run (an exclude, a
// narrower include, a second config) and the gate still said "no test was
// skipped".
describe("test files that did not run", () => {
  const ran = (...paths) => ({
    testResults: paths.map((path) => ({
      name: `/repo/${path}`,
      assertionResults: [{ fullName: "x", status: "passed" }],
    })),
  });
  const testFiles = [
    "src/a.test.ts",
    "tests/db/b.test.ts",
    "scripts/c.test.mjs",
  ];

  it("fail, one by one", () => {
    const result = check({
      testReport: ran("src/a.test.ts"),
      testFiles,
      databaseUrl: "mysql://x/t",
    });
    expect(keys(result)).toEqual([
      key("test-file-not-run", "tests/db/b.test.ts"),
      key("test-file-not-run", "scripts/c.test.mjs"),
    ]);
    expect(result.violations[0].message).toBe(
      "tests/db/b.test.ts: this test file did not run, so its tests cannot catch anything. Vitest no longer selects it: check include, exclude and projects in vitest.config.mts.",
    );
  });

  it("pass when every file ran, also with skipped tests allowed elsewhere", () => {
    expect(
      check({
        testReport: ran(...testFiles, "src/extra.test.ts"),
        testFiles,
        databaseUrl: "mysql://x/t",
      }).violations,
    ).toEqual([]);
    expect(notRunViolations({}, { repoRoot: "/repo", testFiles: [] })).toEqual(
      [],
    );
  });

  it("are not looked for without a report", () => {
    expect(check({ testFiles }).violations).toEqual([]);
  });

  it("are the files the config's include patterns select, on the base and now, and every test below src/ and tests/", () => {
    const config = readFileSync(join(REPO, "vitest.config.mts"), "utf8");
    expect(testIncludePatterns(config)).toEqual([
      "src/**/*.test.ts",
      "tests/**/*.test.ts",
      "scripts/**/*.test.{ts,mjs}",
      ".claude/hooks/**/*.test.{ts,mjs}",
      "tests/db/**/*.test.ts",
      "src/**/*.test.tsx",
      "tests/**/*.test.tsx",
    ]);
    // A narrower include on the head does not narrow what must run.
    const narrowed = replace(config, '"tests/**/*.test.ts",\n', "");
    expect(testSelectionGlobs(config, narrowed)).toEqual([
      ...REQUIRED_TEST_GLOBS,
      ...testIncludePatterns(config),
    ]);
    expect(REQUIRED_TEST_GLOBS).toEqual([
      "src/**/*.{test,spec}.{,c,m}{j,t}s{,x}",
      "tests/**/*.{test,spec}.{,c,m}{j,t}s{,x}",
    ]);
    expect(testSelectionGlobs(null, null)).toEqual(REQUIRED_TEST_GLOBS);
  });

  // Code review of #392 (Y3): *.{test,spec}.* also matched snapshots and
  // fixtures, so committing a file snapshot failed CI.
  it("are below src/ and tests/ the files Vitest names test files, not snapshots or fixtures", () => {
    const required = createScopeMatcher(REQUIRED_TEST_GLOBS, []);
    const picomatch = createRequire(
      createRequire(import.meta.url).resolve("vitest/package.json"),
    )("picomatch");
    const vitestTestFile = picomatch(configDefaults.include, { dot: true });
    const paths = {
      "src/lib/dates.test.ts": true,
      "src/components/x.spec.tsx": true,
      "src/a.test.mjs": true,
      "src/a.test.cts": true,
      "src/.hidden/a.test.js": true,
      "tests/db/reset-database.test.ts": true,
      "tests/x.spec.jsx": true,
      "src/lib/__snapshots__/dates.test.ts.snap": false,
      "tests/fixtures/x.test.json": false,
      "src/a.test.ts.bak": false,
      "src/a.test.d.ts": false,
      "src/a.test.css": false,
      "docs/x.test.ts": false,
    };
    for (const [path, expected] of Object.entries(paths)) {
      expect([path, required(path)]).toEqual([path, expected]);
      expect([path, required(path)]).toEqual([
        path,
        /^(?:src|tests)\//.test(path) && vitestTestFile(path),
      ]);
    }
  });

  it("read only string literals, and not the coverage include", () => {
    expect(testIncludePatterns(CONFIG)).toEqual([]);
    expect(testIncludePatterns(null)).toBeNull();
    expect(
      testIncludePatterns(
        "export default { test: { include: [`a/**/*.test.ts`, 'b\\'s.test.ts', shared], coverage: { include: ['src/**'] } } };",
      ),
    ).toEqual(["a/**/*.test.ts", "b\\'s.test.ts"]);
  });
});

// Code review of #392 (Y4): renaming x.test.ts to x.ts took its tests out of
// the run, and no check noticed.
describe("test files renamed to something else", () => {
  const mustRun = createScopeMatcher(REQUIRED_TEST_GLOBS, []);
  const renamed = {
    from: "tests/db/reset-database.test.ts",
    to: "tests/db/reset-database.ts",
  };
  const renameKey = {
    rule: "test-file-renamed",
    target: renamed.from,
    value: renamed.to,
  };

  it("fail", () => {
    const result = check({ renames: [renamed] });
    expect(keys(result)).toEqual([
      key("test-file-renamed", renamed.from, renamed.to),
    ]);
    expect(result.violations[0].message).toBe(
      "tests/db/reset-database.test.ts: renamed to tests/db/reset-database.ts, which is not a test file's name or place, so its tests no longer run. Keep a test file's name (x.test.ts) below src/ or tests/, or where the include of vitest.config.mts selects it.",
    );
    expect(
      keys(
        check({ renames: [{ from: "src/a.test.ts", to: "docs/a.test.ts" }] }),
      ),
    ).toEqual([key("test-file-renamed", "src/a.test.ts", "docs/a.test.ts")]);
  });

  it("pass when the new name is a test file's, or the old one was not", () => {
    expect(
      renamedTestViolations(
        [
          { from: "src/a.test.ts", to: "src/lib/a.test.ts" },
          { from: "src/a.ts", to: "src/b.ts" },
          { from: "src/a.ts", to: "src/a.test.ts" },
          { from: "docs/a.test.ts", to: "docs/a.ts" },
        ],
        mustRun,
      ),
    ).toEqual([]);
  });

  it("can be allowed, for as long as the renamed file is there", () => {
    const allowed = file(exception(renameKey));
    expect(
      check({
        renames: [renamed],
        files: { [renamed.to]: "export {};\n" },
        exceptions: allowed,
      }),
    ).toEqual({ violations: [], problems: [], allowed: 1 });
    // A later pull request: the rename is on the base already.
    expect(
      check({ files: { [renamed.to]: "export {};\n" }, exceptions: allowed })
        .problems,
    ).toEqual([]);
    expect(check({ exceptions: allowed }).problems).toEqual([
      `${EXCEPTIONS}: exception 1 ${exceptionKey(renameKey)} no longer applies: what it allows is gone; remove it.`,
    ]);
    expect(
      check({
        files: { [renamed.to]: "x", [renamed.from]: "y" },
        exceptions: allowed,
      }).problems,
    ).toEqual([expect.stringContaining("no longer applies")]);
  });

  it("are read from git's rename detection", () => {
    expect(
      parseRenames(
        [
          "R100",
          "tests/db/x.test.ts",
          "tests/db/x.ts",
          "M",
          "src/a.ts",
          "C075",
          "src/b.ts",
          "src/c.ts",
          "R087",
          "src/d e.test.ts",
          "src/d e.ts",
          "D",
          "src/f.ts",
          "",
        ].join("\0"),
      ),
    ).toEqual([
      { from: "tests/db/x.test.ts", to: "tests/db/x.ts" },
      { from: "src/d e.test.ts", to: "src/d e.ts" },
    ]);
    expect(parseRenames("")).toEqual([]);
  });
});

describe("testSelection", () => {
  it("lists the entries that choose test files, outside the coverage section", () => {
    expect(
      testSelection(
        'export default { test: { include: shared, root: "./x,y", exclude: ["a"], projects: [{ test: { dir: "src" } }], coverage: { include: ["b"], exclude: ["c"] } } };',
      ),
    ).toEqual([
      "include: shared",
      'root: "./x,y"',
      'exclude: ["a"]',
      'projects: [{ test: { dir: "src" } }]',
      'dir: "src"',
    ]);
    expect(testSelection(CONFIG)).toEqual([]);
    expect(testSelection(null)).toBeNull();
  });
});

describe("other Vitest configs", () => {
  it.each([
    ["vitest.config.ts"],
    ["vitest.config.js"],
    ["vitest.workspace.ts"],
    ["vitest.projects.json"],
    ["packages/x/vitest.config.mts"],
  ])("fail: %s", (path) => {
    const result = check({
      repoFiles: ["vitest.config.mts", path, "src/a.ts"],
    });
    expect(keys(result)).toEqual([key("vitest-config", path)]);
    expect(result.violations[0].message).toBe(
      `${path}: another Vitest config. Vitest loads vitest.config.ts before vitest.config.mts, and a workspace or projects file replaces its projects, so the coverage floor and the test selection there could be ignored. Remove it, or move what it does into vitest.config.mts.`,
    );
  });

  it("pass: the config itself, and configs in node_modules", () => {
    expect(
      otherConfigViolations([
        "vitest.config.mts",
        "node_modules/x/vitest.config.ts",
        "docs/vite.config.ts",
        "src/vitest.configure.ts",
        "vitest.config.mts.bak",
      ]),
    ).toEqual([]);
    expect(isOtherVitestConfig("a/vitest.config.mts")).toBe(true);
  });
});

// --- Exceptions ----------------------------------------------------------------

describe("exceptions", () => {
  const lowered = {
    vitestConfig: replace(CONFIG, "branches: 3,", "branches: 2,"),
  };
  const thresholdKey = {
    rule: "coverage-threshold",
    target: "branches",
    value: 2,
  };

  it("allow the violation they name", () => {
    expect(
      check({ head: lowered, exceptions: file(exception(thresholdKey)) }),
    ).toEqual({
      violations: [],
      problems: [],
      allowed: 1,
    });
  });

  it("allow only the value they name", () => {
    const result = check({
      head: lowered,
      exceptions: file(exception({ ...thresholdKey, value: 1 })),
    });
    expect(keys(result)).toEqual([key("coverage-threshold", "branches", 2)]);
    expect(result.problems).toEqual([
      `${EXCEPTIONS}: exception 1 {"rule":"coverage-threshold","target":"branches","value":1} no longer applies: what it allows is gone; remove it.`,
    ]);
  });

  it("stay valid while what they allow is still there", () => {
    // The base already has the lower threshold: nothing to allow, but it holds.
    expect(
      check({
        base: lowered,
        head: lowered,
        exceptions: file(exception(thresholdKey)),
      }),
    ).toEqual({ violations: [], problems: [], allowed: 0 });
    const hint = "/* v8 ignore next */";
    const coverageHint = exception({
      rule: "coverage-hint",
      target: "src/a.ts",
      value: hint,
    });
    expect(
      check({
        files: { "src/a.ts": `${hint}\nx();\n` },
        exceptions: file(coverageHint),
      }).problems,
    ).toEqual([]);
    expect(
      check({ files: { "src/a.ts": "x();\n" }, exceptions: file(coverageHint) })
        .problems,
    ).toEqual([expect.stringContaining("no longer applies")]);
  });

  it.each([
    [
      "coverage-threshold",
      { rule: "coverage-threshold", target: "branches", value: 2 },
    ],
    ["coverage-include", { rule: "coverage-include", target: "src/**/*.ts" }],
    ["coverage-exclude", { rule: "coverage-exclude", target: "src/legacy/**" }],
    [
      "test-script",
      { rule: "test-script", target: "test:coverage", value: "vitest run" },
    ],
    [
      "changed-lines-min",
      { rule: "changed-lines-min", target: "--min", value: 70 },
    ],
    [
      "coverage-hint",
      {
        rule: "coverage-hint",
        target: "src/a.ts",
        value: "/* v8 ignore next */",
      },
    ],
    ["vitest-config", { rule: "vitest-config", target: "vitest.config.ts" }],
  ])("fail once what they allow is gone (%s)", (_, entryKey) => {
    expect(check({ exceptions: file(exception(entryKey)) }).problems).toEqual([
      `${EXCEPTIONS}: exception 1 ${exceptionKey(entryKey)} no longer applies: what it allows is gone; remove it.`,
    ]);
  });

  it("for run-time rules are checked only with a test report", () => {
    const entry = exception({
      rule: "test-file-not-run",
      target: "tests/db/a.test.ts",
    });
    expect(check({ exceptions: file(entry) }).problems).toEqual([]);
    expect(
      check({ exceptions: file(entry), testReport: { testResults: [] } })
        .problems,
    ).toEqual([expect.stringContaining("no longer applies")]);
  });

  // Code review of #392: one entry allowed any number of identical lines.
  describe("allow one occurrence each", () => {
    const line = "/* v8 ignore next */";
    const twoHints = `${line}\nx();\n${line}\ny();\n`;
    const entry = exception({
      rule: "coverage-hint",
      target: "src/a.ts",
      value: line,
    });
    const run = (entries, extra = {}) =>
      check({
        files: { "src/a.ts": twoHints },
        changed: { "src/a.ts": [1, 3] },
        exceptions: file(...entries),
        ...extra,
      });

    it("so a second identical line needs a second entry", () => {
      const one = run([entry]);
      expect(keys(one)).toEqual([key("coverage-hint", "src/a.ts", line)]);
      expect(one.allowed).toBe(1);
      expect(run([entry, entry])).toEqual({
        violations: [],
        problems: [],
        allowed: 2,
      });
    });

    // Code review of #392 (O2, Y5): the count of coverage-hint entries was
    // not tested.
    it("and an entry more than there are lines is stale", () => {
      const result = run([entry, entry, entry]);
      expect(result.violations).toEqual([]);
      expect(result.allowed).toBe(2);
      expect(result.problems).toEqual([
        `${EXCEPTIONS}: exception 3 ${exceptionKey(entry)} no longer applies: what it allows is gone; remove it.`,
      ]);
    });

    // Code review of #392 (O2): pull request A adds a line with an entry;
    // pull request B adds an identical line without one. Only B's own added
    // lines were counted, so A's entry covered B's line too.
    it("across pull requests: B's second line needs its own entry", () => {
      const path = "src/a.ts";
      const before = `${line}\nexport const a = 1;\n`;
      const pullRequestB = {
        files: { [path]: `${before}${line}\n` },
        changed: { [path]: [before.split("\n").length] },
      };
      // Pull request A: its line and its entry.
      expect(
        check({
          files: { [path]: before },
          changed: { [path]: [1] },
          exceptions: file(entry),
        }),
      ).toEqual({ violations: [], problems: [], allowed: 1 });
      // Pull request B: one more identical line, no new entry.
      const b = check({ ...pullRequestB, exceptions: file(entry) });
      expect(keys(b)).toEqual([key("coverage-hint", path, line)]);
      // The line B added is the one reported.
      expect(b.violations[0].message).toContain(
        `${path}:${before.split("\n").length}: `,
      );
      expect(b.allowed).toBe(1);
      // With a second entry it passes.
      expect(
        check({ ...pullRequestB, exceptions: file(entry, entry) }),
      ).toEqual({ violations: [], problems: [], allowed: 2 });
    });
  });

  // The decision: `.fails` and `.todo` never, and nothing needs `.skip`,
  // `.only` or a test skipped at run time, so none of them has an exception.
  // Before, an entry allowed each of them, a test-skip entry also one test
  // skipped at run time in its file.
  describe("are not possible for tests that are failing on purpose, to do, skipped or focused", () => {
    const report = (...names) => ({
      testResults: [
        {
          name: "/repo/src/a.test.ts",
          assertionResults: names.map((fullName) => ({
            fullName,
            status: "skipped",
          })),
        },
      ],
    });
    const refused = (index, entry, why) =>
      `${EXCEPTIONS}: exception ${index} ${exceptionKey(entry)}: no exception is possible for this rule. ${why}`;

    it.each([
      ["it.fails", 'it.fails("known bug", () => {});', "test-fails-todo"],
      ["describe.todo", 'describe.todo("later");', "test-fails-todo"],
      // The key the check printed for them before.
      [
        "it.fails, with the old key",
        'it.fails("known bug", () => {});',
        "test-skip",
      ],
      ["test.todo, with the old key", 'test.todo("later");', "test-skip"],
    ])("%s", (_, line, rule) => {
      const entry = exception({ rule, target: "src/a.test.ts", value: line });
      const result = check({
        files: { "src/a.test.ts": `${line}\n` },
        changed: { "src/a.test.ts": [1] },
        exceptions: file(entry),
      });
      expect(keys(result)).toEqual([
        key("test-fails-todo", "src/a.test.ts", line),
      ]);
      expect(result.allowed).toBe(0);
      expect(result.problems).toEqual([refused(1, entry, FAILS_OR_TODO_RULE)]);
    });

    it("a skipped test, neither its line nor the test skipped at run time", () => {
      const skipped = 'it.skip("flaky", () => {});';
      const lineEntry = exception({
        rule: "test-skip",
        target: "src/a.test.ts",
        value: skipped,
      });
      const runEntry = exception({
        rule: "skipped-test",
        target: "src/a.test.ts",
        value: "flaky",
      });
      const result = check({
        files: { "src/a.test.ts": `${skipped}\n` },
        changed: { "src/a.test.ts": [1] },
        exceptions: file(lineEntry, runEntry),
        testReport: report("flaky"),
        databaseUrl: "mysql://x/app_test",
      });
      expect(keys(result)).toEqual([
        key("test-skip", "src/a.test.ts", skipped),
        key("skipped-test", "src/a.test.ts", "flaky"),
      ]);
      expect(result.allowed).toBe(0);
      expect(result.problems).toEqual([
        refused(1, lineEntry, SKIP_RULE),
        refused(2, runEntry, RULES["skipped-test"].refused),
      ]);
    });

    it("a focused test", () => {
      const only = 'it.only("x", () => {});';
      const entry = exception({
        rule: "test-skip",
        target: "src/a.test.ts",
        value: only,
      });
      const result = check({
        files: { "src/a.test.ts": `${only}\n` },
        exceptions: file(entry),
      });
      expect(keys(result)).toEqual([key("test-skip", "src/a.test.ts", only)]);
      expect(result.problems).toEqual([refused(1, entry, SKIP_RULE)]);
    });

    it("and an entry for one fails even when there is nothing to allow", () => {
      const entry = exception({
        rule: "test-fails-todo",
        target: "src/a.test.ts",
        value: "it.todo(",
      });
      expect(check({ exceptions: file(entry) }).problems).toEqual([
        refused(1, entry, FAILS_OR_TODO_RULE),
      ]);
      expect(
        allows(entry, {
          rule: "test-fails-todo",
          target: "src/a.test.ts",
          value: "it.todo(",
        }),
      ).toBe(false);
    });
  });

  // Final review of #392 (E1): one entry for the "test" or "all-required"
  // job unfroze the whole job, also for what later pull requests changed
  // there. The rules of the frozen jobs now have no exception at all.
  describe("are not possible for the frozen jobs", () => {
    const refused = (index, entry) =>
      `${EXCEPTIONS}: exception ${index} ${exceptionKey(entry)}: no exception is possible for this rule. ${FROZEN_JOB_RULE}`;
    const SHELL = "        shell: bash\n";
    const NO_OP = '        shell: "true {0}"\n';
    const STEPS = [
      "        run: npm run test:coverage\n",
      '        run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80\n',
      '        run: node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json\n',
    ];
    /** `ci` with a no-op shell on the test, changed-lines and gate steps. */
    const noOpShells = (ci) =>
      STEPS.reduce(
        (text, run) => replace(text, `${run}${SHELL}`, `${run}${NO_OP}`),
        ci,
      );
    const DIGEST = PINNED_MYSQL;
    const mysql84 = (ci) => {
      expect(ci).toMatch(DIGEST);
      return ci.replace(DIGEST, "mysql:8.4");
    };
    const testsJob = { rule: "tests-job", target: "definition" };
    const aggregator = { rule: "required-jobs", target: "definition" };
    const STEP =
      "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n";

    it("no-op shells on the test, changed-lines and gate steps, with an entry", () => {
      const result = check({
        head: { ci: noOpShells(CI) },
        exceptions: file(exception(testsJob)),
      });
      expect(keys(result)).toEqual([key("tests-job", "definition")]);
      expect(result.allowed).toBe(0);
      expect(result.problems).toEqual([refused(1, testsJob)]);
    });

    it("an aggregator that counts skipped jobs as passed, with an entry", () => {
      const result = check({
        head: {
          ci: replace(CI, '.result == "success"', '.result != "failure"'),
        },
        exceptions: file(exception(aggregator)),
      });
      expect(keys(result)).toEqual([key("required-jobs", "definition")]);
      expect(result.problems).toEqual([refused(1, aggregator)]);
    });

    it("a floor step removed from ci.yml only, with an entry", () => {
      // An earlier pull request added the step to the job and its canonical
      // copy; this one removes it from the job.
      const floor = withTestJob((job) => `${job}\n${STEP.replace(/\n$/, "")}`);
      const result = check({
        base: {
          ci: replace(
            CI,
            "          path: coverage/\n",
            `          path: coverage/\n${STEP}`,
          ),
        },
        head: { ci: CI },
        canonical: floor,
        baseCanonical: floor,
        exceptions: file(exception(testsJob)),
      });
      expect(keys(result)).toEqual([key("tests-job", "definition")]);
      expect(result.problems).toEqual([refused(1, testsJob)]);
    });

    it("--min lowered in ci.yml only, with a second entry for the --min", () => {
      const min90 = (text) => replace(text, "--min 80", "--min 90");
      const floor = withTestJob(min90);
      const lowered = { rule: "changed-lines-min", target: "--min", value: 80 };
      const result = check({
        base: { ci: min90(CI) },
        head: { ci: CI },
        canonical: floor,
        baseCanonical: floor,
        exceptions: file(exception(testsJob), exception(lowered)),
      });
      expect(keys(result)).toEqual([key("tests-job", "definition")]);
      expect(result.allowed).toBe(1);
      expect(result.problems).toEqual([refused(1, testsJob)]);
    });

    it("a neutral change (another MySQL image), with an entry: its route is an approval, not an exception", () => {
      const result = check({
        head: { ci: mysql84(CI) },
        exceptions: file(exception(testsJob)),
      });
      expect(keys(result)).toEqual([key("tests-job", "definition")]);
      expect(result.problems).toEqual([refused(1, testsJob)]);
      expect(FROZEN_JOB_RULE).toContain(
        "A neutral change to one line of the test or e2e job, such as a new digest of the MySQL image or another Node version, needs a person's approval recorded in .github/ci-job-changes.json, not an exception.",
      );
    });

    it("a later pull request riding on an entry that was merged before", () => {
      const result = check({
        base: { ci: mysql84(CI) },
        head: { ci: noOpShells(mysql84(CI)) },
        exceptions: file(exception(testsJob)),
      });
      expect(keys(result)).toEqual([key("tests-job", "definition")]);
      expect(result.allowed).toBe(0);
      expect(result.problems).toEqual([refused(1, testsJob)]);
    });

    it("the gate steps and a job left out of the needs, with entries", () => {
      const ifLine =
        "        if: ${{ !cancelled() && github.event_name == 'pull_request' }}\n";
      const head = replace(
        replace(CI, "needs: [lint, test, e2e]", "needs: [test, e2e]"),
        `${ifLine}        env:\n          BASE_REF: \${{ github.base_ref }}\n        run: node scripts/check-quality-gates.mjs`,
        `        env:\n          BASE_REF: \${{ github.base_ref }}\n        run: node scripts/check-quality-gates.mjs`,
      );
      const entries = [
        { rule: "quality-gates-step", target: "if" },
        { rule: "required-jobs", target: "lint" },
      ];
      const result = check({
        head: { ci: head },
        exceptions: file(...entries.map((entry) => exception(entry))),
      });
      expect(keys(result)).toEqual(
        expect.arrayContaining([
          key("quality-gates-step", "if"),
          key("required-jobs", "lint"),
        ]),
      );
      expect(result.allowed).toBe(0);
      expect(result.problems).toEqual([
        refused(1, entries[0]),
        refused(2, entries[1]),
      ]);
    });

    it("for every rule of the two jobs", () => {
      for (const rule of [
        "tests-job",
        "changed-lines-step",
        "quality-gates-step",
        "required-jobs",
      ]) {
        expect([rule, RULES[rule].refused]).toEqual([rule, FROZEN_JOB_RULE]);
      }
    });
  });

  describe("are checked like the override approvals", () => {
    const problems = (patch) =>
      check({ head: lowered, exceptions: file(exception(thresholdKey, patch)) })
        .problems;
    const label = `${EXCEPTIONS}: exception 1 ${exceptionKey(thresholdKey)}`;

    it.each([
      ["reason", "too short"],
      ["reason", undefined],
      ["removeWhen", "   short            "],
      ["removeWhen", 42],
    ])("%s %j", (field, value) => {
      expect(problems({ [field]: value })).toEqual([
        `${label}: "${field}" must explain it in at least a sentence.`,
      ]);
    });

    it("reviewBy", () => {
      expect(problems({ reviewBy: day(0) })).toEqual([]);
      expect(problems({ reviewBy: day(MAX_REVIEW_DAYS) })).toEqual([]);
      expect(problems({ reviewBy: day(-1) })).toEqual([
        `${label} expired on ${day(-1)}: check whether tests can replace it now, then remove it or renew it.`,
      ]);
      expect(problems({ reviewBy: day(MAX_REVIEW_DAYS + 1) })).toEqual([
        `${label}: "reviewBy" may be at most a year ahead.`,
      ]);
      for (const reviewBy of ["soon", "2026-13-45", undefined]) {
        expect(problems({ reviewBy })).toEqual([
          `${label}: "reviewBy" must be a date (YYYY-MM-DD).`,
        ]);
      }
    });

    // Code review of #392 (Y5): new Date() rolls 2027-02-30 over to
    // 2027-03-02, which is within a year; no test caught it.
    it("reviewBy must be a real calendar day", () => {
      expect(new Date("2027-02-30").toISOString().slice(0, 10)).toBe(
        "2027-03-02",
      );
      for (const reviewBy of ["2027-02-30", "2026-11-31", "2027-02-29"]) {
        expect([reviewBy, problems({ reviewBy })]).toEqual([
          reviewBy,
          [`${label}: "reviewBy" must be a date (YYYY-MM-DD).`],
        ]);
      }
      expect(problems({ reviewBy: "2027-02-28" })).toEqual([]);
    });

    it("rule, target and value", () => {
      expect(
        check({ exceptions: file(exception({ rule: "nope", target: "" })) })
          .problems,
      ).toEqual([
        `${EXCEPTIONS}: exception 1 {"rule":"nope","target":""}: "rule" must be one of ${Object.keys(RULES).join(", ")}.`,
        `${EXCEPTIONS}: exception 1 {"rule":"nope","target":""}: "target" must name what is allowed.`,
      ]);
      expect(
        check({
          head: lowered,
          exceptions: file(
            exception({ rule: "coverage-threshold", target: "branches" }),
          ),
        }).problems,
      ).toEqual([
        `${EXCEPTIONS}: exception 1 {"rule":"coverage-threshold","target":"branches"}: "value" must give the value the check printed.`,
        `${EXCEPTIONS}: exception 1 {"rule":"coverage-threshold","target":"branches"} no longer applies: what it allows is gone; remove it.`,
      ]);
    });

    it("the file's shape", () => {
      expect(check({ exceptions: { exceptions: {} } }).problems).toEqual([
        `${EXCEPTIONS}: "exceptions" must be a list.`,
      ]);
      expect(check({ exceptions: file("x") }).problems).toEqual([
        `${EXCEPTIONS}: exception 1 must be an object.`,
      ]);
      expect(check({ exceptions: {} })).toEqual({
        violations: [],
        problems: [],
        allowed: 0,
      });
    });
  });

  it("match by rule, target and value", () => {
    const found = { rule: "coverage-threshold", target: "lines", value: 2 };
    expect(allows({ ...found }, found)).toBe(true);
    expect(allows({ ...found, value: 1 }, found)).toBe(false);
    expect(allows({ ...found, target: "branches" }, found)).toBe(false);
    const config = { rule: "vitest-config", target: "vitest.config.ts" };
    expect(allows({ ...config, value: "ignored" }, config)).toBe(true);
    // Never for a rule without exceptions.
    const job = { rule: "tests-job", target: "if" };
    expect(allows({ ...job }, job)).toBe(false);
    expect(
      applyExceptions(null, [found], {
        today: TODAY,
        now: {},
        runtimeChecked: false,
      }).violations,
    ).toEqual([found]);
  });
});

describe("formatResult", () => {
  it("summarises a pass", () => {
    const pass = { violations: [], problems: [], allowed: 0 };
    expect(formatResult(pass, { base: "origin/main" })).toEqual([
      "Quality gates: nothing weakened against origin/main.",
    ]);
    expect(
      formatResult({ ...pass, allowed: 2 }, { base: "main", testReport: {} }),
    ).toEqual([
      "Quality gates: nothing weakened against main (2 by exceptions); no test was skipped.",
    ]);
    expect(
      formatResult({ ...pass, allowed: 1 }, { base: "main", testReport: {} }),
    ).toEqual([
      "Quality gates: nothing weakened against main (1 by exception); no test was skipped.",
    ]);
  });

  it("lists each violation with its exception key, and the problems", () => {
    const lines = formatResult(
      {
        violations: [
          {
            rule: "vitest-config",
            target: "vitest.config.ts",
            message: "another config.",
          },
        ],
        problems: ["an entry expired."],
        allowed: 0,
      },
      { base: "main" },
    );
    expect(lines.slice(0, 5)).toEqual([
      "Quality gate violations:",
      "",
      "  - another config.",
      '    exception key: {"rule":"vitest-config","target":"vitest.config.ts"}',
      "  - an entry expired.",
    ]);
    expect(lines.at(-1)).toContain(
      'See "Test coverage and the test gates" in AGENTS.md',
    );
  });
});

describe("formatResult for rules without exceptions", () => {
  it.each([
    ["test-fails-todo"],
    ["test-skip"],
    ["skipped-test"],
    ["test-mode"],
    ["canonical-copy"],
    ["tests-job"],
    ["changed-lines-step"],
    ["quality-gates-step"],
    ["required-jobs"],
  ])("says that no exception is possible for %s, instead of a key", (rule) => {
    const lines = formatResult(
      {
        violations: [{ rule, target: "x", value: "y", message: "a line." }],
        problems: [],
        allowed: 0,
      },
      { base: "main" },
    );
    expect(lines.slice(0, 4)).toEqual([
      "Quality gate violations:",
      "",
      "  - a line.",
      "    no exception is possible for this rule",
    ]);
    expect(RULES[rule].refused).toEqual(expect.any(String));
  });
});

describe("parseArgs and loadScope", () => {
  it("reads --base and --test-report", () => {
    expect(
      parseArgs(["--base", "origin/main", "--test-report=r.json"]),
    ).toEqual({
      base: "origin/main",
      testReport: "r.json",
    });
  });

  it.each([
    [[], /--base/],
    [["--base"], /needs a value/],
    [["--base", "-x"], /must be a git ref/],
    [["--base", "main", "--nope"], /Unknown argument/],
  ])("rejects %j", (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
    expect(() => parseArgs(argv)).toThrow(message);
  });

  it("evaluates a coverage-scope.mjs text", async () => {
    expect(await loadScope(null)).toBeNull();
    expect(
      await loadScope(
        'const X = "ts";\nexport const coverageInclude = [`src/**/*.${X}`];\nexport const coverageExclude = [];\n',
      ),
    ).toEqual({ coverageInclude: ["src/**/*.ts"], coverageExclude: [] });
    await expect(
      loadScope("export const coverageInclude = [];"),
    ).rejects.toThrow("must export coverageExclude as a list");
  });
});

// --- The command line, on a throwaway git repository ---------------------------

/** What main() says while the base branch has no copy of this check. */
const NOT_COMPARED =
  "Quality gates: main has no scripts/check-quality-gates.mjs yet, so its canonical copies are not compared with the base branch's.";
/** The start of a copy of this check that a test puts on a base branch, with the canonical copies of this one. */
const WITH_CANONICAL = `export const TESTS_JOB_CANONICAL = ${JSON.stringify(TESTS_JOB_CANONICAL)};\nexport const AGGREGATOR_CANONICAL = ${JSON.stringify(AGGREGATOR_CANONICAL)};\n`;

/**
 * The test-modes report for a Vitest JSON report (text): every test runs as
 * written, and those named in `failing` are marked `fails`.
 */
const modesFor = (reportText, failing = []) =>
  JSON.stringify({
    tests: (JSON.parse(reportText).testResults ?? []).flatMap((file) =>
      (file.assertionResults ?? []).map((test) => ({
        file: file.name,
        name: test.fullName,
        mode: "run",
        fails: failing.includes(test.fullName),
      })),
    ),
  });

describe("main", () => {
  let repo;
  let out;
  let err;
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
    // The reporter writes the modes next to the JSON report: here every test
    // runs as written, unless a test writes them itself afterwards.
    if (path === "coverage/r.json") {
      write("coverage/test-modes.json", modesFor(text));
    }
  };
  const run = (argv, options = {}) =>
    main(argv, {
      cwd: repo,
      log: (text) => out.push(text),
      error: (text) => err.push(text),
      now: TODAY,
      env: {},
      // This check as the repository has it, which runs the base's copy.
      self: join(realpathSync(repo), SELF),
      ...options,
    });
  const SCOPE_TEXT =
    'export const coverageInclude = ["src/**/*.ts"];\nexport const coverageExclude = ["**/*.test.*"];\n';

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "quality-gates-"));
    out = [];
    err = [];
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.test");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    write("vitest.config.mts", CONFIG);
    write(".github/workflows/ci.yml", CI);
    write("package.json", PACKAGE_JSON);
    write("scripts/coverage-scope.mjs", SCOPE_TEXT);
    write("src/lib/a.ts", "export const a = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("passes an unchanged branch", async () => {
    expect(await run(["--base", "main"])).toBe(0);
    expect(out).toEqual([
      NOT_COMPARED,
      "Quality gates: nothing weakened against main.",
    ]);
  });

  it("fails on a lowered threshold, committed or not, and an exception allows it", async () => {
    write("vitest.config.mts", CONFIG.replace("lines: 3,", "lines: 2,"));
    expect(await run(["--base", "main"])).toBe(1);
    expect(err).toContain(
      '  - vitest.config.mts: the "lines" coverage threshold drops from 3 to 2.',
    );
    write(
      EXCEPTIONS,
      JSON.stringify({
        exceptions: [
          exception({ rule: "coverage-threshold", target: "lines", value: 2 }),
        ],
      }),
    );
    git("add", ".");
    git("commit", "-q", "-m", "lower");
    out = [];
    expect(await run(["--base", "main"])).toBe(0);
    expect(out).toEqual([
      NOT_COMPARED,
      "Quality gates: nothing weakened against main (1 by exception).",
    ]);
  });

  it("fails a branch that leaves a browser test out", async () => {
    write(
      "playwright.config.ts",
      replace(
        PLAYWRIGHT,
        "  forbidOnly: true,\n",
        '  forbidOnly: true,\n  testIgnore: "**/record-work.spec.ts",\n',
      ),
    );
    expect(await run(["--base", "main"])).toBe(1);
    expect(err.join("\n")).toContain(
      "leaves browser tests out of the run (testIgnore, grep, grepInvert, shard)",
    );
  });

  it("fails a branch that gives the browser tests more retries", async () => {
    write(
      "playwright.config.ts",
      replace(PLAYWRIGHT, "retries: isCI ? 2 : 0", "retries: isCI ? 3 : 0"),
    );
    expect(await run(["--base", "main"])).toBe(1);
    expect(err.join("\n")).toContain(
      "playwright.config.ts: `retries: isCI ? 3 : 0,`",
    );
  });

  it("passes a branch that only adds a browser-test spec file", async () => {
    write(SPEC_PATH, SPEC);
    git("add", ".");
    git("commit", "-q", "-m", "a new browser test");
    expect(await run(["--base", "main"])).toBe(0);
    expect(out).toEqual([
      NOT_COMPARED,
      "Quality gates: nothing weakened against main.",
    ]);
  });

  it("sees new, untracked files", async () => {
    write("src/lib/b.test.ts", 'it.only("x", () => {});\n');
    expect(await run(["--base", "main"])).toBe(1);
    expect(err).toContain(
      `  - src/lib/b.test.ts:1: this skips or focuses tests, so tests stop running: it.only("x", () => {}); ${SKIP_RULE}`,
    );
    expect(err).toContain("    no exception is possible for this rule");
  });

  it("sees changes to the coverage scope", async () => {
    write(
      "scripts/coverage-scope.mjs",
      SCOPE_TEXT.replace('["**/*.test.*"]', '["**/*.test.*", "src/legacy/**"]'),
    );
    expect(await run(["--base", "main"])).toBe(1);
    expect(err.join("\n")).toContain('the new exclude pattern "src/legacy/**"');
  });

  it("checks the test report when asked", async () => {
    write("src/lib/a.test.ts", 'it("a", () => {});\n');
    git("add", ".");
    git("commit", "-q", "-m", "test");
    const report = (status) =>
      JSON.stringify({
        testResults: [
          {
            name: join(repo, "src/lib/a.test.ts"),
            assertionResults: [{ fullName: "a", status }],
          },
        ],
      });
    const database = { TEST_DATABASE_URL: "mysql://x/app_test" };
    write("coverage/r.json", report("passed"));
    expect(
      await run(["--base", "main", "--test-report", "coverage/r.json"], {
        env: database,
      }),
    ).toBe(0);
    expect(out[1]).toBe(
      "Quality gates: nothing weakened against main; no test was skipped.",
    );
    write("coverage/r.json", report("skipped"));
    expect(
      await run(
        ["--base", "main", "--test-report", join(repo, "coverage/r.json")],
        { env: database },
      ),
    ).toBe(1);
    expect(err).toContain(
      '  - src/lib/a.test.ts: "a" was skipped; every test must run, and no exception can allow a skipped one.',
    );
    err = [];
    expect(
      await run(["--base", "main", "--test-report", "missing.json"], {
        env: database,
      }),
    ).toBe(1);
    expect(err.join("\n")).toContain("The Vitest JSON report is missing");
  });

  // Final review of #392 (F1): the gate reads the test-modes report next to
  // the JSON report, and fails without it.
  it("checks the test-modes report next to the test report", async () => {
    write("src/lib/a.test.ts", 'it("a", () => {});\n');
    git("add", ".");
    git("commit", "-q", "-m", "test");
    const database = { env: { TEST_DATABASE_URL: "mysql://x/app_test" } };
    const args = ["--base", "main", "--test-report", "coverage/r.json"];
    write(
      "coverage/r.json",
      JSON.stringify({
        testResults: [
          {
            name: join(repo, "src/lib/a.test.ts"),
            assertionResults: [{ fullName: "a", status: "passed" }],
          },
        ],
      }),
    );
    expect(await run(args, database)).toBe(0);
    write(
      "coverage/test-modes.json",
      modesFor(readFileSync(join(repo, "coverage/r.json"), "utf8"), ["a"]),
    );
    expect(await run(args, database)).toBe(1);
    expect(err).toContain(
      `  - src/lib/a.test.ts: "a" is marked \`fails\`, so it passes while it fails. ${TEST_MODE_RULE}`,
    );
    rmSync(join(repo, "coverage/test-modes.json"));
    err = [];
    expect(await run(args, database)).toBe(1);
    expect(err.join("\n")).toContain("The report of the tests' modes");
  });

  it("fails with a test report but without TEST_DATABASE_URL", async () => {
    write("coverage/r.json", JSON.stringify({ testResults: [] }));
    expect(
      await run(["--base", "main", "--test-report", "coverage/r.json"], {
        env: { TEST_DATABASE_URL: "" },
      }),
    ).toBe(1);
    expect(err.join("\n")).toContain(
      "TEST_DATABASE_URL is not set where this check runs",
    );
  });

  describe("when tests are taken out of the run", () => {
    // The base runs both test files.
    const both = () =>
      JSON.stringify({
        testResults: ["src/lib/a.test.ts", "tests/db/b.test.ts"]
          .filter((path) => existsSync(join(repo, path)))
          .map((path) => ({
            name: join(repo, path),
            assertionResults: [{ fullName: path, status: "passed" }],
          })),
      });
    const onlyA = () =>
      JSON.stringify({
        testResults: [
          {
            name: join(repo, "src/lib/a.test.ts"),
            assertionResults: [{ fullName: "a", status: "passed" }],
          },
        ],
      });
    const args = ["--base", "main", "--test-report", "coverage/r.json"];
    const database = { env: { TEST_DATABASE_URL: "mysql://x/app_test" } };

    beforeEach(() => {
      git("checkout", "-q", "main");
      write(
        "vitest.config.mts",
        CONFIG.replace(
          "  test: {\n",
          '  test: {\n    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],\n',
        ),
      );
      write("src/lib/a.test.ts", 'it("a", () => {});\n');
      write("tests/db/b.test.ts", 'it("b", () => {});\n');
      git("add", ".");
      git("commit", "-q", "-m", "tests");
      git("checkout", "-q", "feature");
      git("merge", "-q", "main");
    });

    it("passes while every test file runs", async () => {
      write("coverage/r.json", both());
      expect(await run(args, database)).toBe(0);
    });

    it("fails when an exclude drops the database tests", async () => {
      write(
        "vitest.config.mts",
        readFileSync(join(repo, "vitest.config.mts"), "utf8").replace(
          '"tests/**/*.test.ts"],\n',
          '"tests/**/*.test.ts"],\n    exclude: ["tests/db/**"],\n',
        ),
      );
      write("coverage/r.json", onlyA());
      expect(await run(args, database)).toBe(1);
      expect(err).toContain(
        "  - tests/db/b.test.ts: this test file did not run, so its tests cannot catch anything. Vitest no longer selects it: check include, exclude and projects in vitest.config.mts.",
      );
    });

    it("fails when the include no longer selects them", async () => {
      write(
        "vitest.config.mts",
        readFileSync(join(repo, "vitest.config.mts"), "utf8").replace(
          ', "tests/**/*.test.ts"]',
          "]",
        ),
      );
      write("coverage/r.json", onlyA());
      expect(await run(args, database)).toBe(1);
      expect(err.join("\n")).toContain(
        "tests/db/b.test.ts: this test file did not run",
      );
    });

    it("fails on a second config that Vitest would load first", async () => {
      write(
        "vitest.config.ts",
        'export default { test: { include: ["src/lib/a.test.ts"] } };\n',
      );
      write("coverage/r.json", onlyA());
      expect(await run(args, database)).toBe(1);
      expect(err.join("\n")).toContain(
        "vitest.config.ts: another Vitest config.",
      );
      expect(err.join("\n")).toContain(
        "tests/db/b.test.ts: this test file did not run",
      );
      // Also without a report, as soon as the file is there.
      err = [];
      expect(await run(["--base", "main"])).toBe(1);
      expect(err.join("\n")).toContain(
        "vitest.config.ts: another Vitest config.",
      );
    });
  });

  // Code review of #392 (O2): pull request A merges one coverage hint with
  // an entry; pull request B adds a second one without an entry and passed.
  it("counts every line, also those of an earlier pull request", async () => {
    const path = "src/lib/a.ts";
    const text = "/* v8 ignore next */\nexport const a = 1;\n";
    git("checkout", "-q", "main");
    write(path, text);
    write(
      EXCEPTIONS,
      JSON.stringify({
        exceptions: [
          exception({
            rule: "coverage-hint",
            target: path,
            value: "/* v8 ignore next */",
          }),
        ],
      }),
    );
    git("add", ".");
    git("commit", "-q", "-m", "pull request A");
    git("checkout", "-q", "feature");
    git("merge", "-q", "main");
    expect(await run(["--base", "main"])).toBe(0);
    expect(out).toEqual([
      NOT_COMPARED,
      "Quality gates: nothing weakened against main (1 by exception).",
    ]);
    // Pull request B: one more identical line, no new entry.
    write(path, `${text}/* v8 ignore next */\nexport const b = 2;\n`);
    git("commit", "-q", "-am", "pull request B");
    out = [];
    expect(await run(["--base", "main"])).toBe(1);
    const line = text.split("\n").length;
    expect(err.join("\n")).toContain(`  - ${path}:${line}: `);
    expect(err.join("\n")).not.toContain(`  - ${path}:1: `);
  });

  // The decision: `.fails` never, not even with an entry. Before, pull
  // request A could merge a known-bug test with an entry.
  it("refuses an it.fails test with an entry", async () => {
    const path = "src/lib/a.test.ts";
    const line = 'it.fails("bug 1", () => {';
    write(path, `${line}\n  expect(1).toBe(2);\n});\n`);
    write(
      EXCEPTIONS,
      JSON.stringify({
        exceptions: [
          exception({ rule: "test-skip", target: path, value: line }),
        ],
      }),
    );
    expect(await run(["--base", "main"])).toBe(1);
    expect(err).toContain(
      `  - ${path}:1: this marks a test as failing or to do: ${line} ${FAILS_OR_TODO_RULE}`,
    );
    expect(err.join("\n")).toContain(
      `exception 1 {"rule":"test-skip","target":"${path}","value":${JSON.stringify(line)}}: no exception is possible for this rule. ${FAILS_OR_TODO_RULE}`,
    );
  });

  // Code review of #392 (Y4): `git mv x.test.ts x.ts` took the file out of
  // the run, and neither check noticed.
  describe("when a test file is renamed to something else", () => {
    const args = ["--base", "main", "--test-report", "coverage/r.json"];
    const database = { env: { TEST_DATABASE_URL: "mysql://x/app_test" } };
    const report = () =>
      JSON.stringify({
        testResults: [
          {
            name: join(repo, "src/lib/a.test.ts"),
            assertionResults: [{ fullName: "a", status: "passed" }],
          },
        ],
      });

    beforeEach(() => {
      git("checkout", "-q", "main");
      write("src/lib/a.test.ts", 'it("a", () => {});\n');
      write(
        "tests/db/b.test.ts",
        'it("b", () => {\n  expect(1).toBe(1);\n});\n',
      );
      git("add", ".");
      git("commit", "-q", "-m", "tests");
      git("checkout", "-q", "feature");
      git("merge", "-q", "main");
      git("mv", "tests/db/b.test.ts", "tests/db/b.ts");
      write("coverage/r.json", report());
    });

    it("fails, staged or committed", async () => {
      expect(await run(args, database)).toBe(1);
      expect(err).toContain(
        "  - tests/db/b.test.ts: renamed to tests/db/b.ts, which is not a test file's name or place, so its tests no longer run. Keep a test file's name (x.test.ts) below src/ or tests/, or where the include of vitest.config.mts selects it.",
      );
      git("commit", "-q", "-m", "rename");
      err = [];
      expect(await run(["--base", "main"])).toBe(1);
      expect(err.join("\n")).toContain("tests/db/b.test.ts: renamed to");
    });

    it("passes with an exception", async () => {
      write(
        EXCEPTIONS,
        JSON.stringify({
          exceptions: [
            exception({
              rule: "test-file-renamed",
              target: "tests/db/b.test.ts",
              value: "tests/db/b.ts",
            }),
          ],
        }),
      );
      expect(await run(args, database)).toBe(0);
    });
  });

  // Code review of #392 (Y3): a committed file snapshot failed CI as a test
  // file that did not run.
  it("does not count snapshots and fixtures named like tests as test files", async () => {
    write("src/lib/a.test.ts", 'it("a", () => {});\n');
    write("src/lib/__snapshots__/a.test.ts.snap", "exports[`a 1`] = `1`;\n");
    write("tests/fixtures/x.test.json", "{}\n");
    git("add", ".");
    git("commit", "-q", "-m", "snapshot");
    write(
      "coverage/r.json",
      JSON.stringify({
        testResults: [
          {
            name: join(repo, "src/lib/a.test.ts"),
            assertionResults: [{ fullName: "a", status: "passed" }],
          },
        ],
      }),
    );
    expect(
      await run(["--base", "main", "--test-report", "coverage/r.json"], {
        env: { TEST_DATABASE_URL: "mysql://x/app_test" },
      }),
    ).toBe(0);
  });

  // Code review of #392 (N1), on the command line.
  it("fails when the test job's steps get a no-op shell, and passes a comment", async () => {
    write(
      ".github/workflows/ci.yml",
      CI.replaceAll("        shell: bash\n", '        shell: "true {0}"\n'),
    );
    expect(await run(["--base", "main"])).toBe(1);
    expect(err.join("\n")).toContain(
      'the "test" job differs from its canonical copy',
    );
    write(
      ".github/workflows/ci.yml",
      CI.replace("    steps:\n", "    # Every step.\n    steps:\n"),
    );
    out = [];
    expect(await run(["--base", "main"])).toBe(0);
  });

  describe("runs the base branch's copies of the checks in CI", () => {
    const args = ["--base", "main", "--test-report", "coverage/r.json"];
    const database = { TEST_DATABASE_URL: "mysql://x/app_test" };
    const PRINT_ARGS = 'console.log(process.argv.slice(2).join(" "));\n';
    // What the base's real copy of the changed-lines gate prints when this
    // branch changes no line it covers. It always prints its report: before
    // its entry-point fix it did not run at all when started from macOS's
    // temp folder (a link), so these tests expected nothing there, and failed
    // on the Linux runner (CI run 50413735086).
    const gateReport = (min) =>
      `Changed-lines coverage against main (minimum ${min}%)\nCounted: the innermost statement or function and the branches around each changed line and each place where lines were deleted; for a place between statements also the statement a test had to reach for it, when that did not run.\n\nNo coverable lines changed.\n\nPASSED: no coverable changed lines.`;
    const real = (name) => readFileSync(join(REPO, "scripts", name), "utf8");
    const commitBaseCopies = (gates, changed = PRINT_ARGS) => {
      git("checkout", "-q", "main");
      // A stand-in for the check also has the canonical copies, which this
      // branch's copy reads from it.
      write(
        "scripts/check-quality-gates.mjs",
        gates.includes("export const TESTS_JOB_CANONICAL")
          ? gates
          : `${WITH_CANONICAL}${gates}`,
      );
      write("scripts/check-changed-coverage.mjs", changed);
      // What counts as stricter, which this check imports.
      write(
        "scripts/check-dependency-policy.mjs",
        real("check-dependency-policy.mjs"),
      );
      git("add", ".");
      git("commit", "-q", "-m", "base checks");
      git("checkout", "-q", "feature");
      git("merge", "-q", "main");
    };

    beforeEach(() => {
      write("coverage/r.json", JSON.stringify({ testResults: [] }));
    });

    it("says so when the base has no copies yet", async () => {
      expect(await run(args, { env: database })).toBe(0);
      expect(out).toEqual([
        NOT_COMPARED,
        "Quality gates: nothing weakened against main; no test was skipped.",
        "Quality gates: main has no scripts/check-quality-gates.mjs yet, so only this branch's copy of the checks ran.",
      ]);
    });

    it("fails when the base's copy of this check fails, and shows its output", async () => {
      commitBaseCopies(
        'console.error("base copy: " + process.argv.slice(2).join(" "));\nprocess.exitCode = 1;\n',
      );
      // This branch loosens its own copy.
      write("scripts/check-quality-gates.mjs", "// looser\n");
      expect(await run(args, { env: database })).toBe(1);
      expect(err).toEqual([
        "Quality gates: the copy of scripts/check-quality-gates.mjs on main fails (exit 1):",
        "base copy: --base main --test-report coverage/r.json",
      ]);
      expect(out.slice(1)).toEqual([
        "Quality gates: the copy of scripts/check-changed-coverage.mjs on main passes:",
        "--base main --min 80",
      ]);
    });

    it("fails when the base's copy of the changed-lines gate fails, with the head's --min", () => {
      commitBaseCopies("// passes\n", `${PRINT_ARGS}process.exitCode = 3;\n`);
      // This branch loosens its own copy, and raises --min with its canonical
      // copy (which only makes the test job stricter, so this branch's copy
      // passes); it runs as a command, so that its canonical copy counts.
      const minLine = '--base "origin/$BASE_REF" --min 80\n        shell: bash';
      write(
        "scripts/check-changed-coverage.mjs",
        `${real("check-changed-coverage.mjs")}// looser\n`,
      );
      write(
        "scripts/check-quality-gates.mjs",
        replace(
          real("check-quality-gates.mjs"),
          minLine,
          minLine.replace("--min 80", "--min 85"),
        ),
      );
      write(".github/workflows/ci.yml", CI.replace("--min 80", "--min 85"));
      const result = spawnSync(process.execPath, [SELF, ...args], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, ...database },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toBe(
        "Quality gates: the copy of scripts/check-changed-coverage.mjs on main fails (exit 3):\n--base main --min 85\n",
      );
      expect(result.stdout).toBe(
        "Quality gates: nothing weakened against main; no test was skipped.\nQuality gates: the copy of scripts/check-quality-gates.mjs on main passes.\n",
      );
    });

    // Rule 4 with the real copies on both branches, run as CI runs them: a
    // stricter job passes in one pull request when its canonical copy
    // changes with it, on this branch's copy and on the base's, and is then
    // the floor for the next pull request.
    describe("with the real copies on both branches, as a command", () => {
      const STEP =
        "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n";
      const UPLOAD_END = "          path: coverage/\n";
      /** ci.yml with --min 85 and a check step at the end of both jobs. */
      const stricterCi = `${replace(
        replace(CI, "--min 80", "--min 85"),
        UPLOAD_END,
        `${UPLOAD_END}${STEP}`,
      )}${STEP}`;
      const MIN_LINE =
        '--base "origin/$BASE_REF" --min 80\n        shell: bash';
      const TEST_END = "          path: coverage/`;";
      const AGGREGATOR_END = '          echo "Every required job succeeded."`;';
      /** This check with the same change to its canonical copies. */
      const stricterScript = () => {
        const text = real("check-quality-gates.mjs");
        for (const part of [MIN_LINE, TEST_END, AGGREGATOR_END]) {
          expect(text.split(part)).toHaveLength(2);
        }
        return text
          .replace(MIN_LINE, MIN_LINE.replace("--min 80", "--min 85"))
          .replace(TEST_END, TEST_END.replace("`;", `\n${STEP.trimEnd()}\`;`))
          .replace(
            AGGREGATOR_END,
            AGGREGATOR_END.replace("`;", `\n${STEP.trimEnd()}\`;`),
          );
      };
      /** This branch's copy, run from the repository as CI runs it. */
      const command = () =>
        spawnSync(process.execPath, [SELF, ...args], {
          cwd: repo,
          encoding: "utf8",
          env: { ...process.env, ...database },
        });
      const notInCopy = (id) =>
        `the "${id}" job is stricter than its canonical copy in scripts/check-quality-gates.mjs`;
      const floor = (id) =>
        `scripts/check-quality-gates.mjs: the canonical copy of the "${id}" job is neither the same as on main nor only stricter`;

      beforeEach(() => {
        write("coverage/coverage-final.json", "{}");
      });

      it("passes a stricter job in one pull request, with its canonical copies changed, on both copies", () => {
        commitBaseCopies(
          real("check-quality-gates.mjs"),
          real("check-changed-coverage.mjs"),
        );
        write("scripts/check-quality-gates.mjs", stricterScript());
        write(".github/workflows/ci.yml", stricterCi);
        const result = command();
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
        expect(result.stdout).toBe(
          [
            "Quality gates: nothing weakened against main; no test was skipped.",
            "Quality gates: the copy of scripts/check-quality-gates.mjs on main passes:",
            "Quality gates: nothing weakened against main; no test was skipped.",
            "Quality gates: the copy of scripts/check-changed-coverage.mjs on main passes:",
            gateReport(85),
            "",
          ].join("\n"),
        );
      });

      // The gap: this passed before, and nothing protected the stricter job.
      it("fails a stricter job without the same change to its canonical copies, though the base's copy lets it pass", () => {
        commitBaseCopies(
          real("check-quality-gates.mjs"),
          real("check-changed-coverage.mjs"),
        );
        write(
          "scripts/check-quality-gates.mjs",
          `${real("check-quality-gates.mjs")}// changed\n`,
        );
        write(".github/workflows/ci.yml", stricterCi);
        const result = command();
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(notInCopy("test"));
        expect(result.stderr).toContain(notInCopy("all-required"));
        expect(result.stdout).toContain(
          "Quality gates: the copy of scripts/check-quality-gates.mjs on main passes:",
        );
      });

      describe("after a pull request made both jobs stricter", () => {
        beforeEach(() => {
          git("checkout", "-q", "main");
          write("scripts/check-quality-gates.mjs", stricterScript());
          write(
            "scripts/check-changed-coverage.mjs",
            real("check-changed-coverage.mjs"),
          );
          write(
            "scripts/check-dependency-policy.mjs",
            real("check-dependency-policy.mjs"),
          );
          write(".github/workflows/ci.yml", stricterCi);
          git("add", ".");
          git("commit", "-q", "-m", "pull request A: stricter jobs");
          git("checkout", "-q", "feature");
          git("merge", "-q", "main");
        });

        it("passes the next pull request", () => {
          write(
            "scripts/check-quality-gates.mjs",
            `${stricterScript()}// changed\n`,
          );
          expect(command()).toMatchObject({ status: 0, stderr: "" });
        });

        // Each of these passed before: the check compared only with its own
        // canonical copy, and the base's copy too lets a job pass that is
        // the same as its canonical copy or stricter.
        it("fails a later pull request that removes the added steps and lowers --min, also in the canonical copies", () => {
          write(
            "scripts/check-quality-gates.mjs",
            real("check-quality-gates.mjs"),
          );
          write(".github/workflows/ci.yml", CI);
          const result = command();
          expect(result.status).toBe(1);
          expect(result.stderr).toContain(floor("test"));
          expect(result.stderr).toContain(floor("all-required"));
          // The base's copy, whose canonical copies have them, fails too.
          expect(result.stderr).toContain(
            "Quality gates: the copy of scripts/check-quality-gates.mjs on main fails (exit 1):",
          );
        });

        it("fails a later pull request that removes an added step from the job only", () => {
          write(
            "scripts/check-quality-gates.mjs",
            `${stricterScript()}// changed\n`,
          );
          write(
            ".github/workflows/ci.yml",
            `${stricterCi.slice(0, -STEP.length)}`,
          );
          const result = command();
          expect(result.status).toBe(1);
          expect(result.stderr).toContain(
            'the "all-required" job differs from its canonical copy',
          );
        });
      });

      it("fails a canonical copy changed in a way that is not stricter, with the job", () => {
        commitBaseCopies(
          real("check-quality-gates.mjs"),
          real("check-changed-coverage.mjs"),
        );
        const digest = PINNED_MYSQL;
        expect(real("check-quality-gates.mjs")).toMatch(digest);
        write(
          "scripts/check-quality-gates.mjs",
          real("check-quality-gates.mjs").replace(digest, "mysql:8.4"),
        );
        write(".github/workflows/ci.yml", CI.replace(digest, "mysql:8.4"));
        const result = command();
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(
          `  - ${floor("test")}: expected \`image: ${real("check-quality-gates.mjs").match(PINNED_MYSQL)[0]}\``,
        );
        expect(result.stderr).toContain("found `image: mysql:8.4`");
        expect(result.stderr).toContain(
          "Quality gates: the copy of scripts/check-quality-gates.mjs on main fails (exit 1):",
        );
        // Both copies name the approval that would allow it.
        expect(
          result.stderr.split(
            `A person may approve this change: record it in ${CI_JOB_CHANGES} ({ "job": "test", "change": { "from": "image: ${real("check-quality-gates.mjs").match(PINNED_MYSQL)[0]}"`,
          ),
        ).toHaveLength(3);
      });

      describe("a neutral change with a person's approval", () => {
        const DIGEST = PINNED_MYSQL;
        const NEW = `mysql:8.4@sha256:${"ab".repeat(32)}`;
        // The real copy's canonical test job comes first, as in CI.
        const ENTRY = {
          job: "test",
          change: {
            from: `image: ${real("check-quality-gates.mjs").match(DIGEST)[0]}`,
            to: `image: ${NEW}`,
          },
          reason:
            "Production runs MySQL 8.4, so the database tests should too.",
          approvedBy: "@code-owner",
          approvedOn: "2026-06-01",
        };
        const approvalsFile = (...entries) =>
          `${JSON.stringify({ $comment: "x", changes: entries }, null, 2)}\n`;
        /** This check with the test job's MySQL image changed in its canonical copy. */
        const changedScript = () =>
          real("check-quality-gates.mjs").replace(DIGEST, NEW);
        const PASSED =
          "Quality gates: nothing weakened against main; 1 line of a frozen job changed with the approval in .github/ci-job-changes.json; no test was skipped.";

        it("passes on both copies once the base's copy has the route", () => {
          commitBaseCopies(
            real("check-quality-gates.mjs"),
            real("check-changed-coverage.mjs"),
          );
          write("scripts/check-quality-gates.mjs", changedScript());
          write(".github/workflows/ci.yml", CI.replace(DIGEST, NEW));
          write(CI_JOB_CHANGES, approvalsFile(ENTRY));
          const result = command();
          expect(result.stderr).toBe("");
          expect(result.status).toBe(0);
          // This branch's copy, and the base's, each with the approval.
          expect(
            result.stdout.split("\n").filter((line) => line === PASSED),
          ).toHaveLength(2);
          expect(result.stdout).toContain(
            "Quality gates: the copy of scripts/check-quality-gates.mjs on main passes:",
          );
        });

        describe("after it is merged", () => {
          beforeEach(() => {
            git("checkout", "-q", "main");
            write("scripts/check-quality-gates.mjs", changedScript());
            write(
              "scripts/check-changed-coverage.mjs",
              real("check-changed-coverage.mjs"),
            );
            write(
              "scripts/check-dependency-policy.mjs",
              real("check-dependency-policy.mjs"),
            );
            write(".github/workflows/ci.yml", CI.replace(DIGEST, NEW));
            write(CI_JOB_CHANGES, approvalsFile(ENTRY));
            git("add", ".");
            git("commit", "-q", "-m", "pull request B: MySQL 8.4, approved");
            git("checkout", "-q", "feature");
            git("merge", "-q", "main");
            // A later change to this check, so that the base's copy runs.
            write(
              "scripts/check-quality-gates.mjs",
              `${changedScript()}// changed\n`,
            );
          });

          it("passes the next pull request, which keeps the record", () => {
            const result = command();
            expect(result).toMatchObject({ status: 0, stderr: "" });
            expect(result.stdout).not.toContain("approval in");
          });

          it("fails a later pull request that drops the record while the job keeps the line, on both copies", () => {
            write(CI_JOB_CHANGES, approvalsFile());
            const result = command();
            expect(result.status).toBe(1);
            expect(
              result.stderr
                .split("\n")
                .filter((line) =>
                  line.includes(
                    `of the base branch is gone or changed, while the "test" job still has \`image: ${NEW}\``,
                  ),
                ),
            ).toHaveLength(2);
          });

          it("fails a later pull request that undoes the change with the old record, on both copies", () => {
            write(
              "scripts/check-quality-gates.mjs",
              `${real("check-quality-gates.mjs")}// changed\n`,
            );
            write(".github/workflows/ci.yml", CI);
            const result = command();
            expect(result.status).toBe(1);
            expect(result.stderr).toContain(
              `the canonical copy of the "test" job is neither the same as on main nor only stricter: expected \`image: ${NEW}\``,
            );
            expect(result.stderr).toContain(
              `the "test" job differs from its canonical copy in scripts/check-quality-gates.mjs: expected \`image: ${NEW}\``,
            );
            expect(
              result.stderr
                .split("\n")
                .filter((line) => line.includes("no longer applies")),
            ).toHaveLength(2);
          });
        });
      });

      it("fails a lower --min on both copies", () => {
        commitBaseCopies(
          real("check-quality-gates.mjs"),
          real("check-changed-coverage.mjs"),
        );
        write(
          "scripts/check-quality-gates.mjs",
          `${real("check-quality-gates.mjs")}// changed\n`,
        );
        write(".github/workflows/ci.yml", CI.replace("--min 80", "--min 75"));
        const result = command();
        expect(result.status).toBe(1);
        expect(
          result.stderr
            .split("\n")
            .filter((line) => line.includes("drops from --min 80")),
        ).toHaveLength(2);
      });
    });

    it("runs once when the copies are the same", async () => {
      commitBaseCopies("process.exitCode = 1;\n");
      expect(await run(args, { env: database })).toBe(0);
      expect(out.at(-1)).toBe(
        "Quality gates: the checks on main are the same as this branch's; they ran once.",
      );
    });

    // Code review of #392 (Y1): QUALITY_GATES_BASE_COPY=1 in the gate step's
    // env, which no check read, turned the base's copy off.
    it("cannot be turned off from the environment", async () => {
      commitBaseCopies("process.exitCode = 1;\n");
      write("scripts/check-quality-gates.mjs", "// looser\n");
      expect(
        await run(args, {
          env: { ...database, QUALITY_GATES_BASE_COPY: "1" },
        }),
      ).toBe(1);
      expect(err).toEqual([
        "Quality gates: the copy of scripts/check-quality-gates.mjs on main fails (exit 1).",
      ]);
    });

    it("runs them only from the repository's own copy, not from the base's", async () => {
      commitBaseCopies("process.exitCode = 1;\n");
      write("scripts/check-quality-gates.mjs", "// changed\n");
      expect(
        await run(args, {
          env: database,
          self: join(repo, "elsewhere/check-quality-gates.mjs"),
        }),
      ).toBe(0);
      expect(out).toEqual([
        "Quality gates: nothing weakened against main; no test was skipped.",
      ]);
    });

    it("runs the base's real copy, which does not run its own base's copy", async () => {
      commitBaseCopies(
        real("check-quality-gates.mjs"),
        real("check-changed-coverage.mjs"),
      );
      write(
        "scripts/check-quality-gates.mjs",
        `${real("check-quality-gates.mjs")}// changed\n`,
      );
      write("coverage/coverage-final.json", "{}");
      expect(await run(args, { env: database })).toBe(0);
      // The base's copy reports once, and says nothing about a base of its
      // own (it would start itself again and again).
      expect(out).toEqual([
        "Quality gates: nothing weakened against main; no test was skipped.",
        "Quality gates: the copy of scripts/check-quality-gates.mjs on main passes:",
        "Quality gates: nothing weakened against main; no test was skipped.",
        "Quality gates: the copy of scripts/check-changed-coverage.mjs on main passes:",
        gateReport(80),
      ]);
      expect(err).toEqual([]);
    });

    it("does not run them without a test report (a local run)", async () => {
      commitBaseCopies("process.exitCode = 1;\n");
      write("scripts/check-quality-gates.mjs", "// changed\n");
      expect(await run(["--base", "main"])).toBe(0);
    });
  });

  it("reads the base's canonical copies, and stops when its copy of this check cannot be loaded", async () => {
    const scripts = (name) => readFileSync(join(REPO, "scripts", name), "utf8");
    expect(baseCanonicalCopies(repo, "main")).toBeNull();
    git("checkout", "-q", "main");
    write(
      "scripts/check-quality-gates.mjs",
      scripts("check-quality-gates.mjs"),
    );
    write(
      "scripts/check-dependency-policy.mjs",
      scripts("check-dependency-policy.mjs"),
    );
    git("add", ".");
    git("commit", "-q", "-m", "the check");
    expect(baseCanonicalCopies(repo, "main")).toEqual(CANONICAL_JOBS);
    write("scripts/check-quality-gates.mjs", "export const X = (;\n");
    git("commit", "-q", "-am", "a broken check");
    git("checkout", "-q", "feature");
    git("merge", "-q", "main");
    expect(await run(["--base", "main"])).toBe(2);
    expect(err.join("\n")).toMatch(
      /^Could not read the canonical copies of scripts\/check-quality-gates\.mjs on main: scripts\/check-quality-gates\.mjs on [0-9a-f]+ could not be loaded: .*SyntaxError/s,
    );
  });

  it("stops on bad arguments, an unknown base or a broken exceptions file", async () => {
    expect(await run(["--min", "1"])).toBe(2);
    expect(err.join("\n")).toContain("Usage:");
    expect(await run(["--base", "no-such-branch"])).toBe(2);
    expect(err.join("\n")).toContain("Could not compare with no-such-branch");
    write(EXCEPTIONS, "{");
    expect(await run(["--base", "main"])).toBe(2);
    expect(err.join("\n")).toContain(`${EXCEPTIONS} is not valid JSON`);
  });

  it("reads the approvals of neutral changes now and on the base, and stops when one is broken", async () => {
    const entry = {
      job: "test",
      change: { from: "name: Tests", to: "name: Unit tests" },
      reason: "The checks list should say which tests these are.",
      approvedBy: "@code-owner",
      approvedOn: "2026-06-01",
    };
    const label = `${CI_JOB_CHANGES}: change 1 ${JSON.stringify({ job: "test", from: "name: Tests", to: "name: Unit tests" })}`;
    // An entry the base does not have, for a change there is not: it fails.
    write(CI_JOB_CHANGES, JSON.stringify({ changes: [entry] }));
    expect(await run(["--base", "main"])).toBe(1);
    expect(err).toContain(
      `  - ${label} approves no change: no line of the "test" job differs from the base branch's canonical copy in exactly this way. "from" and "to" must be the lines this check prints (expected and found), and an approval is for the pull request that makes the change.`,
    );
    // The base has it: a record of an earlier pull request, kept while the
    // job has its line (here it has not, so it fails too).
    git("add", ".");
    git("commit", "-q", "-m", "an approval");
    git("checkout", "-q", "main");
    git("merge", "-q", "feature");
    git("checkout", "-q", "feature");
    err = [];
    expect(await run(["--base", "main"])).toBe(1);
    expect(err).toContain(
      `  - ${label} no longer applies: the "test" job no longer has \`name: Unit tests\`. Remove it in the pull request that replaces that line.`,
    );
    write(CI_JOB_CHANGES, "{");
    err = [];
    expect(await run(["--base", "main"])).toBe(2);
    expect(err).toEqual([
      `${CI_JOB_CHANGES} is not valid JSON: ${(() => {
        try {
          JSON.parse("{");
        } catch (e) {
          return e.message;
        }
      })()}`,
    ]);
    git("commit", "-q", "-am", "a broken file");
    git("checkout", "-q", "main");
    git("merge", "-q", "feature");
    git("checkout", "-q", "feature");
    write(CI_JOB_CHANGES, JSON.stringify({ changes: [] }));
    err = [];
    expect(await run(["--base", "main"])).toBe(2);
    expect(err.join("\n")).toContain(
      `${CI_JOB_CHANGES} on main is not valid JSON`,
    );
  });

  it("runs as a command", () => {
    write(
      "vitest.config.mts",
      CONFIG.replace("functions: 1,", "functions: 0,"),
    );
    const result = spawnSync(process.execPath, [SCRIPT, "--base", "main"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'the "functions" coverage threshold drops from 1 to 0.',
    );
    write("vitest.config.mts", CONFIG);
    expect(
      spawnSync(process.execPath, [SCRIPT, "--base", "main"], {
        cwd: repo,
        encoding: "utf8",
      }),
    ).toMatchObject({
      status: 0,
      stdout: "Quality gates: nothing weakened against main.\n",
    });
  });

  it("does nothing when imported", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)});`,
      ],
      { cwd: repo, encoding: "utf8" },
    );
    expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });
});
