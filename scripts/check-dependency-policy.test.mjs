import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ADDED_STEP_RULE,
  addedStepsProblem,
  ADVISORY_COMMAND,
  APPROVALS,
  approvalsOf,
  AUDIT_JOB,
  baseOf,
  blocksOf,
  CANONICAL,
  CANONICAL_REPLACEMENTS,
  checkAuditJob,
  checkCanonicalCopy,
  checkNpmrc,
  checkOverrides,
  checkTopLevel,
  dateOf,
  exportsAtCommit,
  differenceFrom,
  differenceReadingNvmrc,
  expiryWarnings,
  isSameOrStricter,
  JOB_STRICTER,
  main,
  MAX_REVIEW_DAYS,
  NODE_FROM_NVMRC,
  npmrcFiles,
  POLICY_COMMAND,
  replacementFor,
  replacementProblems,
  RUNTIME_VERSIONS_COMMAND,
  significantLines,
  stricterDifference,
  TOP_LEVEL_KEYS,
  UsageError,
  utcDay,
  WARN_DAYS,
  WORKFLOW,
} from "./check-dependency-policy.mjs";

const SCRIPT = fileURLToPath(
  new URL("./check-dependency-policy.mjs", import.meta.url),
);
const REPO = fileURLToPath(new URL("..", import.meta.url));

const TODAY = new Date("2026-06-15");
/** The day `days` after TODAY, as YYYY-MM-DD. */
const day = (days) =>
  new Date(TODAY.getTime() + days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

/** An approval that passes every rule, with `patch` applied. */
const approval = (patch = {}) => ({
  value: "1.2.3",
  reason: "The parent pins a vulnerable version and no release fixes it.",
  advisories: ["GHSA-aaaa-bbbb-cccc"],
  added: "2026-06-01",
  removeWhen: "When the parent package releases a version with the fix.",
  reviewBy: day(90),
  ...patch,
});

/** checkOverrides() for one override "foo" and its approval. */
const checkFoo = (patch, value = "1.2.3") =>
  checkOverrides(
    { overrides: { foo: value } },
    { foo: approval(patch) },
    TODAY,
  );

// A workflow whose audit job, trigger and env are the canonical copy, with
// comments and blank lines in between; the other job may do anything.
const WORKFLOW_OK = `name: CI

on:
  push:
    branches: [main]
  # Every pull request.
  pull_request:

env:
  LOG_PRETTY: "true"

jobs:
  dependency-audit:
    name: Dependency Vulnerability Audit
    runs-on: ubuntu-latest

    steps:
      - name: Checkout repository
        uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - name: Setup Node.js
        uses: actions/setup-node@v7
        with:
          node-version-file: .nvmrc

      # The policy.
      - name: Check dependency overrides and the audit gate
        run: node scripts/check-dependency-policy.mjs
        shell: bash

      - name: Check advisories against their deadlines
        env:
          GITHUB_TOKEN: \${{ github.token }}
        run: ${ADVISORY_COMMAND}
        shell: bash

      # The Node and database of production.
      - name: Check that CI runs the Node and database that production runs
        run: node scripts/check-runtime-versions.mjs
        shell: bash

  # Another job.
  other:
    if: always()
    continue-on-error: true
    runs-on: ubuntu-latest
    env:
      NPM_CONFIG_OMIT: dev
    steps:
      - run: npm test
`;
const lineOf = (text, needle) =>
  text.split("\n").findIndex((line) => line.includes(needle)) + 1;

// npm's audit levels, from the least to the most severe, and a value that may
// only get stricter in the style of the old audit job (`npm audit
// --audit-level=`): a fixture for the stricter-value machinery, which the
// audit job no longer uses but check-quality-gates.mjs does (--min).
const LEVELS = ["info", "low", "moderate", "high", "critical", "none"];
/** @type {import("./check-dependency-policy.mjs").StricterValue} */
const STRICTER_LEVEL = {
  pattern: /^(npm audit --audit-level=)(\S+)( .*)?$/,
  stricter: (found, expected) =>
    LEVELS.includes(found) && LEVELS.indexOf(found) <= LEVELS.indexOf(expected),
  rule: (expected) => {
    const stricter = LEVELS.slice(0, LEVELS.indexOf(expected));
    return `--audit-level may only stay ${[expected, ...stricter.reverse()].join(", ").replace(/, ([^,]*)$/, " or $1")}`;
  },
};
const WITH_LEVEL = { stricter: [STRICTER_LEVEL], steps: true };

// The last step of the audit job, which holds .nvmrc to production (#596):
// its first line as the check prints it, and its lines after the name.
const RUNTIME_STEP =
  "- name: Check that CI runs the Node and database that production runs";
const LAST_STEP = `        run: ${RUNTIME_VERSIONS_COMMAND}\n        shell: bash\n`;

/** The problem checkNpmrc() reports for the .npmrc at `path`. */
const npmrcProblem = (path) =>
  `${path}: the repository must not have an .npmrc; remove it. npm settings there can make \`npm audit\` pass with vulnerable packages in the lockfile: offline=true reports no findings, package-lock=false checks other versions than the locked ones, and npm has well over a hundred settings, too many to allow some safely. Adding an .npmrc needs a deliberate change to scripts/check-dependency-policy.mjs, approved by the code owner (AGENTS.md, section 7).`;

/** The problem checkNpmrc() reports for the npm-shrinkwrap.json at `path`. */
const shrinkwrapProblem = (path) =>
  `${path}: the repository must not have an npm-shrinkwrap.json; remove it. npm reads it instead of package-lock.json, so \`npm audit\` would check the shrinkwrap's versions while the Docker image installs the ones locked in package-lock.json: a shrinkwrap with fixed versions makes the audit pass with vulnerable packages in production. Adding one needs a deliberate change to scripts/check-dependency-policy.mjs, approved by the code owner (AGENTS.md, section 7).`;

const quoted = (text, none) => (text === null ? none : `\`${text}\``);

/** The problem checkAuditJob() reports for a part of ci.yml that differs from its canonical copy. */
const differsProblem = (line, what, expected, found, reason) =>
  `${WORKFLOW}:${line}: ${what} differs from its canonical copy in scripts/check-dependency-policy.mjs: expected ${quoted(expected, "no more lines")}, found ${quoted(found, "nothing")}${reason === undefined ? "" : ` (${reason})`}. Anything that changes how the audit runs needs a person's approval (AGENTS.md, section 7); if it is approved, change the canonical copy too, which may only get stricter than the base branch's.`;

/** The problem checkAuditJob() reports for an audit job that is only stricter than its canonical copy. */
const stricterProblem = (line, expected, found) =>
  `${WORKFLOW}:${line}: the "dependency-audit" job is stricter than its canonical copy in scripts/check-dependency-policy.mjs: expected ${quoted(expected, "no more lines")}, found ${quoted(found, "nothing")}. Make the same change to the canonical copy in this pull request, so that the stricter job becomes the floor, which a later pull request cannot undo (AGENTS.md, section 7).`;

/** The problem checkCanonicalCopy() reports for a canonical copy that got weaker than the base's, or changed otherwise. */
const floorProblem = (what, where, expected, found, reason) =>
  `scripts/check-dependency-policy.mjs: the canonical copy of ${what} is neither the same as on ${where} nor only stricter: expected ${quoted(expected, "no more lines")}, found ${quoted(found, "nothing")}${reason === undefined ? "" : ` (${reason})`}. The canonical copy is the floor, so that no pull request undoes what an earlier one made stricter: it may only get stricter (in the job: steps added after the last one that only run a command; its setup-node step may also read the Node version from .nvmrc, \`node-version-file: .nvmrc\`, instead of naming it). Any other change to it fails here; it needs a replacement approved by the code owner, recorded in CANONICAL_REPLACEMENTS of this check (AGENTS.md, section 7).`;

/** The environment of the test run without what names a pull request's base, as outside a pull request. */
const withoutPullRequest = () => {
  const env = { ...process.env };
  delete env.GITHUB_BASE_REF;
  delete env.GITHUB_EVENT_NAME;
  return env;
};

/** The problem checkTopLevel() reports for a top-level line of ci.yml. */
const topLevelProblem = (line, text) =>
  `${WORKFLOW}:${line}: "${text}" is not allowed at the top level of the workflow. It may only have name, run-name, on, permissions, env, concurrency, jobs, each written as \`key:\`: a "defaults:" would change how the audit step runs, and another spelling of a key would hide it from this check.`;

describe("utcDay", () => {
  it("is midnight UTC of the UTC calendar day", () => {
    expect(utcDay(new Date("2026-06-15T23:30:00-05:00")).toISOString()).toBe(
      "2026-06-16T00:00:00.000Z",
    );
    expect(utcDay(new Date("2026-06-15T00:00:00Z")).toISOString()).toBe(
      "2026-06-15T00:00:00.000Z",
    );
  });

  it("defaults to now", () => {
    expect(utcDay().toISOString().slice(0, 10)).toBe(
      new Date().toISOString().slice(0, 10),
    );
  });
});

describe("approvalsOf", () => {
  it("reads the overrides object of the approval file", () => {
    expect(
      approvalsOf(JSON.stringify({ $comment: "x", overrides: { a: 1 } })),
    ).toEqual({ a: 1 });
  });

  it("is empty without an approval file or without overrides in it", () => {
    expect(approvalsOf(null)).toEqual({});
    expect(approvalsOf('{"$comment": "x"}')).toEqual({});
  });

  it("throws on an approval file that is not JSON", () => {
    expect(() => approvalsOf("{")).toThrow(SyntaxError);
  });
});

describe("checkOverrides", () => {
  it("passes without overrides and approvals", () => {
    expect(checkOverrides({}, {}, TODAY)).toEqual([]);
    expect(checkOverrides({ overrides: {} }, {}, TODAY)).toEqual([]);
  });

  it("passes an override with a matching approval", () => {
    expect(checkFoo({})).toEqual([]);
  });

  it("compares object values deeply, ignoring key order", () => {
    const value = { effect: "3.22.4", "deepmerge-ts": "8.0.2" };
    expect(
      checkFoo({ value: { "deepmerge-ts": "8.0.2", effect: "3.22.4" } }, value),
    ).toEqual([]);
  });

  it("passes several approved overrides", () => {
    expect(
      checkOverrides(
        { overrides: { a: "1", b: { c: "2" } } },
        { a: approval({ value: "1" }), b: approval({ value: { c: "2" } }) },
        TODAY,
      ),
    ).toEqual([]);
  });

  it("refuses an override without an approval", () => {
    expect(checkOverrides({ overrides: { lodash: "4" } }, {}, TODAY)).toEqual([
      `override "lodash" is not approved in ${APPROVALS}.`,
    ]);
  });

  it("does not check the approval of an unapproved override further", () => {
    expect(
      checkOverrides(
        { overrides: { a: "1", b: "2" } },
        { b: approval({ value: "2" }) },
        TODAY,
      ),
    ).toEqual([`override "a" is not approved in ${APPROVALS}.`]);
  });

  it("refuses an approval for a different value", () => {
    expect(checkFoo({ value: "1.2.4" })).toEqual([
      'override "foo" is "1.2.3" in package.json but approved as "1.2.4".',
    ]);
    expect(
      checkFoo({ value: { effect: "3.22.4" } }, { effect: "3.22.4", x: "1" }),
    ).toEqual([
      'override "foo" is {"effect":"3.22.4","x":"1"} in package.json but approved as {"effect":"3.22.4"}.',
    ]);
  });

  it("refuses an approval without a value", () => {
    expect(checkFoo({ value: undefined })).toEqual([
      'override "foo" is "1.2.3" in package.json but approved as undefined.',
    ]);
  });

  it("refuses an approval for which package.json has no override", () => {
    expect(
      checkOverrides({ overrides: {} }, { gone: approval() }, TODAY),
    ).toEqual([
      `${APPROVALS} approves "gone", but package.json has no such override; remove the approval.`,
    ]);
    expect(checkOverrides({}, { gone: approval() }, TODAY)).toHaveLength(1);
  });

  describe.each(["reason", "removeWhen"])('"%s"', (field) => {
    const message = `approval of "foo": "${field}" must explain it in at least a sentence.`;

    it("passes at 20 characters", () => {
      expect(checkFoo({ [field]: "x".repeat(20) })).toEqual([]);
    });

    it.each([
      ["too short", "x".repeat(19)],
      ["short with padding", `   ${"x".repeat(10)}          `],
      ["empty", ""],
      ["missing", undefined],
      ["not a string", 12345678901234567890],
    ])("refuses one that is %s", (_, value) => {
      expect(checkFoo({ [field]: value })).toEqual([message]);
    });
  });

  describe('"advisories"', () => {
    const message =
      'approval of "foo": "advisories" must list GHSA or CVE ids.';

    it.each([
      [["GHSA-7589-6fvf-x4pw"]],
      [["CVE-2024-1234"]],
      [["CVE-2024-123456"]],
      [["GHSA-7589-6fvf-x4pw", "CVE-2024-1234"]],
    ])("passes %j", (advisories) => {
      expect(checkFoo({ advisories })).toEqual([]);
    });

    it.each([
      ["a short GHSA id", ["GHSA-123"]],
      ["an upper-case GHSA id", ["GHSA-7589-6FVF-X4PW"]],
      ["a lower-case prefix", ["ghsa-7589-6fvf-x4pw"]],
      ["a CVE id with 3 digits", ["CVE-2024-123"]],
      ["an npm advisory number", ["npm:1234"]],
      ["one bad id among good ones", ["GHSA-7589-6fvf-x4pw", "x"]],
      ["an empty list", []],
      ["a string", "GHSA-7589-6fvf-x4pw"],
      ["nothing", undefined],
    ])("refuses %s", (_, advisories) => {
      expect(checkFoo({ advisories })).toEqual([message]);
    });
  });

  describe('"reviewBy"', () => {
    const notADate =
      'approval of "foo": "reviewBy" must be a date (YYYY-MM-DD).';

    it.each([
      ["today", 0],
      ["tomorrow", 1],
      [`${MAX_REVIEW_DAYS} days ahead`, MAX_REVIEW_DAYS],
    ])("passes %s", (_, days) => {
      expect(checkFoo({ reviewBy: day(days) })).toEqual([]);
    });

    it("refuses a date that has passed, naming it", () => {
      expect(checkFoo({ reviewBy: day(-1) })).toEqual([
        `approval of "foo" expired on ${day(-1)}: check whether a real fix exists now, then remove the override or renew the approval.`,
      ]);
    });

    it("refuses a date more than a year ahead", () => {
      expect(checkFoo({ reviewBy: day(MAX_REVIEW_DAYS + 1) })).toEqual([
        'approval of "foo": "reviewBy" may be at most a year ahead.',
      ]);
    });

    it.each([
      ["words", "next spring"],
      ["an impossible date", "2026-13-45"],
      ["a day that does not exist", "2027-02-30"],
      ["the 31st of a 30-day month", "2026-09-31"],
      ["the 29th of February outside a leap year", "2027-02-29"],
      ["a date with a time", "2026-07-01T00:00:00Z"],
      ["a short year", "26-07-01"],
      ["a number", 20260701],
      ["nothing", undefined],
    ])("refuses %s", (_, reviewBy) => {
      expect(checkFoo({ reviewBy })).toEqual([notADate]);
    });
  });

  it("lists every problem of one approval, in order", () => {
    expect(
      checkFoo({
        value: "x",
        reason: "",
        removeWhen: 1,
        advisories: ["x"],
        reviewBy: "soon",
      }),
    ).toEqual([
      'override "foo" is "1.2.3" in package.json but approved as "x".',
      'approval of "foo": "reason" must explain it in at least a sentence.',
      'approval of "foo": "removeWhen" must explain it in at least a sentence.',
      'approval of "foo": "advisories" must list GHSA or CVE ids.',
      'approval of "foo": "reviewBy" must be a date (YYYY-MM-DD).',
    ]);
  });

  it("refuses yarn resolutions, even approved or empty", () => {
    const message =
      'package.json: "resolutions" is not allowed; use an approved npm override.';
    expect(checkOverrides({ resolutions: { foo: "1" } }, {}, TODAY)).toEqual([
      message,
    ]);
    expect(checkOverrides({ resolutions: {} }, {}, TODAY)).toEqual([message]);
  });

  it("refuses pnpm.overrides, but not other pnpm settings", () => {
    expect(
      checkOverrides({ pnpm: { overrides: { foo: "1" } } }, {}, TODAY),
    ).toEqual([
      'package.json: "pnpm.overrides" is not allowed; use an approved npm override.',
    ]);
    expect(
      checkOverrides({ pnpm: { onlyBuiltDependencies: ["x"] } }, {}, TODAY),
    ).toEqual([]);
  });
});

describe("dateOf", () => {
  it("is the day at midnight UTC", () => {
    expect(dateOf("2028-02-29")?.toISOString()).toBe(
      "2028-02-29T00:00:00.000Z",
    );
  });

  it.each([
    ["2027-02-30"],
    ["2026-04-31"],
    ["2026-00-10"],
    ["2026-1-1"],
    [""],
    [null],
    [20260701],
  ])("is null for %j", (text) => {
    expect(dateOf(text)).toBeNull();
  });
});

describe("expiryWarnings", () => {
  const warn = (days, extra = {}) =>
    expiryWarnings(
      { overrides: { foo: "1.2.3", ...extra.overrides } },
      { foo: approval({ reviewBy: day(days) }), ...extra.approvals },
      TODAY,
    );

  it(`warns from ${WARN_DAYS} days before the review date`, () => {
    expect(warn(WARN_DAYS)).toEqual([
      `the approval of override "foo" expires on ${day(WARN_DAYS)} (in ${WARN_DAYS} days); after that the audit job fails on every pull request. Check whether a real fix exists, then remove the override or renew the approval in ${APPROVALS}.`,
    ]);
    expect(warn(1)[0]).toContain(`expires on ${day(1)} (in 1 day);`);
    expect(warn(0)[0]).toContain(`expires on ${day(0)} (today);`);
  });

  it("is silent earlier, after the date (checkOverrides fails then) and without a valid date", () => {
    expect(warn(WARN_DAYS + 1)).toEqual([]);
    expect(warn(-1)).toEqual([]);
    expect(
      expiryWarnings(
        { overrides: { foo: "1" } },
        { foo: approval({ reviewBy: "2027-02-30" }) },
        TODAY,
      ),
    ).toEqual([]);
  });

  it("only looks at approvals of overrides that exist", () => {
    expect(
      expiryWarnings({}, { foo: approval({ reviewBy: day(3) }) }, TODAY),
    ).toEqual([]);
    expect(expiryWarnings({ overrides: { bar: "1" } }, {}, TODAY)).toEqual([]);
  });
});

describe("checkAuditJob", () => {
  const replace = (from, to) => {
    expect(WORKFLOW_OK).toContain(from);
    return checkAuditJob(WORKFLOW_OK.replace(from, to));
  };
  const notAllowed = (line, text) =>
    `${WORKFLOW}:${line}: "${text}" is not allowed in the "dependency-audit" job; it must always run and fail the build.`;
  const mustRun = (command) =>
    `${WORKFLOW}: the "dependency-audit" job must run exactly \`${command}\`.`;
  const job = 'the "dependency-audit" job';
  const differs = (line, what, expected, found, reason) =>
    differsProblem(line, what, expected, found, reason);

  it("passes the canonical job, whatever other jobs do", () => {
    expect(checkAuditJob(WORKFLOW_OK)).toEqual([]);
  });

  it("passes the repository's own workflow", () => {
    expect(
      checkAuditJob(
        readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8"),
      ),
    ).toEqual([]);
  });

  // The flags of npm audit itself are AUDIT_ARGS in check-advisories.mjs,
  // tested there.
  it("runs the policy check and the advisory check, the latter with the job's token", () => {
    expect(ADVISORY_COMMAND).toBe("node scripts/check-advisories.mjs");
    expect(POLICY_COMMAND).toBe("node scripts/check-dependency-policy.mjs");
    expect(CANONICAL["dependency-audit"]).toContain(
      `        env:\n          GITHUB_TOKEN: \${{ github.token }}\n        run: ${ADVISORY_COMMAND}\n        shell: bash`,
    );
    expect(CANONICAL["dependency-audit"]).not.toContain("npm audit");
    expect(Object.keys(CANONICAL)).toEqual(["on", "env", "dependency-audit"]);
  });

  it("passes another version of an action (Dependabot), also pinned to a commit", () => {
    expect(replace("actions/checkout@v7", "actions/checkout@v8")).toEqual([]);
    expect(
      replace(
        "actions/setup-node@v7",
        "actions/setup-node@0123456789abcdef0123456789abcdef01234567 # v8.1.0",
      ),
    ).toEqual([]);
  });

  it("refuses another action", () => {
    const text = WORKFLOW_OK.replace(
      "actions/checkout@v7",
      "someone/checkout@v7",
    );
    expect(checkAuditJob(text)).toEqual([
      differs(
        lineOf(text, "someone/checkout"),
        job,
        "uses: actions/checkout@<version>",
        "uses: someone/checkout@<version>",
      ),
    ]);
  });

  it("refuses a workflow without the job, or with the job twice", () => {
    expect(replace("  dependency-audit:\n", "  audit:\n")).toEqual([
      `${WORKFLOW}: the "dependency-audit" job is missing.`,
    ]);
    const twice = `${WORKFLOW_OK}  dependency-audit:\n    runs-on: ubuntu-latest\n`;
    expect(checkAuditJob(twice)).toEqual([
      `${WORKFLOW}:${twice.split("\n").length - 2}: the "dependency-audit" job is defined more than once.`,
    ]);
  });

  it("refuses an `if:` on the job, with its line", () => {
    const text = WORKFLOW_OK.replace(
      "    runs-on: ubuntu-latest\n\n    steps:",
      "    runs-on: ubuntu-latest\n    if: github.event_name == 'push'\n\n    steps:",
    );
    const line = lineOf(text, "if: github");
    expect(checkAuditJob(text)).toEqual([
      notAllowed(line, "if: github.event_name == 'push'"),
      differs(line, job, "steps:", "if: github.event_name == 'push'"),
    ]);
  });

  it("refuses an `if:` on a step, also as its first key", () => {
    const text = WORKFLOW_OK.replace(
      "      - name: Check advisories against their deadlines\n",
      "      - if: false\n        name: Check advisories against their deadlines\n",
    );
    const line = lineOf(text, "- if: false");
    expect(checkAuditJob(text)).toEqual([
      notAllowed(line, "- if: false"),
      differs(
        line,
        job,
        "- name: Check advisories against their deadlines",
        "- if: false",
      ),
    ]);
  });

  it("refuses `continue-on-error` on the job and on a step", () => {
    const text = WORKFLOW_OK.replace(
      "    runs-on: ubuntu-latest\n\n    steps:",
      "    runs-on: ubuntu-latest\n    continue-on-error: true\n\n    steps:",
    ).replace(
      `        run: ${ADVISORY_COMMAND}\n`,
      `        run: ${ADVISORY_COMMAND}\n        continue-on-error: \${{ true }}\n`,
    );
    const first = lineOf(text, "continue-on-error: true");
    expect(checkAuditJob(text)).toEqual([
      notAllowed(first, "continue-on-error: true"),
      notAllowed(
        lineOf(text, "continue-on-error: ${{"),
        "continue-on-error: ${{ true }}",
      ),
      differs(first, job, "steps:", "continue-on-error: true"),
    ]);
  });

  it.each([
    // The model before the deadlines: every high advisory failed at once.
    [
      "plain npm audit instead of the advisory check",
      "npm audit --audit-level=high --include=dev --include=optional --include=peer --offline=false --package-lock=true",
    ],
    ["another script", "node scripts/check-advisories-lite.mjs"],
    [
      "a base of its own (outside a pull request every advisory counts as existing)",
      `${ADVISORY_COMMAND} --base HEAD`,
    ],
    ["node options", "node --no-warnings scripts/check-advisories.mjs"],
    ["`|| true`", `${ADVISORY_COMMAND} || true`],
    ["`; exit 0`", `${ADVISORY_COMMAND}; exit 0`],
  ])("refuses %s", (_, command) => {
    const text = WORKFLOW_OK.replace(
      `run: ${ADVISORY_COMMAND}`,
      `run: ${command}`,
    );
    expect(checkAuditJob(text)).toEqual([
      mustRun(ADVISORY_COMMAND),
      differs(
        lineOf(text, `run: ${command}`),
        job,
        `run: ${ADVISORY_COMMAND}`,
        `run: ${command}`,
      ),
    ]);
  });

  it("refuses the audit as a multi-line run block", () => {
    const text = WORKFLOW_OK.replace(
      `run: ${ADVISORY_COMMAND}`,
      `run: |\n          ${ADVISORY_COMMAND}`,
    );
    expect(checkAuditJob(text)).toEqual([
      mustRun(ADVISORY_COMMAND),
      differs(
        lineOf(text, "run: |"),
        job,
        `run: ${ADVISORY_COMMAND}`,
        "run: |",
      ),
    ]);
  });

  it("refuses a job without the policy step", () => {
    const text = WORKFLOW_OK.replace(
      "        run: node scripts/check-dependency-policy.mjs\n",
      "        run: echo skipped\n",
    );
    expect(checkAuditJob(text)).toEqual([
      mustRun("node scripts/check-dependency-policy.mjs"),
      differs(
        lineOf(text, "run: echo skipped"),
        job,
        "run: node scripts/check-dependency-policy.mjs",
        "run: echo skipped",
      ),
    ]);
  });

  it("does not count the steps of the next job", () => {
    const text = WORKFLOW_OK.replace(
      `        run: ${ADVISORY_COMMAND}\n`,
      "        run: echo no audit\n",
    ).replace("      - run: npm test\n", `      - run: ${ADVISORY_COMMAND}\n`);
    expect(checkAuditJob(text)).toEqual([
      mustRun(ADVISORY_COMMAND),
      differs(
        lineOf(text, "run: echo no audit"),
        job,
        `run: ${ADVISORY_COMMAND}`,
        "run: echo no audit",
      ),
    ]);
  });

  // Each of these passed the check before it compared the whole job with a
  // canonical copy.
  it.each([
    [
      "a step before the audit that runs `npm audit fix --force`",
      "      - name: Check advisories against their deadlines\n",
      "      - run: npm audit fix --force\n      - name: Check advisories against their deadlines\n",
      "- run: npm audit fix --force",
      "- name: Check advisories against their deadlines",
    ],
    [
      "a step before the audit that writes .npmrc",
      "      - name: Check advisories against their deadlines\n",
      "      - run: echo omit=dev >> .npmrc\n      - name: Check advisories against their deadlines\n",
      "- run: echo omit=dev >> .npmrc",
      "- name: Check advisories against their deadlines",
    ],
    [
      "a step that sets $GITHUB_ENV",
      "      - name: Check dependency overrides",
      '      - run: echo "NPM_CONFIG_OMIT=dev" >> "$GITHUB_ENV"\n      - name: Check dependency overrides',
      '- run: echo "NPM_CONFIG_OMIT=dev" >> "$GITHUB_ENV"',
      "- name: Check dependency overrides and the audit gate",
    ],
    [
      "`working-directory:` on the audit step",
      `        run: ${ADVISORY_COMMAND}\n        shell: bash\n`,
      `        run: ${ADVISORY_COMMAND}\n        shell: bash\n        working-directory: docs\n`,
      "working-directory: docs",
      RUNTIME_STEP,
    ],
    [
      "a second `shell:` on the audit step",
      `        run: ${ADVISORY_COMMAND}\n        shell: bash\n`,
      `        run: ${ADVISORY_COMMAND}\n        shell: bash\n        shell: "true {0}"\n`,
      'shell: "true {0}"',
      RUNTIME_STEP,
    ],
    [
      "`env:` on the job",
      "    runs-on: ubuntu-latest\n\n    steps:",
      "    runs-on: ubuntu-latest\n    env:\n      NPM_CONFIG_OMIT: dev\n\n    steps:",
      "env:",
      "steps:",
      "    env:",
    ],
    [
      "an npm setting in the env of the audit step",
      "          GITHUB_TOKEN: ${{ github.token }}\n",
      '          GITHUB_TOKEN: ${{ github.token }}\n          npm_config_production: "true"\n',
      'npm_config_production: "true"',
      `run: ${ADVISORY_COMMAND}`,
    ],
    // With either one, the audit command before --offline=false and
    // --package-lock=true passed with vulnerable packages in the lockfile.
    [
      "NPM_CONFIG_OFFLINE on the job",
      "    runs-on: ubuntu-latest\n\n    steps:",
      '    runs-on: ubuntu-latest\n    env:\n      NPM_CONFIG_OFFLINE: "true"\n\n    steps:',
      "env:",
      "steps:",
      "    env:",
    ],
    [
      "NPM_CONFIG_PACKAGE_LOCK on the job",
      "    runs-on: ubuntu-latest\n\n    steps:",
      '    runs-on: ubuntu-latest\n    env:\n      NPM_CONFIG_PACKAGE_LOCK: "false"\n\n    steps:',
      "env:",
      "steps:",
      "    env:",
    ],
    [
      "npm_config_offline in the env of the audit step",
      "          GITHUB_TOKEN: ${{ github.token }}\n",
      '          GITHUB_TOKEN: ${{ github.token }}\n          npm_config_offline: "true"\n',
      'npm_config_offline: "true"',
      `run: ${ADVISORY_COMMAND}`,
    ],
    [
      "`defaults:` on the job",
      "    runs-on: ubuntu-latest\n\n    steps:",
      "    runs-on: ubuntu-latest\n    defaults:\n      run:\n        working-directory: docs\n\n    steps:",
      "defaults:",
      "steps:",
    ],
    [
      "a registry for setup-node",
      "          node-version-file: .nvmrc\n",
      "          node-version-file: .nvmrc\n          registry-url: https://mirror.example/\n",
      "registry-url: https://mirror.example/",
      "- name: Check dependency overrides and the audit gate",
    ],
    [
      "a timeout of a minute",
      "    runs-on: ubuntu-latest\n\n    steps:",
      "    runs-on: ubuntu-latest\n    timeout-minutes: 1\n\n    steps:",
      "timeout-minutes: 1",
      "steps:",
    ],
  ])("refuses %s", (_, from, to, found, expected, needle = found) => {
    const text = WORKFLOW_OK.replace(from, to);
    expect(text).not.toBe(WORKFLOW_OK);
    expect(checkAuditJob(text)).toEqual([
      differs(lineOf(text, needle), job, expected, found),
    ]);
  });

  it("names the end of the job when a step is missing at its end", () => {
    const text = WORKFLOW_OK.replace(`      ${RUNTIME_STEP}\n${LAST_STEP}`, "");
    expect(text).not.toBe(WORKFLOW_OK);
    expect(checkAuditJob(text)).toEqual([
      differs(
        lineOf(text, `run: ${ADVISORY_COMMAND}`) + 1,
        job,
        RUNTIME_STEP,
        null,
      ),
    ]);
  });

  it("names the step that is missing when the audit is gone", () => {
    const text = WORKFLOW_OK.replace(
      `      - name: Check advisories against their deadlines\n        env:\n          GITHUB_TOKEN: \${{ github.token }}\n        run: ${ADVISORY_COMMAND}\n        shell: bash\n`,
      "",
    );
    expect(text).not.toBe(WORKFLOW_OK);
    expect(checkAuditJob(text)).toEqual([
      mustRun(ADVISORY_COMMAND),
      differs(
        lineOf(text, RUNTIME_STEP),
        job,
        "- name: Check advisories against their deadlines",
        RUNTIME_STEP,
      ),
    ]);
  });

  // A step without a shell of its own runs with the shell of a `defaults:`
  // of the job or the workflow; with `shell: "true {0}"` there, it passes
  // without running (see "the shell of the audit job's steps" below).
  it.each([
    [
      "no shell on the policy step",
      "        run: node scripts/check-dependency-policy.mjs\n        shell: bash\n",
      "        run: node scripts/check-dependency-policy.mjs\n",
      "- name: Check advisories against their deadlines",
    ],
    [
      "no shell on the audit step",
      `        run: ${ADVISORY_COMMAND}\n        shell: bash\n`,
      `        run: ${ADVISORY_COMMAND}\n`,
      RUNTIME_STEP,
    ],
    [
      "no shell on the runtime-versions step",
      LAST_STEP,
      `        run: ${RUNTIME_VERSIONS_COMMAND}\n`,
      null,
      `run: ${RUNTIME_VERSIONS_COMMAND}`,
    ],
    [
      "a no-op shell on the policy step",
      "        run: node scripts/check-dependency-policy.mjs\n        shell: bash\n",
      '        run: node scripts/check-dependency-policy.mjs\n        shell: "true {0}"\n',
      'shell: "true {0}"',
    ],
    [
      "a no-op shell on the audit step",
      `        run: ${ADVISORY_COMMAND}\n        shell: bash\n`,
      `        run: ${ADVISORY_COMMAND}\n        shell: "true {0}"\n`,
      'shell: "true {0}"',
    ],
    [
      "sh on the policy step",
      "        run: node scripts/check-dependency-policy.mjs\n        shell: bash\n",
      "        run: node scripts/check-dependency-policy.mjs\n        shell: sh\n",
      "shell: sh",
    ],
    [
      "bash without -e and pipefail on the audit step",
      `        run: ${ADVISORY_COMMAND}\n        shell: bash\n`,
      `        run: ${ADVISORY_COMMAND}\n        shell: bash {0}\n`,
      "shell: bash {0}",
    ],
  ])("refuses %s", (_, from, to, found, needle = found) => {
    const text = WORKFLOW_OK.replace(from, to);
    expect(text).not.toBe(WORKFLOW_OK);
    expect(checkAuditJob(text)).toEqual([
      differs(lineOf(text, needle), job, "shell: bash", found),
    ]);
  });

  // A change that only makes the job stricter fails until the canonical copy
  // changes with it, in the same pull request; then it passes, and the
  // canonical copy may only get stricter than the base branch's
  // (checkCanonicalCopy() below), so it is the new floor (AGENTS.md,
  // section 7).
  describe("stricter changes", () => {
    /** WORKFLOW_OK with `from` replaced by `to`, asserting that `from` is there. */
    const edited = (from, to) => {
      expect(WORKFLOW_OK).toContain(from);
      return WORKFLOW_OK.replace(from, to);
    };
    /** WORKFLOW_OK with `lines` added after the audit job's last step. */
    const withAdded = (lines) => edited(LAST_STEP, `${LAST_STEP}${lines}`);
    /** CANONICAL with its audit job changed by `change`. */
    const canonicalWith = (change) => ({
      ...CANONICAL,
      [AUDIT_JOB]: change(CANONICAL[AUDIT_JOB]),
    });
    /** CANONICAL with `lines` added after the audit job's last step. */
    const canonicalAdded = (lines) =>
      canonicalWith((text) => `${text}\n${lines.replace(/\n$/, "")}`);
    const job = 'the "dependency-audit" job';

    // The job's commands take no value that may get stricter (the deadlines
    // live in check-advisories.mjs, which keeps its own floor), so any change
    // to them fails, also in the canonical copy.
    it("have no value in a command: a changed advisory command fails, also in the canonical copy", () => {
      expect(JOB_STRICTER).toEqual({ stricter: [], steps: true });
      const command = `${ADVISORY_COMMAND} --strict`;
      const changed = edited(`run: ${ADVISORY_COMMAND}`, `run: ${command}`);
      expect(checkAuditJob(changed)).toEqual([
        mustRun(ADVISORY_COMMAND),
        differs(
          lineOf(changed, `run: ${command}`),
          job,
          `run: ${ADVISORY_COMMAND}`,
          `run: ${command}`,
        ),
      ]);
      expect(
        checkCanonicalCopy(
          canonicalWith((text) => text.replace(ADVISORY_COMMAND, command)),
          CANONICAL,
          "main",
        ),
      ).toEqual([
        floorProblem(
          job,
          "main",
          `run: ${ADVISORY_COMMAND}`,
          `run: ${command}`,
        ),
      ]);
    });

    const STEP_FIRST = {
      "a check step": "- name: Check licenses",
      "a check step without a name, its keys in another order": "- shell: bash",
      "a step with a run: block, comments and blank lines":
        "- name: Audit production dependencies",
      "two steps": "- run: echo one",
    };
    it.each([
      [
        "a check step",
        "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n",
      ],
      [
        "a check step without a name, its keys in another order",
        "      - shell: bash\n        run: node scripts/check-action-calls.mjs\n",
      ],
      [
        "a step with a run: block, comments and blank lines",
        "\n      # A second audit, against production only.\n      - name: Audit production dependencies\n        shell: bash\n        run: |\n          set -euo pipefail\n\n          # Also the moderate ones.\n          npm audit --audit-level=moderate --omit=dev\n",
      ],
      [
        "two steps",
        "      - run: echo one\n        shell: bash\n      - name: Two\n        run: >-\n          echo\n          two\n        shell: bash\n",
      ],
    ])(
      "fail with %s added after the last step alone, and pass with the canonical copy changed too",
      (name, lines) => {
        const text = withAdded(lines);
        expect(text).not.toEqual(WORKFLOW_OK);
        expect(checkAuditJob(text)).toEqual([
          stricterProblem(
            lineOf(text, STEP_FIRST[name]),
            null,
            STEP_FIRST[name],
          ),
        ]);
        const canonical = canonicalAdded(lines);
        expect(checkAuditJob(text, { canonical })).toEqual([]);
        expect(checkCanonicalCopy(canonical, CANONICAL, "main")).toEqual([]);
      },
    );

    // Each line is the first that is refused.
    it.each([
      [
        "`continue-on-error:`",
        "      - name: Extra\n        run: echo x\n        shell: bash\n        continue-on-error: true\n",
        "continue-on-error: true",
      ],
      [
        "`if:`",
        "      - name: Extra\n        if: always()\n        run: echo x\n        shell: bash\n",
        "if: always()",
      ],
      [
        "`if:` as its first key",
        "      - if: always()\n        run: echo x\n        shell: bash\n",
        "- if: always()",
      ],
      [
        "no `shell: bash`",
        "      - name: Extra\n        run: echo x\n",
        "- name: Extra",
      ],
      [
        "another shell",
        "      - run: echo x\n        shell: sh\n",
        "shell: sh",
      ],
      [
        "a no-op shell",
        '      - run: echo x\n        shell: "true {0}"\n',
        'shell: "true {0}"',
      ],
      [
        "`shell: bash` with a comment",
        "      - run: echo x\n        shell: bash # x\n",
        "shell: bash # x",
      ],
      [
        "a second `shell:`",
        '      - run: echo x\n        shell: bash\n        shell: "true {0}"\n',
        'shell: "true {0}"',
      ],
      [
        "no `run:`",
        "      - name: Extra\n        shell: bash\n",
        "- name: Extra",
      ],
      [
        "an empty `run:`",
        "      - name: Extra\n        run:\n          echo x\n        shell: bash\n",
        "run:",
      ],
      [
        "`env:`",
        "      - run: echo x\n        shell: bash\n        env:\n          NPM_CONFIG_OMIT: dev\n",
        "env:",
      ],
      [
        "`uses:`",
        "      - uses: actions/upload-artifact@v7\n        shell: bash\n",
        "- uses: actions/upload-artifact@<version>",
      ],
      [
        "`working-directory:`",
        "      - run: echo x\n        shell: bash\n        working-directory: docs\n",
        "working-directory: docs",
      ],
      [
        "`timeout-minutes:`",
        "      - run: echo x\n        shell: bash\n        timeout-minutes: 1\n",
        "timeout-minutes: 1",
      ],
      [
        "a merge key",
        "      - run: echo x\n        shell: bash\n        <<: *defaults\n",
        "<<: *defaults",
      ],
      [
        "a flow mapping",
        "      - { run: echo x, shell: bash, continue-on-error: true }\n",
        "- { run: echo x, shell: bash, continue-on-error: true }",
      ],
      [
        "more lines below a one-line `run:`",
        "      - run: echo x\n          continue-on-error: true\n        shell: bash\n",
        "continue-on-error: true",
      ],
      [
        "a step with something else after a good one",
        "      - run: echo x\n        shell: bash\n      - run: echo y\n        shell: bash\n        continue-on-error: true\n",
        "continue-on-error: true",
      ],
    ])("refuses a step added at the end with %s", (_, lines, found) => {
      const text = withAdded(lines);
      const needle = found.replace("@<version>", "@v7");
      // The last such line of the audit job, not of the job after it.
      const line =
        text
          .split("\n")
          .slice(0, lineOf(text, "# Another job."))
          .findLastIndex((each) => each.includes(needle)) + 1;
      const problems = checkAuditJob(text);
      expect(problems.at(-1)).toBe(
        differs(line, job, null, found, ADDED_STEP_RULE),
      );
      // Also in the canonical copy, against the base branch's.
      expect(
        checkCanonicalCopy(canonicalAdded(lines), CANONICAL, "main"),
      ).toEqual([floorProblem(job, "main", null, found, ADDED_STEP_RULE)]);
    });

    it("refuses `continue-on-error:` and `if:` in an added step also by name", () => {
      const text = withAdded(
        "      - run: echo x\n        shell: bash\n        continue-on-error: true\n      - if: false\n        run: echo y\n        shell: bash\n",
      );
      expect(checkAuditJob(text)).toEqual([
        notAllowed(
          lineOf(text, "continue-on-error"),
          "continue-on-error: true",
        ),
        notAllowed(lineOf(text, "- if: false"), "- if: false"),
        differs(
          lineOf(text, "continue-on-error"),
          job,
          null,
          "continue-on-error: true",
          ADDED_STEP_RULE,
        ),
      ]);
    });

    it.each([
      [
        "a check step before the existing ones",
        "      - name: Checkout repository\n",
        "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n      - name: Checkout repository\n",
        "- name: Check licenses",
        "- name: Checkout repository",
      ],
      [
        "a check step between the policy check and the audit",
        "      - name: Check advisories against their deadlines\n",
        "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n      - name: Check advisories against their deadlines\n",
        "- name: Check licenses",
        "- name: Check advisories against their deadlines",
      ],
      [
        "a check step between the audit and the runtime-versions check",
        `      ${RUNTIME_STEP}\n`,
        `      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n      ${RUNTIME_STEP}\n`,
        "- name: Check licenses",
        RUNTIME_STEP,
      ],
      [
        "a key added to the last step",
        LAST_STEP,
        `${LAST_STEP}        timeout-minutes: 1\n`,
        "timeout-minutes: 1",
        null,
      ],
      [
        "a job-level key after the steps",
        LAST_STEP,
        `${LAST_STEP}      - run: echo x\n        shell: bash\n    continue-on-error: true\n`,
        "continue-on-error: true",
        null,
      ],
    ])("refuses %s", (_, from, to, found, expected) => {
      const text = edited(from, to);
      const problems = checkAuditJob(text);
      expect(problems.at(-1)).toBe(
        differs(lineOf(text, found), job, expected, found),
      );
    });
  });

  describe("workflow-level keys", () => {
    it.each([
      [
        "an NPM_CONFIG_OMIT in env",
        '  LOG_PRETTY: "true"\n',
        '  LOG_PRETTY: "true"\n  NPM_CONFIG_OMIT: dev\n',
        "NPM_CONFIG_OMIT: dev",
        null,
      ],
      [
        "an npm_config_production in env",
        '  LOG_PRETTY: "true"\n',
        '  npm_config_production: "true"\n  LOG_PRETTY: "true"\n',
        'npm_config_production: "true"',
        'LOG_PRETTY: "true"',
      ],
      // With either one, the audit command before --offline=false and
      // --package-lock=true passed with vulnerable packages in the lockfile.
      [
        "an NPM_CONFIG_OFFLINE in env",
        '  LOG_PRETTY: "true"\n',
        '  LOG_PRETTY: "true"\n  NPM_CONFIG_OFFLINE: "true"\n',
        'NPM_CONFIG_OFFLINE: "true"',
        null,
      ],
      [
        "an NPM_CONFIG_PACKAGE_LOCK in env",
        '  LOG_PRETTY: "true"\n',
        '  NPM_CONFIG_PACKAGE_LOCK: "false"\n  LOG_PRETTY: "true"\n',
        'NPM_CONFIG_PACKAGE_LOCK: "false"',
        'LOG_PRETTY: "true"',
      ],
      [
        "a NODE_OPTIONS in env, which could load code into npm",
        '  LOG_PRETTY: "true"\n',
        '  LOG_PRETTY: "true"\n  NODE_OPTIONS: --require ./x.js\n',
        "NODE_OPTIONS: --require ./x.js",
        null,
      ],
      [
        "a trigger without push",
        "  push:\n    branches: [main]\n",
        "",
        "pull_request:",
        "push:",
      ],
      [
        "a path filter on the trigger",
        "  pull_request:\n",
        "  pull_request:\n    paths-ignore: ['package-lock.json']\n",
        "paths-ignore: ['package-lock.json']",
        null,
      ],
    ])("refuses %s", (_, from, to, found, expected) => {
      const text = WORKFLOW_OK.replace(from, to);
      expect(text).not.toBe(WORKFLOW_OK);
      const key =
        found.startsWith("pull") || found.startsWith("paths") ? "on" : "env";
      expect(checkAuditJob(text)).toEqual([
        differs(
          lineOf(text, found),
          `the workflow-level "${key}:"`,
          expected,
          found,
        ),
      ]);
    });

    it("refuses a workflow-level defaults:", () => {
      const text = WORKFLOW_OK.replace(
        "jobs:\n",
        "defaults:\n  run:\n    working-directory: docs\n\njobs:\n",
      );
      expect(checkAuditJob(text)).toEqual([
        topLevelProblem(lineOf(text, "defaults:"), "defaults:"),
      ]);
    });

    // YAML reads each of these as a workflow-level `defaults:` whose shell
    // makes every `run:` step, the audit included, succeed without running.
    // They passed the check while it looked for the exact text `defaults:`.
    it.each([
      ["defaults :", ["defaults :"]],
      ['"defaults":', ['"defaults":']],
      ["'defaults':", ["'defaults':"]],
      ['"def\\x61ults":', ['"def\\x61ults":']],
      ["&shell defaults:", ["&shell defaults:"]],
      ["!!str defaults:", ["!!str defaults:"]],
      ["? defaults\n:", ["? defaults", ":"]],
      ["\tdefaults:", ["\tdefaults:"]],
    ])("refuses a workflow-level `%s`", (key, lines) => {
      const text = `${key}\n  run:\n    shell: "true {0}"\n\n${WORKFLOW_OK}`;
      expect(checkAuditJob(text)).toEqual(
        lines.map((line) =>
          topLevelProblem(text.split("\n").indexOf(line) + 1, line.trimEnd()),
        ),
      );
    });

    it("refuses a key after a byte order mark at the start of the file", () => {
      const text = `\uFEFFdefaults:\n  run:\n    shell: "true {0}"\n${WORKFLOW_OK}`;
      expect(checkAuditJob(text)).toEqual([
        topLevelProblem(1, "\uFEFFdefaults:"),
      ]);
    });

    it("refuses a missing or a second env: or on:", () => {
      expect(replace('env:\n  LOG_PRETTY: "true"\n', "")).toEqual([
        `${WORKFLOW}: the workflow-level "env:" is missing; it must be the canonical copy in scripts/check-dependency-policy.mjs.`,
      ]);
      const twice = `${WORKFLOW_OK}env:\n  NPM_CONFIG_OMIT: dev\n`;
      expect(checkAuditJob(twice)).toEqual([
        // The second env: is the line before the last (empty) one.
        `${WORKFLOW}:${twice.split("\n").length - 2}: the workflow-level "env:" is defined more than once.`,
      ]);
      expect(replace("on:\n", '"on":\n')).toEqual([
        topLevelProblem(lineOf(WORKFLOW_OK, "on:"), '"on":'),
        `${WORKFLOW}: the workflow-level "on:" is missing; it must be the canonical copy in scripts/check-dependency-policy.mjs.`,
      ]);
    });
  });
});

// --- How GitHub Actions runs a `run:` step ---------------------------------
// On a Linux runner a step's own `shell:` wins over the `defaults: run:
// shell:` of its job, which wins over the workflow's. `bash` stands for
// `bash --noprofile --norc -eo pipefail {0}`; a step without any shell runs
// with `bash -e {0}`; any other value with `{0}` is a command line that gets
// the path of a file with the step's script in place of `{0}`. See
// `defaults.run` and `jobs.<job_id>.steps[*].shell` in GitHub's workflow
// syntax reference.
const GITHUB_BASH = "bash --noprofile --norc -eo pipefail {0}";
const GITHUB_NO_SHELL = "bash -e {0}";

/** The value of the first `shell:` line at `indent` spaces of `lines`, unquoted. */
function shellIn(lines, indent) {
  const pattern = new RegExp(`^ {${indent}}shell:\\s*(.*?)\\s*$`);
  const value = lines.map((line) => pattern.exec(line)?.[1]).find(Boolean);
  return value?.replace(/^(["'])(.*)\1$/, "$2");
}

/** The command line GitHub runs the step `name` of the job `job` with. */
function githubShell(workflow, job, name) {
  const [{ lines }] = blocksOf(workflow, job, 2);
  const step = [];
  let inStep = false;
  for (const line of lines) {
    if (/^ {6}- /.test(line)) inStep = line.trim() === `- name: ${name}`;
    if (inStep) step.push(line);
  }
  expect(step).not.toEqual([]);
  const shell =
    shellIn(step, 8) ??
    shellIn(blocksOf(lines.join("\n"), "defaults", 4)[0]?.lines ?? [], 8) ??
    shellIn(blocksOf(workflow, "defaults", 0)[0]?.lines ?? [], 4);
  if (shell === undefined) return GITHUB_NO_SHELL;
  return shell === "bash" ? GITHUB_BASH : shell;
}

/** Runs `script` in `cwd` as GitHub runs a step with the command line `shell`. */
function runStep(shell, script, cwd) {
  const file = join(cwd, "step-script");
  writeFileSync(file, `${script}\n`);
  const [command, ...args] = shell
    .split(" ")
    .map((part) => (part === "{0}" ? file : part));
  return spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: withoutPullRequest(),
  });
}

// A workflow-level `defaults:` is refused by the policy step, and a job-level
// one by its canonical copy of the job. Neither helps if the policy step
// itself takes the no-op shell of the `defaults:` and passes without running.
describe("the shell of the audit job's steps", () => {
  const STEPS = [
    "Check dependency overrides and the audit gate",
    "Check advisories against their deadlines",
    RUNTIME_STEP.slice("- name: ".length),
  ];
  const NO_OP = 'shell: "true {0}"';
  const DEFAULTS = {
    "the workflow": (text) =>
      text.replace("\njobs:\n", `\ndefaults:\n  run:\n    ${NO_OP}\n\njobs:\n`),
    "the audit job": (text) =>
      text.replace(
        "    name: Dependency Vulnerability Audit\n",
        `    name: Dependency Vulnerability Audit\n    defaults:\n      run:\n        ${NO_OP}\n`,
      ),
  };
  const ci = readFileSync(join(REPO, WORKFLOW), "utf8");
  let dir;

  /** A copy of the repository's policy files and check, with `workflow` as ci.yml. */
  const repository = (workflow) => {
    writeFiles(dir, { ...validFiles(utcDay()), [WORKFLOW]: workflow });
    mkdirSync(join(dir, "scripts"));
    copyFileSync(SCRIPT, join(dir, "scripts/check-dependency-policy.mjs"));
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dependency-policy-shell-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is bash, named on every step that runs a command", () => {
    const steps = CANONICAL[AUDIT_JOB].split("\n      - ").slice(1);
    expect(steps).toHaveLength(5);
    for (const step of steps.filter((text) =>
      text.includes("\n        run: "),
    )) {
      expect(step).toMatch(/\n {8}shell: bash$/m);
    }
    for (const name of STEPS) {
      expect(githubShell(ci, AUDIT_JOB, name)).toBe(GITHUB_BASH);
    }
  });

  it.each(Object.keys(DEFAULTS))(
    "stays bash with a no-op shell in the defaults of %s, so the policy step runs and fails",
    (where) => {
      const text = DEFAULTS[where](ci);
      expect(text).not.toBe(ci);
      for (const name of STEPS) {
        expect(githubShell(text, AUDIT_JOB, name)).toBe(GITHUB_BASH);
      }
      repository(text);
      const [problem] = checkAuditJob(text);
      expect(problem).toBeDefined();
      const result = runStep(
        githubShell(text, AUDIT_JOB, STEPS[0]),
        POLICY_COMMAND,
        dir,
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`  - ${problem}\n`);
    },
  );

  // How it was before each step named its shell.
  it.each(Object.keys(DEFAULTS))(
    "would be the no-op shell of the defaults of %s without the step's own, and the policy step would pass without running",
    (where) => {
      const text = DEFAULTS[where](ci.replaceAll("        shell: bash\n", ""));
      expect(githubShell(text, AUDIT_JOB, STEPS[0])).toBe("true {0}");
      expect(githubShell(text, AUDIT_JOB, STEPS[1])).toBe("true {0}");
      repository(text);
      expect(checkAuditJob(text)).not.toEqual([]);
      const result = runStep("true {0}", POLICY_COMMAND, dir);
      expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
    },
  );

  it("runs a step without any shell with bash -e", () => {
    const text = ci.replace(
      `        run: ${POLICY_COMMAND}\n        shell: bash\n`,
      `        run: ${POLICY_COMMAND}\n`,
    );
    expect(text).not.toBe(ci);
    expect(githubShell(text, AUDIT_JOB, STEPS[0])).toBe(GITHUB_NO_SHELL);
  });
});

describe("checkTopLevel", () => {
  it("allows the workflow keys that cannot change how the audit runs, written plainly", () => {
    expect(TOP_LEVEL_KEYS).toEqual([
      "name",
      "run-name",
      "on",
      "permissions",
      "env",
      "concurrency",
      "jobs",
    ]);
    expect(
      checkTopLevel(
        "# CI\nname: CI\nrun-name: x\n\non:\n  push:\npermissions:\n  contents: read\nconcurrency:\n  group: ci\nenv: {}\njobs:\n  x:\n    steps: []\n",
      ),
    ).toEqual([]);
    expect(checkTopLevel("")).toEqual([]);
  });

  it("refuses every other line at the left margin, with its line", () => {
    expect(
      checkTopLevel(
        "name: CI\ndefaults:\n  run: {}\n---\nenvironment: x\njobs :\n- x\n",
      ),
    ).toEqual([
      topLevelProblem(2, "defaults:"),
      topLevelProblem(4, "---"),
      topLevelProblem(5, "environment: x"),
      topLevelProblem(6, "jobs :"),
      topLevelProblem(7, "- x"),
    ]);
  });

  it("refuses `name:CI`, which YAML does not read as the key name", () => {
    expect(checkTopLevel("name:CI\n")).toEqual([topLevelProblem(1, "name:CI")]);
  });
});

describe("blocksOf, significantLines and differenceFrom", () => {
  it("finds every block of a key, with comments and blank lines inside", () => {
    expect(
      blocksOf("a: 1\nb:\n  x: 1\n\n  # c\n  y: 2\nc:\nb: 2\n", "b", 0),
    ).toEqual([
      { line: 2, lines: ["b:", "  x: 1", "", "  # c", "  y: 2"] },
      { line: 8, lines: ["b: 2", ""] },
    ]);
    expect(blocksOf("a: 1\n", "b", 0)).toEqual([]);
  });

  it("keeps the lines that count, and drops the version of an action", () => {
    expect(
      significantLines(
        ["x:  ", "", "  # comment", "  - uses: a/b@v1 # pinned", "  uses: c@d"],
        5,
      ),
    ).toEqual([
      { line: 5, text: "x:" },
      { line: 8, text: "  - uses: a/b@<version>" },
      { line: 9, text: "  uses: c@<version>" },
    ]);
  });

  it("is the first line that differs, or null", () => {
    const block = { line: 10, lines: ["a:", "  b: 1", "  c: 2"] };
    expect(differenceFrom(block, "a:\n  b: 1\n  c: 2")).toBeNull();
    expect(differenceFrom(block, "a:\n  b: 2\n  c: 2")).toEqual({
      line: 11,
      expected: "b: 2",
      found: "b: 1",
    });
    expect(differenceFrom(block, "a:\n  b: 1\n  c: 2\n  d: 3")).toEqual({
      line: 12,
      expected: "d: 3",
      found: null,
    });
    expect(differenceFrom(block, "a:\n  b: 1")).toEqual({
      line: 12,
      expected: null,
      found: "c: 2",
    });
  });

  it("lets a job only be stricter when asked to, and says why not", () => {
    const step = (run) => `      - run: ${run}\n        shell: bash`;
    const canonical = `  job:\n    steps:\n${step("npm audit --audit-level=high")}`;
    const block = (text) => ({ line: 1, lines: text.split("\n") });
    const stricter = block(
      `  job:\n    steps:\n${step("npm audit --audit-level=low")}\n${step("echo more")}`,
    );
    expect(differenceFrom(stricter, canonical, WITH_LEVEL)).toBeNull();
    expect(differenceFrom(stricter, canonical)).toEqual({
      line: 3,
      expected: "- run: npm audit --audit-level=high",
      found: "- run: npm audit --audit-level=low",
    });
    expect(
      differenceFrom(block(`${canonical}\n${step("echo more")}`), canonical, {
        steps: false,
      }),
    ).toEqual({ line: 5, expected: null, found: "- run: echo more" });
    expect(
      differenceFrom(
        block(canonical.replace("=high", "=critical")),
        canonical,
        WITH_LEVEL,
      ),
    ).toEqual({
      line: 3,
      expected: "- run: npm audit --audit-level=high",
      found: "- run: npm audit --audit-level=critical",
      reason: "--audit-level may only stay high, moderate, low or info",
    });
    expect(
      differenceFrom(
        block(`${canonical}\n      - run: echo more`),
        canonical,
        WITH_LEVEL,
      ),
    ).toEqual({
      line: 5,
      expected: null,
      found: "- run: echo more",
      reason: ADDED_STEP_RULE,
    });
  });
});

describe("stricterDifference and addedStepsProblem", () => {
  it("compares line by line, and may let steps follow", () => {
    expect(stricterDifference(["a", "b"], ["a", "b"])).toBeNull();
    expect(stricterDifference(["a", "b"], ["a"])).toEqual({
      index: 1,
      expected: "b",
      found: null,
    });
    expect(stricterDifference(["a"], ["a", "      - run: x"])).toEqual({
      index: 1,
      expected: null,
      found: "      - run: x",
    });
    expect(
      stricterDifference(
        ["a"],
        ["a", "      - run: x", "        shell: bash"],
        {
          steps: true,
        },
      ),
    ).toBeNull();
  });

  it("reads added steps: `name:`, `run:` (also as a block) and `shell: bash`, nothing else", () => {
    expect(ADDED_STEP_RULE).toBe(
      "a step added after the last one may only run a command: `run:` and `shell: bash`, once each, and at most a `name:`, nothing else",
    );
    expect(addedStepsProblem([])).toBeNull();
    expect(
      addedStepsProblem([
        "      - name: x",
        "        run: |",
        "          echo a",
        "            echo b",
        "        shell: bash   ",
        "      - shell: bash",
        "        run: >-",
        "          echo c",
      ]),
    ).toBeNull();
    // Not part of a step: a line of the step before, or of the job.
    expect(addedStepsProblem(["        shell: bash"])).toEqual({ index: 0 });
    expect(addedStepsProblem(["    if: false"])).toEqual({ index: 0 });
    expect(
      addedStepsProblem([
        "      - run: x",
        "        shell: bash",
        "    continue-on-error: true",
      ]),
    ).toEqual({ index: 2 });
    const refused = (lines, index) =>
      expect(addedStepsProblem(lines)).toEqual({
        index,
        reason: ADDED_STEP_RULE,
      });
    refused(["      - run: x"], 0);
    refused(["      - run: x", "      - run: y", "        shell: bash"], 0);
    refused(["      - name: x", "        name: y"], 1);
    refused(["      - run: x", "        shell: bash", "        if: true"], 2);
    refused(["      - run: x", "          more", "        shell: bash"], 1);
    refused(["      - run: |2", "          x", "        shell: bash"], 1);
    refused(["      -  run: x", "        shell: bash"], 0);
    refused(["      - run: x", "        shell: zsh"], 1);
  });
});

describe("isSameOrStricter", () => {
  const JOB = [
    "  job:",
    "    steps:",
    "      - run: npm audit --audit-level=high --include=dev",
    "        shell: bash",
    "",
    "      # The end.",
    "",
  ];
  const same = (after, before = JOB) =>
    isSameOrStricter(before, after, [STRICTER_LEVEL]);
  const added = (...lines) => [...JOB.slice(0, 4), ...lines, ...JOB.slice(4)];

  it("is true for the same job, or none before and after", () => {
    expect(same(JOB)).toBe(true);
    expect(isSameOrStricter(null, null)).toBe(true);
    expect(isSameOrStricter(null, JOB)).toBe(false);
    expect(isSameOrStricter(JOB, null)).toBe(false);
  });

  it("is true for a stricter value and for steps added after the last one", () => {
    expect(same(JOB.map((line) => line.replace("=high", "=moderate")))).toBe(
      true,
    );
    expect(
      same(
        added(
          "",
          "      # Also this.",
          "      - run: x",
          "        shell: bash",
        ),
      ),
    ).toBe(true);
    // Stricter than before, not only than the canonical copy.
    const low = JOB.map((line) => line.replace("=high", "=low"));
    expect(same(JOB, low)).toBe(false);
    expect(
      same(
        JOB.map((line) => line.replace("=high", "=info")),
        low,
      ),
    ).toBe(true);
  });

  it("is false for anything else, a comment or a blank line too", () => {
    expect(same(JOB.map((line) => line.replace("=high", "=critical")))).toBe(
      false,
    );
    expect(same(JOB.map((line) => line.replace("# The end.", "# End.")))).toBe(
      false,
    );
    expect(same(added("      # Only a comment."))).toBe(false);
    expect(same(added(""))).toBe(false);
    expect(same(added("      - run: x"))).toBe(false);
    expect(same(added("        continue-on-error: true"))).toBe(false);
    expect(same(JOB.slice(0, -1))).toBe(false);
    expect(same(JOB.slice(0, 3))).toBe(false);
    expect(same([...JOB, "      - run: x", "        shell: bash"])).toBe(false);
  });
});

describe("npmrcFiles and checkNpmrc", () => {
  let dir;
  /** Creates the files (relative paths) below `dir`. */
  const touch = (...paths) => {
    for (const path of paths) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), "");
    }
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "npmrc-files-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("finds none in a repository without an .npmrc", () => {
    touch("package.json", "src/a.ts", "docs/npmrc", "docs/.npmrc.md");
    expect(npmrcFiles(dir)).toEqual([]);
  });

  it("finds an .npmrc in any folder and any letter case, also as a link or a folder", () => {
    touch(".npmrc", "docs/.npmrc", "a/b/.NPMRC");
    mkdirSync(join(dir, "c/.Npmrc"), { recursive: true });
    symlinkSync("/nowhere/.npmrc", join(dir, "a/.npmrc"));
    expect(npmrcFiles(dir)).toEqual([
      ".npmrc",
      "a/.npmrc",
      "a/b/.NPMRC",
      "c/.Npmrc",
      "docs/.npmrc",
    ]);
  });

  it("skips installed packages, git's data and folders with a checkout of their own", () => {
    touch(
      "node_modules/x/.npmrc",
      "docs/node_modules/.npmrc",
      ".git/.npmrc",
      // An agent worktree: its .git is a file.
      ".claude/worktrees/agent-1/.git",
      ".claude/worktrees/agent-1/.npmrc",
      "vendor/lib/.git/HEAD",
      "vendor/lib/.npmrc",
    );
    // A link to a folder is not followed (it could loop).
    symlinkSync(dir, join(dir, "loop"));
    expect(npmrcFiles(dir)).toEqual([]);
  });

  it("refuses every .npmrc, whatever it sets, and says why and who may allow one", () => {
    expect(checkNpmrc([])).toEqual([]);
    expect(checkNpmrc([".npmrc", "docs/.npmrc"])).toEqual([
      npmrcProblem(".npmrc"),
      npmrcProblem("docs/.npmrc"),
    ]);
    const [problem] = checkNpmrc([".npmrc"]);
    expect(problem).toMatch(
      /^\.npmrc: the repository must not have an \.npmrc; remove it\./,
    );
    expect(problem).toContain("offline=true reports no findings");
    expect(problem).toContain("package-lock=false checks other versions");
    expect(problem).toContain(
      "needs a deliberate change to scripts/check-dependency-policy.mjs, approved by the code owner",
    );
  });

  // npm reads an npm-shrinkwrap.json instead of package-lock.json, so the
  // audit checked the shrinkwrap's versions while the Docker image installs
  // the lockfile's (final review of #383).
  it("finds an npm-shrinkwrap.json in any folder and any letter case, but not in installed packages", () => {
    touch(
      "npm-shrinkwrap.json",
      "docs/NPM-Shrinkwrap.JSON",
      "node_modules/x/npm-shrinkwrap.json",
      "docs/npm-shrinkwrap.json.md",
      "package-lock.json",
    );
    expect(npmrcFiles(dir)).toEqual([
      "docs/NPM-Shrinkwrap.JSON",
      "npm-shrinkwrap.json",
    ]);
  });

  it("refuses every npm-shrinkwrap.json and says why and who may allow one", () => {
    expect(
      checkNpmrc(["npm-shrinkwrap.json", "a/NPM-SHRINKWRAP.JSON", ".npmrc"]),
    ).toEqual([
      shrinkwrapProblem("npm-shrinkwrap.json"),
      shrinkwrapProblem("a/NPM-SHRINKWRAP.JSON"),
      npmrcProblem(".npmrc"),
    ]);
    const [problem] = checkNpmrc(["npm-shrinkwrap.json"]);
    expect(problem).toContain("npm reads it instead of package-lock.json");
    expect(problem).toContain("the Docker image installs the ones locked");
    expect(problem).toContain(
      "needs a deliberate change to scripts/check-dependency-policy.mjs, approved by the code owner",
    );
  });

  it("throws when a folder cannot be read", () => {
    expect(() => npmrcFiles(join(dir, "missing"))).toThrow(/ENOENT/);
  });
});

/** Writes the policy files into `dir`; a value of null leaves the file out. */
function writeFiles(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(
      join(dir, path),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
}

// Review dates 60 days ahead: valid, and too far off for a warning.
const validFiles = (now = TODAY) => {
  const reviewBy = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return {
    "package.json": { name: "x", overrides: { foo: "1.2.3" } },
    [APPROVALS]: { overrides: { foo: approval({ reviewBy }) } },
    [WORKFLOW]: WORKFLOW_OK,
  };
};

/** What main() says when there is no base branch to compare the canonical copy with. */
const NO_BASE =
  "Dependency policy: no base branch to compare the canonical copy with (no --base, and GITHUB_BASE_REF is not set, as outside a pull request).";

describe("main", () => {
  let dir;
  let out;
  let err;
  const run = (files, now = TODAY) => {
    writeFiles(dir, files);
    return main({
      cwd: dir,
      now,
      log: (text) => out.push(text),
      error: (text) => err.push(text),
      env: {},
    });
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dependency-policy-"));
    out = [];
    err = [];
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("passes and counts the approved overrides", async () => {
    expect(await run(validFiles())).toBe(0);
    expect(out).toEqual([
      "Dependency policy: 1 override, all approved; the audit job runs unconditionally.",
      NO_BASE,
    ]);
    expect(err).toEqual([]);
  });

  it("passes without overrides, approval file or .npmrc", async () => {
    expect(
      await run({
        ...validFiles(),
        "package.json": { name: "x" },
        [APPROVALS]: null,
      }),
    ).toBe(0);
    expect(out).toEqual([
      "Dependency policy: 0 overrides, all approved; the audit job runs unconditionally.",
      NO_BASE,
    ]);
  });

  // The repository's own workflow, made stricter, without the same change to
  // the canonical copy: it fails, or a later pull request could undo it
  // unnoticed (AGENTS.md, section 7). It passed before.
  it("fails the repository's workflow with a check step added at the end, until the canonical copy changes too", async () => {
    const ci = readFileSync(join(REPO, WORKFLOW), "utf8");
    const audit = `        run: ${ADVISORY_COMMAND}\n        shell: bash\n`;
    expect(ci).toContain(audit);
    expect(ci).toContain(LAST_STEP);
    const stricter = ci.replace(
      LAST_STEP,
      `${LAST_STEP}\n      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n`,
    );
    expect(await run({ ...validFiles(), [WORKFLOW]: stricter })).toBe(1);
    expect(err).toEqual([
      "Dependency policy violations:\n",
      `  - ${stricterProblem(lineOf(stricter, "- name: Check licenses"), null, "- name: Check licenses")}`,
      expect.stringContaining("See "),
    ]);
    const looser = ci.replace(audit, "");
    expect(await run({ ...validFiles(), [WORKFLOW]: looser })).toBe(1);
  });

  // The reviewer's scenario: an npm-shrinkwrap.json next to package-lock.json
  // that locks other versions made `npm audit` pass, and this check exited 0
  // (final review of #383).
  it("fails a repository with an npm-shrinkwrap.json next to package-lock.json", async () => {
    const lock = (version) => ({
      name: "x",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { name: "x", devDependencies: { lodash: "^4.17.20" } },
        "node_modules/lodash": { version, dev: true },
      },
    });
    expect(
      await run({
        ...validFiles(),
        "package-lock.json": lock("4.17.20"),
        "npm-shrinkwrap.json": lock("4.18.1"),
      }),
    ).toBe(1);
    expect(err).toEqual([
      "Dependency policy violations:\n",
      `  - ${shrinkwrapProblem("npm-shrinkwrap.json")}`,
      expect.stringContaining("See "),
    ]);
  });

  it("says overrides for more than one", async () => {
    const files = validFiles();
    files["package.json"].overrides.bar = "2";
    files[APPROVALS].overrides.bar = approval({
      value: "2",
      reviewBy: files[APPROVALS].overrides.foo.reviewBy,
    });
    expect(await run(files)).toBe(0);
    expect(out[0]).toMatch(/^Dependency policy: 2 overrides,/);
  });

  it("lists every violation of every file and returns 1", async () => {
    expect(
      await run({
        ...validFiles(),
        "package.json": {
          overrides: { foo: "1.2.3", bar: "1" },
          resolutions: {},
        },
        [WORKFLOW]: WORKFLOW_OK.replace(
          `run: ${ADVISORY_COMMAND}`,
          `run: ${ADVISORY_COMMAND} || true`,
        ),
        ".npmrc": "audit=false\nomit=dev\n",
      }),
    ).toBe(1);
    expect(out).toEqual([NO_BASE]);
    expect(err).toEqual([
      "Dependency policy violations:\n",
      '  - package.json: "resolutions" is not allowed; use an approved npm override.',
      `  - override "bar" is not approved in ${APPROVALS}.`,
      `  - ${WORKFLOW}: the "dependency-audit" job must run exactly \`${ADVISORY_COMMAND}\`.`,
      `  - ${differsProblem(lineOf(WORKFLOW_OK, ADVISORY_COMMAND), 'the "dependency-audit" job', `run: ${ADVISORY_COMMAND}`, `run: ${ADVISORY_COMMAND} || true`)}`,
      `  - ${npmrcProblem(".npmrc")}`,
      '\nSee "Dependency overrides and the audit gate" in AGENTS.md: fix the cause (upgrade, replace or remove the package); an override needs a person\'s approval.',
    ]);
  });

  it("checks review dates against the given day", async () => {
    const files = validFiles();
    expect(await run(files)).toBe(0);
    const later = new Date(TODAY.getTime() + 61 * 24 * 60 * 60 * 1000);
    expect(await run(files, later)).toBe(1);
    expect(err[1]).toMatch(/^ {2}- approval of "foo" expired on /);
  });

  it("warns, as a GitHub annotation, when an approval expires within 30 days, and still passes", async () => {
    const files = validFiles();
    const reviewBy = files[APPROVALS].overrides.foo.reviewBy;
    const soon = new Date(TODAY.getTime() + 50 * 24 * 60 * 60 * 1000);
    expect(await run(files, soon)).toBe(0);
    expect(out).toEqual([
      `::warning file=${APPROVALS}::Dependency policy: the approval of override "foo" expires on ${reviewBy} (in 10 days); after that the audit job fails on every pull request. Check whether a real fix exists, then remove the override or renew the approval in ${APPROVALS}.`,
      "Dependency policy: 1 override, all approved; the audit job runs unconditionally.",
      NO_BASE,
    ]);
    expect(err).toEqual([]);
  });

  it("warns also when something else fails", async () => {
    const files = validFiles();
    files[".npmrc"] = "omit=dev\n";
    const soon = new Date(TODAY.getTime() + 59 * 24 * 60 * 60 * 1000);
    expect(await run(files, soon)).toBe(1);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^::warning file=.* \(in 1 day\);/);
  });

  // Each of these made the check pass while the audit skipped the dev
  // dependencies (`omit`, `production`, a registry; shown with npm 11), or
  // passed with a vulnerable lodash in the lockfile (offline=true,
  // package-lock=false, as an .npmrc setting or an NPM_CONFIG_* variable;
  // shown with npm 10.9.11 and 11.20.0). The check now names each one.
  const envLine = lineOf(WORKFLOW_OK, 'LOG_PRETTY: "true"') + 1;
  const withEnv = (name, value) => ({
    [WORKFLOW]: WORKFLOW_OK.replace(
      'env:\n  LOG_PRETTY: "true"\n',
      `env:\n  LOG_PRETTY: "true"\n  ${name}: ${value}\n`,
    ),
  });
  const onJob = (name, value) => ({
    [WORKFLOW]: WORKFLOW_OK.replace(
      "    runs-on: ubuntu-latest\n\n    steps:",
      `    runs-on: ubuntu-latest\n    env:\n      ${name}: ${value}\n\n    steps:`,
    ),
  });
  // The job's env: comes right after its runs-on:.
  const jobEnvLine = lineOf(WORKFLOW_OK, "    runs-on: ubuntu-latest") + 1;
  const workflowEnv = (found) =>
    differsProblem(envLine, 'the workflow-level "env:"', null, found);
  const jobEnv = differsProblem(
    jobEnvLine,
    'the "dependency-audit" job',
    "steps:",
    "env:",
  );
  it.each([
    ["omit=dev in .npmrc", { ".npmrc": "omit=dev\n" }, npmrcProblem(".npmrc")],
    [
      "production=true in .npmrc",
      { ".npmrc": "fund=false\nproduction=true\n" },
      npmrcProblem(".npmrc"),
    ],
    [
      "a registry mirror in .npmrc",
      { ".npmrc": "registry=https://mirror.example/\n" },
      npmrcProblem(".npmrc"),
    ],
    [
      "offline=true in .npmrc",
      { ".npmrc": "offline=true\n" },
      npmrcProblem(".npmrc"),
    ],
    [
      "package-lock=false in .npmrc",
      { ".npmrc": "package-lock=false\n" },
      npmrcProblem(".npmrc"),
    ],
    [
      "an .npmrc that points npm at another one",
      { ".npmrc": "userconfig=./config/npmrc\n" },
      npmrcProblem(".npmrc"),
    ],
    [
      "a harmless setting in .npmrc",
      { ".npmrc": "fund=false\n" },
      npmrcProblem(".npmrc"),
    ],
    ["an empty .npmrc", { ".npmrc": "" }, npmrcProblem(".npmrc")],
    [
      "an .npmrc in a subfolder",
      { "docs/.npmrc": "offline=true\n" },
      npmrcProblem("docs/.npmrc"),
    ],
    [
      "NPM_CONFIG_OMIT in the workflow env",
      withEnv("NPM_CONFIG_OMIT", "dev"),
      workflowEnv("NPM_CONFIG_OMIT: dev"),
    ],
    [
      "NPM_CONFIG_OFFLINE in the workflow env",
      withEnv("NPM_CONFIG_OFFLINE", '"true"'),
      workflowEnv('NPM_CONFIG_OFFLINE: "true"'),
    ],
    [
      "NPM_CONFIG_PACKAGE_LOCK in the workflow env",
      withEnv("NPM_CONFIG_PACKAGE_LOCK", '"false"'),
      workflowEnv('NPM_CONFIG_PACKAGE_LOCK: "false"'),
    ],
    [
      "NPM_CONFIG_OFFLINE on the audit job",
      onJob("NPM_CONFIG_OFFLINE", '"true"'),
      jobEnv,
    ],
    [
      "NPM_CONFIG_PACKAGE_LOCK on the audit job",
      onJob("NPM_CONFIG_PACKAGE_LOCK", '"false"'),
      jobEnv,
    ],
    [
      "plain npm audit instead of the advisory check",
      {
        [WORKFLOW]: WORKFLOW_OK.replace(
          ADVISORY_COMMAND,
          "npm audit --audit-level=high",
        ),
      },
      `${WORKFLOW}: the "dependency-audit" job must run exactly \`${ADVISORY_COMMAND}\`.`,
    ],
    [
      "a workflow-level `defaults :`",
      {
        [WORKFLOW]: `defaults :\n  run:\n    shell: "true {0}"\n${WORKFLOW_OK}`,
      },
      topLevelProblem(1, "defaults :"),
    ],
  ])("fails with %s, and names it", async (_, patch, problem) => {
    expect(await run({ ...validFiles(), ...patch })).toBe(1);
    expect(out).toEqual([NO_BASE]);
    expect(err[0]).toBe("Dependency policy violations:\n");
    expect(err.some((line) => line.startsWith(`  - ${problem}`))).toBe(true);
  });

  it("refuses every override when the approval file is missing", async () => {
    expect(await run({ ...validFiles(), [APPROVALS]: null })).toBe(1);
    expect(err).toContain(
      `  - override "foo" is not approved in ${APPROVALS}.`,
    );
  });

  it("throws when a required file is missing or not JSON", async () => {
    await expect(run({ ...validFiles(), [WORKFLOW]: null })).rejects.toThrow(
      /ENOENT/,
    );
    await expect(run({ "package.json": "{ nope" })).rejects.toThrow(
      SyntaxError,
    );
    rmSync(join(dir, "package.json"));
    await expect(run({})).rejects.toThrow(/ENOENT/);
  });
});

describe("checkCanonicalCopy", () => {
  const job = 'the "dependency-audit" job';
  const STEP =
    "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash";
  /** CANONICAL with its audit job changed by `change`. */
  const withJob = (change) => ({
    ...CANONICAL,
    [AUDIT_JOB]: change(CANONICAL[AUDIT_JOB]),
  });
  /** A base whose canonical copy already has the check step. */
  const STRICTER_BASE = withJob((text) => `${text}\n${STEP}`);

  it("passes the same copy, also with comments, blank lines and other action versions", () => {
    expect(checkCanonicalCopy(CANONICAL, CANONICAL, "main")).toEqual([]);
    const noisy = withJob((text) =>
      text
        .replace("    steps:\n", "\n    # The steps.\n    steps:\n")
        .replace("actions/checkout@v7", "actions/checkout@v9"),
    );
    expect(checkCanonicalCopy(noisy, CANONICAL, "main")).toEqual([]);
  });

  it("passes a copy that is only stricter than the base's", () => {
    expect(checkCanonicalCopy(STRICTER_BASE, CANONICAL, "main")).toEqual([]);
  });

  // The gap of the stricter rule: a later pull request removed a step that an
  // earlier one had added, and CI passed, since it compared only with the
  // pull request's own canonical copy.
  it("fails when a later pull request removes a step an earlier one added", () => {
    expect(checkCanonicalCopy(CANONICAL, STRICTER_BASE, "origin/main")).toEqual(
      [floorProblem(job, "origin/main", "- name: Check licenses", null)],
    );
  });

  it.each([
    [
      "another file for the Node version",
      job,
      withJob((text) => text.replace(".nvmrc", ".node-version")),
      "node-version-file: .nvmrc",
      "node-version-file: .node-version",
    ],
    [
      "a Node version named again",
      job,
      withJob((text) =>
        text.replace("node-version-file: .nvmrc", 'node-version: "26"'),
      ),
      "node-version-file: .nvmrc",
      'node-version: "26"',
    ],
    [
      "no full history",
      job,
      withJob((text) =>
        text.replace("        with:\n          fetch-depth: 0\n", ""),
      ),
      "with:",
      "- name: Setup Node.js",
    ],
    [
      "a step between the others",
      job,
      withJob((text) =>
        text.replace(
          "      - name: Check advisories",
          `${STEP}\n      - name: Check advisories`,
        ),
      ),
      "- name: Check advisories against their deadlines",
      "- name: Check licenses",
    ],
    [
      "a key on the job",
      job,
      withJob((text) =>
        text.replace("    steps:\n", "    timeout-minutes: 5\n    steps:\n"),
      ),
      "steps:",
      "timeout-minutes: 5",
    ],
    [
      "another trigger",
      '"on:"',
      { ...CANONICAL, on: `${CANONICAL.on}\n  merge_group:` },
      null,
      "merge_group:",
    ],
    [
      "another workflow-level variable",
      '"env:"',
      {
        ...CANONICAL,
        env: `${CANONICAL.env}\n  NODE_OPTIONS: --require ./x.js`,
      },
      null,
      "NODE_OPTIONS: --require ./x.js",
    ],
  ])(
    "fails a change that is not stricter: %s",
    (_, what, copy, expected, found) => {
      expect(checkCanonicalCopy(copy, CANONICAL, "main")).toEqual([
        floorProblem(what, "main", expected, found),
      ]);
    },
  );

  // The route of NODE_FROM_NVMRC: a base whose setup-node step names the
  // Node version, and a copy that reads it from .nvmrc instead, whichever of
  // the two the canonical copy has now.
  describe("the setup-node step reading the Node version from .nvmrc", () => {
    const NAMED = 'node-version: "22"';
    const named = (text) => text.replace(NODE_FROM_NVMRC, NAMED);
    const reads = (text) => text.replace(NAMED, NODE_FROM_NVMRC);
    const NAMING = withJob((text) => named(reads(text)));
    const READING = withJob((text) => reads(named(text)));

    it("passes against a base that names the version, also with a stricter change", () => {
      expect(NAMING[AUDIT_JOB]).toContain(NAMED);
      expect(READING[AUDIT_JOB]).toContain(NODE_FROM_NVMRC);
      expect(checkCanonicalCopy(READING, NAMING, "main")).toEqual([]);
      const stricter = {
        ...READING,
        [AUDIT_JOB]: `${READING[AUDIT_JOB]}\n${STEP}`,
      };
      expect(checkCanonicalCopy(stricter, NAMING, "main")).toEqual([]);
    });

    it.each([
      ["back to a named version", READING, NAMING, NODE_FROM_NVMRC, NAMED],
      [
        "to another file",
        NAMING,
        withJob((text) =>
          named(reads(text)).replace(NAMED, "node-version-file: package.json"),
        ),
        NAMED,
        "node-version-file: package.json",
      ],
      [
        "at another indentation",
        NAMING,
        withJob((text) =>
          named(reads(text)).replace(
            `          ${NAMED}`,
            `            ${NODE_FROM_NVMRC}`,
          ),
        ),
        NAMED,
        NODE_FROM_NVMRC,
      ],
    ])("fails a change %s", (_, base, copy, expected, found) => {
      expect(checkCanonicalCopy(copy, base, "main")).toEqual([
        floorProblem(job, "main", expected, found),
      ]);
    });

    it("differenceReadingNvmrc() accepts every such line, and stops at the first other difference", () => {
      const was = ["  a:", `    ${NAMED}`, "    b: 1", `    ${NAMED}`];
      const now = [
        "  a:",
        `    ${NODE_FROM_NVMRC}`,
        "    b: 1",
        `    ${NODE_FROM_NVMRC}`,
      ];
      expect(differenceReadingNvmrc(was, now, {})).toBeNull();
      expect(differenceReadingNvmrc(was, now.with(2, "    b: 2"), {})).toEqual({
        index: 2,
        expected: "    b: 1",
        found: "    b: 2",
      });
      expect(differenceReadingNvmrc(now, was, {})).toMatchObject({
        index: 1,
        expected: `    ${NODE_FROM_NVMRC}`,
        found: `    ${NAMED}`,
      });
      expect(differenceReadingNvmrc(was, was.slice(0, 3), {})).toMatchObject({
        index: 3,
        found: null,
      });
    });
  });

  it("fails when a part of the base's copy is gone, and passes a new part", () => {
    const withoutEnv = { ...CANONICAL };
    delete withoutEnv.env;
    expect(checkCanonicalCopy(withoutEnv, CANONICAL, "main")).toEqual([
      'scripts/check-dependency-policy.mjs: the canonical copy of "env:" is gone or no text, while main has one: the canonical copy may only get stricter (AGENTS.md, section 7).',
    ]);
    expect(
      checkCanonicalCopy(
        CANONICAL,
        { [AUDIT_JOB]: CANONICAL[AUDIT_JOB] },
        "main",
      ),
    ).toEqual([]);
  });

  it("fails when the base's copy of the check has no canonical copy", () => {
    for (const base of [undefined, null, "text"]) {
      expect(checkCanonicalCopy(CANONICAL, base, "main")).toEqual([
        "scripts/check-dependency-policy.mjs on main has no canonical copy (CANONICAL) to compare this one with, so this check cannot tell whether the canonical copy got weaker.",
      ]);
    }
  });

  // The new model of the audit gate is looser for advisories that were
  // already there, so it is not only stricter; the code owner approved the
  // one replacement (DECISIONS.md, "Advisories get deadlines; new risk
  // blocks at once").
  describe("approved replacements", () => {
    const [REPLACEMENT] = CANONICAL_REPLACEMENTS;
    /** A base whose canonical copy of the audit job is the old model. */
    const OLD = { ...CANONICAL, [AUDIT_JOB]: REPLACEMENT.from };
    const OLD_STEP = "- name: Audit dependencies (fail on high/critical)";
    const NEW_STEP = "- name: Check advisories against their deadlines";

    it("records one replacement, from the old audit job to this canonical copy, with who approved it, when and why", () => {
      expect(CANONICAL_REPLACEMENTS).toHaveLength(1);
      expect(REPLACEMENT.key).toBe(AUDIT_JOB);
      expect(REPLACEMENT.to).toBe(CANONICAL[AUDIT_JOB]);
      expect(REPLACEMENT.from).toContain(
        "        run: npm audit --audit-level=high --include=dev --include=optional --include=peer --offline=false --package-lock=true\n        shell: bash",
      );
      expect(REPLACEMENT).toMatchObject({
        approvedBy: "@alretum",
        approvedOn: "2026-12-22",
      });
      expect(replacementProblems(REPLACEMENT, 0)).toEqual([]);
    });

    it("passes the replacement from exactly the old copy, and without it fails", () => {
      expect(checkCanonicalCopy(CANONICAL, OLD, "main")).toEqual([]);
      expect(checkCanonicalCopy(CANONICAL, OLD, "main", [])).toEqual([
        floorProblem(job, "main", OLD_STEP, NEW_STEP),
      ]);
      expect(
        replacementFor(
          AUDIT_JOB,
          OLD[AUDIT_JOB],
          CANONICAL[AUDIT_JOB],
          CANONICAL_REPLACEMENTS,
        ),
      ).toBe(0);
    });

    it("passes a copy that is only stricter than the replacement, also from an old copy with comments and other action versions", () => {
      expect(checkCanonicalCopy(STRICTER_BASE, OLD, "main")).toEqual([]);
      const noisy = {
        ...OLD,
        [AUDIT_JOB]: OLD[AUDIT_JOB].replace(
          "actions/checkout@v7",
          "actions/checkout@v9 # v9",
        ).replace("    steps:\n", "    # The steps.\n    steps:\n"),
      };
      expect(checkCanonicalCopy(CANONICAL, noisy, "main")).toEqual([]);
    });

    it("fails another change from the old copy", () => {
      const weaker = withJob((text) =>
        text.replace(
          `run: ${ADVISORY_COMMAND}`,
          `run: ${ADVISORY_COMMAND} || true`,
        ),
      );
      expect(checkCanonicalCopy(weaker, OLD, "main")).toEqual([
        floorProblem(job, "main", OLD_STEP, NEW_STEP),
      ]);
    });

    it("matches no other base: not a stricter old copy, not the new one changed back", () => {
      const stricterOld = {
        ...OLD,
        [AUDIT_JOB]: `${OLD[AUDIT_JOB]}\n${STEP}`,
      };
      expect(checkCanonicalCopy(CANONICAL, stricterOld, "main")).toEqual([
        floorProblem(job, "main", OLD_STEP, NEW_STEP),
      ]);
      // Back to the old model, once the new one is on the base branch.
      expect(checkCanonicalCopy(OLD, CANONICAL, "main")).toEqual([
        floorProblem(job, "main", NEW_STEP, OLD_STEP),
      ]);
      // Only for the part it names, and only with both copies.
      expect(
        replacementFor(
          "env",
          OLD[AUDIT_JOB],
          CANONICAL[AUDIT_JOB],
          CANONICAL_REPLACEMENTS,
        ),
      ).toBe(-1);
      expect(
        replacementFor(AUDIT_JOB, OLD[AUDIT_JOB], CANONICAL[AUDIT_JOB], [
          { ...REPLACEMENT, from: null },
        ]),
      ).toBe(-1);
    });

    it("fails with a replacement whose record is incomplete", () => {
      const incomplete = {
        ...REPLACEMENT,
        reason: "Because.",
        approvedBy: "alretum",
        approvedOn: "2026-02-30",
      };
      const where =
        "scripts/check-dependency-policy.mjs: CANONICAL_REPLACEMENTS[1]";
      expect(
        checkCanonicalCopy(CANONICAL, OLD, "main", [
          { ...REPLACEMENT, key: "env" },
          incomplete,
        ]),
      ).toEqual([
        `${where}: "reason" must explain it in at least a sentence.`,
        `${where}: "approvedBy" must be the code owner's GitHub login, as "@login".`,
        `${where}: "approvedOn" must be a date (YYYY-MM-DD).`,
      ]);
      expect(
        replacementProblems({ ...REPLACEMENT, approvedBy: undefined }, 0),
      ).toEqual([
        'scripts/check-dependency-policy.mjs: CANONICAL_REPLACEMENTS[0]: "approvedBy" must be the code owner\'s GitHub login, as "@login".',
      ]);
    });
  });
});

// The runtime-versions check is the last step of the audit job (#596). The
// audit, test and e2e jobs take their Node from .nvmrc, and this step holds
// .nvmrc to production, so it is frozen with the job: ci.yml must keep it as
// the canonical copy has it, and the canonical copy may not lose it either.
// Before, it was a step of the lint job, which no check freezes.
describe("the runtime-versions step of the audit job", () => {
  const ci = readFileSync(join(REPO, WORKFLOW), "utf8");
  const job = 'the "dependency-audit" job';
  const STEP = `      ${RUNTIME_STEP}\n${LAST_STEP}`;
  /** The repository's ci.yml with `from` (there once) replaced by `to`. */
  const edited = (from, to) => {
    expect(ci.split(from)).toHaveLength(2);
    return ci.replace(from, to);
  };
  const notAllowed = (line, text) =>
    `${WORKFLOW}:${line}: "${text}" is not allowed in the "dependency-audit" job; it must always run and fail the build.`;
  /** CANONICAL with its audit job changed by `change`, asserting that it changed. */
  const canonicalWith = (change) => {
    const text = change(CANONICAL[AUDIT_JOB]);
    expect(text).not.toBe(CANONICAL[AUDIT_JOB]);
    return { ...CANONICAL, [AUDIT_JOB]: text };
  };
  /** CANONICAL without the step. */
  const withoutStep = () =>
    canonicalWith((text) => text.replace(`\n${STEP.trimEnd()}`, ""));
  // The canonical copy as #595 and main have it: no such step, and the
  // Node version named in the setup-node step.
  const before = () =>
    canonicalWith((text) =>
      text
        .replace(`\n${STEP.trimEnd()}`, "")
        .replace(NODE_FROM_NVMRC, 'node-version: "22"'),
    );

  it("is the last step of the canonical copy, and the repository's workflow has it", () => {
    expect(RUNTIME_VERSIONS_COMMAND).toBe(
      "node scripts/check-runtime-versions.mjs",
    );
    expect(CANONICAL[AUDIT_JOB].endsWith(`\n${STEP.trimEnd()}`)).toBe(true);
    expect(checkAuditJob(ci)).toEqual([]);
  });

  it("may be added against a base without it, as on #595 and main", () => {
    const base = before();
    expect(base[AUDIT_JOB]).not.toContain(RUNTIME_VERSIONS_COMMAND);
    expect(checkCanonicalCopy(CANONICAL, base, "origin/main")).toEqual([]);
  });

  it.each([
    ["removed from the job", (text) => text],
    [
      "moved back to the lint job",
      (text) =>
        text.replace(
          "      - name: Build Application\n",
          `${STEP}\n      - name: Build Application\n`,
        ),
    ],
  ])("is refused when it is %s", (_, change) => {
    const text = change(edited(STEP, ""));
    expect(checkAuditJob(text)).toEqual([
      differsProblem(
        lineOf(text, `run: ${ADVISORY_COMMAND}`) + 1,
        job,
        RUNTIME_STEP,
        null,
      ),
    ]);
  });

  it.each([
    ["`|| true`", `${RUNTIME_VERSIONS_COMMAND} || true`],
    ["another command", "echo skipped"],
    ["the check with an argument", `${RUNTIME_VERSIONS_COMMAND} --help`],
  ])("is refused with %s", (_, command) => {
    const text = edited(`run: ${RUNTIME_VERSIONS_COMMAND}`, `run: ${command}`);
    expect(checkAuditJob(text)).toEqual([
      differsProblem(
        lineOf(text, `run: ${command}`),
        job,
        `run: ${RUNTIME_VERSIONS_COMMAND}`,
        `run: ${command}`,
      ),
    ]);
  });

  it("is refused with another shell", () => {
    const text = edited(LAST_STEP, LAST_STEP.replace("bash", '"true {0}"'));
    expect(checkAuditJob(text)).toEqual([
      differsProblem(
        lineOf(text, '        shell: "true {0}"'),
        job,
        "shell: bash",
        'shell: "true {0}"',
      ),
    ]);
  });

  it.each([
    [
      "`continue-on-error:`",
      `${LAST_STEP}        continue-on-error: true\n`,
      "continue-on-error: true",
      null,
    ],
    [
      "`if:`",
      `        if: always()\n${LAST_STEP}`,
      "if: always()",
      `run: ${RUNTIME_VERSIONS_COMMAND}`,
    ],
    [
      "`if:` that skips it in pull requests",
      `        if: \${{ github.event_name != 'pull_request' }}\n${LAST_STEP}`,
      "if: ${{ github.event_name != 'pull_request' }}",
      `run: ${RUNTIME_VERSIONS_COMMAND}`,
    ],
  ])("is refused with %s", (_, lines, found, expected) => {
    const text = edited(LAST_STEP, lines);
    const line = lineOf(text, `        ${found}`);
    expect(checkAuditJob(text)).toEqual([
      notAllowed(line, found),
      differsProblem(line, job, expected, found),
    ]);
  });

  it("is refused with `if:` as its first key", () => {
    const text = edited(
      STEP,
      STEP.replace("- name:", "- if: false\n        name:"),
    );
    const line = lineOf(text, "- if: false");
    expect(checkAuditJob(text)).toEqual([
      notAllowed(line, "- if: false"),
      differsProblem(line, job, RUNTIME_STEP, "- if: false"),
    ]);
  });

  // A pull request that changes the job and the canonical copy alike passes
  // the comparison with its own copy; the base branch's copy, which has the
  // step, refuses it.
  it.each([
    ["removes it", withoutStep, RUNTIME_STEP, null],
    [
      "changes its command",
      () =>
        canonicalWith((text) =>
          text.replace(
            `run: ${RUNTIME_VERSIONS_COMMAND}`,
            `run: ${RUNTIME_VERSIONS_COMMAND} || true`,
          ),
        ),
      `run: ${RUNTIME_VERSIONS_COMMAND}`,
      `run: ${RUNTIME_VERSIONS_COMMAND} || true`,
    ],
    [
      "adds `continue-on-error:` to it",
      () => canonicalWith((text) => `${text}\n        continue-on-error: true`),
      null,
      "continue-on-error: true",
    ],
    [
      "adds `if:` to it",
      () =>
        canonicalWith((text) =>
          text.replace(
            `        run: ${RUNTIME_VERSIONS_COMMAND}`,
            `        if: always()\n        run: ${RUNTIME_VERSIONS_COMMAND}`,
          ),
        ),
      `run: ${RUNTIME_VERSIONS_COMMAND}`,
      "if: always()",
    ],
  ])(
    "is refused in the canonical copy when a later pull request %s",
    (_, copy, expected, found) => {
      expect(checkCanonicalCopy(copy(), CANONICAL, "origin/main")).toEqual([
        floorProblem(job, "origin/main", expected, found),
      ]);
    },
  );

  it("is refused when a later pull request removes it from the job and the canonical copy", () => {
    const text = edited(STEP, "");
    const canonical = withoutStep();
    expect(checkAuditJob(text, { canonical })).toEqual([]);
    expect(checkCanonicalCopy(canonical, CANONICAL, "origin/main")).toEqual([
      floorProblem(job, "origin/main", RUNTIME_STEP, null),
    ]);
  });
});

describe("exportsAtCommit", () => {
  let repo;
  const git = (...args) =>
    spawnSync("git", args, { cwd: repo, encoding: "utf8" });

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "dependency-policy-exports-"));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.test");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    writeFiles(repo, {
      "scripts/a.mjs":
        'import { B } from "./b.mjs";\nexport const A = `a${B}`;\nexport const C = { c: [1] };\nconsole.log("loaded");\nprocess.exitCode = 3;\n',
      "scripts/b.mjs": 'export const B = "b";\n',
    });
    git("add", "-A");
    git("commit", "-q", "-m", "base");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("reads the exports of a copy at a commit, in a process of their own", () => {
    const before = process.exitCode;
    expect(
      exportsAtCommit({
        root: repo,
        ref: "main",
        entry: "a.mjs",
        files: ["b.mjs"],
        names: ["A", "C", "MISSING"],
      }),
    ).toEqual({ A: "ab", C: { c: [1] } });
    // What the copy did while it loaded stayed in its own process.
    expect(process.exitCode).toBe(before);
  });

  it("is null without the copy, and throws when it cannot be loaded", () => {
    expect(
      exportsAtCommit({ root: repo, ref: "main", entry: "x.mjs", names: [] }),
    ).toBeNull();
    expect(() =>
      exportsAtCommit({ root: repo, ref: "main", entry: "a.mjs", names: [] }),
    ).toThrow(/^scripts\/a\.mjs on main could not be loaded: .*b\.mjs/s);
    writeFiles(repo, { "scripts/c.mjs": "process.exit(5);\n" });
    git("add", "-A");
    git("commit", "-q", "-m", "a copy that stops while it loads");
    expect(() =>
      exportsAtCommit({ root: repo, ref: "main", entry: "c.mjs", names: [] }),
    ).toThrow("scripts/c.mjs on main could not be loaded: exit 5");
  });
});

describe("baseOf", () => {
  it("reads --base, in both forms", () => {
    expect(baseOf(["--base", "origin/main"], {})).toBe("origin/main");
    expect(baseOf(["--base=main"], { GITHUB_BASE_REF: "x" })).toBe("main");
  });

  it("is origin/$GITHUB_BASE_REF in a pull request run, and null outside one", () => {
    expect(
      baseOf([], {
        GITHUB_BASE_REF: "main",
        GITHUB_EVENT_NAME: "pull_request",
      }),
    ).toBe("origin/main");
    expect(baseOf([], {})).toBeNull();
    expect(
      baseOf([], { GITHUB_BASE_REF: "", GITHUB_EVENT_NAME: "push" }),
    ).toBeNull();
  });

  it.each([
    [["--nope"], "Unknown argument: --nope"],
    [["--base"], '--base needs a git ref, got ""'],
    [["--base", "-x"], '--base needs a git ref, got "-x"'],
    [["--base="], '--base needs a git ref, got ""'],
  ])("refuses %j", (argv, message) => {
    expect(() => baseOf(argv, {})).toThrow(UsageError);
    expect(() => baseOf(argv, {})).toThrow(message);
  });

  it("refuses a pull request run without GITHUB_BASE_REF", () => {
    for (const event of ["pull_request", "pull_request_target"]) {
      expect(() => baseOf([], { GITHUB_EVENT_NAME: event })).toThrow(
        "GITHUB_BASE_REF is not set in a pull request run",
      );
    }
  });
});

// The whole route on a throwaway git repository, with this script as each
// branch has it, run as CI runs it.
describe("main, against the base branch", () => {
  let repo;
  const git = (...args) =>
    spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  const write = (files) => writeFiles(repo, files);
  const commit = (message) => {
    git("add", "-A");
    expect(git("commit", "-q", "-m", message).status).toBe(0);
  };
  const check = (args = ["--base", "main"], env = withoutPullRequest()) =>
    spawnSync(process.execPath, [SELF_SCRIPT, ...args], {
      cwd: repo,
      encoding: "utf8",
      env,
    });
  const SELF_SCRIPT = "scripts/check-dependency-policy.mjs";
  const script = readFileSync(SCRIPT, "utf8");
  const ci = readFileSync(join(REPO, WORKFLOW), "utf8");
  const CHECK_STEP =
    "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n";
  // The end of the canonical copy of the audit job, as the script's source
  // has it.
  const LAST_CANONICAL_LINES =
    "        run: ${RUNTIME_VERSIONS_COMMAND}\n        shell: bash`,\n};";
  // The audit step and the start of the step after it, as the source of the
  // canonical copy has them: this model's, and the old model's on main.
  const NEW_STEP_SOURCE =
    "      - name: Check advisories against their deadlines\n        env:\n          GITHUB_TOKEN: \\${{ github.token }}\n        run: ${ADVISORY_COMMAND}\n        shell: bash\n      - name: Check that CI runs the Node and database that production runs\n        run: ${RUNTIME_VERSIONS_COMMAND}\n";
  const OLD_STEP_SOURCE =
    "      - name: Audit dependencies (fail on high/critical)\n        run: npm audit --audit-level=high --include=dev --include=optional --include=peer --offline=false --package-lock=true\n        shell: bash\n      - name: Check that CI runs the Node and database that production runs\n        run: ${RUNTIME_VERSIONS_COMMAND}\n";
  /** ci.yml with a check step at the end of the audit job. */
  const stricterCi = ci.replace(LAST_STEP, `${LAST_STEP}\n${CHECK_STEP}`);
  /** This script with the same change to its canonical copy. */
  const stricterScript = script.replace(
    LAST_CANONICAL_LINES,
    LAST_CANONICAL_LINES.replace("`,\n};", `\n${CHECK_STEP.trimEnd()}\`,\n};`),
  );
  /** This script with the canonical copy of the old model, which CANONICAL_REPLACEMENTS replaces. */
  const oldScript = script.replace(NEW_STEP_SOURCE, OLD_STEP_SOURCE);

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "dependency-policy-base-"));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.test");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    write({ ...validFiles(utcDay()), [WORKFLOW]: ci, [SELF_SCRIPT]: script });
    commit("base");
    git("checkout", "-q", "-b", "feature");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  /** main() in this process, with this check's own canonical copy, in the repository. */
  const inProcess = async (argv = ["--base", "main"], env = {}) => {
    const out = [];
    const err = [];
    const code = await main({
      cwd: repo,
      now: new Date(),
      log: (text) => out.push(text),
      error: (text) => err.push(text),
      argv,
      env,
    });
    return { code, out, err };
  };

  it("compares in this process too, and says what it compared", async () => {
    expect(await inProcess()).toEqual({
      code: 0,
      out: [
        "Dependency policy: 1 override, all approved; the audit job runs unconditionally.",
        "Dependency policy: the canonical copy is compared with the one on main.",
      ],
      err: [],
    });
    git("update-ref", "refs/remotes/origin/main", "main");
    expect((await inProcess([], { GITHUB_BASE_REF: "main" })).out.at(-1)).toBe(
      "Dependency policy: the canonical copy is compared with the one on origin/main.",
    );
  });

  it("fails in this process when the base's canonical copy is stricter than this one", async () => {
    git("checkout", "-q", "main");
    write({ [WORKFLOW]: stricterCi, [SELF_SCRIPT]: stricterScript });
    commit("pull request A: a stricter audit job");
    git("checkout", "-q", "feature");
    expect(git("merge", "-q", "main").status).toBe(0);
    // This branch takes both back.
    write({ [WORKFLOW]: ci, [SELF_SCRIPT]: script });
    const result = await inProcess();
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      `  - ${floorProblem('the "dependency-audit" job', "main", "- name: Check licenses", null)}`,
    );
    expect(result.out).toEqual([
      "Dependency policy: the canonical copy is compared with the one on main.",
    ]);
  });

  it("passes the approved replacement of the old model's canonical copy, and says so", async () => {
    git("checkout", "-q", "main");
    write({ [SELF_SCRIPT]: oldScript });
    commit("the old model");
    git("checkout", "-q", "feature");
    expect(git("merge", "-q", "-X", "theirs", "main").status).toBe(0);
    write({ [SELF_SCRIPT]: script });
    expect(await inProcess()).toEqual({
      code: 0,
      out: [
        "Dependency policy: 1 override, all approved; the audit job runs unconditionally.",
        'Dependency policy: the canonical copy is compared with the one on main. It replaces the copy of "dependency-audit" there, as @alretum approved on 2026-12-22 (CANONICAL_REPLACEMENTS[0]).',
      ],
      err: [],
    });
    // The same base with another Node version file matches no replacement.
    git("checkout", "-q", "main");
    write({
      [SELF_SCRIPT]: oldScript.replace(
        "node-version-file: .nvmrc\n      - name: Check dependency overrides",
        "node-version-file: .node-version\n      - name: Check dependency overrides",
      ),
    });
    commit("the old model, with another Node version file");
    git("checkout", "-q", "feature");
    expect(git("merge", "-q", "-X", "ours", "main").status).toBe(0);
    const result = await inProcess();
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      `  - ${floorProblem('the "dependency-audit" job', "main", "node-version-file: .node-version", "node-version-file: .nvmrc")}`,
    );
  });

  it("says so in this process when the base has no copy yet, and stops on bad arguments or an unknown base", async () => {
    git("checkout", "-q", "main");
    git("rm", "-q", SELF_SCRIPT);
    commit("no check yet");
    git("checkout", "-q", "-B", "feature");
    expect((await inProcess()).out.at(-1)).toBe(
      `Dependency policy: main has no ${SELF_SCRIPT} yet, so the canonical copy is not compared with the base branch's.`,
    );
    let result = await inProcess(["--base", "no-such-branch"]);
    expect(result.code).toBe(2);
    expect(result.err[0]).toMatch(
      /^Could not compare the canonical copy with no-such-branch\. Is the base fetched, with enough history for a merge base \(fetch-depth: 0\)\?\n/,
    );
    result = await inProcess(["--base"]);
    expect(result).toEqual({
      code: 2,
      out: [],
      err: [
        '--base needs a git ref, got ""\n',
        "Usage: node scripts/check-dependency-policy.mjs [--base <git ref>] (in a pull request run the base is origin/$GITHUB_BASE_REF)",
      ],
    });
    expect(
      (await inProcess([], { GITHUB_EVENT_NAME: "pull_request" })).code,
    ).toBe(2);
  });

  it("changes only what the fixtures expect", () => {
    expect(stricterScript).not.toBe(script);
    expect(stricterScript).toContain(
      `        shell: bash\n${CHECK_STEP.trimEnd()}\`,\n};`,
    );
    expect(stricterCi.split(CHECK_STEP)).toHaveLength(2);
    expect(oldScript).not.toBe(script);
    expect(
      oldScript.split("Check advisories against their deadlines"),
    ).toHaveLength(
      script.split("Check advisories against their deadlines").length - 1,
    );
  });

  it("passes an unchanged branch, and says what it compared", () => {
    const result = check();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Dependency policy: the canonical copy is compared with the one on main.\n",
    );
  });

  it("says so when the base has no copy of the check yet (the bootstrap)", () => {
    git("checkout", "-q", "main");
    git("rm", "-q", SELF_SCRIPT);
    commit("no check yet");
    git("checkout", "-q", "-B", "feature");
    write({ [SELF_SCRIPT]: stricterScript, [WORKFLOW]: stricterCi });
    const result = check();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `Dependency policy: main has no ${SELF_SCRIPT} yet, so the canonical copy is not compared with the base branch's.\n`,
    );
  });

  it("fails a stricter job without the same change to the canonical copy", () => {
    write({ [WORKFLOW]: stricterCi });
    const result = check();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `  - ${stricterProblem(lineOf(stricterCi, "- name: Check licenses"), null, "- name: Check licenses")}\n`,
    );
  });

  it("passes a stricter job with the canonical copy changed in the same pull request", () => {
    write({ [WORKFLOW]: stricterCi, [SELF_SCRIPT]: stricterScript });
    const result = check();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("finds the base through GITHUB_BASE_REF in a pull request run", () => {
    git("update-ref", "refs/remotes/origin/main", "main");
    write({ [WORKFLOW]: stricterCi, [SELF_SCRIPT]: stricterScript });
    const env = {
      ...withoutPullRequest(),
      GITHUB_BASE_REF: "main",
      GITHUB_EVENT_NAME: "pull_request",
    };
    const result = check([], env);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "the canonical copy is compared with the one on origin/main.",
    );
  });

  describe("after a pull request made the job stricter", () => {
    beforeEach(() => {
      git("checkout", "-q", "main");
      write({ [WORKFLOW]: stricterCi, [SELF_SCRIPT]: stricterScript });
      commit("pull request A: a stricter audit job");
      git("checkout", "-q", "feature");
      expect(git("merge", "-q", "main").status).toBe(0);
    });

    it("passes the next pull request", () => {
      expect(check()).toMatchObject({ status: 0, stderr: "" });
    });

    // The gap this closes: each of these passed before.
    it("fails a later pull request that removes the added step, also from the canonical copy", () => {
      write({
        [WORKFLOW]: stricterCi.replace(CHECK_STEP, ""),
        [SELF_SCRIPT]: stricterScript.replace(`\n${CHECK_STEP.trimEnd()}`, ""),
      });
      const result = check();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        `  - ${floorProblem('the "dependency-audit" job', "main", "- name: Check licenses", null)}\n`,
      );
    });

    it("fails a later pull request that removes the step from the job only", () => {
      write({ [WORKFLOW]: stricterCi.replace(CHECK_STEP, "") });
      const result = check();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'the "dependency-audit" job differs from its canonical copy',
      );
    });
  });

  // #596: once the runtime-versions step is on the base branch, a pull
  // request can take it out of neither the job nor the canonical copy.
  it("fails a pull request that removes the runtime-versions step from the job and the canonical copy", () => {
    const withoutCi = ci.replace(`      ${RUNTIME_STEP}\n${LAST_STEP}`, "");
    const withoutScript = script.replace(
      `\n      ${RUNTIME_STEP}\n        run: \${RUNTIME_VERSIONS_COMMAND}\n        shell: bash\``,
      "`",
    );
    expect(withoutCi).not.toBe(ci);
    expect(withoutScript).not.toBe(script);
    write({ [WORKFLOW]: withoutCi, [SELF_SCRIPT]: withoutScript });
    const result = check();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `  - ${floorProblem('the "dependency-audit" job', "main", RUNTIME_STEP, null)}\n`,
    );
    expect(result.stderr).not.toContain("differs from its canonical copy");
  });

  it("fails a canonical copy changed in a way that is not stricter, with the job", () => {
    const newCi = ci.replace(
      "node-version-file: .nvmrc\n\n      # Fails",
      "node-version-file: .node-version\n\n      # Fails",
    );
    const newScript = script.replace(
      "node-version-file: .nvmrc\n      - name: Check dependency overrides",
      "node-version-file: .node-version\n      - name: Check dependency overrides",
    );
    expect(newCi).not.toBe(ci);
    expect(newScript).not.toBe(script);
    write({ [WORKFLOW]: newCi, [SELF_SCRIPT]: newScript });
    const result = check();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `  - ${floorProblem('the "dependency-audit" job', "main", "node-version-file: .nvmrc", "node-version-file: .node-version")}\n`,
    );
    expect(result.stderr).not.toContain("differs from its canonical copy");
  });

  it("fails when the base's copy of the check has no canonical copy, and stops when it cannot be loaded", () => {
    git("checkout", "-q", "main");
    write({ [SELF_SCRIPT]: "export const OTHER = 1;\n" });
    commit("a copy without CANONICAL");
    git("checkout", "-q", "feature");
    git("merge", "-q", "-X", "theirs", "main");
    write({ [SELF_SCRIPT]: script });
    let result = check();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "  - scripts/check-dependency-policy.mjs on main has no canonical copy (CANONICAL) to compare this one with",
    );
    git("checkout", "-q", "main");
    write({ [SELF_SCRIPT]: 'throw new Error("broken on purpose");\n' });
    commit("a broken copy");
    git("checkout", "-q", "feature");
    git("merge", "-q", "-X", "theirs", "main");
    write({ [SELF_SCRIPT]: script });
    result = check();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("scripts/check-dependency-policy.mjs on ");
    expect(result.stderr).toContain("broken on purpose");
  });

  it("stops when the base cannot be compared with, or on bad arguments", () => {
    let result = check(["--base", "no-such-branch"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "Could not compare the canonical copy with no-such-branch. Is the base fetched, with enough history for a merge base (fetch-depth: 0)?",
    );
    result = check(["--nope"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Unknown argument: --nope");
    result = check([], {
      ...withoutPullRequest(),
      GITHUB_EVENT_NAME: "pull_request",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("GITHUB_BASE_REF is not set");
  });
});

// The script as CI runs it, as a process.
describe("command line", () => {
  let dir;
  const node = (args, cwd = dir, env = withoutPullRequest()) =>
    spawnSync(process.execPath, args, { cwd, encoding: "utf8", env });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dependency-policy-cli-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("exits 0 with the summary when the policy holds", () => {
    writeFiles(dir, validFiles(utcDay()));
    const result = node([SCRIPT]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      `Dependency policy: 1 override, all approved; the audit job runs unconditionally.\n${NO_BASE}\n`,
    );
    expect(result.stderr).toBe("");
  });

  it("exits 1 and names the violation", () => {
    writeFiles(dir, {
      ...validFiles(utcDay()),
      ".npmrc": "offline=true\n",
    });
    const result = node([SCRIPT]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe(`${NO_BASE}\n`);
    expect(result.stderr).toContain(`  - ${npmrcProblem(".npmrc")}\n`);
  });

  it("exits 1 when a file cannot be read", () => {
    const result = node([SCRIPT]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ENOENT");
  });

  it("does nothing when imported", () => {
    const result = node([
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)});`,
    ]);
    expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });
});
