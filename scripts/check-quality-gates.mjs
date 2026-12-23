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
// 3. In .github/workflows/ci.yml the "test" job must be exactly the canonical
//    copy below (only comments, blank lines and the version of an action may
//    differ): it runs, unconditionally, `npm run test:coverage` (whose script
//    in package.json may not change), the changed-lines gate (with a --min no
//    lower than on the base) and this check, with TEST_DATABASE_URL set in
//    the job's env and in no step's. Every job must be in the `needs` of the
//    "all-required" job, which must otherwise be its canonical copy below
//    (`if: always()` and a script that counts only "success"). In both jobs
//    every step that runs a command has `shell: bash`, so no `defaults:` can
//    swap in a shell that skips it. The "e2e" job, which runs the browser
//    tests (`npm run test:e2e`), must be its canonical copy too, with the
//    same rules for the shell. It runs every spec of the Playwright projects,
//    so a new spec file needs no change to it. So any change to one of these
//    jobs needs the same change here, also one that only makes it stricter.
// 4. The canonical copies may differ from the base branch's only by being
//    stricter (STRICTER): a higher --min, and steps added after the last one
//    that only run a command. So a stricter job changes its canonical copy
//    in the same pull request, and that becomes the floor: a later pull
//    request that lowers --min again or removes the step fails, also when it
//    changes the canonical copy back. No exception can allow any other change
//    to the frozen jobs: an entry could not say what may differ, and it would
//    also cover later changes. A neutral change to one line of the test or
//    e2e job (a MySQL digest, a Node version, a step's name, or a setup-node
//    step that reads the Node version from .nvmrc instead of naming it, see
//    KEY_CHANGES) passes with a person's approval recorded in
//    .github/ci-job-changes.json, one entry per line, in the pull request
//    that makes it (CI_JOB_CHANGES); the base branch's copy of this check
//    reads it too, once it has this route. A line added, removed or moved,
//    a key that decides whether or how a step runs, and the all-required job
//    have no route: they need a change to this comparison. A base branch
//    whose copy of this check predates the freeze of a job (FROZEN_LATER)
//    has no canonical copy of it, so that one is not compared.
// 5. Coverage ignore hints (for v8, c8, istanbul or node:coverage) in code in
//    the coverage scope need an exception entry each: every such line in the
//    file counts, also one that an earlier pull request added. Lines that
//    skip, focus or postpone tests in test files are refused outright, with
//    no exception: `.fails` and `.todo` (a bug's test comes in the pull
//    request that fixes it, as an ordinary test that passes), and `.skip`,
//    `.only`, `skipIf`/`runIf`, `xit`/`fit` and `skip()`, which nothing
//    needs. The database tests do not skip either: without a test database
//    they fail (describeDb in tests/db/helpers.ts).
// 6. No Vitest config other than vitest.config.mts may exist: Vitest loads
//    vitest.config.ts before it, and a workspace file replaces its projects.
// 7. With --test-report (Vitest's JSON report, see vitest.config.mts), as in
//    CI: TEST_DATABASE_URL must be set, no test may have been skipped (no
//    exception), no test may be marked `fails`, skipped, focused or to do in
//    the report of scripts/test-modes-reporter.mjs next to it (no exception,
//    also not for the database tests; it sees every spelling, such as
//    { fails: true } or a helper), and every
//    tracked test file must be in the report: those
//    the include patterns of vitest.config.mts select, on the base and now,
//    and every file below src/ and tests/ that Vitest names a test file
//    (*.{test,spec}.?(c|m)[jt]s?(x), so not snapshots or fixtures). A test
//    file that Vitest no longer selects (an exclude, a narrower include,
//    other projects) fails like a skipped test. The line patterns of 5. are
//    a fast first look; this is the check.
// 8. A tracked test file that git sees renamed to a path that is not a test
//    file's (x.test.ts to x.ts) fails: its tests would leave the run unseen.
// 9. The browser tests keep their retries and time limits, a flaky test
//    keeps failing the job, and every browser test runs: every line of
//    playwright.config.ts that sets a retry, a time limit, the flaky rule,
//    the reporters or which specs run has a form of E2E_SETTINGS, once each
//    (testMatch once per project), with a value in range (lower is stricter
//    and passes; more retries, a longer limit or none fail); the summary
//    reporter (E2E_REPORTER), which fails a run with a skipped test or a
//    spec file that produced no test, is in the reporter list once; no line
//    leaves tests out (testIgnore, grep, grepInvert, shard); the test:e2e
//    script is exactly `playwright test` (a flag would override the
//    config); and no code below e2e/ sets retries, leaves tests out
//    (`testIgnore`, `testMatch`, `grep`, `grepInvert`, `shard`), sets a
//    time limit other than a plain `timeout: N` no longer than the config's
//    expect limit (`.setTimeout(` never), or marks a test skipped, slow,
//    fixme or expected to fail, also as a shorthand property ({ retries }).
//    No exception can allow it.
//
// In CI (with --test-report) this copy also runs the base branch's copies of
// this check and of the changed-lines gate, and fails when either fails. The
// base branch's copy compares the jobs with its own canonical copies, and
// accepts a job that is only stricter than them, so a pull request that only
// makes a job stricter (and changes the canonical copy with it, see 4.)
// passes there too, in one pull request. That is a second opinion, not a
// guarantee: it runs only because this copy calls it, so a pull request that
// changes this copy can also drop the call. Code that the test job runs before
// this check (tests, configs, npm scripts) could also change it. These checks
// catch mistakes and quiet shortcuts in a review; only a workflow that pull
// requests cannot edit would make them tamper-proof.
//
// A deliberate exception needs an entry in .github/quality-gate-exceptions.json
// with the rule, target and value that this check prints, a reason, when it
// can go and a review date at most a year ahead. One entry allows one
// violation: two identical lines need two entries, for as long as both lines
// are there. An entry fails once its date has passed or once what it allows
// is gone. Some rules have no exception at all (RULES, `refused`), and an
// entry for one of them fails. Changing this script, the exceptions or the
// gates is a decision for a person: see "Test coverage and the test gates"
// in AGENTS.md.
//
// No dependencies of its own: plain Node and git. It imports parseDiff and
// createScopeMatcher from check-changed-coverage.mjs, which needs nothing on
// import; that gate loads the `typescript` devDependency only when it reads
// the changed files. The base branch's copy of the gate runs from a
// temporary folder with no node_modules, in the working directory, so it
// loads `typescript` from there (runBaseCopy). What counts as stricter comes
// from check-dependency-policy.mjs, which the audit job uses the same way.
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
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  exportsAtCommit,
  isSameOrStricter,
  stricterDifference,
} from "./check-dependency-policy.mjs";

export { isSameOrStricter };

export const VITEST_CONFIG = "vitest.config.mts";
export const COVERAGE_SCOPE = "scripts/coverage-scope.mjs";
export const WORKFLOW = ".github/workflows/ci.yml";
export const PACKAGE_JSON = "package.json";
export const EXCEPTIONS = ".github/quality-gate-exceptions.json";
export const TESTS_JOB = "test";
export const AGGREGATOR_JOB = "all-required";
export const E2E_JOB = "e2e";
export const E2E_COMMAND = "npm run test:e2e";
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
// This check, as the repository has it. Only this copy runs the base branch's
// copy (main()); that one runs from a temporary folder, so it does not start
// its own base's copy again. No switch turns the base branch's copy off.
export const SELF = "scripts/check-quality-gates.mjs";
// The files the base branch's copy needs, below scripts/.
export const BASE_COPY_FILES = [
  "check-quality-gates.mjs",
  "check-changed-coverage.mjs",
  "coverage-scope.mjs",
  "check-dependency-policy.mjs",
];
// Test files that must run whatever vitest.config.mts selects: the files
// Vitest names test files (its default include,
// `**/*.{test,spec}.?(c|m)[jt]s?(x)`) below src/ and tests/, so not
// snapshots (x.test.ts.snap) or fixtures (x.test.json).
const TEST_FILE_NAME = "*.{test,spec}.{,c,m}{j,t}s{,x}";
export const REQUIRED_TEST_GLOBS = [
  `src/**/${TEST_FILE_NAME}`,
  `tests/**/${TEST_FILE_NAME}`,
];
/** Vitest configs that would replace or shadow vitest.config.mts. */
export const isOtherVitestConfig = (path) =>
  path !== VITEST_CONFIG &&
  !path.split("/").includes("node_modules") &&
  /(?:^|\/)vitest\.(?:config|workspace|projects)\.(?:[cm]?[jt]s|jsonc?)$/.test(
    path,
  );
// The canonical copy of the test job. ci.yml must match it line for line;
// only comments, blank lines and the version after `@` in `uses:` (Dependabot
// updates it) may differ. Anything else, such as another shell, a
// `working-directory:`, a job-level `defaults:`, another env key or step, or
// a step moved, could switch the tests or the gates off, so it needs the same
// change here, which the agent guard asks about and a reviewer sees. This copy
// may only get stricter than the base branch's (rule 4), and later copies of
// this check read it, when it is on their base branch, through the names
// TESTS_JOB_CANONICAL and AGGREGATOR_CANONICAL (baseCanonicalCopies()): keep
// them.
// Every step that runs a command names its shell (`shell: bash`), here and in
// the aggregator below: a step's own `shell:` wins over the `defaults: run:
// shell:` of the workflow and the job. Without it, a no-op shell there
// (`shell: "true {0}"`) would make the tests and the gates, this check among
// them, pass without running.
export const TESTS_JOB_CANONICAL = `  ${TESTS_JOB}:
    name: Tests
    runs-on: ubuntu-latest
    services:
      mysql:
        image: percona/percona-server:8.4@sha256:b07e51c6f1875e52db619aca6cf2da877cadbc22185186396085ef51b3c657df
        env:
          MYSQL_ROOT_PASSWORD: lebenshilfe
          MYSQL_DATABASE: lebenshilfe_test
        ports:
          - 3306:3306
        options: >-
          --health-cmd="mysqladmin ping -h localhost -uroot -plebenshilfe"
          --health-interval=5s
          --health-timeout=5s
          --health-retries=20
    env:
      TEST_DATABASE_URL: mysql://root:lebenshilfe@127.0.0.1:3306/lebenshilfe_test
    steps:
      - name: Checkout repository
        uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - name: Setup Node.js
        uses: actions/setup-node@v7
        with:
          node-version-file: .nvmrc
          cache: "npm"
      - name: Install dependencies
        run: npm ci
        shell: bash
      - name: Generate Prisma Client
        run: npx prisma generate
        shell: bash
      - name: Apply migrations to the test database
        run: npx prisma migrate deploy
        shell: bash
        env:
          DATABASE_URL: \${{ env.TEST_DATABASE_URL }}
      - name: Run tests with coverage
        run: ${TEST_COMMAND}
        shell: bash
      - name: Check coverage of changed lines
        if: ${PR_ONLY}
        env:
          BASE_REF: ${BASE_REF}
        run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80
        shell: bash
      - name: Check that the test gates are not weakened
        if: ${PR_ONLY}
        env:
          BASE_REF: ${BASE_REF}
        run: ${QUALITY_GATES_COMMAND}
        shell: bash
      - name: Upload coverage report
        if: \${{ !cancelled() }}
        uses: actions/upload-artifact@v7
        with:
          name: coverage
          path: coverage/`;
// The canonical copy of the aggregator job, which decides whether every
// required job passed: only comments, blank lines and the jobs listed in
// `needs` may differ (every job must be there, see aggregatorViolations()),
// and steps added after its last one (see STRICTER).
export const AGGREGATOR_CANONICAL = `  all-required:
    name: All required CI passed
    if: always()
    needs: <every job>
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
          echo "Every required job succeeded."`;
// The canonical copy of the browser-test job: as for the test job, ci.yml
// must match it line for line, and only comments, blank lines and the version
// after `@` in `uses:` may differ, besides steps added after its last one
// (see STRICTER). Every step that runs a command names its shell. The job
// runs every spec of the Playwright projects (playwright.projects.ts), so a
// new spec file needs no change here. Later copies of this check read it
// through the name E2E_JOB_CANONICAL (baseCanonicalCopies()): keep it.
export const E2E_JOB_CANONICAL = `  ${E2E_JOB}:
    name: E2E
    runs-on: ubuntu-latest
    timeout-minutes: 15
    services:
      mysql:
        image: percona/percona-server:8.4@sha256:b07e51c6f1875e52db619aca6cf2da877cadbc22185186396085ef51b3c657df
        env:
          MYSQL_ROOT_PASSWORD: e2e-root-password
          MYSQL_DATABASE: lebenshilfe_e2e
        ports:
          - 3306:3306
        options: >-
          --health-cmd="mysqladmin ping --host=127.0.0.1 --protocol=tcp --user=root --password=e2e-root-password --silent"
          --health-interval=5s
          --health-timeout=5s
          --health-retries=20
      s3:
        image: rustfs/rustfs:1.0.4@sha256:ed9210d6411d77ffceb70d94b964a3cb7d225983368bc25bebe01e995293dcc2
        env:
          RUSTFS_ACCESS_KEY: lebenshilfe-e2e
          RUSTFS_SECRET_KEY: lebenshilfe-e2e-secret
        ports:
          - 9000:9000
        options: >-
          --health-cmd="curl -f http://127.0.0.1:9000/health"
          --health-interval=5s
          --health-timeout=5s
          --health-retries=20
    env:
      E2E_DATABASE_URL: mysql://root:e2e-root-password@127.0.0.1:3306/lebenshilfe_e2e
      E2E_S3_ENDPOINT: http://127.0.0.1:9000
    steps:
      - name: Checkout repository
        uses: actions/checkout@v7
      - name: Setup Node.js
        uses: actions/setup-node@v7
        with:
          node-version-file: .nvmrc
          cache: "npm"
      - name: Install dependencies
        run: npm ci
        shell: bash
      - name: Generate Prisma Client
        run: npx prisma generate
        shell: bash
      - name: Install Chromium and its system dependencies
        run: npx playwright install --with-deps --only-shell chromium
        shell: bash
      - name: Build the app and run the E2E tests
        timeout-minutes: 10
        run: ${E2E_COMMAND}
        shell: bash
      - name: Upload the Playwright report and traces
        if: \${{ !cancelled() }}
        uses: actions/upload-artifact@v7
        with:
          name: playwright-report
          path: |
            playwright-report/
            test-results/
          retention-days: 14`;

/**
 * The --min of the changed-lines gate, which may only go up, to at most 100
 * (check-changed-coverage.mjs refuses more): a StricterValue, see
 * check-dependency-policy.mjs.
 */
export const STRICTER_MIN = {
  pattern:
    /^(node scripts\/check-changed-coverage\.mjs --base "origin\/\$BASE_REF" --min )(\d+(?:\.\d+)?)$/,
  stricter: (found, expected) =>
    Number(found) >= Number(expected) && Number(found) <= 100,
  rule: (expected) =>
    `--min may only stay ${expected} or go up, to at most 100`,
};

// What a canonical copy may gain over the base branch's (rule 4), and what
// the base branch's copy of this check, comparing a job with its own older
// canonical copy, accepts as only stricter, so that a stricter job passes in
// one pull request (see "Stricter is fine" in check-dependency-policy.mjs): a
// higher --min in the test job, and in both jobs steps added after the last
// one that only run a command (`run:` and `shell: bash`, at most a `name:`).
// A job added to the needs of the aggregator was already fine: its canonical
// copy stands for every job there.
export const STRICTER = {
  [TESTS_JOB]: { stricter: [STRICTER_MIN], steps: true },
  [AGGREGATOR_JOB]: { stricter: [], steps: true },
  [E2E_JOB]: { stricter: [], steps: true },
};

/** The canonical copies of the frozen jobs, by job id. */
export const CANONICAL_JOBS = {
  [TESTS_JOB]: TESTS_JOB_CANONICAL,
  [AGGREGATOR_JOB]: AGGREGATOR_CANONICAL,
  [E2E_JOB]: E2E_JOB_CANONICAL,
};

/**
 * The jobs frozen after the first copy of this check: a base branch whose
 * copy predates their freeze has no canonical copy of them to compare this
 * one with (canonicalViolations()). Once the base has one, it is the floor.
 */
export const FROZEN_LATER = new Set([E2E_JOB]);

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
 * stay put. Regular expression literals count as code. With `keepKeys`, a
 * string that names a property in brackets (`it["fails"]`) stays: it is code
 * in all but spelling.
 */
export function blankLiterals(
  text,
  { keepComments = false, keepStrings = false, keepKeys = false } = {},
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
      const key =
        keepKeys &&
        closed &&
        /^[\w$]+$/.test(inside) &&
        /\[\s*$/.test(out) &&
        /^\s*\]/.test(text.slice(j + 1));
      out += char + (keepStrings || key ? inside : blank(inside));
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
// A test function: it, test, describe, suite or bench, or a name that ends in
// one in camel case (describeDb, dbTest, ...). Only what is read from one of
// these counts, so a property such as `page.skip`, `filters.only` or
// `result.todo` does not.
const TEST_FUNCTION = String.raw`(?<![\w$.])(?:it|test|describe|suite|bench|[A-Za-z_$][\w$]*(?:It|Test|Describe|Suite|Bench|Db))(?![\w$])`;
// The properties read on the way: `.concurrent`, or `["concurrent"]`
// (blankLiterals() with keepKeys), then the one that names the mode.
const CHAIN = String.raw`(?:\s*(?:\.\s*[\w$]+|\[\s*["'\`][\w$]+["'\`]\s*\]))*?\s*(?:\.\s*|\[\s*["'\`])`;
const modeOf = (modes) =>
  new RegExp(`${TEST_FUNCTION}${CHAIN}(?:${modes})(?![\\w$])`);
// `.fails` (a test that passes while it fails, for a known bug) and `.todo`
// (a test to write later), on it, test, describe, suite or bench, also
// chained (`it.concurrent.fails`, `test.fails.each`) or in brackets
// (`it["fails"]`), and Vitest's options form (`it("x", { fails: true }, ...)`).
// The run-time check (testModeViolations()) sees every other spelling.
const FAILS_OR_TODO = new RegExp(
  `${modeOf("fails|todo").source}|\\b(?:fails|todo)\\s*:\\s*true\\b`,
);
const SKIP = new RegExp(
  [
    modeOf("skip|only|todo|fails|skipIf|runIf").source,
    FAILS_OR_TODO.source,
    // ctx.skip(), and skip() from the test context.
    String.raw`\.\s*skip\s*\(`,
    String.raw`(?:^|[^\w$.])skip\s*\(`,
    String.raw`\b[xf](?:it|test|describe)\s*\(`,
  ].join("|"),
);
/** Whether a line (blankLiterals() with comments) holds a coverage ignore hint. */
export const hasIgnoreHint = (line) => HINT.test(line);
/** Whether a line of code (blankLiterals() with keepKeys) skips, focuses or postpones a test. */
export const hasSkip = (line) => SKIP.test(line);
/** Whether a line of code (blankLiterals() with keepKeys) marks a test `.fails` or `.todo`. */
export const hasFailsOrTodo = (line) => FAILS_OR_TODO.test(line);

/** Why `.fails` and `.todo` are refused, for messages here and in the agent guard. */
export const FAILS_OR_TODO_RULE =
  "`.fails` and `.todo` (it.fails, test.todo, describe.todo, ...) are never allowed, and no exception can allow them: a bug's test comes in the same pull request as its fix, as an ordinary test that passes.";
/** Why skipping and focusing tests is refused, for messages. */
export const SKIP_RULE =
  "Skipping or focusing tests (.skip, .only, skipIf/runIf, xit/xdescribe, fit, skip()) is not allowed, and no exception can allow it, also not for the database tests: without a test database they fail.";
/** Why the frozen jobs get no exception, for messages. */
export const FROZEN_JOB_RULE =
  'The "test", "all-required" and "e2e" jobs are frozen, and no exception can allow a change to them: an entry could not say what may differ, and it would also cover what later pull requests change in the job. Only comments, blank lines, the versions of actions and the stricter changes may differ (a higher --min, steps added after the last one that only run a command, a job added to the needs), with the same change to the canonical copy. A neutral change to one line of the test or e2e job, such as a new digest of the MySQL image or another Node version, needs a person\'s approval recorded in .github/ci-job-changes.json, not an exception. Anything else needs a deliberate change to how this check compares, approved by the code owner.';
/** Why tests that are marked to fail, skipped, focused or to do at run time are refused, for messages. */
export const TEST_MODE_RULE =
  'At run time no test may be marked `fails` (in any spelling: it.fails, { fails: true }, it["fails"], a helper), skipped, focused or to do, and no exception can allow one, also not for the database tests (tests/db/).';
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

// A job's `  id:` line, also with a comment after it.
const JOB_ID = /^ {2}([\w-]+):\s*(?:#.*)?$/;

/** The `  id:` lines of the jobs of a workflow, with the lines below each. */
function jobDefinitions(ci) {
  const definitions = [];
  for (const line of jobLines(ci)) {
    const id = JOB_ID.exec(line);
    if (id) definitions.push({ id: id[1], lines: [] });
    else definitions.at(-1)?.lines.push(line);
  }
  return definitions;
}

/** The lines below `jobs:`, up to the next top-level key. */
function jobLines(ci) {
  const lines = (ci ?? "").split("\n");
  const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^[^\s#]/.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

/**
 * The lines at a job's indent below `jobs:` that are not a job's `  id:`
 * line as this check reads it (a quoted id, a value on the same line):
 * such a job would escape the `needs` of the "all-required" job.
 */
export const unreadableJobLines = (ci) =>
  jobLines(ci).filter((line) => /^ {2}[^\s#]/.test(line) && !JOB_ID.test(line));

/** The jobs of a workflow: Map of job id to the lines below its `  id:` line. */
export function workflowJobs(ci) {
  return new Map(jobDefinitions(ci).map(({ id, lines }) => [id, lines]));
}

/** How many times a workflow defines the job `id`. */
export const jobCount = (ci, id) =>
  jobDefinitions(ci).filter((job) => job.id === id).length;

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

/**
 * 3. A job that is only stricter than its canonical copy (`canonical`, with
 * `options`, see jobDifference()): right, but its canonical copy has to
 * change with it in the same pull request, or a later one could undo it
 * unnoticed. Null when the job is exactly its canonical copy.
 */
function notInCanonicalCopy(id, jobLines, canonical, options = {}) {
  const difference = jobDifference(jobLines, canonical, {
    anyNeeds: options.anyNeeds,
  });
  if (difference === null) return null;
  return violation(
    "canonical-copy",
    id,
    undefined,
    `${WORKFLOW}: the "${id}" job is stricter than its canonical copy in ${SELF}: expected ${describeLine(difference.expected, "no more lines")}, found ${describeLine(difference.found, "nothing")}. Make the same change to the canonical copy in this pull request, so that the stricter job becomes the floor, which a later pull request cannot undo.`,
  );
}

/**
 * 3. The "test" job and its test, changed-lines and quality-gate steps.
 * With `exact` (this check as the repository has it), the job must be its
 * canonical copy (`canonical`, TESTS_JOB_CANONICAL unless a test gives
 * another); without (the base branch's copy, which compares with its own
 * older canonical copy), it may also be only stricter (STRICTER), or differ
 * by lines that `approvals` approves (approvedDifference()).
 */
export function testsJobViolations(
  ci,
  { exact = true, canonical = TESTS_JOB_CANONICAL, approvals = null } = {},
) {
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
  if (jobCount(ci, TESTS_JOB) > 1) {
    add(
      "tests-job",
      "duplicate",
      `the "${TESTS_JOB}" job is defined more than once; this check reads only the last one.`,
    );
  }
  // Everything the rules below do not name: the job must be its canonical
  // copy. They stay, so that a weakened canonical copy still fails.
  // The base branch's copy accepts approved neutral changes against its own
  // older canonical copy; this copy holds the job to its canonical copy, and
  // that to the base branch's (canonicalViolations()).
  const difference = approvedDifference(
    TESTS_JOB,
    job,
    canonical,
    exact ? null : approvals,
    STRICTER[TESTS_JOB],
  );
  if (difference !== null) {
    add(
      "tests-job",
      "definition",
      `the "${TESTS_JOB}" job differs from its canonical copy in scripts/check-quality-gates.mjs: expected ${describeLine(difference.expected, "no more lines")}, found ${describeLine(difference.found, "nothing")}${describeReason(difference)}. Any other key or value (such as a shell other than \`shell: bash\`, working-directory:, defaults: or env:), step or order of steps could switch the tests or the gates off; only comments, blank lines and the versions of actions may differ. What only makes the job stricter (a higher --min, up to 100, and steps added after the last one that only run a command) needs the same change to the canonical copy. ${NEUTRAL_CHANGE_RULE} Anything else has no route, not even with a person's yes: no exception can allow it, and it needs a deliberate change to how this check compares, approved by the code owner.${describeRoute(difference)}`,
    );
  } else if (exact) {
    const stricter = notInCanonicalCopy(TESTS_JOB, job, canonical);
    if (stricter) found.push(stricter);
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
      `the "${TESTS_JOB}" job must set TEST_DATABASE_URL in its env: in CI the database tests use the job's MySQL service, and without it the run fails.`,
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

/**
 * 3. The "e2e" job, which runs the browser tests: like the test job, it must
 * be its canonical copy (`canonical`, E2E_JOB_CANONICAL unless a test gives
 * another), and without `exact` (the base branch's copy) it may also be only
 * stricter (STRICTER), or differ by lines that `approvals` approves
 * (approvedDifference()). The rules below stay, so that a weakened canonical
 * copy still fails. A new spec file needs no change to the job.
 */
export function e2eJobViolations(
  ci,
  { exact = true, canonical = E2E_JOB_CANONICAL, approvals = null } = {},
) {
  const job = workflowJobs(ci).get(E2E_JOB);
  const found = [];
  const add = (target, message) =>
    found.push(
      violation("e2e-job", target, undefined, `${WORKFLOW}: ${message}`),
    );
  if (!job) {
    add(
      "missing",
      `the "${E2E_JOB}" job is missing, so the browser tests do not run.`,
    );
    return found;
  }
  if (jobCount(ci, E2E_JOB) > 1) {
    add(
      "duplicate",
      `the "${E2E_JOB}" job is defined more than once; this check reads only the last one.`,
    );
  }
  const difference = approvedDifference(
    E2E_JOB,
    job,
    canonical,
    exact ? null : approvals,
    STRICTER[E2E_JOB],
  );
  if (difference !== null) {
    add(
      "definition",
      `the "${E2E_JOB}" job differs from its canonical copy in ${SELF}: expected ${describeLine(difference.expected, "no more lines")}, found ${describeLine(difference.found, "nothing")}${describeReason(difference)}. Any other key or value (such as \`if:\`, \`continue-on-error:\`, a shell other than \`shell: bash\`, working-directory:, defaults: or env:), step or order of steps could switch the browser tests off or let them fail unseen; only comments, blank lines and the versions of actions may differ. A new spec file needs no change here. Steps added after the last one that only run a command make the job stricter and need the same change to the canonical copy. ${NEUTRAL_CHANGE_RULE} Anything else has no route, not even with a person's yes: no exception can allow it, and it needs a deliberate change to how this check compares, approved by the code owner.${describeRoute(difference)}`,
    );
  } else if (exact) {
    const stricter = notInCanonicalCopy(E2E_JOB, job, canonical);
    if (stricter) found.push(stricter);
  }
  const always = "it must always run and fail the build";
  for (const key of ["if", "continue-on-error"]) {
    if (valueOf(job, 4, key) !== undefined) {
      add(key, `the "${E2E_JOB}" job has \`${key}:\`; ${always}.`);
    }
  }
  const step = jobSteps(job).find(
    (candidate) => candidate.get("run") === E2E_COMMAND,
  );
  if (!step) {
    add(
      E2E_COMMAND,
      `the "${E2E_JOB}" job has no step that runs \`${E2E_COMMAND}\`, so the browser tests do not run.`,
    );
    return found;
  }
  for (const key of ["if", "continue-on-error"]) {
    if (step.get(key) !== undefined) {
      add(
        `${E2E_COMMAND} ${key}`,
        `the step that runs \`${E2E_COMMAND}\` has \`${key}:\`; ${always}.`,
      );
    }
  }
  return found;
}

export const PLAYWRIGHT_CONFIG = "playwright.config.ts";
export const E2E_SCRIPT = "test:e2e";
export const E2E_SCRIPT_COMMAND = "playwright test";
export const E2E_SETTINGS_RULE =
  "The browser tests' retries and time limits may only get stricter, a flaky test fails the job, and every browser test runs; no exception can allow more retries, a longer time limit or none, a test left out (testIgnore, grep, grepInvert, shard, another testMatch, a missing summary reporter) or a test marked skipped, slow, fixme or expected to fail. Fix the cause of a slow or flaky test. Raising a limit needs a deliberate change to this check, approved by the code owner.";

// A number such as 60_000, or a product of numbers (9 * 60_000).
const AMOUNT = String.raw`(\d[\d_]*(?:\s*\*\s*\d[\d_]*)*)`;
const amountOf = (text) =>
  text
    .split("*")
    .reduce(
      (product, factor) => product * Number(factor.trim().replaceAll("_", "")),
      1,
    );

/**
 * 9. The forms that the lines of playwright.config.ts setting a retry, a
 * time limit or the flaky rule may have (as code, without comments and
 * strings), each exactly once. `min` and `max` bound the value in CI: a
 * lower one is stricter and passes; a time limit of 0 means none. In CI the
 * base branch's copy of this check runs too, with its own limits, so
 * raising a limit here and in the config together fails there.
 */
export const E2E_SETTINGS = [
  {
    form: "const isCI = !!process.env.CI;",
    pattern: /^const isCI = !!process\.env\.CI;$/,
  },
  {
    form: "  retries: isCI ? <0 to 2> : 0,",
    pattern: new RegExp(String.raw`^  retries: isCI \? ${AMOUNT} : 0,$`),
    min: 0,
    max: 2,
  },
  {
    form: "  failOnFlakyTests: isCI,",
    pattern: /^  failOnFlakyTests: (?:isCI|true),$/,
  },
  {
    form: "  timeout: <1 to 60_000>,",
    pattern: new RegExp(String.raw`^  timeout: ${AMOUNT},$`),
    min: 1,
    max: 60_000,
  },
  {
    form: "  expect: { timeout: <1 to 10_000> },",
    pattern: new RegExp(String.raw`^  expect: \{ timeout: ${AMOUNT} \},$`),
    min: 1,
    max: 10_000,
  },
  {
    form: "  globalTimeout: isCI ? <1 to 9 * 60_000> : 0,",
    pattern: new RegExp(String.raw`^  globalTimeout: isCI \? ${AMOUNT} : 0,$`),
    min: 1,
    max: 9 * 60_000,
  },
  {
    form: "    actionTimeout: <1 to 15_000>,",
    pattern: new RegExp(String.raw`^    actionTimeout: ${AMOUNT},$`),
    min: 1,
    max: 15_000,
  },
  {
    form: "    navigationTimeout: <1 to 30_000>,",
    pattern: new RegExp(String.raw`^    navigationTimeout: ${AMOUNT},$`),
    min: 1,
    max: 30_000,
  },
  // The web server's start (the build), not a test's: any value.
  {
    form: "    timeout: <the web server's start>,",
    pattern: new RegExp(String.raw`^    timeout: ${AMOUNT},$`),
  },
  // The reporters, once; E2E_REPORTER must be among them.
  { form: "  reporter: [", pattern: /^  reporter: \[$/ },
  // Each project runs every spec in its folder (playwright.projects.ts);
  // once per project (`repeat`).
  {
    form: "      testMatch: E2E_TEST_MATCH,",
    pattern: /^      testMatch: E2E_TEST_MATCH,$/,
    repeat: true,
  },
];
// A line that sets one of them, in any form.
const E2E_SETTING_WORD =
  /(?<![\w$])(?:retries|failOnFlakyTests|timeout|globalTimeout|actionTimeout|navigationTimeout|reporter|testMatch)(?![\w$])|(?<![\w$])isCI\s*=(?!=)/;
// Settings that leave tests out of a run: never allowed in the config.
const E2E_LEAVES_OUT =
  /(?<![\w$])(?:testIgnore|grep|grepInvert|shard)(?![\w$])/;
/**
 * The line of the reporter list that adds the summary reporter, which fails a
 * run with a skipped test or a spec file that produced no test. Required
 * once (strings count here).
 */
export const E2E_REPORTER =
  '    ...(isCI ? [["./scripts/e2e-summary-reporter.mjs"] as const] : []),';
/**
 * The longest time limit code below e2e/ may set (`timeout: N`, shorter is
 * stricter and fine), unless the config's expect limit is shorter.
 */
export const E2E_CODE_TIMEOUT = 10_000;
// Code below e2e/ that gives a test more retries, leaves tests out, or marks
// a test skipped, slow, fixme or expected to fail; also as a shorthand
// property ({ retries }).
const E2E_LOOSENING = new RegExp(
  String.raw`(?<![\w$])(?:retries|actionTimeout|navigationTimeout|testIgnore|testMatch|grep|grepInvert|shard)\s*[:,}]|\.\s*(?:setTimeout|slow|fixme|fail|skip)\s*\(|\[\s*["'\`](?:setTimeout|slow|fixme|fail|skip)["'\`]\s*\]`,
);
// A `timeout` property, also as a shorthand; only `timeout: <number>` from 1
// to the limit passes.
const E2E_TIMEOUT = /(?<![\w$])timeout\s*[:,}]/g;
const E2E_PLAIN_TIMEOUT = new RegExp(
  String.raw`^timeout\s*:\s*${AMOUNT}\s*(?:[,}]|$)`,
);

/**
 * Whether a line of code below e2e/ (without comments and strings) loosens
 * the browser tests; `maxTimeout` is the longest `timeout: N` that passes.
 */
export function e2eLooseningIn(line, maxTimeout = E2E_CODE_TIMEOUT) {
  if (E2E_LOOSENING.test(line)) return true;
  for (const match of line.matchAll(E2E_TIMEOUT)) {
    const plain = E2E_PLAIN_TIMEOUT.exec(line.slice(match.index));
    const value = plain ? amountOf(plain[1]) : NaN;
    if (!(value >= 1 && value <= maxTimeout)) return true;
  }
  return false;
}
export const hasE2eLoosening = (line) => e2eLooseningIn(line);
export const isE2eCode = (path) => path.startsWith("e2e/") && isCodeFile(path);

/** 9. The lines of playwright.config.ts (`config`) that break E2E_SETTINGS. */
export function e2eConfigViolations(config) {
  const found = [];
  const add = (target, message) =>
    found.push(
      violation(
        "e2e-settings",
        target,
        undefined,
        `${PLAYWRIGHT_CONFIG}: ${message}`,
      ),
    );
  const seen = E2E_SETTINGS.map(() => 0);
  const forms = E2E_SETTINGS.map(({ form }) => `\`${form.trim()}\``).join(", ");
  blankLiterals(config, { keepKeys: true })
    .split("\n")
    .forEach((text, index) => {
      const line = text.trimEnd();
      const at = `line ${index + 1}`;
      if (E2E_LEAVES_OUT.test(line)) {
        add(
          at,
          `\`${line.trim()}\` (${at}) leaves browser tests out of the run (testIgnore, grep, grepInvert, shard). Every browser test must run; fix a failing or flaky test instead of leaving it out.`,
        );
        return;
      }
      if (!E2E_SETTING_WORD.test(line)) return;
      const which = E2E_SETTINGS.findIndex(({ pattern }) => pattern.test(line));
      if (which === -1) {
        add(
          at,
          `\`${line.trim()}\` (${at}) sets a retry, a time limit, the flaky rule, the reporters or which specs run in a form this check cannot read. Write each as one of ${forms}, once (testMatch once per project).`,
        );
        return;
      }
      seen[which] += 1;
      const { pattern, min, max } = E2E_SETTINGS[which];
      if (max === undefined) return;
      const value = amountOf(pattern.exec(line)[1]);
      if (!(value >= min && value <= max)) {
        add(
          at,
          `\`${line.trim()}\` (${at}) is outside ${min} to ${max}: more retries, a longer time limit or none (0) would let a slow or flaky test pass. Fix the cause instead.`,
        );
      }
    });
  E2E_SETTINGS.forEach(({ form, repeat }, index) => {
    if (seen[index] === 1 || (repeat && seen[index] > 1)) return;
    add(
      form.trim(),
      seen[index] === 0
        ? `\`${form.trim()}\` is missing; without it the browser tests would run with Playwright's defaults or a setting this check cannot read.`
        : `\`${form.trim()}\` is there ${seen[index]} times; the last one would win unseen. Keep one.`,
    );
  });
  // With strings, which the lines above leave out.
  const reporters = blankLiterals(config, { keepKeys: true, keepStrings: true })
    .split("\n")
    .filter((line) => line.trimEnd() === E2E_REPORTER).length;
  if (reporters !== 1) {
    add(
      "summary reporter",
      `the summary reporter line \`${E2E_REPORTER.trim()}\` is there ${reporters} times; it must be in the reporter list once, as it fails a run with a skipped test or a spec file that produced no test.`,
    );
  }
  return found;
}

/**
 * The values of the settings with limits (E2E_SETTINGS with `max`) in
 * playwright.config.ts (`config`), by form, where a line has one.
 */
export function e2eConfigValues(config) {
  const values = {};
  for (const text of blankLiterals(config, { keepKeys: true }).split("\n")) {
    const line = text.trimEnd();
    for (const { form, pattern, max } of E2E_SETTINGS) {
      const match = max === undefined ? null : pattern.exec(line);
      if (match) values[form] = amountOf(match[1]);
    }
  }
  return values;
}

/** The longest `timeout: N` code below e2e/ may set, with `config`'s expect limit. */
export function e2eCodeTimeout(config) {
  const expectLimit =
    config == null
      ? undefined
      : e2eConfigValues(config)["  expect: { timeout: <1 to 10_000> },"];
  return Math.min(E2E_CODE_TIMEOUT, expectLimit ?? E2E_CODE_TIMEOUT);
}

/**
 * 9. playwright.config.ts on the base (`baseConfig`) and now (`headConfig`,
 * null when it is gone): it must keep its settings (e2eConfigViolations()).
 */
export function playwrightConfigViolations(baseConfig, headConfig) {
  if (headConfig != null) return e2eConfigViolations(headConfig);
  if (baseConfig == null) return [];
  return [
    violation(
      "e2e-settings",
      PLAYWRIGHT_CONFIG,
      undefined,
      `${PLAYWRIGHT_CONFIG} is gone, so the browser tests would run without their retries and time limits.`,
    ),
  ];
}

/** The test:e2e script of a package.json text, or null. */
export function e2eScriptOf(packageJson) {
  try {
    return JSON.parse(packageJson)?.scripts?.[E2E_SCRIPT] ?? null;
  } catch {
    return null;
  }
}

/** 9. The test:e2e script is exactly E2E_SCRIPT_COMMAND (once there). */
export function e2eScriptViolations(basePackageJson, headPackageJson) {
  const before = basePackageJson == null ? null : e2eScriptOf(basePackageJson);
  const after = headPackageJson == null ? null : e2eScriptOf(headPackageJson);
  if ((before === null && after === null) || after === E2E_SCRIPT_COMMAND) {
    return [];
  }
  return [
    violation(
      "e2e-settings",
      E2E_SCRIPT,
      undefined,
      `${PACKAGE_JSON}: the "${E2E_SCRIPT}" script is ${after === null ? "gone" : `\`${after}\``}; it must be exactly \`${E2E_SCRIPT_COMMAND}\`, so the browser tests run with the retries and time limits of ${PLAYWRIGHT_CONFIG} (a flag such as --retries would override them).`,
    ),
  ];
}

/**
 * 9. Lines of code below e2e/ (`paths`, read with `readFile`) that give a
 * browser test more retries or time, leave tests out, or mark a test
 * skipped, slow, fixme or expected to fail. Comments and strings don't
 * count. `maxTimeout`: the longest plain `timeout: N` that passes
 * (e2eCodeTimeout()).
 */
export function e2eCodeViolations(
  paths,
  readFile,
  { maxTimeout = E2E_CODE_TIMEOUT } = {},
) {
  const found = [];
  for (const path of [...paths].filter(isE2eCode).sort()) {
    const text = readFile(path);
    if (text === null) continue;
    const lines = text.split("\n");
    blankLiterals(text, { keepKeys: true })
      .split("\n")
      .forEach((line, index) => {
        if (!e2eLooseningIn(line, maxTimeout)) return;
        found.push(
          violation(
            "e2e-settings",
            `${path}:${index + 1}`,
            undefined,
            `${path}:${index + 1}: \`${lines[index].trim()}\` gives a browser test more retries or time (only a plain \`timeout: N\` up to ${maxTimeout} passes), leaves tests out, or marks a test skipped, slow, fixme or expected to fail. The retries and time limits live in ${PLAYWRIGHT_CONFIG}, and every browser test must run. Fix the cause of a slow or flaky test instead.`,
          ),
        );
      });
  }
  return found;
}

/**
 * 3. Every job is in the needs of the "all-required" job, which always runs.
 * `exact` and `canonical` (AGGREGATOR_CANONICAL): as for testsJobViolations().
 */
export function aggregatorViolations(
  ci,
  { exact = true, canonical = AGGREGATOR_CANONICAL } = {},
) {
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
  if (jobCount(ci, AGGREGATOR_JOB) > 1) {
    found.push(
      add(
        "duplicate",
        `the "${AGGREGATOR_JOB}" job is defined more than once; this check reads only the last one.`,
      ),
    );
  }
  if (unwrap(valueOf(aggregator, 4, "if")) !== "always()") {
    found.push(
      add(
        "if",
        `the "${AGGREGATOR_JOB}" job must have \`if: always()\`: without it a failed job skips it, and a skipped required check counts as passed.`,
      ),
    );
  }
  const difference = aggregatorDifference(aggregator, canonical);
  if (difference !== null) {
    found.push(
      add(
        "definition",
        `the "${AGGREGATOR_JOB}" job differs from its canonical copy in scripts/check-quality-gates.mjs: expected ${describeLine(difference.expected, "no more lines")}, found ${describeLine(difference.found, "nothing")}${describeReason(difference)}. Its script decides whether every required job passed, and a skipped or cancelled job must fail it; only the jobs in \`needs\` may change, and steps added after the last one that only run a command, with the same change to the canonical copy. Anything else has no route, not even with a person's yes: no exception can allow it, and it needs a deliberate change to how this check compares, approved by the code owner.`,
      ),
    );
  } else if (exact) {
    const stricter = notInCanonicalCopy(AGGREGATOR_JOB, aggregator, canonical, {
      anyNeeds: true,
    });
    if (stricter) found.push(stricter);
  }
  for (const line of unreadableJobLines(ci)) {
    found.push(
      add(
        line.trim(),
        `\`${line.trim()}\` below \`jobs:\` is not a job id as this check reads it (\`  <id>:\`, with at most a comment after it), so it cannot tell whether that job is in the needs of "${AGGREGATOR_JOB}". Write it plainly.`,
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

/** A line of a job for a message; `none` when there is no such line. */
const describeLine = (line, none) => (line === null ? none : `\`${line}\``);
/** Why a stricter change went too far, for a message, or "". */
const describeReason = ({ reason }) =>
  reason === undefined ? "" : ` (${reason})`;

/**
 * The lines of a job that count: no blank lines or full-line comments, no
 * trailing spaces, and `uses: owner/action@version` without its version (and
 * a comment after it). With `anyNeeds`, `needs` (inline or as a list) stands
 * for "<every job>".
 */
function significantLines(lines, { anyNeeds = false } = {}) {
  const kept = [];
  let inNeeds = false;
  for (const line of lines) {
    const text = line
      .trimEnd()
      .replace(/^(\s*(?:- )?uses: [^@\s]+)@\S+(?:\s+#.*)?$/, "$1@<version>");
    if (text.trim() === "" || text.trim().startsWith("#")) continue;
    if (anyNeeds) {
      if (inNeeds && /^ {6,}- *[\w-]+$/.test(text)) continue;
      inNeeds = /^ {4}needs:/.test(text);
    }
    kept.push(inNeeds ? "    needs: <every job>" : text);
  }
  return kept;
}

/**
 * The first line where a job (`jobLines`, the lines below its `  id:` line)
 * differs from its canonical copy (`canonical`, with the `  id:` line) other
 * than by being stricter, as { expected, found } (null for no line) and a
 * `reason` when a stricter change went too far, or null. See
 * significantLines(); `options`: `anyNeeds`, and what may be stricter
 * (STRICTER, stricterDifference() in check-dependency-policy.mjs).
 */
export function jobDifference(jobLines, canonical, options = {}) {
  const [head, ...rest] = canonical.split("\n");
  const found = significantLines([head, ...jobLines], options);
  const expected = significantLines([head, ...rest], options);
  const difference = stricterDifference(expected, found, options);
  if (difference === null) return null;
  return {
    expected: difference.expected?.trim() ?? null,
    found: difference.found?.trim() ?? null,
    ...(difference.reason === undefined ? {} : { reason: difference.reason }),
  };
}

/** jobDifference() of the aggregator job, whose `needs` may list any jobs. */
export const aggregatorDifference = (
  jobLines,
  canonical = AGGREGATOR_CANONICAL,
) =>
  jobDifference(jobLines, canonical, {
    anyNeeds: true,
    ...STRICTER[AGGREGATOR_JOB],
  });

// ---------------------------------------------------------------------------
// Neutral changes to the frozen jobs, with a person's approval (rule 4).
//
// A change to the test or e2e job that is neither stricter nor weaker, such
// as another MySQL image or Node version, or a renamed step, passes when a
// person approved it and the approval is recorded in CI_JOB_CHANGES, in the
// pull request that makes the change; the canonical copy changes with the
// job, as for a stricter change. An entry approves exactly one line of one
// job: the line `from` of the base branch's canonical copy replaced by `to`,
// both as this check prints them (without indentation, `uses:` without its
// version), at the same place, with the same key and indentation, so only
// the value changes. No approval can change (jobRoute(), lineRoute()):
// - a line of the all-required job, whose script decides whether every
//   required job passed;
// - the value of a key that decides whether or how a step runs (FROZEN_KEYS:
//   run, shell, if, continue-on-error, uses, needs), so neither --min nor a
//   command of the gates;
// - a line inside a block (`run: |`, `options: >-`), a line that is not
//   `key: value` (a list item such as `- 3306:3306`), a key (but for one
//   change: `node-version:` into `node-version-file: .nvmrc`, KEY_CHANGES)
//   or an indentation;
// - a value that YAML could read as more than one value on its line: none
//   (the key of the lines below it), or one that starts with a YAML
//   indicator, such as an alias (`*name`, which takes the value of another
//   job), an anchor, a tag, `{`, `[`, or a quote that does not close on its
//   line (it would run on into the lines below, and could swallow steps);
// - a line into one that the job has on another line too, now or before the
//   change: an entry names its line by its text, so it could not say which
//   of them it is for, and this check could not tell when its line goes;
// - a line added, removed or moved: a removed step is weaker, and an added
//   line could be `if:` or `continue-on-error:`.
// Those still need a deliberate change to how this check compares, approved
// by the code owner. The rules that name the gate steps (testsJobViolations(),
// e2eJobViolations()) hold, whatever an approval says.
//
// An entry stays in the file for as long as the job has its `to` line, as the
// record of who approved the change and why, like the approvals of npm
// overrides and of looser Server Action guards (jobChangeProblems()): an
// entry that the base branch has too approves nothing (an approval is for the
// pull request that makes the change, and is not used again later), it fails
// once the job no longer has its `to` line (remove it in the pull request
// that replaces that line), and it may not go or change while the job still
// has that line.
//
// This copy uses the approvals for its canonical copies against the base
// branch's (canonicalViolations()). The base branch's copy, which runs too,
// reads the same file and uses them for the jobs against its own canonical
// copies (testsJobViolations(), e2eJobViolations()). A base branch whose copy
// of this check predates this route refuses every neutral change, so the
// first one can only pass once the route is on the base branch.

/** Where the approvals of neutral changes to the frozen jobs are recorded. */
export const CI_JOB_CHANGES = ".github/ci-job-changes.json";
/** The frozen jobs whose lines an approval may change. */
export const APPROVABLE_JOBS = [TESTS_JOB, E2E_JOB];
/** The keys whose value no approval can change: they decide whether or how a step runs. */
export const FROZEN_KEYS = [
  "run",
  "shell",
  "if",
  "continue-on-error",
  "uses",
  "needs",
];
/**
 * The one change of a key that an approval can allow, with its new value: a
 * setup-node step that names its Node version (`node-version: "22"`) reads it
 * from .nvmrc instead (`node-version-file: .nvmrc`), at the same place.
 * scripts/check-runtime-versions.mjs holds .nvmrc to the Node of the
 * Dockerfile, so that CI runs the Node that production runs (DECISIONS.md,
 * "CI tests what production runs"), and a new Node major needs no change to
 * the frozen jobs. Not back: a version named in the job could drift from
 * production's again.
 */
export const KEY_CHANGES = [
  { from: "node-version", to: "node-version-file", value: ".nvmrc" },
];
/** The key changes of KEY_CHANGES, for messages. */
const KEY_CHANGE_RULE = KEY_CHANGES.map(
  ({ from, to, value }) => `\`${from}:\` into \`${to}: ${value}\``,
).join(", ");
/** What a neutral change needs, for messages. */
export const NEUTRAL_CHANGE_RULE = `A neutral change to one line of the test or e2e job (another value for the same key, at its place, but not of ${FROZEN_KEYS.map((key) => `${key}:`).join(", ")}; or ${KEY_CHANGE_RULE}) needs a person's approval recorded in ${CI_JOB_CHANGES} and the same change to the canonical copy.`;
// A GitHub login, written as a mention (as in check-action-guards.mjs).
const GITHUB_LOGIN = /^@[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
// A `key: value` line of a job (or `key:` alone), also as the first line of
// a step (`- key: value`).
const KEY_LINE = /^( *)(- )?([\w-]+):(?: (.*))?$/;
// A value that opens a block (`run: |`, `options: >-`), also with an
// indentation indicator or a comment (`|2`, `>- # why`).
const OPENS_BLOCK = /^[|>](?:[1-9][-+]?|[-+][1-9]?)?(?:[ \t]+#.*)?$/;
// A value that starts with a YAML indicator, so that YAML does not read it as
// one plain value: an alias (`*`), an anchor (`&`), a tag (`!`), a flow
// collection, a quote, a block, a comment, a directive, a reserved character,
// or `- `, `? `, `: `.
const STARTS_WITH_INDICATOR = /^(?:[-?:](?:[ \t]|$)|[,[\]{}#&*!|>'"%@`])/;
// One quoted value that closes on its line.
const QUOTED_VALUE = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')$/;

/**
 * What each line of a job (significantLines()) is: { indent, item, key,
 * value } for a `key: value` line (`value` without the spaces YAML skips
 * after `key:`), { block: true } for a line inside a block (below
 * `run: |`), {} for anything else.
 */
function lineKinds(lines) {
  let block = null;
  return lines.map((line) => {
    const indent = line.search(/\S/);
    if (block !== null && indent > block) return { block: true };
    block = null;
    const match = KEY_LINE.exec(line);
    if (match === null) return {};
    const [, spaces, item = "", key, text = ""] = match;
    const value = text.replace(/^[ \t]+/, "");
    if (OPENS_BLOCK.test(value)) block = spaces.length + item.length;
    return { indent: spaces.length, item: item !== "", key, value };
  });
}

// A control character (a tab too) or a line break other than \n, where this
// check splits lines: YAML parsers of the libyaml family also break lines at
// NEL (U+0085), so a value with one could hide a key such as
// `continue-on-error: true` on a line of its own.
const CONTROL_OR_BREAK = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** Whether YAML reads a value (lineKinds()) as one value, on its line. */
const isOneValue = (value) =>
  value !== "" &&
  !CONTROL_OR_BREAK.test(value) &&
  (QUOTED_VALUE.test(value) || !STARTS_WITH_INDICATOR.test(value));

/** Why no approval can change a line of the frozen job `id`, or null when one can. */
const jobRoute = (id) =>
  APPROVABLE_JOBS.includes(id)
    ? null
    : `the "${id}" job decides whether every required job passed, so no approval can change it`;

// Why no approval can allow a change to a line (lineRoute()), for messages.
export const NO_ROUTE = {
  addedOrRemoved:
    "a line is added or removed, and an approval only replaces one line by another, at its place",
  block: "the line is inside a block (such as `run: |` or `options: >-`)",
  notKeyValue: "the line is not `key: value`",
  keyOrPlace: `its key, its indentation or its place changes (as when a line is added, removed or moved), and an approval only changes the value of a line (and one key: ${KEY_CHANGE_RULE})`,
  frozenKey: (key) =>
    `\`${key}:\` decides whether or how a step runs, and no approval can change ${FROZEN_KEYS.map((frozen) => `\`${frozen}:\``).join(", ")}`,
  opensBlock: "the line opens a block",
  notOneValue:
    "its value is empty (the key of the lines below it), holds a control character or an invisible line break (such as a tab or NEL, U+0085), or starts with a YAML indicator (such as `*`, `&`, `!`, `{`, `[`, or a quote that does not close on its line), so YAML could read it as more than this line's value",
  elsewhere:
    "the job has the new line on another line too, or had it before this change (as when a line is added, removed or moved), and an entry names its line only by its text, so it could not say which of them it is for; no approval can allow this, but the code owner can still make the change, with a deliberate change to how this check compares",
};

/**
 * Why no approval can replace the line `expected` of a job by the line
 * `found` (null for a line added or removed), with `was` and `now` their
 * lineKinds(), or null when one can.
 */
function lineRoute(expected, found, was, now) {
  if (expected === null || found === null) return NO_ROUTE.addedOrRemoved;
  if (was.block || now.block) return NO_ROUTE.block;
  if (was.key === undefined || now.key === undefined) {
    return NO_ROUTE.notKeyValue;
  }
  // Another key only as KEY_CHANGES allows, with its value.
  const sameKey =
    was.key === now.key ||
    KEY_CHANGES.some(
      ({ from, to, value }) =>
        was.key === from && now.key === to && now.value === value,
    );
  if (!sameKey || was.item !== now.item || was.indent !== now.indent) {
    return NO_ROUTE.keyOrPlace;
  }
  if (FROZEN_KEYS.includes(was.key)) return NO_ROUTE.frozenKey(was.key);
  if (OPENS_BLOCK.test(was.value) || OPENS_BLOCK.test(now.value)) {
    return NO_ROUTE.opensBlock;
  }
  if (!isOneValue(was.value) || !isOneValue(now.value)) {
    return NO_ROUTE.notOneValue;
  }
  return null;
}

/** The entry that approves replacing the line `from` of the job `id` by `to`, for messages. */
export const approvalTemplate = (id, from, to) =>
  `{ "job": ${JSON.stringify(id)}, "change": { "from": ${JSON.stringify(from)}, "to": ${JSON.stringify(to)} }, "reason": "<why, in at least a sentence>", "approvedBy": "@<GitHub login>", "approvedOn": "YYYY-MM-DD" }`;

/** What a difference of a frozen job (approvedDifference()) needs, for a message, or "". */
function describeRoute({ route }) {
  if (route === undefined) return "";
  if (route.why !== undefined) {
    const at =
      route.line === undefined
        ? ""
        : ` (expected ${describeLine(route.line.expected, "no more lines")}, found ${describeLine(route.line.found, "nothing")})`;
    return ` This change has no route${at}: ${route.why}.`;
  }
  const { needed } = route;
  return ` A person may approve ${needed.length === 1 ? "this change: record it" : `these changes: record each line`} in ${CI_JOB_CHANGES} (${needed.map(({ id, from, to }) => approvalTemplate(id, from, to)).join(", ")}), and make the same change in the job and its canonical copy.`;
}

/**
 * Like jobDifference(): the first line where a job (`jobLines`) differs from
 * the canonical copy `canonical` of the frozen job `id` other than by being
 * stricter (`options`), or null. A line replaced by another that a new entry
 * of `approvals` (jobChangeApprovals(), or null for none) approves passes,
 * and uses up that entry. The difference also has a `route`, from all the
 * lines that differ: { needed }, the entries ({ id, from, to }) that would
 * approve the lines no entry approves, or { why, line } for the first line
 * that no approval can allow (`line` when it is not the first difference).
 */
export function approvedDifference(
  id,
  jobLines,
  canonical,
  approvals,
  options = {},
) {
  const [head, ...rest] = canonical.split("\n");
  const found = significantLines([head, ...jobLines], options);
  const expected = significantLines([head, ...rest], options);
  const foundKinds = lineKinds(found);
  const expectedKinds = lineKinds(expected);
  // An entry names its line by its text, so a new line may be on no other
  // line of the job, now or before the change (jobChangeProblems()).
  const elsewhere = (index, text) =>
    found.some((other, i) => i !== index && other.trim() === text) ||
    expected.some((other) => other.trim() === text);
  // The first line no entry approves, and the entries that would.
  let first = null;
  const needed = [];
  let start = 0;
  for (;;) {
    const difference = stricterDifference(
      expected.slice(start),
      found.slice(start),
      options,
    );
    if (difference === null) break;
    const index = start + difference.index;
    const was = difference.expected ?? null;
    const now = difference.found ?? null;
    const line = {
      expected: was?.trim() ?? null,
      found: now?.trim() ?? null,
      ...(difference.reason === undefined ? {} : { reason: difference.reason }),
    };
    const why =
      jobRoute(id) ??
      lineRoute(
        was,
        now,
        expectedKinds[index] ?? {},
        foundKinds[index] ?? {},
      ) ??
      (elsewhere(index, line.found) ? NO_ROUTE.elsewhere : null);
    // The lines after one that has no route may be out of place: stop.
    if (why !== null) {
      return first === null
        ? { ...line, route: { why } }
        : { ...first, route: { why, line } };
    }
    if (!approvals?.approve(id, line.expected, line.found)) {
      first ??= line;
      needed.push({ id, from: line.expected, to: line.found });
    }
    start = index + 1;
  }
  return first === null ? null : { ...first, route: { needed } };
}

/**
 * The approvals of neutral changes in CI_JOB_CHANGES (`file`, parsed, or
 * null without one) against those on the base branch (`baseFile`): its
 * `entries`, which of them the base has too (`old`, by index: records of
 * earlier pull requests, which approve nothing here), the base's entries
 * that are gone or changed (`dropped`), and approve(id, from, to), which
 * uses up a new entry that approves replacing the line `from` of the job
 * `id` by `to` (`used`, by index) and says whether there was one.
 */
export function jobChangeApprovals(file, baseFile = null) {
  const listOf = (parsed) =>
    Array.isArray(parsed?.changes) ? parsed.changes : [];
  const entries = listOf(file);
  const old = new Set();
  const dropped = [];
  for (const entry of listOf(baseFile)) {
    const index = entries.findIndex(
      (candidate, i) => !old.has(i) && isDeepStrictEqual(candidate, entry),
    );
    if (index === -1) dropped.push(entry);
    else old.add(index);
  }
  const used = new Set();
  return {
    file,
    entries,
    old,
    dropped,
    used,
    approve(id, from, to) {
      const index = entries.findIndex(
        (entry, i) =>
          !old.has(i) &&
          !used.has(i) &&
          entry?.job === id &&
          entry.change?.from === from &&
          entry.change?.to === to,
      );
      if (index !== -1) used.add(index);
      return index !== -1;
    },
  };
}

/** Today in Berlin, as YYYY-MM-DD: no approval may be dated after it. */
export function berlinDay(now = new Date()) {
  // en-CA writes dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(
    now,
  );
}

/** Whether a text is a real day written as YYYY-MM-DD. */
function isDay(text) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return false;
  }
  // new Date() rolls 2027-02-30 over to 2027-03-02 instead of failing.
  const date = new Date(text);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
  );
}

/** Problems with one entry of CI_JOB_CHANGES itself (`label` names it), on the day `day`. */
function approvalProblems(entry, label, day) {
  const problems = [];
  if (!APPROVABLE_JOBS.includes(entry.job)) {
    problems.push(
      entry.job === AGGREGATOR_JOB
        ? `${label}: ${jobRoute(AGGREGATOR_JOB)}.`
        : `${label}: "job" must be ${APPROVABLE_JOBS.map((id) => `"${id}"`).join(" or ")}, a frozen job whose lines an approval may change.`,
    );
  }
  const change =
    entry.change !== null && typeof entry.change === "object"
      ? entry.change
      : {};
  const isLine = (text) =>
    typeof text === "string" &&
    text !== "" &&
    text === text.trim() &&
    !text.includes("\n");
  if (!isLine(change.from) || !isLine(change.to) || change.from === change.to) {
    problems.push(
      `${label}: "change" must have "from" and "to", each a line of the job as this check prints it (without its indentation), and they must differ.`,
    );
  } else {
    const why = lineRoute(
      change.from,
      change.to,
      lineKinds([change.from])[0],
      lineKinds([change.to])[0],
    );
    if (why !== null) {
      problems.push(`${label}: no approval can allow this change: ${why}.`);
    }
  }
  if (typeof entry.reason !== "string" || entry.reason.trim().length < 20) {
    problems.push(`${label}: "reason" must explain it in at least a sentence.`);
  }
  if (
    typeof entry.approvedBy !== "string" ||
    !GITHUB_LOGIN.test(entry.approvedBy)
  ) {
    problems.push(
      `${label}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
    );
  }
  if (!isDay(entry.approvedOn)) {
    problems.push(
      `${label}: "approvedOn" must be the day of the approval (YYYY-MM-DD).`,
    );
  } else if (entry.approvedOn > day) {
    problems.push(
      `${label}: "approvedOn" is ${entry.approvedOn}, after today (${day}).`,
    );
  }
  return problems;
}

/**
 * Problems with the approvals of neutral changes (jobChangeApprovals()),
 * after the comparisons used them: a malformed entry; a new entry that
 * approved no change (it does not match one exactly, or there is none); an
 * entry that the base has too, whose `to` line the job (in `ci`, the
 * workflow now) no longer has; and an entry of the base that is gone or
 * changed while the job still has its `to` line. `day`: today (berlinDay()).
 */
export function jobChangeProblems(approvals, { ci, day }) {
  const { file, entries, old, dropped, used } = approvals;
  const problems = [];
  if (file != null && !Array.isArray(file.changes)) {
    problems.push(`${CI_JOB_CHANGES}: "changes" must be a list.`);
  }
  const jobs = workflowJobs(ci);
  const has = (id, line) =>
    typeof id === "string" &&
    jobs.has(id) &&
    significantLines(jobs.get(id)).some((text) => text.trim() === line);
  const nameOf = (entry) =>
    JSON.stringify({
      job: entry.job,
      from: entry.change?.from,
      to: entry.change?.to,
    });
  const isObject = (entry) =>
    entry !== null && typeof entry === "object" && !Array.isArray(entry);
  entries.forEach((entry, index) => {
    const label = `${CI_JOB_CHANGES}: change ${index + 1}${isObject(entry) ? ` ${nameOf(entry)}` : ""}`;
    if (!isObject(entry)) {
      problems.push(`${label} must be an object.`);
      return;
    }
    problems.push(...approvalProblems(entry, label, day));
    if (old.has(index)) {
      if (!has(entry.job, entry.change?.to)) {
        problems.push(
          `${label} no longer applies: the "${entry.job}" job no longer has \`${entry.change?.to}\`. Remove it in the pull request that replaces that line.`,
        );
      }
    } else if (!used.has(index)) {
      problems.push(
        `${label} approves no change: no line of the "${entry.job}" job differs from the base branch's canonical copy in exactly this way. "from" and "to" must be the lines this check prints (expected and found), and an approval is for the pull request that makes the change.`,
      );
    }
  });
  for (const entry of dropped) {
    if (isObject(entry) && has(entry.job, entry.change?.to)) {
      problems.push(
        `${CI_JOB_CHANGES}: the approval ${nameOf(entry)} of the base branch is gone or changed, while the "${entry.job}" job still has \`${entry.change.to}\`. Keep it as it was: it records who approved that change, and why.`,
      );
    }
  }
  return problems;
}

/**
 * 4. The canonical copies (`own`, CANONICAL_JOBS) against the base branch's
 * (`base`, by job id, as baseCanonicalCopies() reads them; `where` names the
 * base): each may only be the same or stricter (STRICTER), or differ by
 * lines that `approvals` approves (approvedDifference()). Undefined `base`:
 * not compared (the base branch's copy of this check, or a base without one);
 * a job of FROZEN_LATER that `base` has no copy of is not compared either.
 */
export function canonicalViolations(
  base,
  where,
  own = CANONICAL_JOBS,
  approvals = null,
) {
  if (base === undefined) return [];
  const ids = [TESTS_JOB, AGGREGATOR_JOB, E2E_JOB].filter(
    (id) => own[id] !== undefined,
  );
  return ids.flatMap((id) => {
    const was = base?.[id];
    // A base whose copy of this check predates the freeze of this job.
    if (was === undefined && FROZEN_LATER.has(id)) return [];
    if (typeof was !== "string") {
      return [
        violation(
          "canonical-copy",
          id,
          undefined,
          `${SELF} on ${where} has no canonical copy of the "${id}" job to compare this one with, so this check cannot tell whether it got weaker.`,
        ),
      ];
    }
    const difference = approvedDifference(
      id,
      own[id].split("\n").slice(1),
      was,
      approvals,
      { anyNeeds: id === AGGREGATOR_JOB, ...STRICTER[id] },
    );
    if (difference === null) return [];
    return [
      violation(
        "canonical-copy",
        id,
        undefined,
        `${SELF}: the canonical copy of the "${id}" job is neither the same as on ${where} nor only stricter: expected ${describeLine(difference.expected, "no more lines")}, found ${describeLine(difference.found, "nothing")}${describeReason(difference)}. The canonical copy is the floor, so that no pull request undoes what an earlier one made stricter: it may only get stricter (a higher --min, up to 100, and steps added after the last one that only run a command), or change one line of the test or e2e job with a person's approval recorded in ${CI_JOB_CHANGES}. Any other change to it fails here, and no exception can allow it; it needs a deliberate change to this comparison, approved by the code owner.${describeRoute(difference)}`,
      ),
    ];
  });
}

/**
 * The canonical copies of the frozen jobs in the copy of this check at the
 * commit `ref` of the repository at `root`, by job id (a missing one
 * undefined), or null when `ref` has no copy of this check yet. A copy that
 * cannot be loaded throws (exportsAtCommit() in check-dependency-policy.mjs).
 */
export function baseCanonicalCopies(root, ref) {
  const copy = exportsAtCommit({
    root,
    ref,
    entry: "check-quality-gates.mjs",
    files: ["check-dependency-policy.mjs"],
    names: ["TESTS_JOB_CANONICAL", "AGGREGATOR_CANONICAL", "E2E_JOB_CANONICAL"],
  });
  if (copy === null) return null;
  return {
    [TESTS_JOB]: copy.TESTS_JOB_CANONICAL,
    [AGGREGATOR_JOB]: copy.AGGREGATOR_CANONICAL,
    [E2E_JOB]: copy.E2E_JOB_CANONICAL,
  };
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
 * 5. Lines with coverage ignore hints (code in the coverage scope) or that
 * skip, focus or postpone tests (test files): every such line of each file,
 * not only the lines the change adds. A hint needs its own exception entry
 * for as long as it is there (applyExceptions() uses one entry per line);
 * per file, the lines that were already there come first, so that the
 * entries approved for them are used for them and the added lines are the
 * ones reported. A line that skips, focuses or postpones tests gets no
 * exception: "test-fails-todo" for `.fails` and `.todo`, "test-skip" for the
 * others.
 * - paths: the files to read (repository paths)
 * - changes: parseDiff() of the change: the added lines per path
 * - readFile(path): the file's content now, or null
 * - inScope(path): whether the file counts for coverage
 */
export function lineViolations(paths, changes, { readFile, inScope }) {
  const found = [];
  for (const path of paths) {
    const hints = isCodeFile(path) && inScope(path);
    const skips = isTestFile(path);
    const text = hints || skips ? readFile(path) : null;
    if (text === null) continue;
    const added = changes.get(path) ?? new Map();
    const withComments = blankLiterals(text, { keepComments: true }).split(
      "\n",
    );
    const code = blankLiterals(text, { keepKeys: true }).split("\n");
    const before = [];
    const now = [];
    text.split("\n").forEach((source, index) => {
      const number = index + 1;
      const line = source.trim();
      const isAdded = added.has(number);
      const at = `${path}:${number}`;
      const old = isAdded
        ? ""
        : " The line was already there, but every such line in the file needs its own entry.";
      const list = isAdded ? now : before;
      if (hints && hasIgnoreHint(withComments[index])) {
        list.push(
          violation(
            "coverage-hint",
            path,
            line,
            `${at}: a coverage ignore hint hides code from the coverage instead of testing it: ${line}${old}`,
          ),
        );
      }
      if (skips && hasFailsOrTodo(code[index])) {
        list.push(
          violation(
            "test-fails-todo",
            path,
            line,
            `${at}: this marks a test as failing or to do: ${line} ${FAILS_OR_TODO_RULE}`,
          ),
        );
      } else if (skips && hasSkip(code[index])) {
        list.push(
          violation(
            "test-skip",
            path,
            line,
            `${at}: this skips or focuses tests, so tests stop running: ${line} ${SKIP_RULE}`,
          ),
        );
      }
    });
    found.push(...before, ...now);
  }
  return found;
}

/**
 * 7. Test files renamed to a path that is not a test file's: their tests
 * leave the run, and neither the report nor the include patterns show it.
 * - renames: parseRenames() of the change, [{ from, to }]
 * - mustRun(path): whether a path is a test file that must run
 */
export function renamedTestViolations(renames, mustRun) {
  return renames
    .filter(({ from, to }) => mustRun(from) && !mustRun(to))
    .map(({ from, to }) =>
      violation(
        "test-file-renamed",
        from,
        to,
        `${from}: renamed to ${to}, which is not a test file's name or place, so its tests no longer run. Keep a test file's name (x.test.ts) below src/ or tests/, or where the include of ${VITEST_CONFIG} selects it.`,
      ),
    );
}

/**
 * The renames in `git diff --name-status -z -M` output, as [{ from, to }].
 * Copies and other changes are left out.
 */
export function parseRenames(nameStatus) {
  const parts = nameStatus.split("\0");
  const renames = [];
  for (let i = 0; i < parts.length && parts[i] !== ""; ) {
    const status = parts[i];
    if (/^[RC]/.test(status)) {
      if (status.startsWith("R")) {
        renames.push({ from: parts[i + 1], to: parts[i + 2] });
      }
      i += 3;
    } else {
      i += 2;
    }
  }
  return renames;
}

/**
 * 7. Tests the Vitest JSON report shows as not run; no exception can allow
 * one, also not for the database tests. `repoRoot` makes the paths relative.
 */
export function skippedTestViolations(report, { repoRoot }) {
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
          `${path}: "${test.fullName}" was ${test.status}; every test must run, and no exception can allow a skipped one.`,
        ),
      );
    }
  }
  return found;
}

// The report of scripts/test-modes-reporter.mjs, next to the Vitest JSON
// report.
export const TEST_MODES_REPORT = "test-modes.json";
// The modes of a test that never run it as written: skipped, focused (the
// others in its file are then skipped) or to do.
const REFUSED_MODES = new Set(["skip", "only", "todo"]);

/**
 * 7. Tests that the test-modes report (scripts/test-modes-reporter.mjs; null
 * when it is missing) shows as marked `fails`, in any spelling, or as
 * skipped, focused or to do; no exception can allow one, also not for the
 * tests below tests/db/. The report must list as many tests as the Vitest
 * JSON report `report`.
 */
export function testModeViolations(modes, report, { repoRoot }) {
  if (modes === null || !Array.isArray(modes?.tests)) {
    return [
      violation(
        "test-mode",
        "report",
        "missing",
        `The report of the tests' modes (${TEST_MODES_REPORT} next to the Vitest JSON report, written by scripts/test-modes-reporter.mjs, a reporter in vitest.config.mts) is missing, so tests marked \`fails\`, skipped, focused or to do cannot be checked. ${TEST_MODE_RULE}`,
      ),
    ];
  }
  const found = [];
  const counted = (report.testResults ?? []).reduce(
    (sum, file) => sum + (file.assertionResults ?? []).length,
    0,
  );
  if (modes.tests.length !== counted) {
    found.push(
      violation(
        "test-mode",
        "report",
        "incomplete",
        `The report of the tests' modes lists ${modes.tests.length} tests, the Vitest JSON report ${counted}, so some tests cannot be checked. ${TEST_MODE_RULE}`,
      ),
    );
  }
  for (const test of modes.tests) {
    const path = relative(realPath(repoRoot), realPath(String(test.file)))
      .split(sep)
      .join("/");
    const what = test.fails
      ? "is marked `fails`, so it passes while it fails"
      : REFUSED_MODES.has(test.mode)
        ? `has the mode "${test.mode}", so it did not run`
        : null;
    if (what) {
      found.push(
        violation(
          "test-mode",
          path,
          test.name,
          `${path}: "${test.name}" ${what}. ${TEST_MODE_RULE}`,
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
// the check printed. `persists(entry, now)`: whether what the entry allows is
// still there after the pull request that made it; without it an entry
// counts only while it allows a violation that is found (one entry each).
// Coverage hints are found in whole files, so their entries count only while
// each allows a line. `runtime`: found only with a test report. `refused`:
// the rule has no exception, and an entry for it fails with this reason:
// tests that are skipped, focused, failing on purpose or to do (in the code
// or at run time), the frozen jobs (an entry could not say what may differ,
// and it would also cover what later pull requests change there), and a job
// that is stricter than its canonical copy, or a canonical copy that is
// weaker than the base branch's.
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
  "tests-job": { refused: FROZEN_JOB_RULE },
  "changed-lines-step": { refused: FROZEN_JOB_RULE },
  "changed-lines-min": {
    value: true,
    persists: (entry, now) => now.changedLinesMin === entry.value,
  },
  "quality-gates-step": { refused: FROZEN_JOB_RULE },
  "required-jobs": { refused: FROZEN_JOB_RULE },
  "e2e-job": { refused: FROZEN_JOB_RULE },
  "e2e-settings": { refused: E2E_SETTINGS_RULE },
  "coverage-hint": { value: true },
  "test-skip": { value: true, refused: SKIP_RULE },
  "test-fails-todo": { value: true, refused: FAILS_OR_TODO_RULE },
  "vitest-config": {},
  "test-file-renamed": {
    value: true,
    persists: (entry, now) =>
      now.exists(entry.value) && !now.exists(entry.target),
  },
  "skipped-test": {
    value: true,
    runtime: true,
    refused:
      "A test skipped at run time gets no exception: in CI, with the test database, every test must run.",
  },
  "test-mode": {
    value: true,
    runtime: true,
    refused: TEST_MODE_RULE,
  },
  "test-file-not-run": { runtime: true },
  "test-database": { runtime: true },
  "test-report": { runtime: true },
  "canonical-copy": {
    refused:
      "A job stricter than its canonical copy, or a canonical copy that is not the same as the base branch's or only stricter, gets no exception: change the canonical copy with the job, and only make it stricter, or change one line of the test or e2e job with a person's approval recorded in .github/ci-job-changes.json.",
  },
};

/** The key an exception needs for a violation. */
export const exceptionKey = ({ rule, target, value }) =>
  JSON.stringify(
    value === undefined ? { rule, target } : { rule, target, value },
  );

/** Whether an exception entry names a violation; never for a rule without exceptions. */
export function allows(entry, found) {
  return (
    !RULES[found.rule]?.refused &&
    entry.rule === found.rule &&
    entry.target === found.target &&
    (!RULES[found.rule]?.value || isDeepStrictEqual(entry.value, found.value))
  );
}

/**
 * Why an entry for a rule without exceptions fails, or null. An entry of the
 * old form for `.fails` or `.todo` (rule "test-skip", the line as its value)
 * gets their reason.
 */
function refusal(entry) {
  const { refused } = RULES[entry.rule] ?? {};
  if (!refused) return null;
  return entry.rule === "test-skip" &&
    typeof entry.value === "string" &&
    hasFailsOrTodo(blankLiterals(entry.value))
    ? FAILS_OR_TODO_RULE
    : refused;
}

/** Problems with one exception entry itself. */
export function entryProblems(entry, label, today) {
  const refused = refusal(entry);
  if (refused) {
    return [`${label}: no exception is possible for this rule. ${refused}`];
  }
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
  const used = new Set();
  const remaining = violations.filter((found) => {
    const index = entries.findIndex(
      (entry, i) => usable[i] && !used.has(i) && allows(entry, found),
    );
    if (index === -1) return true;
    used.add(index);
    return false;
  });
  entries.forEach((entry, index) => {
    const label = `${EXCEPTIONS}: exception ${index + 1}${usable[index] ? ` ${exceptionKey(entry)}` : ""}`;
    if (!usable[index]) {
      problems.push(`${label} must be an object.`);
      return;
    }
    problems.push(...entryProblems(entry, label, today));
    const rule = RULES[entry.rule];
    if (
      !rule ||
      rule.refused ||
      used.has(index) ||
      (rule.runtime && !runtimeChecked)
    ) {
      return;
    }
    if (rule.persists?.(entry, now)) return;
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
 * undefined when not checked; `testModes`: the parsed test-modes report
 * (scripts/test-modes-reporter.mjs) beside it, null when it is missing, or
 * undefined when not checked. `testFiles`: the test files that must be in it
 * (repository paths). `files`: every file of the repository, for other
 * Vitest configs and the lines that need an exception. `renames`:
 * parseRenames() of the change; `mustRun(path)`: whether a path is a test
 * file that must run. `exact`: whether the jobs must be exactly their
 * canonical copies (this check as the repository has it) or may also be
 * only stricter, or differ by approved lines (the base branch's copy).
 * `canonical`: the canonical copies by job id (CANONICAL_JOBS unless a test
 * gives others). `baseCanonical`: the base branch's canonical copies
 * (baseCanonicalCopies()), undefined when not compared; `baseName` names the
 * base for messages. `jobChanges` and `baseJobChanges`: the parsed approvals
 * of neutral changes (CI_JOB_CHANGES) now and on the base, null without
 * them; `day`: today in Berlin (berlinDay()), which no approval may be dated
 * after. The result has `approvedChanges` when approvals were used.
 */
export function checkQualityGates({
  base,
  head,
  changes,
  inScope,
  exceptions,
  today,
  testReport,
  testModes,
  testFiles = [],
  files = [],
  renames = [],
  mustRun,
  repoRoot = ".",
  databaseUrl,
  exact = true,
  canonical = CANONICAL_JOBS,
  baseCanonical,
  baseName = "the base branch",
  jobChanges = null,
  baseJobChanges = null,
  day = today.toISOString().slice(0, 10),
}) {
  const approvals = jobChangeApprovals(jobChanges, baseJobChanges);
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
      ...skippedTestViolations(testReport, { repoRoot }),
      ...notRunViolations(testReport, { repoRoot, testFiles }),
      ...(testModes === undefined
        ? []
        : testModeViolations(testModes, testReport, { repoRoot })),
    );
  }
  const violations = [
    ...thresholdViolations(base.vitestConfig, head.vitestConfig),
    ...scopeSourceViolations(head.vitestConfig),
    ...scopeViolations(base.scope, head.scope),
    ...testScriptViolations(base.packageJson, head.packageJson),
    ...testsJobViolations(head.ci, {
      exact,
      canonical: canonical[TESTS_JOB],
      approvals,
    }),
    ...minViolations(base.ci, head.ci),
    ...aggregatorViolations(head.ci, {
      exact,
      canonical: canonical[AGGREGATOR_JOB],
    }),
    ...e2eJobViolations(head.ci, {
      exact,
      canonical: canonical[E2E_JOB],
      approvals,
    }),
    ...playwrightConfigViolations(base.playwrightConfig, head.playwrightConfig),
    ...e2eScriptViolations(base.packageJson, head.packageJson),
    ...e2eCodeViolations(
      new Set([...files, ...changes.keys()]),
      head.readFile,
      {
        maxTimeout: e2eCodeTimeout(head.playwrightConfig),
      },
    ),
    ...canonicalViolations(baseCanonical, baseName, canonical, approvals),
    ...lineViolations(new Set([...files, ...changes.keys()]), changes, {
      readFile: head.readFile,
      inScope,
    }),
    ...otherConfigViolations(files),
    ...renamedTestViolations(renames, mustRun),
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
    exists: (path) => head.readFile(path) !== null,
  };
  const result = applyExceptions(exceptions, violations, {
    today,
    now,
    runtimeChecked: testReport !== undefined,
  });
  // After the comparisons, which use up the approvals they need.
  result.problems.push(...jobChangeProblems(approvals, { ci: head.ci, day }));
  if (approvals.used.size > 0) result.approvedChanges = approvals.used.size;
  return result;
}

/** The report: lines for stdout (passed) or stderr (failed). */
export function formatResult(result, { base, testReport }) {
  if (result.violations.length === 0 && result.problems.length === 0) {
    const allowed = result.allowed
      ? ` (${result.allowed} by exception${result.allowed === 1 ? "" : "s"})`
      : "";
    const approved = result.approvedChanges
      ? `; ${result.approvedChanges} line${result.approvedChanges === 1 ? "" : "s"} of a frozen job changed with the approval in ${CI_JOB_CHANGES}`
      : "";
    const tests = testReport === undefined ? "" : "; no test was skipped";
    return [
      `Quality gates: nothing weakened against ${base}${allowed}${approved}${tests}.`,
    ];
  }
  const out = ["Quality gate violations:", ""];
  for (const found of result.violations) {
    out.push(
      `  - ${found.message}`,
      RULES[found.rule]?.refused
        ? "    no exception is possible for this rule"
        : `    exception key: ${exceptionKey(found)}`,
    );
  }
  for (const problem of result.problems) out.push(`  - ${problem}`);
  out.push(
    "",
    `See "Test coverage and the test gates" in AGENTS.md: fix the cause (add or fix tests). A deliberate exception, where one is possible, needs a person's approval and an entry in ${EXCEPTIONS} with the key above, a reason, when it can go (removeWhen) and a review date (reviewBy) at most a year ahead.`,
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
    self = fileURLToPath(import.meta.url),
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
  let renames;
  try {
    mergeBase = git(["merge-base", options.base, "HEAD"], root).trim();
    renames = parseRenames(
      git(
        ["diff", "--name-status", "-z", "-M", "--no-ext-diff", mergeBase],
        root,
      ),
    );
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
  let testModes;
  if (options.testReport !== undefined) {
    const path = isAbsolute(options.testReport)
      ? options.testReport
      : resolve(cwd, options.testReport);
    const readJson = (file) =>
      existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
    testReport = readJson(path);
    testModes = readJson(join(dirname(path), TEST_MODES_REPORT));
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
  // This check as the repository has it holds the jobs to its canonical
  // copies exactly, and those to the base branch's (rule 4). The base
  // branch's copy, which this one runs from a temporary folder, compares the
  // jobs with its own older canonical copies, so a job that is only stricter
  // passes there.
  const ownCopy = realPath(self) === realPath(join(root, SELF));
  let baseCanonical;
  if (ownCopy) {
    try {
      baseCanonical = baseCanonicalCopies(root, mergeBase);
    } catch (e) {
      error(
        `Could not read the canonical copies of ${SELF} on ${options.base}: ${e.message}`,
      );
      return 2;
    }
    if (baseCanonical === null) {
      baseCanonical = undefined;
      log(
        `Quality gates: ${options.base} has no ${SELF} yet, so its canonical copies are not compared with the base branch's.`,
      );
    }
  }
  // The approvals of neutral changes to the frozen jobs, now and on the base,
  // which tells the ones this pull request adds from the earlier ones.
  const jobChanges = {};
  for (const [side, text] of [
    ["head", readFile(CI_JOB_CHANGES)],
    ["base", atBase(CI_JOB_CHANGES)],
  ]) {
    try {
      jobChanges[side] = text === null ? null : JSON.parse(text);
    } catch (e) {
      error(
        `${CI_JOB_CHANGES}${side === "base" ? ` on ${options.base}` : ""} is not valid JSON: ${e.message}`,
      );
      return 2;
    }
  }
  const result = checkQualityGates({
    jobChanges: jobChanges.head,
    baseJobChanges: jobChanges.base,
    day: berlinDay(now),
    base: {
      vitestConfig: atBase(VITEST_CONFIG),
      ci: atBase(WORKFLOW),
      packageJson: atBase(PACKAGE_JSON),
      playwrightConfig: atBase(PLAYWRIGHT_CONFIG),
      scope: await loadScope(atBase(COVERAGE_SCOPE)),
    },
    head: {
      vitestConfig: readFile(VITEST_CONFIG),
      ci: readFile(WORKFLOW),
      packageJson: readFile(PACKAGE_JSON),
      playwrightConfig: readFile(PLAYWRIGHT_CONFIG),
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
    testModes,
    testFiles: tracked.filter(mustRun),
    files: [...tracked, ...listed(["--others", "--exclude-standard"])],
    renames,
    mustRun,
    repoRoot: root,
    databaseUrl: env.TEST_DATABASE_URL,
    exact: ownCopy,
    baseCanonical,
    baseName: options.base,
  });
  const lines = formatResult(result, { base: options.base, testReport });
  let failed = result.violations.length > 0 || result.problems.length > 0;
  for (const line of lines) (failed ? error : log)(line);

  // In CI (with a test report), the base branch's copies of this check and
  // of the changed-lines gate run too, as a second opinion: a pull request
  // that loosens one of them still has to pass the old one, as long as this
  // copy calls it. The base branch's copy runs from a temporary folder, not
  // as the repository's own copy, so it does not call its own base's copy.
  if (options.testReport !== undefined && ownCopy) {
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
          env,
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
