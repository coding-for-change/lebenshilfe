// Fails when a pull request passes the test gates by weakening them instead of
// adding tests.
//
//   node scripts/check-quality-gates.mjs --base origin/main [--test-report coverage/test-report.json]
//
// It compares the working tree with the merge base of --base and HEAD:
//
// 1. The coverage thresholds in vitest.config.mts may only go up, and its
//    coverage include/exclude must be the ones from scripts/coverage-scope.mjs.
// 2. scripts/coverage-scope.mjs may not gain exclude patterns or lose include
//    patterns.
// 3. In .github/workflows/ci.yml the "test" job must run, unconditionally and
//    without continue-on-error, `npm run test:coverage` (whose script in
//    package.json may not change), the changed-lines gate (with a --min no
//    lower than on the base) and this check, with TEST_DATABASE_URL set in
//    the job's env and in no step's. Every job must be in the `needs` of the
//    "all-required" job, which must otherwise be the canonical copy below
//    (`if: always()` and a script that counts only "success").
// 4. Added lines may not bring coverage ignore hints (for v8, c8, istanbul or
//    node:coverage) into code in the coverage scope, nor skip, focus or
//    postpone tests in test files.
// 5. No Vitest config other than vitest.config.mts may exist: Vitest loads
//    vitest.config.ts before it, and a workspace file replaces its projects.
// 6. With --test-report (Vitest's JSON report, see vitest.config.mts), as in
//    CI: TEST_DATABASE_URL must be set, no test may have been skipped, and
//    every tracked test file must be in the report: those the include
//    patterns of vitest.config.mts select, on the base and now, and every
//    *.test.* and *.spec.* below src/ and tests/. A test file that Vitest no
//    longer selects (an exclude, a narrower include, other projects) fails
//    like a skipped test. CI then also runs the base branch's copy of this
//    check, so a pull request cannot pass by loosening the check itself.
//
// A deliberate exception needs an entry in .github/quality-gate-exceptions.json
// with the rule, target and value that this check prints, a reason, when it
// can go and a review date at most a year ahead. One entry allows one
// violation: two identical lines need two entries. An entry fails once its
// date has passed or once what it allows is gone. Changing this script, the
// exceptions or the gates is a decision for a person: see "Test coverage and
// the test gates" in AGENTS.md.
//
// No dependencies: plain Node and git, like check-changed-coverage.mjs.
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
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const VITEST_CONFIG = "vitest.config.mts";
export const COVERAGE_SCOPE = "scripts/coverage-scope.mjs";
export const WORKFLOW = ".github/workflows/ci.yml";
export const PACKAGE_JSON = "package.json";
export const EXCEPTIONS = ".github/quality-gate-exceptions.json";
export const TESTS_JOB = "test";
export const AGGREGATOR_JOB = "all-required";
export const TEST_COMMAND = "npm run test:coverage";
export const TEST_SCRIPT = "test:coverage";
export const PR_ONLY =
  "${{ !cancelled() && github.event_name == 'pull_request' }}";
export const BASE_REF = "${{ github.base_ref }}";
const CHANGED_LINES_COMMAND =
  /^node scripts\/check-changed-coverage\.mjs --base "origin\/\$BASE_REF" --min (\d+(?:\.\d+)?)$/;
export const QUALITY_GATES_COMMAND =
  'node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json';
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_REVIEW_DAYS = 366;
// Set for the base branch's copy of this check, which main() runs in CI, so
// that copy does not run its own base's copy again.
export const BASE_COPY_ENV = "QUALITY_GATES_BASE_COPY";
// The files the base branch's copy needs, below scripts/.
export const BASE_COPY_FILES = [
  "check-quality-gates.mjs",
  "check-changed-coverage.mjs",
  "coverage-scope.mjs",
];
// Test files that must run whatever vitest.config.mts selects.
export const REQUIRED_TEST_GLOBS = [
  "src/**/*.{test,spec}.*",
  "tests/**/*.{test,spec}.*",
];
/** Vitest configs that would replace or shadow vitest.config.mts. */
export const isOtherVitestConfig = (path) =>
  path !== VITEST_CONFIG &&
  !path.split("/").includes("node_modules") &&
  /(?:^|\/)vitest\.(?:config|workspace|projects)\.(?:[cm]?[jt]s|jsonc?)$/.test(
    path,
  );
// The canonical copy of the aggregator job, which decides whether every
// required job passed: only comments, blank lines and the jobs listed in
// `needs` may differ (every job must be there, see aggregatorViolations()).
export const AGGREGATOR_CANONICAL = `  all-required:
    name: All required CI passed
    if: always()
    needs: <every job>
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
          echo "Every required job succeeded."`;

const violation = (rule, target, value, message) => ({
  rule,
  target,
  ...(value === undefined ? {} : { value }),
  message,
});

// ---------------------------------------------------------------------------
// Reading source code.

/**
 * `text` with the inside of string literals (unless `keepStrings`) and of
 * comments (unless `keepComments`) replaced by spaces, so lines and columns
 * stay put. Regular expression literals count as code.
 */
export function blankLiterals(
  text,
  { keepComments = false, keepStrings = false } = {},
) {
  const blank = (part) => part.replace(/[^\n]/g, " ");
  let out = "";
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    const next = text[i + 1];
    if (char === "/" && (next === "/" || next === "*")) {
      const close = next === "/" ? "\n" : "*/";
      const found = text.indexOf(close, i + 2);
      const end =
        found === -1 ? text.length : found + (next === "/" ? 0 : close.length);
      out += keepComments ? text.slice(i, end) : blank(text.slice(i, end));
      i = end;
    } else if (char === '"' || char === "'" || char === "`") {
      // A quoted string ends at its quote or, unterminated, at the line end;
      // a template literal may span lines.
      let j = i + 1;
      while (
        j < text.length &&
        text[j] !== char &&
        (char === "`" || text[j] !== "\n")
      ) {
        j += text[j] === "\\" ? 2 : 1;
      }
      const closed = j < text.length && text[j] === char;
      const inside = text.slice(i + 1, Math.min(j, text.length));
      out += char + (keepStrings ? inside : blank(inside));
      if (closed) out += char;
      i = closed ? j + 1 : Math.min(j, text.length);
    } else {
      out += char;
      i++;
    }
  }
  return out;
}

const HINT =
  /\b(?:v8|c8|istanbul)\s+ignore\b|\bnode:coverage\s+(?:ignore|disable)\b/i;
const SKIP =
  /\.\s*(?:skip|only|todo|fails|skipIf|runIf)\b|\b[xf](?:it|test|describe)\s*\(|(?:^|[^\w$.])skip\s*\(/;
// Database tests skip without a test database (describeDb in
// tests/db/helpers.ts); in CI the skipped-test check makes sure they ran.
const DATABASE_CONDITION =
  /\.\s*(?:skipIf|runIf)\s*\(\s*!?\s*process\.env\.TEST_DATABASE_URL\s*\)/g;

/** Whether a line (blankLiterals() with comments) holds a coverage ignore hint. */
export const hasIgnoreHint = (line) => HINT.test(line);
/** Whether a line of code (blankLiterals()) skips, focuses or postpones a test. */
export const hasSkip = (line) =>
  SKIP.test(line.replace(DATABASE_CONDITION, ""));
/** Test files: *.test.*, *.spec.* and code under tests/, test/ or __tests__/. */
export const isTestFile = (path) =>
  /(?:^|\/)(?:tests?|__tests__)\/.+\.[cm]?[jt]sx?$|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(
    path,
  );
export const isCodeFile = (path) => /\.[cm]?[jt]sx?$/.test(path);

/** The source of the bracketed expression opening at `open`, or null. */
function bracketed(text, blanked, open) {
  let depth = 0;
  for (let i = open; i < blanked.length; i++) {
    if ("{[(".includes(blanked[i])) depth++;
    else if ("}])".includes(blanked[i]) && --depth === 0) {
      return text.slice(open, i + 1);
    }
  }
  return null;
}

/** The `coverage: { ... }` object of a Vitest config, as source, or null. */
export function coverageSection(config) {
  if (config === null) return null;
  const blanked = blankLiterals(config);
  const match = /\bcoverage\s*:\s*\{/.exec(blanked);
  return match
    ? bracketed(config, blanked, match.index + match[0].length - 1)
    : null;
}

/** The top-level entries of an object literal's source: Map of key to value source. */
export function objectEntries(source) {
  const blanked = blankLiterals(source);
  const withoutComments = blankLiterals(source, { keepStrings: true });
  const entries = new Map();
  const add = (from, to) => {
    const part = blanked.slice(from, to);
    let depth = 0;
    let colon = -1;
    for (let i = 0; i < part.length && colon === -1; i++) {
      if ("{[(".includes(part[i])) depth++;
      else if ("}])".includes(part[i])) depth--;
      else if (part[i] === ":" && depth === 0) colon = i;
    }
    const text = withoutComments.slice(from, to);
    const key = (colon === -1 ? text : text.slice(0, colon))
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
    if (key)
      entries.set(key, (colon === -1 ? text : text.slice(colon + 1)).trim());
  };
  let depth = 0;
  let start = 1;
  for (let i = 0; i < blanked.length; i++) {
    const char = blanked[i];
    if ("{[(".includes(char)) depth++;
    else if ("}])".includes(char) && --depth === 0) {
      add(start, i);
      break;
    } else if (char === "," && depth === 1) {
      add(start, i);
      start = i + 1;
    }
  }
  return entries;
}

/** The numeric coverage thresholds of a Vitest config ({ lines: 3, ... }), or null. */
export function thresholdsOf(config) {
  const section = coverageSection(config);
  const source =
    section === null ? undefined : objectEntries(section).get("thresholds");
  if (!source?.startsWith("{")) return null;
  return Object.fromEntries(
    [...objectEntries(source)]
      .filter(([, value]) => /^-?\d+(?:\.\d+)?$/.test(value))
      .map(([key, value]) => [key, Number(value)]),
  );
}

/** A Vitest config with its literals blanked (blankLiterals()), and its coverage section too. */
function withoutCoverage(config) {
  const blanked = blankLiterals(config);
  const coverage = coverageSection(config);
  if (coverage === null) return blanked;
  const at = config.indexOf(coverage);
  return (
    blanked.slice(0, at) +
    coverage.replace(/[^\n]/g, " ") +
    blanked.slice(at + coverage.length)
  );
}

/**
 * The entries of a Vitest config that decide which test files run (include,
 * exclude, projects, workspace, dir, root, includeSource), outside the
 * coverage section, as "key: source" in order; null without a config.
 */
export function testSelection(config) {
  if (config === null) return null;
  const blanked = withoutCoverage(config);
  const entries = [];
  for (const match of blanked.matchAll(
    /\b(include|exclude|projects|workspace|dir|root|includeSource)\s*:\s*/g,
  )) {
    const start = match.index + match[0].length;
    const value = "{[(".includes(blanked[start])
      ? bracketed(config, blanked, start)
      : config.slice(start, start + blanked.slice(start).search(/[,\n}]|$/));
    entries.push(`${match[1]}: ${(value ?? config.slice(start)).trimEnd()}`);
  }
  return entries;
}

/**
 * The test include patterns of a Vitest config (of the config and of its
 * projects, not of the coverage section), as far as they are string
 * literals; [] without any, null without a config.
 */
export function testIncludePatterns(config) {
  if (config === null) return null;
  const blanked = withoutCoverage(config);
  const patterns = [];
  for (const match of blanked.matchAll(/\binclude\s*:\s*\[/g)) {
    const list = bracketed(config, blanked, match.index + match[0].length - 1);
    for (const literal of (list ?? "").matchAll(
      /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g,
    )) {
      patterns.push(literal[2]);
    }
  }
  return patterns;
}

/** The patterns that select the test files that must run (6.). */
export const testSelectionGlobs = (baseConfig, headConfig) => [
  ...new Set([
    ...REQUIRED_TEST_GLOBS,
    ...(testIncludePatterns(baseConfig) ?? []),
    ...(testIncludePatterns(headConfig) ?? []),
  ]),
];

// ---------------------------------------------------------------------------
// Reading the workflow: just enough YAML for the jobs and steps of ci.yml.

/** The jobs of a workflow: Map of job id to the lines below its `  id:` line. */
export function workflowJobs(ci) {
  const jobs = new Map();
  const lines = (ci ?? "").split("\n");
  const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (start === -1) return jobs;
  let current = null;
  for (const line of lines.slice(start + 1)) {
    if (/^[^\s#]/.test(line)) break;
    const id = /^ {2}([\w-]+):\s*$/.exec(line);
    if (id) jobs.set(id[1], (current = []));
    else current?.push(line);
  }
  return jobs;
}

/** The value of the first `key:` line at `indent` spaces, or undefined. */
function valueOf(lines, indent, key) {
  const prefix = `${" ".repeat(indent)}${key}:`;
  const line = lines.find(
    (candidate) => candidate === prefix || candidate.startsWith(`${prefix} `),
  );
  return line === undefined ? undefined : line.slice(prefix.length).trim();
}

/** The steps of a job, each with get(key) for its keys and env(name). */
export function jobSteps(jobLines) {
  const start = jobLines.findIndex((line) => /^ {4}steps:\s*$/.test(line));
  if (start === -1) return [];
  const steps = [];
  let indent = null;
  for (const line of jobLines.slice(start + 1)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const lineIndent = line.search(/\S/);
    if (lineIndent <= 4) break;
    const item = /^( *)- /.exec(line);
    if (item && (indent === null || item[1].length === indent)) {
      indent = item[1].length;
      steps.push([`${item[1]}  ${line.slice(item[0].length)}`]);
    } else {
      steps.at(-1)?.push(line);
    }
  }
  return steps.map((lines) => ({
    lines,
    get: (key) => valueOf(lines, indent + 2, key),
    env: (name) =>
      valueOf(lines, indent + 2, "env") === ""
        ? valueOf(lines, indent + 4, name)
        : undefined,
  }));
}

/** The value of `name` in a job's own `env:`, or undefined. */
export function jobEnv(jobLines, name) {
  const start = jobLines.findIndex((line) => /^ {4}env:\s*$/.test(line));
  if (start === -1) return undefined;
  const rest = jobLines.slice(start + 1);
  const end = rest.findIndex(
    (line) => line.trim() !== "" && line.search(/\S/) <= 4,
  );
  return valueOf(end === -1 ? rest : rest.slice(0, end), 6, name);
}

/** The jobs listed in a job's `needs` (inline list, one id, or a block list). */
export function jobNeeds(jobLines) {
  const value = valueOf(jobLines, 4, "needs");
  if (value === undefined) return [];
  if (value !== "") {
    return value
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
  }
  const start = jobLines.findIndex((line) => /^ {4}needs:\s*$/.test(line));
  const ids = [];
  for (const line of jobLines.slice(start + 1)) {
    const id = /^ {6,}- *([\w-]+)\s*$/.exec(line);
    if (!id) break;
    ids.push(id[1]);
  }
  return ids;
}

const unwrap = (expression) =>
  expression?.replace(/^\$\{\{\s*(.*?)\s*\}\}$/, "$1");

/** The --min of the changed-lines gate in the "test" job, or null. */
export function changedLinesMin(ci) {
  const job = workflowJobs(ci).get(TESTS_JOB) ?? [];
  for (const step of jobSteps(job)) {
    const match = CHANGED_LINES_COMMAND.exec(step.get("run") ?? "");
    if (match) return Number(match[1]);
  }
  return null;
}

/** The test:coverage script of a package.json text, or null. */
export function testScriptOf(packageJson) {
  try {
    return JSON.parse(packageJson)?.scripts?.[TEST_SCRIPT] ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The rules. Each returns violations: { rule, target, value?, message }.

/** 1. Coverage thresholds that are lower than on the base, or gone. */
export function thresholdViolations(baseConfig, headConfig) {
  const before = baseConfig === null ? null : thresholdsOf(baseConfig);
  if (!before) return [];
  const after = (headConfig === null ? null : thresholdsOf(headConfig)) ?? {};
  return Object.entries(before).flatMap(([metric, was]) => {
    const now = after[metric] ?? null;
    if (now !== null && now >= was) return [];
    return [
      violation(
        "coverage-threshold",
        metric,
        now,
        now === null
          ? `${VITEST_CONFIG}: the "${metric}" coverage threshold (${was} on the base) is gone or no longer a plain number.`
          : `${VITEST_CONFIG}: the "${metric}" coverage threshold drops from ${was} to ${now}.`,
      ),
    ];
  });
}

/** 1. The coverage include/exclude of vitest.config.mts come from coverage-scope.mjs. */
export function scopeSourceViolations(config) {
  const section = coverageSection(config);
  const entries = section === null ? new Map() : objectEntries(section);
  return [
    ["include", "coverageInclude"],
    ["exclude", "coverageExclude"],
  ].flatMap(([key, name]) =>
    entries.get(key) === name
      ? []
      : [
          violation(
            "coverage-scope-source",
            key,
            undefined,
            `${VITEST_CONFIG}: coverage.${key} must be \`${name}\` from ${COVERAGE_SCOPE}, so that the coverage and the changed-lines gate cover the same files${entries.has(key) ? `; it is \`${entries.get(key)}\`` : ""}.`,
          ),
        ],
  );
}

/** 2. Include patterns removed from, or exclude patterns added to, the coverage scope. */
export function scopeViolations(baseScope, headScope) {
  if (!baseScope) return [];
  const head = headScope ?? { coverageInclude: [], coverageExclude: [] };
  return [
    ...baseScope.coverageInclude
      .filter((pattern) => !head.coverageInclude.includes(pattern))
      .map((pattern) =>
        violation(
          "coverage-include",
          pattern,
          undefined,
          `${COVERAGE_SCOPE}: the include pattern "${pattern}" is gone, so those files no longer count for coverage.`,
        ),
      ),
    ...head.coverageExclude
      .filter((pattern) => !baseScope.coverageExclude.includes(pattern))
      .map((pattern) =>
        violation(
          "coverage-exclude",
          pattern,
          undefined,
          `${COVERAGE_SCOPE}: the new exclude pattern "${pattern}" takes files out of the coverage.`,
        ),
      ),
  ];
}

/** 3. The test:coverage script that CI runs changed. */
export function testScriptViolations(basePackageJson, headPackageJson) {
  const before =
    basePackageJson === null ? null : testScriptOf(basePackageJson);
  if (before === null) return [];
  const after = headPackageJson === null ? null : testScriptOf(headPackageJson);
  return after === before
    ? []
    : [
        violation(
          "test-script",
          TEST_SCRIPT,
          after,
          `${PACKAGE_JSON}: the "${TEST_SCRIPT}" script changes from \`${before}\` to \`${after}\`; CI runs it for the tests and the coverage.`,
        ),
      ];
}

/** 3. The "test" job and its test, changed-lines and quality-gate steps. */
export function testsJobViolations(ci) {
  const job = workflowJobs(ci).get(TESTS_JOB);
  const found = [];
  const add = (rule, target, message) =>
    found.push(violation(rule, target, undefined, `${WORKFLOW}: ${message}`));
  if (!job) {
    add(
      "tests-job",
      "missing",
      `the "${TESTS_JOB}" job is missing, so no tests run.`,
    );
    return found;
  }
  const always = "it must always run and fail the build";
  for (const key of ["if", "continue-on-error"]) {
    if (valueOf(job, 4, key) !== undefined) {
      add(
        "tests-job",
        key,
        `the "${TESTS_JOB}" job has \`${key}:\`; ${always}.`,
      );
    }
  }
  if (!jobEnv(job, "TEST_DATABASE_URL")) {
    add(
      "tests-job",
      "TEST_DATABASE_URL",
      `the "${TESTS_JOB}" job must set TEST_DATABASE_URL in its env, or the database tests are skipped.`,
    );
  }
  const steps = jobSteps(job);
  for (const step of steps) {
    if (step.env("TEST_DATABASE_URL") !== undefined) {
      const name = step.get("name") ?? step.get("run");
      add(
        "tests-job",
        `${name} TEST_DATABASE_URL`,
        `the step "${name}" sets its own TEST_DATABASE_URL; only the job's env may, so the tests and the checks see the same database.`,
      );
    }
  }

  const test = steps.find((step) => step.get("run") === TEST_COMMAND);
  if (!test) {
    add(
      "tests-job",
      TEST_COMMAND,
      `the "${TESTS_JOB}" job must run exactly \`${TEST_COMMAND}\`.`,
    );
  } else {
    for (const key of ["if", "continue-on-error"]) {
      if (test.get(key) !== undefined) {
        add(
          "tests-job",
          `${TEST_COMMAND} ${key}`,
          `the \`${TEST_COMMAND}\` step has \`${key}:\`; ${always}.`,
        );
      }
    }
  }

  // The two checks run on pull requests only (they need the base), also when
  // a step before them failed.
  const gates = [
    [
      "changed-lines-step",
      "check-changed-coverage.mjs",
      "changed-lines gate",
      (run) => CHANGED_LINES_COMMAND.test(run),
      'node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min <n>',
    ],
    [
      "quality-gates-step",
      "check-quality-gates.mjs",
      "quality-gate",
      (run) => run === QUALITY_GATES_COMMAND,
      QUALITY_GATES_COMMAND,
    ],
  ];
  for (const [rule, script, what, isExact, exact] of gates) {
    const step = steps.find((candidate) =>
      candidate.get("run")?.includes(`scripts/${script}`),
    );
    if (!step) {
      add(
        rule,
        "missing",
        `the "${TESTS_JOB}" job must run the ${what} (scripts/${script}).`,
      );
      continue;
    }
    if (!isExact(step.get("run"))) {
      add(rule, "run", `the ${what} step must run exactly \`${exact}\`.`);
    }
    if (step.env("BASE_REF") !== BASE_REF) {
      add(
        rule,
        "BASE_REF",
        `the ${what} step must set \`BASE_REF: ${BASE_REF}\` in its env.`,
      );
    }
    if (step.get("if") !== PR_ONLY) {
      add(rule, "if", `the ${what} step must have exactly \`if: ${PR_ONLY}\`.`);
    }
    if (step.get("continue-on-error") !== undefined) {
      add(
        rule,
        "continue-on-error",
        `the ${what} step has \`continue-on-error:\`; ${always}.`,
      );
    }
  }
  return found;
}

/** 3. The --min of the changed-lines gate is lower than on the base. */
export function minViolations(baseCi, headCi) {
  const before = baseCi === null ? null : changedLinesMin(baseCi);
  const after = headCi === null ? null : changedLinesMin(headCi);
  // A missing or rewritten step is reported by testsJobViolations().
  if (before === null || after === null || after >= before) return [];
  return [
    violation(
      "changed-lines-min",
      "--min",
      after,
      `${WORKFLOW}: the changed-lines gate drops from --min ${before} to --min ${after}.`,
    ),
  ];
}

/** 3. Every job is in the needs of the "all-required" job, which always runs. */
export function aggregatorViolations(ci) {
  const jobs = workflowJobs(ci);
  const aggregator = jobs.get(AGGREGATOR_JOB);
  const add = (target, message) =>
    violation("required-jobs", target, undefined, `${WORKFLOW}: ${message}`);
  if (!aggregator) {
    return [
      add(
        AGGREGATOR_JOB,
        `the "${AGGREGATOR_JOB}" job is missing; branch protection requires it.`,
      ),
    ];
  }
  const found = [];
  if (unwrap(valueOf(aggregator, 4, "if")) !== "always()") {
    found.push(
      add(
        "if",
        `the "${AGGREGATOR_JOB}" job must have \`if: always()\`: without it a failed job skips it, and a skipped required check counts as passed.`,
      ),
    );
  }
  const difference = aggregatorDifference(aggregator);
  if (difference !== null) {
    found.push(
      add(
        "definition",
        `the "${AGGREGATOR_JOB}" job differs from its canonical copy in scripts/check-quality-gates.mjs: expected ${difference.expected === null ? "no more lines" : `\`${difference.expected}\``}, found ${difference.found === null ? "nothing" : `\`${difference.found}\``}. Its script decides whether every required job passed, and a skipped or cancelled job must fail it; only the jobs in \`needs\` may change.`,
      ),
    );
  }
  const needs = jobNeeds(aggregator);
  for (const id of jobs.keys()) {
    if (id !== AGGREGATOR_JOB && !needs.includes(id)) {
      found.push(
        add(
          id,
          `the "${id}" job is missing from the needs of "${AGGREGATOR_JOB}", so it can fail without blocking the merge.`,
        ),
      );
    }
  }
  return found;
}

/**
 * The first line where the aggregator job (its lines below `  all-required:`)
 * differs from AGGREGATOR_CANONICAL, as { expected, found }, or null. Blank
 * lines, full-line comments and trailing spaces do not count, and `needs`
 * (inline or as a list) stands for "<every job>".
 */
export function aggregatorDifference(jobLines) {
  const significant = (lines) => {
    const kept = [];
    let inNeeds = false;
    for (const line of lines) {
      const text = line.trimEnd();
      if (text.trim() === "" || text.trim().startsWith("#")) continue;
      if (inNeeds && /^ {6,}- *[\w-]+$/.test(text)) continue;
      inNeeds = /^ {4}needs:/.test(text);
      kept.push(inNeeds ? "    needs: <every job>" : text);
    }
    return kept;
  };
  const found = significant([`  ${AGGREGATOR_JOB}:`, ...jobLines]);
  const expected = significant(AGGREGATOR_CANONICAL.split("\n"));
  for (let i = 0; i < Math.max(found.length, expected.length); i++) {
    if (found[i] !== expected[i]) {
      return {
        expected: expected[i]?.trim() ?? null,
        found: found[i]?.trim() ?? null,
      };
    }
  }
  return null;
}

/** 5. Vitest configs besides vitest.config.mts (repository paths). */
export function otherConfigViolations(paths) {
  return paths
    .filter(isOtherVitestConfig)
    .map((path) =>
      violation(
        "vitest-config",
        path,
        undefined,
        `${path}: another Vitest config. Vitest loads vitest.config.ts before ${VITEST_CONFIG}, and a workspace or projects file replaces its projects, so the coverage floor and the test selection there could be ignored. Remove it, or move what it does into ${VITEST_CONFIG}.`,
      ),
    );
}

/**
 * 6. Test files that must run (repository paths) but are missing from the
 * Vitest JSON report: Vitest no longer selects them.
 */
export function notRunViolations(report, { repoRoot, testFiles }) {
  const ran = new Set(
    (report.testResults ?? []).map((file) =>
      relative(realPath(repoRoot), realPath(file.name)).split(sep).join("/"),
    ),
  );
  return testFiles
    .filter((path) => !ran.has(path))
    .map((path) =>
      violation(
        "test-file-not-run",
        path,
        undefined,
        `${path}: this test file did not run, so its tests cannot catch anything. Vitest no longer selects it: check include, exclude and projects in ${VITEST_CONFIG}.`,
      ),
    );
}

/**
 * 4. Added lines with coverage ignore hints (code in the coverage scope) or
 * skipped, focused or postponed tests (test files).
 * - changes: parseDiff() of the change
 * - readFile(path): the file's content now, or null
 * - inScope(path): whether the file counts for coverage
 */
export function lineViolations(changes, { readFile, inScope }) {
  const found = [];
  for (const [path, added] of changes) {
    const hints = isCodeFile(path) && inScope(path);
    const skips = isTestFile(path);
    const text = hints || skips ? readFile(path) : null;
    if (text === null) continue;
    const lines = text.split("\n");
    const withComments = blankLiterals(text, { keepComments: true }).split(
      "\n",
    );
    const code = blankLiterals(text).split("\n");
    for (const number of [...added.keys()].sort((a, b) => a - b)) {
      const line = (lines[number - 1] ?? "").trim();
      if (hints && hasIgnoreHint(withComments[number - 1] ?? "")) {
        found.push(
          violation(
            "coverage-hint",
            path,
            line,
            `${path}:${number}: a coverage ignore hint hides code from the coverage instead of testing it: ${line}`,
          ),
        );
      }
      if (skips && hasSkip(code[number - 1] ?? "")) {
        found.push(
          violation(
            "test-skip",
            path,
            line,
            `${path}:${number}: this skips, focuses or postpones tests, so tests stop running: ${line}`,
          ),
        );
      }
    }
  }
  return found;
}

/**
 * 5. Tests the Vitest JSON report shows as not run, while the test database
 * was there. `repoRoot` makes the paths relative.
 */
export function skippedTestViolations(report, { repoRoot, databaseUrl }) {
  if (!databaseUrl) return [];
  const found = [];
  for (const file of report.testResults ?? []) {
    const path = relative(realPath(repoRoot), realPath(file.name))
      .split(sep)
      .join("/");
    for (const test of file.assertionResults ?? []) {
      if (test.status === "passed" || test.status === "failed") continue;
      found.push(
        violation(
          "skipped-test",
          path,
          test.fullName,
          `${path}: "${test.fullName}" was ${test.status}, although TEST_DATABASE_URL was set; in CI every test must run.`,
        ),
      );
    }
  }
  return found;
}

function realPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

// ---------------------------------------------------------------------------
// Exceptions.

// What each rule's exception names. `value`: the entry must give the value
// the check printed. `persists(entry, now, nth)`: whether what the entry
// allows is still there after the pull request that made it, for the `nth`
// entry with the same key (one entry per occurrence); without it an entry
// counts only while its violation is found. `runtime`: found only with a test
// report.
export const RULES = {
  "coverage-threshold": {
    value: true,
    persists: (entry, now) =>
      (now.thresholds[entry.target] ?? null) === entry.value,
  },
  "coverage-scope-source": {},
  "coverage-include": {
    persists: (entry, now) =>
      !now.scope?.coverageInclude.includes(entry.target),
  },
  "coverage-exclude": {
    persists: (entry, now) =>
      Boolean(now.scope?.coverageExclude.includes(entry.target)),
  },
  "test-script": {
    value: true,
    persists: (entry, now) => now.testScript === entry.value,
  },
  "tests-job": {},
  "changed-lines-step": {},
  "changed-lines-min": {
    value: true,
    persists: (entry, now) => now.changedLinesMin === entry.value,
  },
  "quality-gates-step": {},
  "required-jobs": {},
  "coverage-hint": {
    value: true,
    persists: (entry, now, nth) =>
      now.countLines(entry.target, entry.value) >= nth,
  },
  "test-skip": {
    value: true,
    persists: (entry, now, nth) =>
      now.countLines(entry.target, entry.value) >= nth,
  },
  "vitest-config": {},
  "skipped-test": { value: true, runtime: true },
  "test-file-not-run": { runtime: true },
  "test-database": { runtime: true },
  "test-report": { runtime: true },
};

/** The key an exception needs for a violation. */
export const exceptionKey = ({ rule, target, value }) =>
  JSON.stringify(
    value === undefined ? { rule, target } : { rule, target, value },
  );

/** Whether an exception entry names a violation. */
export function allows(entry, found) {
  return (
    entry.rule === found.rule &&
    entry.target === found.target &&
    (!RULES[found.rule]?.value || isDeepStrictEqual(entry.value, found.value))
  );
}

/**
 * Whether a test-skip entry stands for a test skipped at run time: the test
 * it skips on purpose is also skipped when the tests run (one test each).
 */
export const allowsAtRunTime = (entry, found) =>
  found.rule === "skipped-test" &&
  entry.rule === "test-skip" &&
  entry.target === found.target;

/** Problems with one exception entry itself. */
export function entryProblems(entry, label, today) {
  const problems = [];
  const rule = RULES[entry.rule];
  if (!rule) {
    problems.push(
      `${label}: "rule" must be one of ${Object.keys(RULES).join(", ")}.`,
    );
  }
  if (typeof entry.target !== "string" || entry.target === "") {
    problems.push(`${label}: "target" must name what is allowed.`);
  }
  if (rule?.value && !("value" in entry)) {
    problems.push(`${label}: "value" must give the value the check printed.`);
  }
  for (const field of ["reason", "removeWhen"]) {
    if (typeof entry[field] !== "string" || entry[field].trim().length < 20) {
      problems.push(
        `${label}: "${field}" must explain it in at least a sentence.`,
      );
    }
  }
  const reviewBy = /^\d{4}-\d{2}-\d{2}$/.test(entry.reviewBy ?? "")
    ? new Date(entry.reviewBy)
    : null;
  // new Date() rolls 2027-02-30 over to 2027-03-02 instead of failing.
  if (
    !reviewBy ||
    Number.isNaN(reviewBy.getTime()) ||
    reviewBy.toISOString().slice(0, 10) !== entry.reviewBy
  ) {
    problems.push(`${label}: "reviewBy" must be a date (YYYY-MM-DD).`);
  } else if (reviewBy < today) {
    problems.push(
      `${label} expired on ${entry.reviewBy}: check whether tests can replace it now, then remove it or renew it.`,
    );
  } else if ((reviewBy - today) / DAY_MS > MAX_REVIEW_DAYS) {
    problems.push(`${label}: "reviewBy" may be at most a year ahead.`);
  }
  return problems;
}

/**
 * Applies the exceptions file (parsed, or null without one) to the
 * violations. Returns the violations no entry allows, the problems with the
 * entries (malformed, expired, or no longer applying) and how many violations
 * were allowed. `now` is the state for RULES[...].persists.
 */
export function applyExceptions(
  file,
  violations,
  { today, now, runtimeChecked },
) {
  const problems = [];
  const entries = file?.exceptions ?? [];
  if (!Array.isArray(entries)) {
    return {
      violations,
      problems: [`${EXCEPTIONS}: "exceptions" must be a list.`],
      allowed: 0,
    };
  }
  const usable = entries.map(
    (entry) => entry !== null && typeof entry === "object",
  );
  // Each entry allows one violation: two identical lines need two entries.
  // A test-skip entry may also stand for one test skipped at run time.
  const used = new Set();
  const usedAtRunTime = new Set();
  const remaining = violations.filter((found) => {
    const index = entries.findIndex(
      (entry, i) => usable[i] && !used.has(i) && allows(entry, found),
    );
    if (index !== -1) {
      used.add(index);
      return false;
    }
    const standIn = entries.findIndex(
      (entry, i) =>
        usable[i] && !usedAtRunTime.has(i) && allowsAtRunTime(entry, found),
    );
    if (standIn === -1) return true;
    usedAtRunTime.add(standIn);
    return false;
  });
  const seen = new Map();
  entries.forEach((entry, index) => {
    const label = `${EXCEPTIONS}: exception ${index + 1}${usable[index] ? ` ${exceptionKey(entry)}` : ""}`;
    if (!usable[index]) {
      problems.push(`${label} must be an object.`);
      return;
    }
    problems.push(...entryProblems(entry, label, today));
    const rule = RULES[entry.rule];
    const nth = (seen.get(exceptionKey(entry)) ?? 0) + 1;
    seen.set(exceptionKey(entry), nth);
    if (
      !rule ||
      used.has(index) ||
      usedAtRunTime.has(index) ||
      (rule.runtime && !runtimeChecked)
    ) {
      return;
    }
    if (rule.persists?.(entry, now, nth)) return;
    problems.push(
      `${label} no longer applies: what it allows is gone; remove it.`,
    );
  });
  return {
    violations: remaining,
    problems,
    allowed: violations.length - remaining.length,
  };
}

// ---------------------------------------------------------------------------
// All together.

/**
 * Checks a change. `base` and `head`: { vitestConfig, ci, packageJson (texts or
 * null), scope ({ coverageInclude, coverageExclude } or null) }; head also has
 * readFile(path) (content or null). `changes`: parseDiff(). `inScope(path)`:
 * the coverage scope now. `exceptions`: the parsed exceptions file or null.
 * `testReport`: the parsed Vitest JSON report, null when it is missing, or
 * undefined when not checked. `testFiles`: the test files that must be in it
 * (repository paths). `files`: every file of the repository, for other
 * Vitest configs.
 */
export function checkQualityGates({
  base,
  head,
  changes,
  inScope,
  exceptions,
  today,
  testReport,
  testFiles = [],
  files = [],
  repoRoot = ".",
  databaseUrl,
}) {
  const report = [];
  if (testReport !== undefined && !databaseUrl) {
    report.push(
      violation(
        "test-database",
        "TEST_DATABASE_URL",
        undefined,
        "TEST_DATABASE_URL is not set where this check runs, so it cannot tell whether the database tests ran. In CI the test job's env sets it for every step.",
      ),
    );
  }
  if (testReport === null) {
    report.push(
      violation(
        "test-report",
        "missing",
        undefined,
        "The Vitest JSON report is missing, so skipped tests cannot be checked (reporters and outputFile in vitest.config.mts).",
      ),
    );
  } else if (testReport !== undefined) {
    report.push(
      ...skippedTestViolations(testReport, { repoRoot, databaseUrl }),
      ...notRunViolations(testReport, { repoRoot, testFiles }),
    );
  }
  const violations = [
    ...thresholdViolations(base.vitestConfig, head.vitestConfig),
    ...scopeSourceViolations(head.vitestConfig),
    ...scopeViolations(base.scope, head.scope),
    ...testScriptViolations(base.packageJson, head.packageJson),
    ...testsJobViolations(head.ci),
    ...minViolations(base.ci, head.ci),
    ...aggregatorViolations(head.ci),
    ...lineViolations(changes, { readFile: head.readFile, inScope }),
    ...otherConfigViolations(files),
    ...report,
  ];
  const now = {
    thresholds:
      (head.vitestConfig === null ? null : thresholdsOf(head.vitestConfig)) ??
      {},
    scope: head.scope,
    testScript:
      head.packageJson === null ? null : testScriptOf(head.packageJson),
    changedLinesMin: head.ci === null ? null : changedLinesMin(head.ci),
    countLines: (path, line) =>
      (head.readFile(path) ?? "")
        .split("\n")
        .filter((text) => text.trim() === line).length,
  };
  return applyExceptions(exceptions, violations, {
    today,
    now,
    runtimeChecked: testReport !== undefined,
  });
}

/** The report: lines for stdout (passed) or stderr (failed). */
export function formatResult(result, { base, testReport, databaseUrl }) {
  if (result.violations.length === 0 && result.problems.length === 0) {
    const allowed = result.allowed
      ? ` (${result.allowed} by exception${result.allowed === 1 ? "" : "s"})`
      : "";
    const tests =
      testReport === undefined
        ? ""
        : databaseUrl
          ? "; no test was skipped"
          : "; skipped tests not checked (TEST_DATABASE_URL is not set)";
    return [
      `Quality gates: nothing weakened against ${base}${allowed}${tests}.`,
    ];
  }
  const out = ["Quality gate violations:", ""];
  for (const found of result.violations) {
    out.push(
      `  - ${found.message}`,
      `    exception key: ${exceptionKey(found)}`,
    );
  }
  for (const problem of result.problems) out.push(`  - ${problem}`);
  out.push(
    "",
    `See "Test coverage and the test gates" in AGENTS.md: fix the cause (add or fix tests). A deliberate exception needs a person's approval and an entry in ${EXCEPTIONS} with the key above, a reason, when it can go (removeWhen) and a review date (reviewBy) at most a year ahead.`,
  );
  return out;
}

// ---------------------------------------------------------------------------
// CLI.

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { base: undefined, testReport: undefined };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    const value = () => {
      const next = inline ?? argv[++i];
      if (next === undefined) throw new UsageError(`${flag} needs a value`);
      return next;
    };
    if (flag === "--base") options.base = value();
    else if (flag === "--test-report") options.testReport = value();
    else throw new UsageError(`Unknown argument: ${argv[i]}`);
  }
  if (!options.base) throw new UsageError("--base <git ref> is required");
  if (options.base.startsWith("-")) {
    throw new UsageError(`--base must be a git ref, got "${options.base}"`);
  }
  return options;
}

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** The exports of scripts/coverage-scope.mjs from its text, or null without one. */
export async function loadScope(text) {
  if (text === null) return null;
  const scope = await import(
    `data:text/javascript;base64,${Buffer.from(text).toString("base64")}`
  );
  for (const name of ["coverageInclude", "coverageExclude"]) {
    if (!Array.isArray(scope[name])) {
      throw new Error(`${COVERAGE_SCOPE} must export ${name} as a list`);
    }
  }
  return {
    coverageInclude: scope.coverageInclude,
    coverageExclude: scope.coverageExclude,
  };
}

/** Untracked files as a diff of added lines (parseDiff() shape), so a local run sees them. */
function untrackedChanges(root, readFile) {
  const changes = new Map();
  const paths = git(["ls-files", "--others", "--exclude-standard", "-z"], root)
    .split("\0")
    .filter(Boolean);
  for (const path of paths) {
    const text = readFile(path);
    if (text === null) continue;
    changes.set(
      path,
      new Map(text.split("\n").map((line, i) => [i + 1, line])),
    );
  }
  return changes;
}

export async function main(
  argv,
  {
    cwd = process.cwd(),
    log = console.log,
    error = console.error,
    now = new Date(),
    env = process.env,
  } = {},
) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    error(`${e.message}\n`);
    error(
      "Usage: node scripts/check-quality-gates.mjs --base <git ref> [--test-report coverage/test-report.json]",
    );
    return 2;
  }

  const root = git(["rev-parse", "--show-toplevel"], cwd).trim();
  let mergeBase;
  let diff;
  try {
    mergeBase = git(["merge-base", options.base, "HEAD"], root).trim();
    diff = git(
      [
        "-c",
        "core.quotePath=false",
        "diff",
        "-U0",
        "-M",
        "--no-color",
        "--no-ext-diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        mergeBase,
      ],
      root,
    );
  } catch (e) {
    error(
      `Could not compare with ${options.base}. Is the base fetched, with enough history for a merge base?\n${e.stderr ?? e.message}`,
    );
    return 2;
  }
  const atBase = (path) => {
    try {
      return git(["show", `${mergeBase}:${path}`], root);
    } catch {
      return null;
    }
  };
  const readFile = (path) => {
    const absolute = join(root, path);
    return existsSync(absolute) ? readFileSync(absolute, "utf8") : null;
  };

  let exceptions = null;
  const exceptionsText = readFile(EXCEPTIONS);
  try {
    exceptions = exceptionsText === null ? null : JSON.parse(exceptionsText);
  } catch (e) {
    error(`${EXCEPTIONS} is not valid JSON: ${e.message}`);
    return 2;
  }

  let testReport;
  if (options.testReport !== undefined) {
    const path = isAbsolute(options.testReport)
      ? options.testReport
      : resolve(cwd, options.testReport);
    testReport = existsSync(path)
      ? JSON.parse(readFileSync(path, "utf8"))
      : null;
  }

  // Imported here, so the agent guard, which imports this file, does not
  // depend on them.
  const { createScopeMatcher, parseDiff } =
    await import("./check-changed-coverage.mjs");
  const headScope = await loadScope(readFile(COVERAGE_SCOPE));
  const changes = parseDiff(diff);
  for (const [path, added] of untrackedChanges(root, readFile)) {
    changes.set(path, added);
  }
  const listed = (args) =>
    git(["ls-files", "-z", ...args], root)
      .split("\0")
      .filter(Boolean);
  const tracked = listed([]).filter((path) => existsSync(join(root, path)));
  const mustRun = createScopeMatcher(
    testSelectionGlobs(atBase(VITEST_CONFIG), readFile(VITEST_CONFIG)),
    [],
  );
  const result = checkQualityGates({
    base: {
      vitestConfig: atBase(VITEST_CONFIG),
      ci: atBase(WORKFLOW),
      packageJson: atBase(PACKAGE_JSON),
      scope: await loadScope(atBase(COVERAGE_SCOPE)),
    },
    head: {
      vitestConfig: readFile(VITEST_CONFIG),
      ci: readFile(WORKFLOW),
      packageJson: readFile(PACKAGE_JSON),
      scope: headScope,
      readFile,
    },
    changes,
    inScope: headScope
      ? createScopeMatcher(headScope.coverageInclude, headScope.coverageExclude)
      : () => false,
    exceptions,
    today: new Date(now.toISOString().slice(0, 10)),
    testReport,
    testFiles: tracked.filter(mustRun),
    files: [...tracked, ...listed(["--others", "--exclude-standard"])],
    repoRoot: root,
    databaseUrl: env.TEST_DATABASE_URL,
  });
  const lines = formatResult(result, {
    base: options.base,
    testReport,
    databaseUrl: env.TEST_DATABASE_URL,
  });
  let failed = result.violations.length > 0 || result.problems.length > 0;
  for (const line of lines) (failed ? error : log)(line);

  // In CI (with a test report), the base branch's copies of this check and
  // of the changed-lines gate run too: a pull request that loosens one of
  // them still has to pass the old one.
  if (options.testReport !== undefined && !env[BASE_COPY_ENV]) {
    const code = runBaseCopy({
      argv,
      root,
      base: options.base,
      min: changedLinesMin(readFile(WORKFLOW)) ?? 80,
      cwd,
      env,
      log,
      error,
    });
    failed ||= code !== 0;
  }
  return failed ? 1 : 0;
}

/**
 * Runs the copies on `base` of this check (with the same arguments) and of
 * the changed-lines gate (with --min `min`), and returns 1 when either fails;
 * 0 when the base has no copy yet or the same files as the working tree.
 */
export function runBaseCopy({ argv, root, base, min, cwd, env, log, error }) {
  const texts = new Map();
  for (const file of BASE_COPY_FILES) {
    try {
      texts.set(file, git(["show", `${base}:scripts/${file}`], root));
    } catch {
      log(
        `Quality gates: ${base} has no scripts/${file} yet, so only this branch's copy of the checks ran.`,
      );
      return 0;
    }
  }
  const same = BASE_COPY_FILES.every((file) => {
    const path = join(root, "scripts", file);
    return existsSync(path) && readFileSync(path, "utf8") === texts.get(file);
  });
  if (same) {
    log(
      `Quality gates: the checks on ${base} are the same as this branch's; they ran once.`,
    );
    return 0;
  }
  const dir = mkdtempSync(join(tmpdir(), "quality-gates-base-"));
  try {
    mkdirSync(join(dir, "scripts"));
    for (const [file, text] of texts) {
      writeFileSync(join(dir, "scripts", file), text);
    }
    let failed = false;
    for (const [script, args] of [
      ["check-quality-gates.mjs", argv],
      ["check-changed-coverage.mjs", ["--base", base, "--min", String(min)]],
    ]) {
      const result = spawnSync(
        process.execPath,
        [join(dir, "scripts", script), ...args],
        {
          cwd,
          env: { ...env, [BASE_COPY_ENV]: "1" },
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        },
      );
      const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trimEnd();
      const status = result.status ?? 1;
      const report = status === 0 ? log : error;
      report(
        `Quality gates: the copy of scripts/${script} on ${base} ${status === 0 ? "passes" : `fails (exit ${status})`}${output ? ":" : "."}`,
      );
      if (output) report(output);
      failed ||= status !== 0;
    }
    return failed ? 1 : 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether this file is the script node was started with (not imported). */
function isEntryPoint() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2));
}
