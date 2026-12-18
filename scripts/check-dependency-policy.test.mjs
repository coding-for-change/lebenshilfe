import { spawnSync } from "node:child_process";
import {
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
import {
  APPROVALS,
  approvalsOf,
  checkAuditJob,
  checkNpmrc,
  checkOverrides,
  main,
  MAX_REVIEW_DAYS,
  utcDay,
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

// A workflow whose audit job passes; the other job may do anything.
const WORKFLOW_OK = `name: CI

on:
  pull_request:

jobs:
  dependency-audit:
    name: Dependency Vulnerability Audit
    runs-on: ubuntu-latest

    steps:
      - name: Checkout repository
        uses: actions/checkout@v7

      - name: Check dependency overrides and the audit gate
        run: node scripts/check-dependency-policy.mjs

      - name: Audit dependencies (fail on high/critical)
        run: npm audit --audit-level=high

  other:
    if: always()
    continue-on-error: true
    runs-on: ubuntu-latest
    steps:
      - run: npm test
`;
const lineOf = (text, needle) =>
  text.split("\n").findIndex((line) => line.includes(needle)) + 1;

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

describe("checkAuditJob", () => {
  const replace = (from, to) => {
    expect(WORKFLOW_OK).toContain(from);
    return checkAuditJob(WORKFLOW_OK.replace(from, to));
  };
  const notAllowed = (line, text) =>
    `${WORKFLOW}:${line}: "${text}" is not allowed in the "dependency-audit" job; it must always run and fail the build.`;
  const mustRun = (command) =>
    `${WORKFLOW}: the "dependency-audit" job must run exactly \`${command}\`.`;

  it("passes the unweakened job, whatever other jobs do", () => {
    expect(checkAuditJob(WORKFLOW_OK)).toEqual([]);
  });

  it("passes the repository's own workflow", () => {
    expect(
      checkAuditJob(
        readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8"),
      ),
    ).toEqual([]);
  });

  it("passes `- run:` steps and a job at the end of the file", () => {
    const job = WORKFLOW_OK.slice(
      WORKFLOW_OK.indexOf("  dependency-audit:"),
      WORKFLOW_OK.indexOf("  other:"),
    );
    const moved = `${WORKFLOW_OK.replace(job, "")}${job.trimEnd()}\n`.replace(
      "      - name: Audit dependencies (fail on high/critical)\n        run:",
      "      - run:",
    );
    expect(moved.endsWith("      - run: npm audit --audit-level=high\n")).toBe(
      true,
    );
    expect(checkAuditJob(moved)).toEqual([]);
  });

  it("refuses a workflow without the job", () => {
    expect(replace("  dependency-audit:\n", "  audit:\n")).toEqual([
      `${WORKFLOW}: the "dependency-audit" job is missing.`,
    ]);
  });

  it("refuses an `if:` on the job, with its line", () => {
    const text = WORKFLOW_OK.replace(
      "    runs-on: ubuntu-latest\n\n    steps:",
      "    runs-on: ubuntu-latest\n    if: github.event_name == 'push'\n\n    steps:",
    );
    expect(checkAuditJob(text)).toEqual([
      notAllowed(lineOf(text, "if: github"), "if: github.event_name == 'push'"),
    ]);
  });

  it("refuses an `if:` on a step, also as its first key", () => {
    const text = WORKFLOW_OK.replace(
      "      - name: Audit dependencies (fail on high/critical)\n",
      "      - if: false\n        name: Audit dependencies (fail on high/critical)\n",
    );
    expect(checkAuditJob(text)).toEqual([
      notAllowed(lineOf(text, "- if: false"), "- if: false"),
    ]);
  });

  it("refuses `continue-on-error` on the job and on a step", () => {
    const text = WORKFLOW_OK.replace(
      "    runs-on: ubuntu-latest\n\n    steps:",
      "    runs-on: ubuntu-latest\n    continue-on-error: true\n\n    steps:",
    ).replace(
      "        run: npm audit --audit-level=high\n",
      "        run: npm audit --audit-level=high\n        continue-on-error: ${{ true }}\n",
    );
    expect(checkAuditJob(text)).toEqual([
      notAllowed(
        lineOf(text, "continue-on-error: true"),
        "continue-on-error: true",
      ),
      notAllowed(
        lineOf(text, "continue-on-error: ${{"),
        "continue-on-error: ${{ true }}",
      ),
    ]);
  });

  it.each([
    ["a lower audit level", "npm audit --audit-level=critical"],
    ["no audit level", "npm audit"],
    ["`|| true`", "npm audit --audit-level=high || true"],
    ["an extra flag", "npm audit --audit-level=high --omit=dev"],
  ])("refuses %s", (_, command) => {
    expect(
      replace("run: npm audit --audit-level=high", `run: ${command}`),
    ).toEqual([mustRun("npm audit --audit-level=high")]);
  });

  it("refuses the audit as a multi-line run block", () => {
    expect(
      replace(
        "run: npm audit --audit-level=high",
        "run: |\n          npm audit --audit-level=high",
      ),
    ).toEqual([mustRun("npm audit --audit-level=high")]);
  });

  it("refuses a job without the policy step", () => {
    expect(
      replace(
        "        run: node scripts/check-dependency-policy.mjs\n",
        "        run: echo skipped\n",
      ),
    ).toEqual([mustRun("node scripts/check-dependency-policy.mjs")]);
  });

  it("does not count the steps of the next job", () => {
    const text = WORKFLOW_OK.replace(
      "        run: npm audit --audit-level=high\n",
      "        run: echo no audit\n",
    ).replace(
      "      - run: npm test\n",
      "      - run: npm audit --audit-level=high\n",
    );
    expect(checkAuditJob(text)).toEqual([
      mustRun("npm audit --audit-level=high"),
    ]);
  });
});

describe("checkNpmrc", () => {
  it("passes without an .npmrc and with other settings", () => {
    expect(checkNpmrc(null)).toEqual([]);
    expect(checkNpmrc("")).toEqual([]);
    expect(
      checkNpmrc("fund=false\n# audit=false\nregistry=https://example.test/\n"),
    ).toEqual([]);
  });

  it.each([
    ["audit=false", 2, "fund=false\naudit=false\n"],
    ["audit = true", 1, "audit = true\n"],
    ["audit-level=critical", 1, "audit-level=critical"],
    ["audit-level = none", 3, "a=1\nb=2\n  audit-level = none\n"],
  ])("refuses %s, with its line", (setting, line, text) => {
    expect(checkNpmrc(text)).toEqual([
      `.npmrc:${line}: "${setting}" would change the audit; remove it.`,
    ]);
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

const validFiles = (now = TODAY) => {
  const reviewBy = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return {
    "package.json": { name: "x", overrides: { foo: "1.2.3" } },
    [APPROVALS]: { overrides: { foo: approval({ reviewBy }) } },
    [WORKFLOW]: WORKFLOW_OK,
  };
};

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

  it("passes and counts the approved overrides", () => {
    expect(run(validFiles())).toBe(0);
    expect(out).toEqual([
      "Dependency policy: 1 override, all approved; the audit job runs unconditionally.",
    ]);
    expect(err).toEqual([]);
  });

  it("passes without overrides, approval file or .npmrc", () => {
    expect(
      run({
        ...validFiles(),
        "package.json": { name: "x" },
        [APPROVALS]: null,
      }),
    ).toBe(0);
    expect(out).toEqual([
      "Dependency policy: 0 overrides, all approved; the audit job runs unconditionally.",
    ]);
  });

  it("says overrides for more than one", () => {
    const files = validFiles();
    files["package.json"].overrides.bar = "2";
    files[APPROVALS].overrides.bar = approval({
      value: "2",
      reviewBy: files[APPROVALS].overrides.foo.reviewBy,
    });
    expect(run(files)).toBe(0);
    expect(out[0]).toMatch(/^Dependency policy: 2 overrides,/);
  });

  it("lists every violation of every file and returns 1", () => {
    expect(
      run({
        ...validFiles(),
        "package.json": {
          overrides: { foo: "1.2.3", bar: "1" },
          resolutions: {},
        },
        [WORKFLOW]: WORKFLOW_OK.replace(
          "--audit-level=high",
          "--audit-level=low",
        ),
        ".npmrc": "audit=false\n",
      }),
    ).toBe(1);
    expect(out).toEqual([]);
    expect(err).toEqual([
      "Dependency policy violations:\n",
      '  - package.json: "resolutions" is not allowed; use an approved npm override.',
      `  - override "bar" is not approved in ${APPROVALS}.`,
      `  - ${WORKFLOW}: the "dependency-audit" job must run exactly \`npm audit --audit-level=high\`.`,
      '  - .npmrc:1: "audit=false" would change the audit; remove it.',
      '\nSee "Dependency overrides and the audit gate" in AGENTS.md: fix the cause (upgrade, replace or remove the package); an override needs a person\'s approval.',
    ]);
  });

  it("checks review dates against the given day", () => {
    const files = validFiles();
    expect(run(files)).toBe(0);
    const later = new Date(TODAY.getTime() + 31 * 24 * 60 * 60 * 1000);
    expect(run(files, later)).toBe(1);
    expect(err[1]).toMatch(/^ {2}- approval of "foo" expired on /);
  });

  it("refuses every override when the approval file is missing", () => {
    expect(run({ ...validFiles(), [APPROVALS]: null })).toBe(1);
    expect(err).toContain(
      `  - override "foo" is not approved in ${APPROVALS}.`,
    );
  });

  it("throws when a required file is missing or not JSON", () => {
    expect(() => run({ ...validFiles(), [WORKFLOW]: null })).toThrow(/ENOENT/);
    expect(() => run({ "package.json": "{ nope" })).toThrow(SyntaxError);
    rmSync(join(dir, "package.json"));
    expect(() => run({})).toThrow(/ENOENT/);
  });
});

// The script as CI runs it, as a process.
describe("command line", () => {
  let dir;
  const node = (args, cwd = dir) =>
    spawnSync(process.execPath, args, { cwd, encoding: "utf8" });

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
      "Dependency policy: 1 override, all approved; the audit job runs unconditionally.\n",
    );
    expect(result.stderr).toBe("");
  });

  it("exits 1 and names the violation", () => {
    writeFiles(dir, {
      ...validFiles(utcDay()),
      ".npmrc": "audit-level=none\n",
    });
    const result = node([SCRIPT]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      '  - .npmrc:1: "audit-level=none" would change the audit; remove it.\n',
    );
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
