import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import E2eSummaryReporter, {
  specFiles,
  specsWithoutTests,
  summarize,
  testName,
} from "./e2e-summary-reporter.mjs";

// What the reporter reads of Playwright's TestCase: titlePath(), outcome()
// and the results of its attempts.
function testCase(title, outcome, results) {
  return {
    titlePath: () => ["", "phone-schulbegleiter", "record-work.spec.ts", title],
    outcome: () => outcome,
    results: results.map((result, retry) => ({ retry, ...result })),
  };
}

const passed = testCase("signs in", "expected", [{ status: "passed" }]);
const flaky = testCase("records the day's work", "flaky", [
  {
    status: "failed",
    error: {
      message:
        "\u001b[31mError: expect(locator).toBeEnabled() failed\u001b[39m\n\nLocator: getByRole('button')",
    },
  },
  { status: "timedOut", error: { message: "Test timeout of 60000ms" } },
  { status: "passed" },
]);
const failed = testCase("exports a month", "unexpected", [
  { status: "failed", error: { message: "boom" } },
  { status: "failed", error: { message: "boom" } },
  { status: "failed", error: { message: "boom" } },
]);
const skipped = testCase("a | piped title", "skipped", [{ status: "skipped" }]);

describe("testName", () => {
  it("names the project, the file and the titles", () => {
    const nested = {
      titlePath: () => [
        "",
        "desktop-admin",
        "export.spec.ts",
        "Export",
        "xlsx",
      ],
    };

    expect(testName(nested)).toBe(
      "[desktop-admin] export.spec.ts › Export › xlsx",
    );
  });
});

describe("summarize", () => {
  it("counts the outcomes and lists every test with its attempts", () => {
    const { markdown } = summarize([passed, flaky, failed, skipped], "failed");

    expect(markdown).toContain("### End-to-end tests: failed");
    expect(markdown).toContain("1 passed, 1 flaky, 1 failed, 1 skipped.");
    expect(markdown).toContain(
      "| [phone-schulbegleiter] record-work.spec.ts › signs in | passed | passed |",
    );
    expect(markdown).toContain(
      "| [phone-schulbegleiter] record-work.spec.ts › records the day's work | flaky | failed, timedOut, passed |",
    );
    expect(markdown).toContain(
      "| [phone-schulbegleiter] record-work.spec.ts › exports a month | failed | failed, failed, failed |",
    );
    // A pipe in a title does not break the table.
    expect(markdown).toContain("› a \\| piped title | skipped | skipped |");
  });

  it("gives a flaky test a section of its own that says it fails the job, with the error of each failed attempt", () => {
    // With failOnFlakyTests, a run with a flaky test has failed.
    const { markdown } = summarize([passed, flaky], "failed");

    expect(markdown).toContain("### End-to-end tests: failed");
    expect(markdown).toContain("#### Flaky tests");
    expect(markdown).toContain(
      "These tests failed and then passed on a retry. A flaky test fails the job, like a failed one. Find and fix the cause; never raise the retries or the timeouts to hide it.",
    );
    expect(markdown).not.toContain("count as passed");
    expect(markdown).toContain(
      "- **[phone-schulbegleiter] record-work.spec.ts › records the day's work**: failed 2 time(s), passed on retry 2.",
    );
    // The first line of each error, without the terminal's colours.
    expect(markdown).toContain(
      "  - Attempt 1: `Error: expect(locator).toBeEnabled() failed`",
    );
    expect(markdown).toContain("  - Attempt 2: `Test timeout of 60000ms`");
  });

  it("gives each flaky test one error saying it fails the job, and none to the others", () => {
    const { errors } = summarize([passed, flaky, failed], "failed");

    expect(errors).toEqual([
      {
        title: "Flaky E2E test",
        message:
          "[phone-schulbegleiter] record-work.spec.ts › records the day's work failed 2 time(s) and passed on retry 2. A flaky test fails the job; fix the cause (trace in the playwright-report artifact). First error: Error: expect(locator).toBeEnabled() failed",
      },
    ]);
  });

  it("has no flaky section when no test is flaky", () => {
    const { markdown, errors } = summarize([passed], "passed");

    expect(markdown).not.toContain("Flaky");
    expect(errors).toEqual([]);
  });

  it("names an attempt that failed without an error message by its status", () => {
    const silent = testCase("silent", "flaky", [
      { status: "interrupted" },
      { status: "passed" },
    ]);

    expect(summarize([silent], "passed").markdown).toContain(
      "  - Attempt 1: `(interrupted, no error message)`",
    );
  });

  it("escapes each backslash in a title too, so it shows as written and a pipe after it cannot break the table", () => {
    // The title is: matches C:\path or a \| b
    const escaped = testCase("matches C:\\path or a \\| b", "skipped", [
      { status: "skipped" },
    ]);

    const { markdown } = summarize([escaped], "failed");

    // In the Markdown: matches C:\\path or a \\\| b
    expect(markdown).toContain(
      "› matches C:\\\\path or a \\\\\\| b | skipped | skipped |",
    );
    expect(markdown).toContain(
      "- **[phone-schulbegleiter] record-work.spec.ts › matches C:\\\\path or a \\\\\\| b**",
    );
  });

  it("shows an attempt's error as it is: a code span in a list, where a pipe or a backslash needs no escape", () => {
    // The error is: Expected: "a | b" at /\d+/
    const piped = testCase("piped error", "flaky", [
      { status: "failed", error: { message: 'Expected: "a | b" at /\\d+/' } },
      { status: "passed" },
    ]);

    expect(summarize([piped], "failed").markdown).toContain(
      '  - Attempt 1: `Expected: "a | b" at /\\d+/`',
    );
  });
});

describe("E2eSummaryReporter", () => {
  let folder;

  afterEach(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
    folder = undefined;
  });

  function run(env, tests) {
    const logged = [];
    const reporter = new E2eSummaryReporter({
      env,
      log: (line) => logged.push(line),
    });
    reporter.onBegin({}, { allTests: () => tests });
    reporter.onEnd({ status: "failed" });
    return logged;
  }

  it("appends the summary to the job summary file and annotates flaky tests as errors", () => {
    folder = mkdtempSync(join(tmpdir(), "e2e-summary-"));
    const summary = join(folder, "summary.md");
    writeFileSync(summary, "earlier step\n");

    const logged = run({ GITHUB_STEP_SUMMARY: summary }, [passed, flaky]);

    const written = readFileSync(summary, "utf8");
    expect(
      written.startsWith("earlier step\n### End-to-end tests: failed"),
    ).toBe(true);
    expect(written).toContain("#### Flaky tests");
    // A workflow command, with the characters GitHub reads escaped.
    expect(logged).toEqual([
      "::error title=Flaky E2E test::[phone-schulbegleiter] record-work.spec.ts › records the day's work failed 2 time(s) and passed on retry 2. A flaky test fails the job; fix the cause (trace in the playwright-report artifact). First error: Error: expect(locator).toBeEnabled() failed",
    ]);
  });

  it("escapes newlines and percent signs in an annotation", () => {
    const odd = testCase("100% done\nreally", "flaky", [
      { status: "failed", error: { message: "50% off: a, b" } },
      { status: "passed" },
    ]);

    const [line] = run({}, [odd]);

    expect(line).toContain("record-work.spec.ts › 100%25 done%0Areally failed");
    expect(line).toContain("First error: 50%25 off: a, b");
    expect(line.split("::")[1]).toBe("error title=Flaky E2E test");
  });

  it("writes no file without a job summary, as in a local run", () => {
    expect(run({}, [passed])).toEqual([]);
  });

  it("reports an empty run when it never saw the suite", () => {
    folder = mkdtempSync(join(tmpdir(), "e2e-summary-"));
    const summary = join(folder, "summary.md");
    const reporter = new E2eSummaryReporter({
      env: { GITHUB_STEP_SUMMARY: summary },
      log: () => {},
    });

    reporter.onEnd({ status: "interrupted" });

    expect(readFileSync(summary, "utf8")).toContain(
      "0 passed, 0 flaky, 0 failed, 0 skipped.",
    );
    expect(reporter.printsToStdio()).toBe(false);
  });
});

describe("every browser test must run", () => {
  const REPO = fileURLToPath(new URL("..", import.meta.url));
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** A folder with these files (paths below it), as rootDir. */
  function folder(...paths) {
    root = mkdtempSync(join(tmpdir(), "e2e-specs-"));
    for (const path of paths) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), "");
    }
    return root;
  }

  /** A test of the spec file `spec` (below rootDir) with this outcome. */
  const testIn = (spec, outcome = "expected", title = "works") => ({
    ...testCase(title, outcome, [
      { status: outcome === "skipped" ? "skipped" : "passed" },
    ]),
    location: { file: join(root, spec) },
  });

  /** onEnd() of a run with `tests` in `rootDir`, and what it wrote. */
  function end(rootDir, tests, status = "passed") {
    const summary = join(rootDir, "summary.md");
    const logged = [];
    const reporter = new E2eSummaryReporter({
      env: { GITHUB_STEP_SUMMARY: summary },
      log: (line) => logged.push(line),
    });
    reporter.onBegin({ rootDir }, { allTests: () => tests });
    const returned = reporter.onEnd({ status });
    return { returned, logged, summary: readFileSync(summary, "utf8") };
  }

  const ADMIN = "e2e/admin/export.spec.ts";
  const PHONE = "e2e/schulbegleiter/record-work.spec.ts";

  it("finds the spec files below e2e/, and only those", () => {
    folder(
      ADMIN,
      PHONE,
      "e2e/fixtures.ts",
      "e2e/admin/notes.md",
      "src/a.spec.ts",
    );
    expect(specFiles(root)).toEqual([ADMIN, PHONE]);
    expect(specFiles(join(root, "src"))).toEqual([]);
    // The repository's own browser tests.
    expect(specFiles(REPO)).toEqual(
      expect.arrayContaining([
        "e2e/admin/export.spec.ts",
        "e2e/schulbegleiter/record-work.spec.ts",
      ]),
    );
  });

  it("names the spec files that produced no test", () => {
    folder(ADMIN, PHONE);
    expect(specsWithoutTests([ADMIN, PHONE], [testIn(PHONE)], root)).toEqual([
      ADMIN,
    ]);
    expect(
      specsWithoutTests([ADMIN, PHONE], [testIn(ADMIN), testIn(PHONE)], root),
    ).toEqual([]);
  });

  it("leaves a run in which every spec file ran and nothing was skipped as it is", () => {
    folder(ADMIN, PHONE);
    const { returned, logged } = end(root, [testIn(ADMIN), testIn(PHONE)]);
    expect(returned).toBeUndefined();
    expect(logged).toEqual([]);
  });

  it("fails a passed run with a skipped test (test.skip, test.fixme)", () => {
    folder(ADMIN, PHONE);
    const { returned, logged, summary } = end(root, [
      testIn(ADMIN),
      testIn(PHONE, "skipped", "records the day's work"),
    ]);
    expect(returned).toEqual({ status: "failed" });
    expect(summary).toContain("### End-to-end tests: failed");
    expect(summary).toContain("#### Skipped tests");
    expect(logged).toEqual([
      "::error title=Skipped E2E test::[phone-schulbegleiter] record-work.spec.ts › records the day's work was skipped. A skipped test fails the job: every browser test must run.",
    ]);
  });

  it("fails a passed run in which a spec file produced no test (testIgnore, testMatch, grep, shard)", () => {
    folder(ADMIN, PHONE);
    const { returned, logged, summary } = end(root, [testIn(PHONE)]);
    expect(returned).toEqual({ status: "failed" });
    expect(summary).toContain("#### Spec files without a test");
    expect(summary).toContain(`- \`${ADMIN}\``);
    expect(logged).toEqual([
      `::error title=E2E spec file without a test::${ADMIN} produced no test in this run. Every spec file below e2e/ must run; a spec file left out fails the job.`,
    ]);
    // No test at all, as with a testIgnore for everything.
    expect(end(root, []).returned).toEqual({ status: "failed" });
  });

  it("never turns a failed run into a passed one", () => {
    folder(ADMIN, PHONE);
    const all = [testIn(ADMIN), testIn(PHONE)];
    for (const status of ["failed", "timedout", "interrupted"]) {
      expect(end(root, all, status).returned).toBeUndefined();
      expect(
        end(root, [testIn(PHONE, "skipped")], status).returned,
      ).toBeUndefined();
    }
  });
});
