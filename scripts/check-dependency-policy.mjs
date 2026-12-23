// Fails when the dependency audit could be passed by hiding a finding instead
// of fixing it.
//
// 1. Every npm override in package.json must be approved in
//    .github/dependency-overrides.json, with exactly the same value, a reason,
//    the advisories it addresses, when it can go and a review date that has
//    not passed (and lies at most a year ahead). Approved entries without an
//    override fail too, so the list stays true. An approval that expires
//    within 30 days prints a warning.
// 2. package.json must not use yarn `resolutions` or `pnpm.overrides`, which
//    this check would not see.
// 3. The audit job in .github/workflows/ci.yml, and the workflow-level `on:`
//    and `env:` that reach it, must be exactly the canonical copy below: the
//    job runs this script and ADVISORY_COMMAND (scripts/check-advisories.mjs,
//    which runs npm audit itself and judges each advisory against its
//    deadline), unconditionally, each with `shell: bash` (so no `defaults:`
//    can swap in a shell that skips them) and with nothing that could change
//    what it checks. The workflow may only have the top-level keys in
//    TOP_LEVEL_KEYS, written plainly, so no `defaults:` (in any YAML
//    spelling) reaches the audit step. The job's last step runs
//    RUNTIME_VERSIONS_COMMAND, which holds .nvmrc, the job's Node, to
//    production's.
// 4. In a pull request, the canonical copy may differ from the base branch's
//    copy of it only by being stricter (see "Stricter is fine" below): steps
//    added after the job's last step that only run a command; `on:` and
//    `env:` stay as they are. The one other change of a line is
//    NODE_FROM_NVMRC: the setup-node step reading the Node version from
//    .nvmrc instead of naming it. So a stricter job changes its canonical
//    copy in the same pull request, and that becomes the floor: a later pull
//    request that removes the step fails here, also when it changes the
//    canonical copy back. Anything else needs a replacement the code owner
//    approved (CANONICAL_REPLACEMENTS), which matches only one exact base
//    copy.
// 5. The repository must not contain an .npmrc or an npm-shrinkwrap.json, in
//    any folder. npm has well over a hundred settings, and several make
//    `npm audit` pass with vulnerable packages in the lockfile (offline=true,
//    package-lock=false, omit, registry, ...), so no list of forbidden keys is
//    safe. npm reads an npm-shrinkwrap.json instead of package-lock.json, so
//    the audit would check the shrinkwrap's versions while the Docker image
//    installs the ones in package-lock.json. Adding either needs a deliberate
//    change to this check, approved by the code owner.
//
//   node scripts/check-dependency-policy.mjs [--base <git ref>]
//
// Without --base, the base is origin/$GITHUB_BASE_REF, which GitHub sets in a
// pull request run (the audit job fetches the whole history for it); with
// neither, as on a push to main, 4. is skipped and the check says so. While
// the base branch has no copy of this check yet, 4. is skipped too.
//
// The rules are pure functions of the file contents (tested in
// check-dependency-policy.test.mjs); main() reads the files and reports.
//
// Changing this script, the approval list or the workflow is a decision for a
// person: see "Dependency overrides and the audit gate" in AGENTS.md.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const SELF = "scripts/check-dependency-policy.mjs";
export const PACKAGE_JSON = "package.json";
export const APPROVALS = ".github/dependency-overrides.json";
export const WORKFLOW = ".github/workflows/ci.yml";
export const NPMRC = ".npmrc";
export const SHRINKWRAP = "npm-shrinkwrap.json";
export const AUDIT_JOB = "dependency-audit";
// The audit itself: it runs `npm audit` with flags that win over any .npmrc
// or NPM_CONFIG_* variable (AUDIT_ARGS in scripts/check-advisories.mjs), and
// judges each high or critical advisory against its deadline.
export const ADVISORY_COMMAND = "node scripts/check-advisories.mjs";
export const POLICY_COMMAND = "node scripts/check-dependency-policy.mjs";
export const REQUIRED_RUNS = [ADVISORY_COMMAND, POLICY_COMMAND];
// The last step of the audit job, added as a stricter change (#596): it holds
// .nvmrc, from which the audit, test and e2e jobs take their Node, to the Node
// and database of production (DECISIONS.md, "CI tests what production runs").
// In the canonical copy it is part of the floor, so no pull request can drop
// or weaken it.
export const RUNTIME_VERSIONS_COMMAND =
  "node scripts/check-runtime-versions.mjs";
const ADVISORY_ID = /^(GHSA(-[0-9a-z]{4}){3}|CVE-\d{4}-\d{4,})$/;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_REVIEW_DAYS = 366;
export const WARN_DAYS = 30;

// The canonical copy of the audit job and of the workflow-level keys that
// reach it. ci.yml must match it line for line; only comments, blank lines and
// the version after `@` in `uses:` (Dependabot updates it) may differ. Any
// other change to the job therefore needs a change here too, which the
// dependency guard asks about and a reviewer sees, and this copy may only get
// stricter than the base branch's (see "Stricter is fine" below), so what one
// pull request made stricter stays.
// Every step that runs a command names its shell (`shell: bash`): a step's own
// `shell:` wins over the `defaults: run: shell:` of the workflow and the job.
// Without it, a no-op shell there (`shell: "true {0}"`) would make the steps
// pass without running, this check among them, which then could not report
// the `defaults:` it refuses.
// The checkout fetches the whole history, so that origin/$GITHUB_BASE_REF is
// there for the comparison with the base branch's canonical copy, and for the
// base branch's lockfile, which the advisory check audits too.
// The advisory check gets the job's token (read-only, contents: read) for
// GitHub's public advisory database, whose rate limit without one is too low.
// Later copies of this check read this one, when it is on their base
// branch, through the name CANONICAL (againstBase()): keep it.
export const CANONICAL = {
  on: `on:
  push:
    branches: [main]
  pull_request:`,
  env: `env:
  LOG_PRETTY: "true"`,
  [AUDIT_JOB]: `  ${AUDIT_JOB}:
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
      - name: Check dependency overrides and the audit gate
        run: ${POLICY_COMMAND}
        shell: bash
      - name: Check advisories against their deadlines
        env:
          GITHUB_TOKEN: \${{ github.token }}
        run: ${ADVISORY_COMMAND}
        shell: bash
      - name: Check that CI runs the Node and database that production runs
        run: ${RUNTIME_VERSIONS_COMMAND}
        shell: bash`,
};

// Replacements of the canonical copy that the code owner approved, for a
// change that is not only stricter, such as a new model for the audit. An
// entry lets a pull request whose base branch has exactly the copy `from` of
// the part `key` (comments, blank lines and versions of actions aside)
// change it to `to`, or to something only stricter than `to`. It matches no
// other base, so it cannot loosen a later copy; once its pull request has
// merged, no base has `from` any more. Keep only the latest entry: the next
// replacement takes its place, and git keeps the history. Adding one is a
// change to this comparison, which the dependency guard asks about and the
// code owner reviews (AGENTS.md, section 7).
export const CANONICAL_REPLACEMENTS = [
  {
    key: AUDIT_JOB,
    reason:
      "Advisories get deadlines; new risk blocks at once (DECISIONS.md): the job no longer fails every pull request on any high advisory anywhere in the lockfile, but judges each against its deadline.",
    approvedBy: "@alretum",
    approvedOn: "2026-12-22",
    from: `  ${AUDIT_JOB}:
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
      - name: Check dependency overrides and the audit gate
        run: node scripts/check-dependency-policy.mjs
        shell: bash
      - name: Audit dependencies (fail on high/critical)
        run: npm audit --audit-level=high --include=dev --include=optional --include=peer --offline=false --package-lock=true
        shell: bash
      - name: Check that CI runs the Node and database that production runs
        run: node scripts/check-runtime-versions.mjs
        shell: bash`,
    to: `  ${AUDIT_JOB}:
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
      - name: Check dependency overrides and the audit gate
        run: node scripts/check-dependency-policy.mjs
        shell: bash
      - name: Check advisories against their deadlines
        env:
          GITHUB_TOKEN: \${{ github.token }}
        run: node scripts/check-advisories.mjs
        shell: bash
      - name: Check that CI runs the Node and database that production runs
        run: node scripts/check-runtime-versions.mjs
        shell: bash`,
  },
];

// The workflow-level keys ci.yml may have, each written plainly as `key:` at
// the start of a line. `on:` and `env:` must also be the canonical copy. Not
// allowed: `defaults:`, whose `run:` settings (a shell, a working directory)
// reach the audit step, and any other spelling of a key (`defaults :`,
// `"defaults":`, `? defaults`, a flow mapping), which YAML reads like the
// plain one but this line-based check would not see.
export const TOP_LEVEL_KEYS = [
  "name",
  "run-name",
  "on",
  "permissions",
  "env",
  "concurrency",
  "jobs",
];

// Folders the search for .npmrc and npm-shrinkwrap.json files skips: installed
// packages (npm never reads an .npmrc inside one as project settings, and a
// package's own shrinkwrap is part of what the lockfile locks) and git's own
// data.
const SKIPPED_FOLDERS = new Set(["node_modules", ".git"]);

/** The UTC calendar day of `now`, as a Date at midnight UTC. */
export function utcDay(now = new Date()) {
  return new Date(now.toISOString().slice(0, 10));
}

/**
 * The approved overrides (the "overrides" object) of the approval file's
 * text, or {} when there is no approval file (`text` null).
 */
export function approvalsOf(text) {
  return text === null ? {} : (JSON.parse(text).overrides ?? {});
}

/** A YYYY-MM-DD string as a Date at midnight UTC, or null when it is no real day. */
export function dateOf(text) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return null;
  }
  const date = new Date(text);
  // new Date() rolls 2027-02-30 over to 2027-03-02 instead of failing.
  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === text
    ? date
    : null;
}

// --- 1 and 2: overrides against their approvals ---------------------------

/**
 * Problems with the overrides of `pkg` (parsed package.json) against
 * `approvals` (approvalsOf()), on the day `today` (utcDay()).
 */
export function checkOverrides(pkg, approvals, today) {
  const problems = [];
  const overrides = pkg.overrides ?? {};
  if (pkg.resolutions) {
    problems.push(
      `${PACKAGE_JSON}: "resolutions" is not allowed; use an approved npm override.`,
    );
  }
  if (pkg.pnpm?.overrides) {
    problems.push(
      `${PACKAGE_JSON}: "pnpm.overrides" is not allowed; use an approved npm override.`,
    );
  }

  for (const [name, value] of Object.entries(overrides)) {
    const approval = approvals[name];
    if (!approval) {
      problems.push(`override "${name}" is not approved in ${APPROVALS}.`);
      continue;
    }
    if (!isDeepStrictEqual(approval.value, value)) {
      problems.push(
        `override "${name}" is ${JSON.stringify(value)} in ${PACKAGE_JSON} but approved as ${JSON.stringify(approval.value)}.`,
      );
    }
    for (const field of ["reason", "removeWhen"]) {
      if (
        typeof approval[field] !== "string" ||
        approval[field].trim().length < 20
      ) {
        problems.push(
          `approval of "${name}": "${field}" must explain it in at least a sentence.`,
        );
      }
    }
    if (
      !Array.isArray(approval.advisories) ||
      approval.advisories.length === 0 ||
      !approval.advisories.every((id) => ADVISORY_ID.test(id))
    ) {
      problems.push(
        `approval of "${name}": "advisories" must list GHSA or CVE ids.`,
      );
    }
    const reviewBy = dateOf(approval.reviewBy);
    if (!reviewBy) {
      problems.push(
        `approval of "${name}": "reviewBy" must be a date (YYYY-MM-DD).`,
      );
    } else if (reviewBy < today) {
      problems.push(
        `approval of "${name}" expired on ${approval.reviewBy}: check whether a real fix exists now, then remove the override or renew the approval.`,
      );
    } else if ((reviewBy - today) / DAY_MS > MAX_REVIEW_DAYS) {
      problems.push(
        `approval of "${name}": "reviewBy" may be at most a year ahead.`,
      );
    }
  }
  for (const name of Object.keys(approvals)) {
    if (!(name in overrides)) {
      problems.push(
        `${APPROVALS} approves "${name}", but ${PACKAGE_JSON} has no such override; remove the approval.`,
      );
    }
  }
  return problems;
}

/**
 * Warnings for the approvals of `pkg`'s overrides that expire within
 * WARN_DAYS of `today`, so the renewal does not surprise everyone the day the
 * audit job starts failing.
 */
export function expiryWarnings(pkg, approvals, today) {
  const warnings = [];
  for (const name of Object.keys(pkg.overrides ?? {})) {
    const reviewBy = dateOf(approvals[name]?.reviewBy);
    if (!reviewBy || reviewBy < today) continue;
    const days = Math.round((reviewBy - today) / DAY_MS);
    if (days > WARN_DAYS) continue;
    warnings.push(
      `the approval of override "${name}" expires on ${approvals[name].reviewBy} (${days === 0 ? "today" : `in ${days} day${days === 1 ? "" : "s"}`}); after that the audit job fails on every pull request. Check whether a real fix exists, then remove the override or renew the approval in ${APPROVALS}.`,
    );
  }
  return warnings;
}

// --- 3: the audit job and what reaches it ---------------------------------

/**
 * The blocks of `key:` lines at `indent` spaces, each as
 * { line (1-based), lines }: from the key to the next line at that indent or
 * less that is not blank or a comment.
 */
export function blocksOf(text, key, indent) {
  const lines = text.split("\n");
  const prefix = `${" ".repeat(indent)}${key}:`;
  const blocks = [];
  lines.forEach((line, index) => {
    if (line !== prefix && !line.startsWith(`${prefix} `)) return;
    const block = [line];
    for (const next of lines.slice(index + 1)) {
      const trimmed = next.trim();
      if (
        trimmed !== "" &&
        !trimmed.startsWith("#") &&
        next.search(/\S/) <= indent
      ) {
        break;
      }
      block.push(next);
    }
    blocks.push({ line: index + 1, lines: block });
  });
  return blocks;
}

/**
 * The lines of a block that count, with their line numbers: no blank lines
 * or full-line comments, no trailing spaces, and `uses: owner/action@version`
 * without its version (and a trailing comment after it).
 */
export function significantLines(lines, firstLine = 1) {
  return lines
    .map((text, index) => ({
      line: firstLine + index,
      text: text
        .trimEnd()
        .replace(/^(\s*(?:- )?uses: [^@\s]+)@\S+(?:\s+#.*)?$/, "$1@<version>"),
    }))
    .filter(({ text }) => text.trim() !== "" && !text.trim().startsWith("#"));
}

// --- Stricter is fine -----------------------------------------------------
//
// The canonical copy of a frozen job (the audit job here; the test and
// all-required jobs in check-quality-gates.mjs, which uses this code) may
// differ from the base branch's canonical copy where it is only stricter, so
// that a stricter job passes in one pull request: its canonical copy changes
// with it and becomes the new floor. The base branch's copy of
// check-quality-gates.mjs, which runs as a second opinion and compares the
// jobs with its own (older) canonical copies, accepts a job that is only
// stricter than them for the same reason. Only two things count as stricter;
// any other difference fails:
//
// 1. A value of a frozen command that may only get stricter, in the same
//    command at the same place (StricterValue): --min of the changed-lines
//    gate in check-quality-gates.mjs. The audit job has none since its
//    commands take no value (the deadlines live in check-advisories.mjs,
//    which compares them with the base branch's itself).
// 2. Steps added after the last step of the job, each with exactly `run:`
//    and `shell: bash` and at most a `name:`: no `if:`, `continue-on-error:`,
//    `env:`, `uses:`, `with:`, `id:`, `working-directory:` or
//    `timeout-minutes:`. GitHub runs such a step after every step before it,
//    and only when they all passed, so it cannot change what they found; when
//    it fails, the job fails. Its own `shell: bash` wins over any `defaults:`.
//
// The guards (.claude/hooks/) use isSameOrStricter() to let these changes
// through without asking.

/**
 * A value of a frozen command that may only get stricter: `pattern` matches
 * the command with the value as its second group; the first and an optional
 * third group are the rest of the command, which must stay the same.
 * `stricter(found, expected)`: whether `found` is the same or stricter.
 * `rule(expected)`: what may change, for the message.
 * @typedef {{ pattern: RegExp, stricter: (found: string, expected: string) => boolean, rule: (expected: string) => string }} StricterValue
 */

/** What may be stricter in the audit job than in its canonical copy. */
export const JOB_STRICTER = { stricter: [], steps: true };

/** What a step added at the end of a frozen job may have, for messages. */
export const ADDED_STEP_RULE =
  "a step added after the last one may only run a command: `run:` and `shell: bash`, once each, and at most a `name:`, nothing else";

// The steps of a frozen job are at jobs.<id>.steps, so with the two-space
// indentation of the canonical copies a step starts with `      - ` and its
// keys are at 8 spaces; the lines of a `run: |` block below them at 9 or more.
const ADDED_STEP = /^ {6}- (.*)$/;
const ADDED_KEY = /^ {8}(\S.*)$/;
const ADDED_BLOCK_LINE = /^ {9,}\S/;
const ADDED_ENTRY = /^(name|run|shell): (\S.*)$/;
const BLOCK_SCALAR = /^[|>][-+]?$/;
const RUN_LINE = /^(\s*(?:- )?run: )(.*)$/;

/**
 * Whether `lines` (no blank lines or comments, see significantLines()) are
 * steps that may be added after the last step of a frozen job (2. above):
 * null when they are, otherwise { index } of the first line that is not
 * part of an added step, or { index, reason } for an added step that has
 * something else or misses a key.
 */
export function addedStepsProblem(lines) {
  let step = null;
  const incomplete = () =>
    step !== null && !(step.keys.has("run") && step.keys.has("shell"));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    const start = ADDED_STEP.exec(line);
    // Not part of a step: a line of the step before, or of the job.
    if (start === null && (step === null || !line.startsWith(" ".repeat(8)))) {
      return { index: i };
    }
    if (start === null && step.block && ADDED_BLOCK_LINE.test(line)) continue;
    if (start !== null) {
      if (incomplete()) return { index: step.index, reason: ADDED_STEP_RULE };
      step = { index: i, keys: new Set(), block: false };
    }
    const entry = ADDED_ENTRY.exec(
      start?.[1] ?? ADDED_KEY.exec(line)?.[1] ?? "",
    );
    if (
      entry === null ||
      step.keys.has(entry[1]) ||
      (entry[1] === "shell" && entry[2] !== "bash")
    ) {
      return { index: i, reason: ADDED_STEP_RULE };
    }
    step.keys.add(entry[1]);
    step.block = entry[1] === "run" && BLOCK_SCALAR.test(entry[2]);
  }
  return incomplete() ? { index: step.index, reason: ADDED_STEP_RULE } : null;
}

/**
 * Null when the line `found` is the line `expected` or only stricter in a
 * value of `stricter` (StricterValue[]); otherwise {}, with a `reason` when
 * only such a value differs, but not to a stricter one. Both are strings.
 */
function lineProblem(expected, found, stricter) {
  if (found === expected) return null;
  const was = RUN_LINE.exec(expected);
  const now = RUN_LINE.exec(found);
  if (was === null || now === null || was[1] !== now[1]) return {};
  for (const value of stricter) {
    const before = value.pattern.exec(was[2]);
    const after = value.pattern.exec(now[2]);
    if (
      before === null ||
      after === null ||
      before[1] !== after[1] ||
      before[3] !== after[3]
    ) {
      continue;
    }
    return value.stricter(after[2], before[2])
      ? null
      : { reason: value.rule(before[2]) };
  }
  return {};
}

/**
 * Where the lines `found` differ from the lines `expected` (both without
 * blank lines and comments) other than by being stricter, or null:
 * { index (in `found`), expected, found (null for no line), reason? }.
 * `stricter`: the values that may get stricter (StricterValue[]); `steps`:
 * whether steps may be added at the end (only for a job).
 */
export function stricterDifference(
  expected,
  found,
  { stricter = [], steps = false } = {},
) {
  for (let i = 0; i < expected.length; i++) {
    const problem =
      i < found.length ? lineProblem(expected[i], found[i], stricter) : {};
    if (problem !== null) {
      return {
        index: i,
        expected: expected[i],
        found: found[i] ?? null,
        ...problem,
      };
    }
  }
  if (found.length === expected.length) return null;
  const problem = steps
    ? addedStepsProblem(found.slice(expected.length))
    : { index: 0 };
  if (problem === null) return null;
  const index = expected.length + problem.index;
  return { ...problem, index, expected: null, found: found[index] };
}

/**
 * Whether the lines `after` of a job are the lines `before`, or only
 * stricter: a value of `stricter` (StricterValue[]) that got stricter, or
 * steps added after the last step (between its last line and any blank lines
 * and comments that end the job). Unlike the comparison with the canonical
 * copy, every other change counts, also of a comment or a blank line. Null
 * stands for no job; it is only the same as no job. For the guards.
 */
export function isSameOrStricter(before, after, stricter = []) {
  if (before === null || after === null) return before === after;
  const noise = (line) => line.trim() === "" || line.trim().startsWith("#");
  let end = before.length;
  while (end > 0 && noise(before[end - 1])) end--;
  const tail = before.slice(end);
  const added = after.slice(end, after.length - tail.length);
  if (
    after.length - tail.length < end ||
    tail.some((line, i) => after[after.length - tail.length + i] !== line) ||
    before
      .slice(0, end)
      .some((line, i) => lineProblem(line, after[i], stricter) !== null)
  ) {
    return false;
  }
  const steps = added.filter((line) => !noise(line));
  return (
    added.length === 0 ||
    (steps.length > 0 && addedStepsProblem(steps) === null)
  );
}

/**
 * How `block` (blocksOf()) differs from `canonical` (text), or null when it
 * does not: the first line that differs, as { line, expected, found } and a
 * `reason` when a stricter change went too far. `options`: what may be
 * stricter (see stricterDifference()).
 */
export function differenceFrom(block, canonical, options = {}) {
  const found = significantLines(block.lines, block.line);
  const expected = significantLines(canonical.split("\n"));
  const difference = stricterDifference(
    expected.map(({ text }) => text),
    found.map(({ text }) => text),
    options,
  );
  if (difference === null) return null;
  const { index, reason } = difference;
  return {
    line: found[index]?.line ?? found.at(-1)?.line ?? block.line,
    expected: difference.expected?.trim() ?? null,
    found: difference.found?.trim() ?? null,
    ...(reason === undefined ? {} : { reason }),
  };
}

/**
 * Problems with the top-level lines of ci.yml: each line that does not start
 * with a space (and is not blank or a comment) must be `key:` or
 * `key: value` with a key of TOP_LEVEL_KEYS. A line that starts with a tab or
 * a byte order mark counts too: YAML may read a key there.
 */
export function checkTopLevel(workflow) {
  const problems = [];
  workflow.split("\n").forEach((line, index) => {
    if (line.trim() === "" || /^[ #]/.test(line)) return;
    const key = /^([\w-]+):(?:\s|$)/.exec(line)?.[1];
    if (TOP_LEVEL_KEYS.includes(key)) return;
    problems.push(
      `${WORKFLOW}:${index + 1}: "${line.trimEnd()}" is not allowed at the top level of the workflow. It may only have ${TOP_LEVEL_KEYS.join(", ")}, each written as \`key:\`: a "defaults:" would change how the audit step runs, and another spelling of a key would hide it from this check.`,
    );
  });
  return problems;
}

/** A line of a block for a message; `none` when there is no such line. */
const describeLine = (line, none) => (line === null ? none : `\`${line}\``);

/**
 * Problems with the audit job and the workflow-level keys in the text of
 * ci.yml, against `canonical` (this check's CANONICAL unless a test gives
 * another): they must be exactly their canonical copies. A job that is only
 * stricter than its canonical copy fails too, with its own message: the
 * canonical copy has to change with it, so that it becomes the floor.
 */
export function checkAuditJob(workflow, { canonical = CANONICAL } = {}) {
  const problems = [];
  const jobs = blocksOf(workflow, AUDIT_JOB, 2);
  if (jobs.length === 0) {
    problems.push(`${WORKFLOW}: the "${AUDIT_JOB}" job is missing.`);
    return problems;
  }
  if (jobs.length > 1) {
    problems.push(
      `${WORKFLOW}:${jobs[1].line}: the "${AUDIT_JOB}" job is defined more than once.`,
    );
  }
  const [job] = jobs;
  // The plainest rules first, with their own messages.
  const runs = job.lines
    .map((line) => line.trim())
    .filter((line) => line.startsWith("run:") || line.startsWith("- run:"))
    .map((line) => line.replace(/^-\s*/, "").slice("run:".length).trim());
  for (const command of REQUIRED_RUNS) {
    const ran = runs.some(
      (run) =>
        lineProblem(`run: ${command}`, `run: ${run}`, JOB_STRICTER.stricter) ===
        null,
    );
    if (!ran) {
      problems.push(
        `${WORKFLOW}: the "${AUDIT_JOB}" job must run exactly \`${command}\`.`,
      );
    }
  }
  job.lines.forEach((line, index) => {
    if (
      /^\s*(continue-on-error|if)\s*:/.test(line.replace(/^(\s*)-\s*/, "$1"))
    ) {
      problems.push(
        `${WORKFLOW}:${job.line + index}: "${line.trim()}" is not allowed in the "${AUDIT_JOB}" job; it must always run and fail the build.`,
      );
    }
  });

  // Then everything else: the job and the workflow-level keys must be the
  // canonical copy.
  const differs = (what, block, copy, options) => {
    const exact = differenceFrom(block, copy);
    if (!exact) return;
    const loose = options ? differenceFrom(block, copy, options) : exact;
    // Only stricter: right, but the canonical copy has to say so too, or a
    // later pull request could undo it unnoticed.
    if (loose === null) {
      problems.push(
        `${WORKFLOW}:${exact.line}: ${what} is stricter than its canonical copy in ${SELF}: expected ${describeLine(exact.expected, "no more lines")}, found ${describeLine(exact.found, "nothing")}. Make the same change to the canonical copy in this pull request, so that the stricter job becomes the floor, which a later pull request cannot undo (AGENTS.md, section 7).`,
      );
      return;
    }
    const { line, expected, found, reason } = loose;
    problems.push(
      `${WORKFLOW}:${line}: ${what} differs from its canonical copy in ${SELF}: expected ${describeLine(expected, "no more lines")}, found ${describeLine(found, "nothing")}${reason === undefined ? "" : ` (${reason})`}. Anything that changes how the audit runs needs a person's approval (AGENTS.md, section 7); if it is approved, change the canonical copy too, which may only get stricter than the base branch's.`,
    );
  };
  differs(`the "${AUDIT_JOB}" job`, job, canonical[AUDIT_JOB], JOB_STRICTER);
  problems.push(...checkTopLevel(workflow));
  for (const key of ["on", "env"]) {
    const blocks = blocksOf(workflow, key, 0);
    if (blocks.length === 0) {
      problems.push(
        `${WORKFLOW}: the workflow-level "${key}:" is missing; it must be the canonical copy in ${SELF}.`,
      );
      continue;
    }
    if (blocks.length > 1) {
      problems.push(
        `${WORKFLOW}:${blocks[1].line}: the workflow-level "${key}:" is defined more than once.`,
      );
    }
    differs(`the workflow-level "${key}:"`, blocks[0], canonical[key]);
  }
  return problems;
}

// --- 4: the canonical copy against the base branch's ---------------------

/** What the canonical copy of the audit job may gain over the base branch's, for messages. */
const STRICTER_RULE = "steps added after the last one that only run a command";

/** The lines of a canonical copy that count (significantLines()), as text. */
const canonicalLines = (text) =>
  significantLines(text.split("\n")).map(({ text: line }) => line);

/**
 * Problems with the record of a replacement (an entry of
 * CANONICAL_REPLACEMENTS, at `index`): it needs a reason in at least a
 * sentence, the approver's GitHub login ("@login") and the day of the
 * approval.
 */
export function replacementProblems(entry, index) {
  const where = `${SELF}: CANONICAL_REPLACEMENTS[${index}]`;
  const problems = [];
  if (typeof entry.reason !== "string" || entry.reason.trim().length < 20) {
    problems.push(`${where}: "reason" must explain it in at least a sentence.`);
  }
  if (!/^@[A-Za-z0-9][A-Za-z0-9-]*$/.test(entry.approvedBy ?? "")) {
    problems.push(
      `${where}: "approvedBy" must be the code owner's GitHub login, as "@login".`,
    );
  }
  if (dateOf(entry.approvedOn) === null) {
    problems.push(`${where}: "approvedOn" must be a date (YYYY-MM-DD).`);
  }
  return problems;
}

/**
 * The index of the approved replacement (CANONICAL_REPLACEMENTS) that lets
 * the canonical copy `now` of the part `key` follow the base branch's copy
 * `was`: one whose `from` is `was` and whose `to` `now` is the same as or
 * only stricter than (comments, blank lines and versions of actions aside).
 * -1 when there is none.
 */
export function replacementFor(key, was, now, replacements) {
  const options = key === AUDIT_JOB ? JOB_STRICTER : {};
  return replacements.findIndex(
    (entry) =>
      entry?.key === key &&
      typeof entry.from === "string" &&
      typeof entry.to === "string" &&
      isDeepStrictEqual(canonicalLines(entry.from), canonicalLines(was)) &&
      stricterDifference(
        canonicalLines(entry.to),
        canonicalLines(now),
        options,
      ) === null,
  );
}

// The one change of a line, besides being stricter, that the canonical copy
// of the audit job may make against the base branch's: its setup-node step
// reads the Node version from .nvmrc (`node-version-file: .nvmrc`) where the
// base's names one (`node-version: "22"`), at the same place.
// scripts/check-runtime-versions.mjs holds .nvmrc to the Node of the
// Dockerfile, so the audit runs the npm of the Node that production runs
// (DECISIONS.md, "CI tests what production runs"), and a new Node major
// needs no change to this job. Not back: a version named in the job could
// drift from production's again. This check has no approval route of its
// own, so this rule is the whole route; the test and e2e jobs take the same
// change with a person's approval (KEY_CHANGES in check-quality-gates.mjs).
export const NODE_FROM_NVMRC = "node-version-file: .nvmrc";
const NAMED_NODE = /^(\s*)node-version: \S.*$/;

/**
 * stricterDifference() of the lines `was` (the base branch's canonical copy)
 * and `now`, where a line of `was` that names the Node version may be
 * NODE_FROM_NVMRC in `now`, at the same place and indentation.
 */
export function differenceReadingNvmrc(was, now, options) {
  let base = was;
  for (;;) {
    const difference = stricterDifference(base, now, options);
    if (difference === null) return null;
    const named = NAMED_NODE.exec(base[difference.index] ?? "");
    if (
      named === null ||
      difference.found !== `${named[1]}${NODE_FROM_NVMRC}`
    ) {
      return difference;
    }
    base = base.with(difference.index, difference.found);
  }
}

/**
 * Problems with the canonical copy `canonical` (CANONICAL) against `base`,
 * the CANONICAL of the base branch's copy of this check (`where` names the
 * base): the job may only be the same or stricter (JOB_STRICTER), or read
 * the Node version from .nvmrc (NODE_FROM_NVMRC), `on:` and `env:` only the
 * same; only comments, blank lines and the versions of actions aside. A part
 * the base has and this copy lacks fails; a new one is fine. Another change
 * passes only through an approved replacement of `replacements`
 * (replacementFor()), whose record must be complete.
 */
export function checkCanonicalCopy(
  canonical,
  base,
  where,
  replacements = CANONICAL_REPLACEMENTS,
) {
  if (base === null || typeof base !== "object") {
    return [
      `${SELF} on ${where} has no canonical copy (CANONICAL) to compare this one with, so this check cannot tell whether the canonical copy got weaker.`,
    ];
  }
  const problems = [];
  for (const [key, was] of Object.entries(base)) {
    const what = key === AUDIT_JOB ? `the "${key}" job` : `"${key}:"`;
    const now = canonical[key];
    if (typeof was !== "string" || typeof now !== "string") {
      problems.push(
        `${SELF}: the canonical copy of ${what} is gone or no text, while ${where} has one: the canonical copy may only get stricter (AGENTS.md, section 7).`,
      );
      continue;
    }
    const difference =
      key === AUDIT_JOB
        ? differenceReadingNvmrc(
            canonicalLines(was),
            canonicalLines(now),
            JOB_STRICTER,
          )
        : stricterDifference(canonicalLines(was), canonicalLines(now));
    if (difference === null) continue;
    const index = replacementFor(key, was, now, replacements);
    if (index !== -1) {
      problems.push(...replacementProblems(replacements[index], index));
      continue;
    }
    const { expected, found, reason } = difference;
    problems.push(
      `${SELF}: the canonical copy of ${what} is neither the same as on ${where} nor only stricter: expected ${describeLine(expected?.trim() ?? null, "no more lines")}, found ${describeLine(found?.trim() ?? null, "nothing")}${reason === undefined ? "" : ` (${reason})`}. The canonical copy is the floor, so that no pull request undoes what an earlier one made stricter: it may only get stricter (in the job: ${STRICTER_RULE}; its setup-node step may also read the Node version from .nvmrc, \`${NODE_FROM_NVMRC}\`, instead of naming it). Any other change to it fails here; it needs a replacement approved by the code owner, recorded in CANONICAL_REPLACEMENTS of this check (AGENTS.md, section 7).`,
    );
  }
  return problems;
}

/** Runs git in `cwd` and returns its output; throws when it fails. */
export function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * The exports `names` of the module scripts/`entry` as it is at the commit
 * `ref` of the repository at `root`, as JSON values (an export it lacks is
 * left out), or null when `ref` has no `entry` (a base branch from before
 * that check). A separate node process loads it from a temporary folder
 * that also holds the other `files` below scripts/ that it imports, so
 * nothing the module does while it loads reaches this process. Throws when
 * a file cannot be read or the module cannot be loaded.
 */
export function exportsAtCommit({ root, ref, entry, files = [], names }) {
  try {
    git(["cat-file", "-e", `${ref}:scripts/${entry}`], root);
  } catch {
    return null;
  }
  const dir = mkdtempSync(join(tmpdir(), "base-copy-"));
  try {
    mkdirSync(join(dir, "scripts"));
    for (const file of [entry, ...files]) {
      writeFileSync(
        join(dir, "scripts", file),
        git(["show", `${ref}:scripts/${file}`], root),
      );
    }
    const out = join(dir, "exports.json");
    const load = [
      `const copy = await import(${JSON.stringify(pathToFileURL(join(dir, "scripts", entry)).href)});`,
      `const names = ${JSON.stringify(names)}.filter((name) => name in copy);`,
      `const { writeFileSync } = await import("node:fs");`,
      `writeFileSync(${JSON.stringify(out)}, JSON.stringify(Object.fromEntries(names.map((name) => [name, copy[name]]))));`,
    ].join("\n");
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", load],
      { cwd: dir, encoding: "utf8", timeout: 60_000 },
    );
    if (!existsSync(out)) {
      throw new Error(
        `scripts/${entry} on ${ref} could not be loaded: ${String(result.stderr || result.error?.message || `exit ${result.status}`).trim()}`,
      );
    }
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- 5: no .npmrc, no npm-shrinkwrap.json ---------------------------------

// The file names the repository must not have, in any folder and any letter
// case.
const FORBIDDEN_NAMES = new Set([NPMRC, SHRINKWRAP]);

/**
 * The .npmrc and npm-shrinkwrap.json files below `cwd`, as sorted paths
 * relative to it: in any folder, in any letter case (macOS opens `.NPMRC` as
 * `.npmrc`), files, folders and links alike. Skips node_modules and .git, and
 * folders that hold a checkout of their own (a `.git` entry, like the agent
 * worktrees below .claude/worktrees): they are not part of this repository.
 */
export function npmrcFiles(cwd) {
  const found = [];
  const visit = (folder) => {
    for (const entry of readdirSync(join(cwd, folder), {
      withFileTypes: true,
    })) {
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (FORBIDDEN_NAMES.has(entry.name.toLowerCase())) {
        found.push(path);
      } else if (
        entry.isDirectory() &&
        !SKIPPED_FOLDERS.has(entry.name) &&
        !existsSync(join(cwd, path, ".git"))
      ) {
        visit(path);
      }
    }
  };
  visit("");
  return found.sort();
}

/**
 * Problems with the .npmrc and npm-shrinkwrap.json files of the repository
 * (npmrcFiles()): any is one.
 */
export function checkNpmrc(paths) {
  return paths.map((path) =>
    basename(path).toLowerCase() === SHRINKWRAP
      ? `${path}: the repository must not have an npm-shrinkwrap.json; remove it. npm reads it instead of package-lock.json, so \`npm audit\` would check the shrinkwrap's versions while the Docker image installs the ones locked in package-lock.json: a shrinkwrap with fixed versions makes the audit pass with vulnerable packages in production. Adding one needs a deliberate change to scripts/check-dependency-policy.mjs, approved by the code owner (AGENTS.md, section 7).`
      : `${path}: the repository must not have an .npmrc; remove it. npm settings there can make \`npm audit\` pass with vulnerable packages in the lockfile: offline=true reports no findings, package-lock=false checks other versions than the locked ones, and npm has well over a hundred settings, too many to allow some safely. Adding an .npmrc needs a deliberate change to scripts/check-dependency-policy.mjs, approved by the code owner (AGENTS.md, section 7).`,
  );
}

// --- CLI ------------------------------------------------------------------

export class UsageError extends Error {}

/**
 * The base branch to compare the canonical copy with: `--base <ref>` from
 * `argv`, else origin/$GITHUB_BASE_REF from `env` (GitHub sets it in a pull
 * request run), else null. A pull request run without GITHUB_BASE_REF, an
 * unknown argument or a --base without a ref throws a UsageError.
 */
export function baseOf(argv, env) {
  let base = null;
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (flag !== "--base") throw new UsageError(`Unknown argument: ${argv[i]}`);
    base = inline ?? argv[++i] ?? "";
    if (base === "" || base.startsWith("-")) {
      throw new UsageError(`--base needs a git ref, got "${base}"`);
    }
  }
  if (base !== null) return base;
  if (env.GITHUB_BASE_REF) return `origin/${env.GITHUB_BASE_REF}`;
  if (/^pull_request/.test(env.GITHUB_EVENT_NAME ?? "")) {
    throw new UsageError(
      "GITHUB_BASE_REF is not set in a pull request run, so the base branch to compare with is unknown",
    );
  }
  return null;
}

/**
 * Compares the canonical copy with the one on `base` (a git ref) in the
 * repository at `cwd`: { problems, note }, where `note` says what was
 * compared. Throws an Error with a message for the user when `base` cannot
 * be compared with (not fetched, no merge base, its copy cannot be loaded).
 */
function againstBase(cwd, base) {
  let root;
  let mergeBase;
  try {
    root = git(["rev-parse", "--show-toplevel"], cwd).trim();
    mergeBase = git(["merge-base", base, "HEAD"], root).trim();
  } catch (e) {
    throw new Error(
      `Could not compare the canonical copy with ${base}. Is the base fetched, with enough history for a merge base (fetch-depth: 0)?\n${String(e.stderr ?? e.message).trim()}`,
    );
  }
  const copy = exportsAtCommit({
    root,
    ref: mergeBase,
    entry: "check-dependency-policy.mjs",
    names: ["CANONICAL"],
  });
  if (copy === null) {
    return {
      problems: [],
      note: `Dependency policy: ${base} has no ${SELF} yet, so the canonical copy is not compared with the base branch's.`,
    };
  }
  const replaced = Object.entries(copy.CANONICAL ?? {})
    .map(([key, was]) => ({
      key,
      index:
        typeof was === "string" && typeof CANONICAL[key] === "string"
          ? replacementFor(key, was, CANONICAL[key], CANONICAL_REPLACEMENTS)
          : -1,
    }))
    .filter(({ index }) => index !== -1)
    .map(
      ({ key, index }) =>
        ` It replaces the copy of "${key}" there, as ${CANONICAL_REPLACEMENTS[index].approvedBy} approved on ${CANONICAL_REPLACEMENTS[index].approvedOn} (CANONICAL_REPLACEMENTS[${index}]).`,
    );
  return {
    problems: checkCanonicalCopy(CANONICAL, copy.CANONICAL, base),
    note: `Dependency policy: the canonical copy is compared with the one on ${base}.${replaced.join("")}`,
  };
}

/**
 * Reads the files below `cwd`, prints the result and returns the exit code:
 * 1 when the policy is violated, 2 on bad arguments or a base that cannot be
 * compared with, 0 otherwise. `argv` and `env` name the base branch
 * (baseOf()). Approvals that expire soon print a warning (a GitHub
 * annotation in CI) but do not fail. A file that cannot be read or parsed
 * throws.
 */
export async function main({
  cwd = ".",
  now = new Date(),
  log = console.log,
  error = console.error,
  argv = [],
  env = process.env,
} = {}) {
  let base;
  try {
    base = baseOf(argv, env);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    error(`${e.message}\n`);
    error(
      "Usage: node scripts/check-dependency-policy.mjs [--base <git ref>] (in a pull request run the base is origin/$GITHUB_BASE_REF)",
    );
    return 2;
  }
  const read = (file) => readFileSync(join(cwd, file), "utf8");
  const readIfExists = (file) =>
    existsSync(join(cwd, file)) ? read(file) : null;

  const pkg = JSON.parse(read(PACKAGE_JSON));
  const approvals = approvalsOf(readIfExists(APPROVALS));
  const today = utcDay(now);
  const problems = [
    ...checkOverrides(pkg, approvals, today),
    ...checkAuditJob(read(WORKFLOW)),
    ...checkNpmrc(npmrcFiles(cwd)),
  ];
  let note = `Dependency policy: no base branch to compare the canonical copy with (no --base, and GITHUB_BASE_REF is not set, as outside a pull request).`;
  if (base !== null) {
    let compared;
    try {
      compared = againstBase(cwd, base);
    } catch (e) {
      error(e.message);
      return 2;
    }
    problems.push(...compared.problems);
    note = compared.note;
  }

  for (const warning of expiryWarnings(pkg, approvals, today)) {
    log(`::warning file=${APPROVALS}::Dependency policy: ${warning}`);
  }
  if (problems.length > 0) {
    error("Dependency policy violations:\n");
    for (const problem of problems) error(`  - ${problem}`);
    error(
      '\nSee "Dependency overrides and the audit gate" in AGENTS.md: fix the cause (upgrade, replace or remove the package); an override needs a person\'s approval.',
    );
    log(note);
    return 1;
  }
  const count = Object.keys(pkg.overrides ?? {}).length;
  log(
    `Dependency policy: ${count} override${count === 1 ? "" : "s"}, all approved; the audit job runs unconditionally.`,
  );
  log(note);
  return 0;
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
  process.exitCode = await main({ argv: process.argv.slice(2) });
}
