// A Playwright reporter for the E2E job in CI (playwright.config.ts adds it
// when CI is set). It writes the run's outcome to the job summary on GitHub
// (the file in $GITHUB_STEP_SUMMARY) and flags every flaky test.
//
// In CI a failed test is retried, at most twice, only for diagnosis. A test
// that fails and then passes on a retry is flaky, and a flaky test fails the
// job (failOnFlakyTests in playwright.config.ts). The summary says why: the
// test gets an error annotation and a section of its own, with the error of
// each failed attempt. Find and fix the cause, never raise the retries or the
// timeouts; the trace of each attempt is in the job's playwright-report
// artifact.
//
// It also fails a run that Playwright would let pass with fewer browser tests
// than the repository has: a skipped test (test.skip, test.fixme, a skipped
// describe), and a spec file below e2e/ that produced no test (a testIgnore,
// grep, testMatch or shard that left it out). Playwright counts those as
// fine, so the required job would stay green while a flow goes untested.
// onEnd() then returns { status: "failed" }. It only ever turns a passed run
// into a failed one, never the other way round. scripts/check-quality-gates.mjs
// (rule 9) requires this reporter in playwright.config.ts.

import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";

/** The folder of the browser tests, below the config's folder (rootDir). */
export const E2E_DIR = "e2e";
/** A spec file's name, as Playwright's default testMatch has it. */
const SPEC_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/;

/** Every spec file below e2e/ in `rootDir`, as paths like "e2e/admin/x.spec.ts". */
export function specFiles(rootDir) {
  const dir = join(rootDir, E2E_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map((path) => `${E2E_DIR}/${String(path).split(sep).join("/")}`)
    .filter((path) => SPEC_FILE.test(path))
    .sort();
}

/**
 * The spec files (`specs`, from specFiles()) that produced no test in this
 * run, given its `tests` and the `rootDir` their locations are relative to.
 */
export function specsWithoutTests(specs, tests, rootDir) {
  const ran = new Set(
    tests.map((test) =>
      relative(rootDir, test.location.file).split(sep).join("/"),
    ),
  );
  return specs.filter((spec) => !ran.has(spec));
}

/** What the summary calls each of Playwright's test outcomes. */
const OUTCOMES = {
  expected: "passed",
  flaky: "flaky",
  unexpected: "failed",
  skipped: "skipped",
};

/** A test's name in the summary: its project, file and titles. */
export function testName(test) {
  // titlePath(): the root suite (""), the project, the file, then the
  // titles of the describe blocks and of the test.
  const [, project, file, ...titles] = test.titlePath();
  return `[${project}] ${file} › ${titles.join(" › ")}`;
}

/**
 * The first line of an attempt's error, without the colours Playwright adds
 * for the terminal.
 */
function errorLine(result) {
  const message = result.error?.message ?? result.error?.value ?? "";
  const line = stripVTControlCharacters(message).split("\n")[0].trim();
  return line || `(${result.status}, no error message)`;
}

/** Text on one line: each line break, with the blanks around it, a space. */
function oneLine(text) {
  return text.replace(/\s*\n\s*/g, " ");
}

/**
 * Text for Markdown outside a code span, such as a cell of a Markdown table:
 * on one line, with no column break. Backslashes are escaped first, so a
 * backslash in the text shows as one and never takes the escape off a pipe.
 */
function cell(text) {
  return oneLine(text).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

/**
 * A code span for a list item (never a table cell): the text on one line,
 * with backticks made quotes so they cannot end the span. Nothing else is
 * special in a code span, so backslashes and pipes show as they are.
 */
function codeSpan(text) {
  return `\`${oneLine(text).replace(/`/g, "'")}\``;
}

/** How each attempt of a test ended, such as "failed, passed". */
function attempts(test) {
  return test.results.map((result) => result.status).join(", ");
}

/**
 * The job summary of a run, as Markdown, and one error annotation for each
 * flaky or skipped test and each spec file in `missing` (spec files that
 * produced no test). `tests` are Playwright's TestCases, `status` the run's
 * status from onEnd.
 */
export function summarize(tests, status, { missing = [] } = {}) {
  const counts = { passed: 0, flaky: 0, failed: 0, skipped: 0 };
  for (const test of tests) counts[OUTCOMES[test.outcome()]] += 1;
  const flaky = tests.filter((test) => test.outcome() === "flaky");
  const skipped = tests.filter((test) => test.outcome() === "skipped");

  const lines = [
    `### End-to-end tests: ${status}`,
    "",
    `${counts.passed} passed, ${counts.flaky} flaky, ${counts.failed} failed, ${counts.skipped} skipped.`,
    "",
  ];
  const errors = [];
  if (flaky.length > 0) {
    lines.push(
      "#### Flaky tests",
      "",
      "These tests failed and then passed on a retry. A flaky test fails the job, like a failed one. Find and fix the cause; never raise the retries or the timeouts to hide it. The trace of each attempt is in the playwright-report artifact.",
      "",
    );
    for (const test of flaky) {
      const failed = test.results.filter(
        (result) => result.status !== "passed",
      );
      const passedOn = test.results.findIndex(
        (result) => result.status === "passed",
      );
      const name = testName(test);
      lines.push(
        `- **${cell(name)}**: failed ${failed.length} time(s), passed on retry ${passedOn}.`,
        ...failed.map(
          (result) =>
            `  - Attempt ${result.retry + 1}: ${codeSpan(errorLine(result))}`,
        ),
      );
      errors.push({
        title: "Flaky E2E test",
        message: `${name} failed ${failed.length} time(s) and passed on retry ${passedOn}. A flaky test fails the job; fix the cause (trace in the playwright-report artifact). First error: ${errorLine(failed[0])}`,
      });
    }
    lines.push("");
  }
  if (skipped.length > 0) {
    lines.push(
      "#### Skipped tests",
      "",
      "A skipped test fails the job: every browser test must run. Remove the skip and fix what made it necessary.",
      "",
      ...skipped.map((test) => `- **${cell(testName(test))}**`),
      "",
    );
    for (const test of skipped) {
      errors.push({
        title: "Skipped E2E test",
        message: `${testName(test)} was skipped. A skipped test fails the job: every browser test must run.`,
      });
    }
  }
  if (missing.length > 0) {
    lines.push(
      "#### Spec files without a test",
      "",
      "These spec files produced no test in this run, so their flows went untested. A spec file left out (testIgnore, testMatch, grep, shard) fails the job.",
      "",
      ...missing.map((spec) => `- ${codeSpan(spec)}`),
      "",
    );
    for (const spec of missing) {
      errors.push({
        title: "E2E spec file without a test",
        message: `${spec} produced no test in this run. Every spec file below ${E2E_DIR}/ must run; a spec file left out fails the job.`,
      });
    }
  }
  lines.push("| Test | Outcome | Attempts |", "| --- | --- | --- |");
  for (const test of tests) {
    lines.push(
      `| ${cell(testName(test))} | ${OUTCOMES[test.outcome()]} | ${attempts(test)} |`,
    );
  }
  return { markdown: `${lines.join("\n")}\n`, errors };
}

/** Escapes a value for a GitHub workflow command (::error ...::message). */
function escapeData(text) {
  return text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/** Escapes a property of a workflow command, such as its title. */
function escapeProperty(text) {
  return escapeData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

export default class E2eSummaryReporter {
  /**
   * Playwright passes the options from playwright.config.ts; the tests pass
   * their own environment and log.
   */
  constructor({ env = process.env, log = console.log } = {}) {
    this.env = env;
    this.log = log;
    this.suite = null;
    this.rootDir = null;
  }

  onBegin(config, suite) {
    this.suite = suite;
    this.rootDir = config.rootDir;
  }

  /**
   * Writes the summary. Returns { status: "failed" } when Playwright says
   * "passed" but a test was skipped or a spec file below e2e/ produced no
   * test; otherwise nothing, so it never turns a failed run into a passed one.
   */
  onEnd(result) {
    const tests = this.suite?.allTests() ?? [];
    const missing = this.rootDir
      ? specsWithoutTests(specFiles(this.rootDir), tests, this.rootDir)
      : [];
    const skipped = tests.some((test) => test.outcome() === "skipped");
    const failed =
      result.status === "passed" && (skipped || missing.length > 0);
    const status = failed ? "failed" : result.status;
    const { markdown, errors } = summarize(tests, status, { missing });
    for (const { title, message } of errors) {
      this.log(
        `::error title=${escapeProperty(title)}::${escapeData(message)}`,
      );
    }
    if (this.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(this.env.GITHUB_STEP_SUMMARY, markdown);
    }
    return failed ? { status: "failed" } : undefined;
  }

  // The list or github reporter writes the run to the terminal.
  printsToStdio() {
    return false;
  }
}
