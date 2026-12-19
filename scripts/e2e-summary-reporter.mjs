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

import { appendFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";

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

/** Text for a cell of a Markdown table: on one line, with no column break. */
function cell(text) {
  return text.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
}

/** How each attempt of a test ended, such as "failed, passed". */
function attempts(test) {
  return test.results.map((result) => result.status).join(", ");
}

/**
 * The job summary of a run, as Markdown, and one error annotation for each
 * flaky test. `tests` are Playwright's TestCases, `status` the run's status
 * from onEnd.
 */
export function summarize(tests, status) {
  const counts = { passed: 0, flaky: 0, failed: 0, skipped: 0 };
  for (const test of tests) counts[OUTCOMES[test.outcome()]] += 1;
  const flaky = tests.filter((test) => test.outcome() === "flaky");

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
            `  - Attempt ${result.retry + 1}: \`${cell(errorLine(result)).replace(/`/g, "'")}\``,
        ),
      );
      errors.push({
        title: "Flaky E2E test",
        message: `${name} failed ${failed.length} time(s) and passed on retry ${passedOn}. A flaky test fails the job; fix the cause (trace in the playwright-report artifact). First error: ${errorLine(failed[0])}`,
      });
    }
    lines.push("");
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
  }

  onBegin(_config, suite) {
    this.suite = suite;
  }

  onEnd(result) {
    const tests = this.suite?.allTests() ?? [];
    const { markdown, errors } = summarize(tests, result.status);
    for (const { title, message } of errors) {
      this.log(
        `::error title=${escapeProperty(title)}::${escapeData(message)}`,
      );
    }
    if (this.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(this.env.GITHUB_STEP_SUMMARY, markdown);
    }
  }

  // The list or github reporter writes the run to the terminal.
  printsToStdio() {
    return false;
  }
}
