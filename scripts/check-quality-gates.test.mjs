import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createScopeMatcher } from "./check-changed-coverage.mjs";
import {
  AGGREGATOR_CANONICAL,
  aggregatorDifference,
  aggregatorViolations,
  allows,
  allowsAtRunTime,
  applyExceptions,
  BASE_COPY_ENV,
  blankLiterals,
  changedLinesMin,
  checkQualityGates,
  coverageSection,
  EXCEPTIONS,
  exceptionKey,
  formatResult,
  hasIgnoreHint,
  hasSkip,
  isCodeFile,
  isOtherVitestConfig,
  isTestFile,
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
  REQUIRED_TEST_GLOBS,
  RULES,
  scopeSourceViolations,
  scopeViolations,
  skippedTestViolations,
  testIncludePatterns,
  testScriptOf,
  testSelection,
  testSelectionGlobs,
  testScriptViolations,
  testsJobViolations,
  thresholdsOf,
  thresholdViolations,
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

const CI = `name: CI

on:
  pull_request:

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: npm run lint

  test:
    name: Tests
    runs-on: ubuntu-latest
    env:
      TEST_DATABASE_URL: mysql://root:x@127.0.0.1:3306/app_test
    steps:
      - name: Checkout repository
        uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - name: Run tests with coverage
        run: npm run test:coverage

      # The lines a pull request changes.
      - name: Check coverage of changed lines
        if: \${{ !cancelled() && github.event_name == 'pull_request' }}
        env:
          BASE_REF: \${{ github.base_ref }}
        run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80

      - name: Check that the test gates are not weakened
        if: \${{ !cancelled() && github.event_name == 'pull_request' }}
        env:
          BASE_REF: \${{ github.base_ref }}
        run: node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json

  # Required by branch protection.
  all-required:
    name: All required CI passed
    if: always()
    needs: [lint, test]
    runs-on: ubuntu-latest

    steps:
      - name: Check that every job succeeded
        env:
          NEEDS: \${{ toJSON(needs) }}
        run: |
          set -euo pipefail
          echo "$NEEDS" | jq -r 'to_entries[] | "\\(.key): \\(.value.result)"'
          if ! echo "$NEEDS" | jq -e 'length > 0 and all(.[]; .result == "success")' > /dev/null; then
            echo "::error::Not every required job succeeded (see above)."
            exit 1
          fi
          echo "Every required job succeeded."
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

/**
 * checkQualityGates() for a base and a head that differ by `head` (and
 * `base`). `files`: the head's files by path; `changed`: the added lines per
 * path (all lines of a file when `true`).
 */
function check({
  base = {},
  head = {},
  files = {},
  changed = {},
  exceptions = null,
  testReport,
  databaseUrl,
  testFiles,
  repoFiles,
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
    testFiles,
    files: repoFiles,
    repoRoot: "/repo",
    databaseUrl,
  });
}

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
  const code = (line) => hasSkip(blankLiterals(line));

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
    [
      "export const describeDb = describe.skipIf(!process.env.TEST_DATABASE_URL);",
    ],
    ["const itDb = it.runIf(process.env.TEST_DATABASE_URL);"],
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
    expect([...jobs.keys()]).toEqual(["lint", "test", "all-required"]);
    const steps = jobSteps(jobs.get("test"));
    expect(steps.map((step) => step.get("name"))).toEqual([
      "Checkout repository",
      "Run tests with coverage",
      "Check coverage of changed lines",
      "Check that the test gates are not weakened",
    ]);
    expect(steps[2].env("BASE_REF")).toBe("${{ github.base_ref }}");
    expect(steps[0].env("BASE_REF")).toBeUndefined();
    expect(jobEnv(jobs.get("test"), "TEST_DATABASE_URL")).toMatch(/^mysql:/);
    expect(jobEnv(jobs.get("lint"), "TEST_DATABASE_URL")).toBeUndefined();
    expect(jobSteps(["    runs-on: x"])).toEqual([]);
    expect(workflowJobs("name: x\n").size).toBe(0);
  });

  it("reads needs as an inline list, one id or a block list", () => {
    expect(jobNeeds(jobs.get("all-required"))).toEqual(["lint", "test"]);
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
    expect([...testsJobViolations(ci), ...aggregatorViolations(ci)]).toEqual(
      [],
    );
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
      key("tests-job", "Run tests with coverage TEST_DATABASE_URL"),
    ]);
    expect(result.violations[0].message).toBe(
      '.github/workflows/ci.yml: the step "Run tests with coverage" sets its own TEST_DATABASE_URL; only the job\'s env may, so the tests and the checks see the same database.',
    );
    expect(
      ci(
        '        run: node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json\n',
        '        run: node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json\n',
      ),
    ).toEqual([]);
    expect(
      ci(
        "          BASE_REF: ${{ github.base_ref }}\n        run: node scripts/check-quality-gates.mjs",
        "          BASE_REF: ${{ github.base_ref }}\n          TEST_DATABASE_URL: x\n        run: node scripts/check-quality-gates.mjs",
      ),
    ).toEqual([
      key(
        "tests-job",
        "Check that the test gates are not weakened TEST_DATABASE_URL",
      ),
    ]);
  });

  it("must exist", () => {
    expect(ci("  test:\n", "  tests:\n")).toContain(
      key("tests-job", "missing"),
    );
    expect(testsJobViolations(null)[0].message).toBe(
      '.github/workflows/ci.yml: the "test" job is missing, so no tests run.',
    );
  });

  it("may not be conditional or allowed to fail", () => {
    expect(ci("    name: Tests\n", "    name: Tests\n    if: false\n")).toEqual(
      [key("tests-job", "if")],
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
    expect(keys(result)).toEqual([key("tests-job", "continue-on-error")]);
    expect(result.violations[0].message).toBe(
      '.github/workflows/ci.yml: the "test" job has `continue-on-error:`; it must always run and fail the build.',
    );
  });

  it("must keep TEST_DATABASE_URL", () => {
    expect(
      ci(
        "      TEST_DATABASE_URL: mysql://root:x@127.0.0.1:3306/app_test\n",
        "      OTHER: x\n",
      ),
    ).toEqual([key("tests-job", "TEST_DATABASE_URL")]);
    expect(
      ci(
        "    env:\n      TEST_DATABASE_URL: mysql://root:x@127.0.0.1:3306/app_test\n",
        "",
      ),
    ).toEqual([key("tests-job", "TEST_DATABASE_URL")]);
  });

  it("must run npm run test:coverage, unconditionally", () => {
    expect(ci("run: npm run test:coverage", "run: npm test")).toEqual([
      key("tests-job", "npm run test:coverage"),
    ]);
    expect(
      ci("run: npm run test:coverage", "run: npm run test:coverage || true"),
    ).toEqual([key("tests-job", "npm run test:coverage")]);
    expect(
      ci(
        "        run: npm run test:coverage\n",
        "        run: npm run test:coverage\n        continue-on-error: true\n",
      ),
    ).toEqual([key("tests-job", "npm run test:coverage continue-on-error")]);
    expect(
      ci(
        "      - name: Run tests with coverage\n",
        "      - name: Run tests with coverage\n        if: github.event_name == 'push'\n",
      ),
    ).toEqual([key("tests-job", "npm run test:coverage if")]);
  });
});

describe("the changed-lines gate", () => {
  const ci = (from, to) => keys(check({ head: { ci: replace(CI, from, to) } }));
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
    ).toEqual([key("changed-lines-step", "missing")]);
  });

  it("may not lower --min, but may raise it", () => {
    const result = check({ head: { ci: replace(CI, "--min 80", "--min 70") } });
    expect(keys(result)).toEqual([key("changed-lines-min", "--min", 70)]);
    expect(result.violations[0].message).toBe(
      ".github/workflows/ci.yml: the changed-lines gate drops from --min 80 to --min 70.",
    );
    expect(ci("--min 80", "--min 85")).toEqual([]);
    expect(minViolations(null, CI)).toEqual([]);
  });

  it("must run exactly the gate", () => {
    expect(
      step(
        'run: node scripts/check-changed-coverage.mjs --base "origin/main" --min 80',
      ),
    ).toEqual([key("changed-lines-step", "run")]);
    expect(
      step(
        'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF"',
      ),
    ).toEqual([key("changed-lines-step", "run")]);
    expect(
      step(
        'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80 || true',
      ),
    ).toEqual([key("changed-lines-step", "run")]);
  });

  it("must keep its if:, BASE_REF and no continue-on-error", () => {
    expect(
      ci(
        "      - name: Check coverage of changed lines\n        if: ${{ !cancelled() && github.event_name == 'pull_request' }}",
        "      - name: Check coverage of changed lines\n        if: false",
      ),
    ).toEqual([key("changed-lines-step", "if")]);
    expect(
      ci(
        "          BASE_REF: ${{ github.base_ref }}\n        run: node scripts/check-changed",
        "          BASE_REF: main\n        run: node scripts/check-changed",
      ),
    ).toEqual([key("changed-lines-step", "BASE_REF")]);
    expect(
      step(
        'run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80\n        continue-on-error: true',
      ),
    ).toEqual([key("changed-lines-step", "continue-on-error")]);
  });
});

describe("the quality-gate step", () => {
  const ci = (from, to) => keys(check({ head: { ci: replace(CI, from, to) } }));

  it("must exist and run exactly this check", () => {
    expect(
      ci(
        '        run: node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json\n',
        "",
      ),
    ).toEqual([key("quality-gates-step", "missing")]);
    expect(ci(" --test-report coverage/test-report.json", "")).toEqual([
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
    expect(ci("needs: [lint, test]", "needs: [test]")).toEqual([
      key("required-jobs", "lint"),
    ]);
    expect(
      ci("needs: [lint, test]", "needs:\n      - lint\n      - test"),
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
    ).toEqual({ expected: null, found: "- run: echo more" });
  });

  it("may list its needs in any form, and have comments", () => {
    expect(
      ci(
        "    needs: [lint, test]\n",
        "    # Every job.\n    needs: [test, lint]   \n",
      ),
    ).toEqual([]);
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

describe("added lines", () => {
  const TEST = 'it("works", () => {\n  expect(1).toBe(1);\n});\n';

  it("may not skip, focus or postpone tests in test files", () => {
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
      'src/lib/a.test.ts:4: this skips, focuses or postpones tests, so tests stop running: it.skip("later", () => {});',
    );
  });

  it("let normal tests, skip words in strings and lines that were already there through", () => {
    const files = {
      "src/lib/a.test.ts": `${TEST}it("names it.skip(x)", () => {}); // not .only\n`,
      "src/lib/b.test.ts": 'it.skip("old", () => {});\nit("new", () => {});\n',
      "src/lib/c.ts": "export const skip = (x) => x.skip(1);\n",
    };
    expect(
      check({
        files,
        changed: {
          "src/lib/a.test.ts": true,
          "src/lib/b.test.ts": [2],
          "src/lib/c.ts": true,
        },
      }).violations,
    ).toEqual([]);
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

  it("let hints outside the coverage scope, in strings or unchanged lines through", () => {
    const files = {
      "src/lib/a.test.ts": "/* v8 ignore next */\n",
      "docs/a.ts": "/* istanbul ignore next */\n",
      "src/lib/b.ts":
        'const hint = "/* c8 ignore next */";\n/* v8 ignore next */\nx();\n',
      "src/lib/gone.ts": null,
    };
    expect(
      check({
        files,
        changed: {
          "src/lib/a.test.ts": [1],
          "docs/a.ts": [1],
          "src/lib/b.ts": [1, 3],
        },
      }).violations,
    ).toEqual([]);
    expect(
      lineViolations(new Map([["src/lib/gone.ts", new Map([[1, "x"]])]]), {
        readFile: () => null,
        inScope,
      }),
    ).toEqual([]);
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

  it("fail while TEST_DATABASE_URL is set", () => {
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
      'tests/db/a.test.ts: "a db" was skipped, although TEST_DATABASE_URL was set; in CI every test must run.',
    );
  });

  // Code review of #392: an empty TEST_DATABASE_URL at the gate step made it
  // report "not checked" and pass, while the database tests were skipped.
  it("cannot be checked without TEST_DATABASE_URL, which fails", () => {
    for (const databaseUrl of [undefined, ""]) {
      const result = check({
        testReport: report(["a db", "skipped"]),
        databaseUrl,
      });
      expect(keys(result)).toEqual([key("test-database", "TEST_DATABASE_URL")]);
      expect(result.violations[0].message).toBe(
        "TEST_DATABASE_URL is not set where this check runs, so it cannot tell whether the database tests ran. In CI the test job's env sets it for every step.",
      );
    }
    expect(
      skippedTestViolations({}, { repoRoot: "/repo", databaseUrl: "x" }),
    ).toEqual([]);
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
      "src/**/*.test.tsx",
    ]);
    // A narrower include on the head does not narrow what must run.
    const narrowed = replace(config, '"tests/**/*.test.ts",\n', "");
    expect(testSelectionGlobs(config, narrowed)).toEqual([
      ...REQUIRED_TEST_GLOBS,
      ...testIncludePatterns(config),
    ]);
    expect(REQUIRED_TEST_GLOBS).toEqual([
      "src/**/*.{test,spec}.*",
      "tests/**/*.{test,spec}.*",
    ]);
    expect(testSelectionGlobs(null, null)).toEqual(REQUIRED_TEST_GLOBS);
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
  const file = (...entries) => ({ $comment: "x", exceptions: entries });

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
    const skipped = 'it.skip("flaky", () => {});';
    const testSkip = exception({
      rule: "test-skip",
      target: "src/a.test.ts",
      value: skipped,
    });
    expect(
      check({
        files: { "src/a.test.ts": `${skipped}\n` },
        exceptions: file(testSkip),
      }).problems,
    ).toEqual([]);
    expect(
      check({ files: { "src/a.test.ts": "" }, exceptions: file(testSkip) })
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
    ["tests-job", { rule: "tests-job", target: "if" }],
    ["required-jobs", { rule: "required-jobs", target: "docs" }],
  ])("fail once what they allow is gone (%s)", (_, entryKey) => {
    expect(check({ exceptions: file(exception(entryKey)) }).problems).toEqual([
      `${EXCEPTIONS}: exception 1 ${exceptionKey(entryKey)} no longer applies: what it allows is gone; remove it.`,
    ]);
  });

  it("for run-time rules are checked only with a test report", () => {
    const entry = exception({
      rule: "skipped-test",
      target: "tests/db/a.test.ts",
      value: "a db",
    });
    expect(check({ exceptions: file(entry) }).problems).toEqual([]);
    expect(
      check({ exceptions: file(entry), testReport: { testResults: [] } })
        .problems,
    ).toEqual([expect.stringContaining("no longer applies")]);
  });

  it("for a skipped test also allow it to be skipped at run time", () => {
    const skipped = 'it.skip("flaky", () => {});';
    const result = check({
      files: { "src/a.test.ts": `${skipped}\n` },
      changed: { "src/a.test.ts": [1] },
      exceptions: file(
        exception({
          rule: "test-skip",
          target: "src/a.test.ts",
          value: skipped,
        }),
      ),
      testReport: {
        testResults: [
          {
            name: "/repo/src/a.test.ts",
            assertionResults: [{ fullName: "flaky", status: "skipped" }],
          },
        ],
      },
      databaseUrl: "mysql://x/app_test",
    });
    expect(result).toEqual({ violations: [], problems: [], allowed: 2 });
  });

  // Code review of #392: one entry allowed any number of identical lines,
  // and a test-skip entry every test skipped at run time in its file.
  describe("allow one occurrence each", () => {
    const line = "it.fails(";
    const twoFails =
      'it.fails(\n  "a #1",\n  () => {},\n);\nit.fails(\n  "b #2",\n  () => {},\n);\n';
    const entry = exception({
      rule: "test-skip",
      target: "src/a.test.ts",
      value: line,
    });
    const run = (entries, extra = {}) =>
      check({
        files: { "src/a.test.ts": twoFails },
        changed: { "src/a.test.ts": [1, 5] },
        exceptions: file(...entries),
        ...extra,
      });

    it("so a second identical line needs a second entry", () => {
      const one = run([entry]);
      expect(keys(one)).toEqual([key("test-skip", "src/a.test.ts", line)]);
      expect(one.allowed).toBe(1);
      expect(run([entry, entry])).toEqual({
        violations: [],
        problems: [],
        allowed: 2,
      });
    });

    it("and an entry more than there are lines is stale", () => {
      const result = check({
        files: { "src/a.test.ts": twoFails },
        exceptions: file(entry, entry, entry),
      });
      expect(result.violations).toEqual([]);
      expect(result.problems).toEqual([
        `${EXCEPTIONS}: exception 3 ${exceptionKey(entry)} no longer applies: what it allows is gone; remove it.`,
      ]);
    });

    it("and a test-skip entry stands for one test skipped at run time", () => {
      const skippedReport = (...names) => ({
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
      const two = check({
        files: { "src/a.test.ts": "it.skip(\n" },
        exceptions: file(
          exception({
            rule: "test-skip",
            target: "src/a.test.ts",
            value: "it.skip(",
          }),
        ),
        testReport: skippedReport("a", "b"),
        databaseUrl: "mysql://x/t",
      });
      expect(keys(two)).toEqual([key("skipped-test", "src/a.test.ts", "b")]);
      expect(two.allowed).toBe(1);
      expect(
        allowsAtRunTime(
          { rule: "test-skip", target: "src/a.test.ts" },
          { rule: "skipped-test", target: "src/a.test.ts", value: "a" },
        ),
      ).toBe(true);
      expect(
        allows(
          { rule: "test-skip", target: "src/a.test.ts", value: "it.skip(" },
          { rule: "skipped-test", target: "src/a.test.ts", value: "a" },
        ),
      ).toBe(false);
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
    expect(
      allows(
        { rule: "tests-job", target: "if", value: "ignored" },
        { rule: "tests-job", target: "if" },
      ),
    ).toBe(true);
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
      formatResult(
        { ...pass, allowed: 2 },
        { base: "main", testReport: {}, databaseUrl: "x" },
      ),
    ).toEqual([
      "Quality gates: nothing weakened against main (2 by exceptions); no test was skipped.",
    ]);
    expect(
      formatResult({ ...pass, allowed: 1 }, { base: "main", testReport: {} }),
    ).toEqual([
      "Quality gates: nothing weakened against main (1 by exception); skipped tests not checked (TEST_DATABASE_URL is not set).",
    ]);
  });

  it("lists each violation with its exception key, and the problems", () => {
    const lines = formatResult(
      {
        violations: [
          { rule: "tests-job", target: "if", message: "the job has if." },
        ],
        problems: ["an entry expired."],
        allowed: 0,
      },
      { base: "main" },
    );
    expect(lines.slice(0, 5)).toEqual([
      "Quality gate violations:",
      "",
      "  - the job has if.",
      '    exception key: {"rule":"tests-job","target":"if"}',
      "  - an entry expired.",
    ]);
    expect(lines.at(-1)).toContain(
      'See "Test coverage and the test gates" in AGENTS.md',
    );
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

describe("main", () => {
  let repo;
  let out;
  let err;
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const run = (argv, options = {}) =>
    main(argv, {
      cwd: repo,
      log: (text) => out.push(text),
      error: (text) => err.push(text),
      now: TODAY,
      env: {},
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
    expect(out).toEqual(["Quality gates: nothing weakened against main."]);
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
      "Quality gates: nothing weakened against main (1 by exception).",
    ]);
  });

  it("sees new, untracked files", async () => {
    write("src/lib/b.test.ts", 'it.only("x", () => {});\n');
    expect(await run(["--base", "main"])).toBe(1);
    expect(err).toContain(
      '  - src/lib/b.test.ts:1: this skips, focuses or postpones tests, so tests stop running: it.only("x", () => {});',
    );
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
    expect(out[0]).toBe(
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
      '  - src/lib/a.test.ts: "a" was skipped, although TEST_DATABASE_URL was set; in CI every test must run.',
    );
    err = [];
    expect(
      await run(["--base", "main", "--test-report", "missing.json"], {
        env: database,
      }),
    ).toBe(1);
    expect(err.join("\n")).toContain("The Vitest JSON report is missing");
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

  describe("runs the base branch's copies of the checks in CI", () => {
    const args = ["--base", "main", "--test-report", "coverage/r.json"];
    const database = { TEST_DATABASE_URL: "mysql://x/app_test" };
    const PRINT_ARGS =
      'console.log(process.argv.slice(2).join(" ") + " " + process.env.QUALITY_GATES_BASE_COPY);\n';
    const commitBaseCopies = (gates, changed = PRINT_ARGS) => {
      git("checkout", "-q", "main");
      write("scripts/check-quality-gates.mjs", gates);
      write("scripts/check-changed-coverage.mjs", changed);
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
        "Quality gates: nothing weakened against main; no test was skipped.",
        "Quality gates: main has no scripts/check-quality-gates.mjs yet, so only this branch's copy of the checks ran.",
      ]);
    });

    it("fails when the base's copy of this check fails, and shows its output", async () => {
      commitBaseCopies(
        `console.error("base copy: " + process.argv.slice(2).join(" ") + " " + process.env.${BASE_COPY_ENV});\nprocess.exitCode = 1;\n`,
      );
      // This branch loosens its own copy.
      write("scripts/check-quality-gates.mjs", "// looser\n");
      expect(await run(args, { env: database })).toBe(1);
      expect(err).toEqual([
        "Quality gates: the copy of scripts/check-quality-gates.mjs on main fails (exit 1):",
        "base copy: --base main --test-report coverage/r.json 1",
      ]);
      expect(out.slice(1)).toEqual([
        "Quality gates: the copy of scripts/check-changed-coverage.mjs on main passes:",
        "--base main --min 80 1",
      ]);
    });

    it("fails when the base's copy of the changed-lines gate fails, with the head's --min", async () => {
      commitBaseCopies("// passes\n", `${PRINT_ARGS}process.exitCode = 3;\n`);
      // This branch loosens its own copy, and raises --min.
      write("scripts/check-changed-coverage.mjs", "// looser\n");
      write(".github/workflows/ci.yml", CI.replace("--min 80", "--min 85"));
      expect(await run(args, { env: database })).toBe(1);
      expect(err).toEqual([
        "Quality gates: the copy of scripts/check-changed-coverage.mjs on main fails (exit 3):",
        "--base main --min 85 1",
      ]);
      expect(out.slice(1)).toEqual([
        "Quality gates: the copy of scripts/check-quality-gates.mjs on main passes.",
      ]);
    });

    it("runs once when the copies are the same, and never from the base's copy", async () => {
      commitBaseCopies("process.exitCode = 1;\n");
      expect(await run(args, { env: database })).toBe(0);
      expect(out.at(-1)).toBe(
        "Quality gates: the checks on main are the same as this branch's; they ran once.",
      );
      write("scripts/check-quality-gates.mjs", "// changed\n");
      out = [];
      expect(
        await run(args, { env: { ...database, [BASE_COPY_ENV]: "1" } }),
      ).toBe(0);
      expect(out).toEqual([
        "Quality gates: nothing weakened against main; no test was skipped.",
      ]);
    });

    it("does not run them without a test report (a local run)", async () => {
      commitBaseCopies("process.exitCode = 1;\n");
      write("scripts/check-quality-gates.mjs", "// changed\n");
      expect(await run(["--base", "main"])).toBe(0);
    });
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
