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
//    job runs this script and AUDIT_COMMAND, unconditionally, each with
//    `shell: bash` (so no `defaults:` can swap in a shell that skips them) and
//    with nothing that could change what it checks. The job may only be
//    stricter than its copy (see "Stricter is fine" below): a stricter
//    --audit-level, and steps added after its last step that only run a
//    command. The workflow may only have the top-level keys in TOP_LEVEL_KEYS,
//    written plainly, so no `defaults:` (in any YAML spelling) reaches the
//    audit step.
// 4. The repository must not contain an .npmrc, in any folder. npm has well
//    over a hundred settings, and several make `npm audit` pass with
//    vulnerable packages in the lockfile (offline=true, package-lock=false,
//    omit, registry, ...), so no list of forbidden keys is safe. Adding an
//    .npmrc needs a deliberate change to this check, approved by the code
//    owner.
//
//   node scripts/check-dependency-policy.mjs
//
// The rules are pure functions of the file contents (tested in
// check-dependency-policy.test.mjs); main() reads the files and reports.
//
// Changing this script, the approval list or the workflow is a decision for a
// person: see "Dependency overrides and the audit gate" in AGENTS.md.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const PACKAGE_JSON = "package.json";
export const APPROVALS = ".github/dependency-overrides.json";
export const WORKFLOW = ".github/workflows/ci.yml";
export const NPMRC = ".npmrc";
export const AUDIT_JOB = "dependency-audit";
// The command line wins over .npmrc files and NPM_CONFIG_* variables, so these
// flags hold whatever npm finds there (a second layer behind the .npmrc ban
// and the frozen `env:`):
// - `--include` wins over `omit`, `production` and `only`: the audit always
//   covers the dev, optional and peer dependencies too. The production image
//   ships them all.
// - `--offline=false`: with `offline=true`, npm audit never asks the registry
//   and reports "found 0 vulnerabilities".
// - `--package-lock=true`: with `package-lock=false`, npm audit checks the
//   versions a fresh install would pick instead of the locked ones, which
//   `npm ci` and the Docker image use.
export const AUDIT_COMMAND =
  "npm audit --audit-level=high --include=dev --include=optional --include=peer --offline=false --package-lock=true";
export const POLICY_COMMAND = "node scripts/check-dependency-policy.mjs";
export const REQUIRED_RUNS = [AUDIT_COMMAND, POLICY_COMMAND];
const ADVISORY_ID = /^(GHSA(-[0-9a-z]{4}){3}|CVE-\d{4}-\d{4,})$/;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_REVIEW_DAYS = 366;
export const WARN_DAYS = 30;

// The canonical copy of the audit job and of the workflow-level keys that
// reach it. ci.yml must match it line for line; only comments, blank lines and
// the version after `@` in `uses:` (Dependabot updates it) may differ, and in
// the job what only makes it stricter (see "Stricter is fine" below). Any
// other change to the job therefore needs a change here too, which the
// dependency guard asks about and a reviewer sees.
// Every step that runs a command names its shell (`shell: bash`): a step's own
// `shell:` wins over the `defaults: run: shell:` of the workflow and the job.
// Without it, a no-op shell there (`shell: "true {0}"`) would make the steps
// pass without running, this check among them, which then could not report
// the `defaults:` it refuses.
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
      - name: Setup Node.js
        uses: actions/setup-node@v7
        with:
          node-version: "22"
      - name: Check dependency overrides and the audit gate
        run: ${POLICY_COMMAND}
        shell: bash
      - name: Audit dependencies (fail on high/critical)
        run: ${AUDIT_COMMAND}
        shell: bash`,
};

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

// Folders the search for .npmrc files skips: installed packages (npm never
// reads an .npmrc inside one as project settings) and git's own data.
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
// A frozen job (the audit job here; the test and all-required jobs in
// check-quality-gates.mjs, which uses this code) may differ from its
// canonical copy where it is only stricter, so that such a change passes in
// one pull request, also on the base branch's copy of a check, which compares
// with its own canonical copy. Only two things count as stricter; any other
// difference still needs a person's approval and a new canonical copy:
//
// 1. A value of a frozen command that may only get stricter, in the same
//    command at the same place (StricterValue): --audit-level here, --min of
//    the changed-lines gate in check-quality-gates.mjs.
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
 * npm's audit levels, from the least to the most severe; `none` fails on
 * nothing. `npm audit --audit-level=<level>` fails on any finding at that
 * level or above (npm-audit-report, lib/exit-code.js), so a level earlier in
 * this list fails on everything a later one fails on, and more.
 */
export const AUDIT_LEVELS = [
  "info",
  "low",
  "moderate",
  "high",
  "critical",
  "none",
];

/**
 * A value of a frozen command that may only get stricter: `pattern` matches
 * the command with the value as its second group; the first and an optional
 * third group are the rest of the command, which must stay the same.
 * `stricter(found, expected)`: whether `found` is the same or stricter.
 * `rule(expected)`: what may change, for the message.
 * @typedef {{ pattern: RegExp, stricter: (found: string, expected: string) => boolean, rule: (expected: string) => string }} StricterValue
 */

/** @type {StricterValue} The --audit-level of AUDIT_COMMAND. */
export const STRICTER_AUDIT_LEVEL = {
  pattern: /^(npm audit --audit-level=)(\S+)( .*)?$/,
  stricter: (found, expected) =>
    AUDIT_LEVELS.includes(found) &&
    AUDIT_LEVELS.indexOf(found) <= AUDIT_LEVELS.indexOf(expected),
  rule: (expected) => {
    const stricter = AUDIT_LEVELS.slice(0, AUDIT_LEVELS.indexOf(expected));
    return `--audit-level may only stay ${[expected, ...stricter.reverse()].join(", ").replace(/, ([^,]*)$/, " or $1")}`;
  },
};

/** What may be stricter in the audit job than in its canonical copy. */
export const JOB_STRICTER = { stricter: [STRICTER_AUDIT_LEVEL], steps: true };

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

/** Problems with the audit job and the workflow-level keys in the text of ci.yml. */
export function checkAuditJob(workflow) {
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
        `${WORKFLOW}: the "${AUDIT_JOB}" job must run exactly \`${command}\`${command === AUDIT_COMMAND ? ", or the same with a stricter --audit-level" : ""}.`,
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
  // canonical copy; the job may also be stricter.
  const differs = (what, block, canonical, options) => {
    const difference = differenceFrom(block, canonical, options);
    if (!difference) return;
    const { line, expected, found, reason } = difference;
    problems.push(
      `${WORKFLOW}:${line}: ${what} differs from its canonical copy in scripts/check-dependency-policy.mjs: expected ${expected === null ? "no more lines" : `\`${expected}\``}, found ${found === null ? "nothing" : `\`${found}\``}${reason === undefined ? "" : ` (${reason})`}. Anything that changes how the audit runs needs a person's approval (AGENTS.md, section 7); if it is approved, change the canonical copy too.${options ? ` Only a stricter --audit-level, and steps added after the last one that only run a command, need neither.` : ""}`,
    );
  };
  differs(`the "${AUDIT_JOB}" job`, job, CANONICAL[AUDIT_JOB], JOB_STRICTER);
  problems.push(...checkTopLevel(workflow));
  for (const key of ["on", "env"]) {
    const blocks = blocksOf(workflow, key, 0);
    if (blocks.length === 0) {
      problems.push(
        `${WORKFLOW}: the workflow-level "${key}:" is missing; it must be the canonical copy in scripts/check-dependency-policy.mjs.`,
      );
      continue;
    }
    if (blocks.length > 1) {
      problems.push(
        `${WORKFLOW}:${blocks[1].line}: the workflow-level "${key}:" is defined more than once.`,
      );
    }
    differs(`the workflow-level "${key}:"`, blocks[0], CANONICAL[key]);
  }
  return problems;
}

// --- 4: no .npmrc ---------------------------------------------------------

/**
 * The .npmrc files below `cwd`, as sorted paths relative to it: in any
 * folder, in any letter case (macOS opens `.NPMRC` as `.npmrc`), files,
 * folders and links alike. Skips node_modules and .git, and folders that hold
 * a checkout of their own (a `.git` entry, like the agent worktrees below
 * .claude/worktrees): they are not part of this repository.
 */
export function npmrcFiles(cwd) {
  const found = [];
  const visit = (folder) => {
    for (const entry of readdirSync(join(cwd, folder), {
      withFileTypes: true,
    })) {
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.name.toLowerCase() === NPMRC) {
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

/** Problems with the .npmrc files of the repository (npmrcFiles()): any is one. */
export function checkNpmrc(paths) {
  return paths.map(
    (path) =>
      `${path}: the repository must not have an .npmrc; remove it. npm settings there can make \`npm audit\` pass with vulnerable packages in the lockfile: offline=true reports no findings, package-lock=false checks other versions than the locked ones, and npm has well over a hundred settings, too many to allow some safely. Adding an .npmrc needs a deliberate change to scripts/check-dependency-policy.mjs, approved by the code owner (AGENTS.md, section 7).`,
  );
}

// --- CLI ------------------------------------------------------------------

/**
 * Reads the files below `cwd`, prints the result and returns the exit code:
 * 1 when the policy is violated, 0 otherwise. Approvals that expire soon print
 * a warning (a GitHub annotation in CI) but do not fail. A file that cannot be
 * read or parsed throws.
 */
export function main({
  cwd = ".",
  now = new Date(),
  log = console.log,
  error = console.error,
} = {}) {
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

  for (const warning of expiryWarnings(pkg, approvals, today)) {
    log(`::warning file=${APPROVALS}::Dependency policy: ${warning}`);
  }
  if (problems.length > 0) {
    error("Dependency policy violations:\n");
    for (const problem of problems) error(`  - ${problem}`);
    error(
      '\nSee "Dependency overrides and the audit gate" in AGENTS.md: fix the cause (upgrade, replace or remove the package); an override needs a person\'s approval.',
    );
    return 1;
  }
  const count = Object.keys(pkg.overrides ?? {}).length;
  log(
    `Dependency policy: ${count} override${count === 1 ? "" : "s"}, all approved; the audit job runs unconditionally.`,
  );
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
  process.exitCode = main();
}
