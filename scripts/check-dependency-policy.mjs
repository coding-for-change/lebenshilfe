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
// 3. The audit job in .github/workflows/ci.yml, and the workflow-level `on:`,
//    `env:` and `defaults:` that reach it, must be exactly the canonical copy
//    below: the job runs this script and
//    `npm audit --audit-level=high --include=dev --include=optional --include=peer`,
//    unconditionally and with nothing that could change what it checks.
// 4. .npmrc must not change the audit: its level, whether it runs, which
//    dependencies it covers (omit, include, production, only) or the registry
//    it asks.
//
//   node scripts/check-dependency-policy.mjs
//
// The rules are pure functions of the file contents (tested in
// check-dependency-policy.test.mjs); main() reads the files and reports.
//
// Changing this script, the approval list or the workflow is a decision for a
// person: see "Dependency overrides and the audit gate" in AGENTS.md.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const PACKAGE_JSON = "package.json";
export const APPROVALS = ".github/dependency-overrides.json";
export const WORKFLOW = ".github/workflows/ci.yml";
export const NPMRC = ".npmrc";
export const AUDIT_JOB = "dependency-audit";
// `--include` on the command line wins over `omit`, `production` and `only`
// from .npmrc or NPM_CONFIG_* variables, so the audit always covers the dev,
// optional and peer dependencies too. The production image ships them all.
export const AUDIT_COMMAND =
  "npm audit --audit-level=high --include=dev --include=optional --include=peer";
export const POLICY_COMMAND = "node scripts/check-dependency-policy.mjs";
export const REQUIRED_RUNS = [AUDIT_COMMAND, POLICY_COMMAND];
const ADVISORY_ID = /^(GHSA(-[0-9a-z]{4}){3}|CVE-\d{4}-\d{4,})$/;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_REVIEW_DAYS = 366;
export const WARN_DAYS = 30;

// The canonical copy of the audit job and of the workflow-level keys that
// reach it. ci.yml must match it line for line; only comments, blank lines and
// the version after `@` in `uses:` (Dependabot updates it) may differ. A
// change to the job therefore needs a change here too, which the dependency
// guard asks about and a reviewer sees. `null`: the key must not exist.
export const CANONICAL = {
  on: `on:
  push:
    branches: [main]
  pull_request:`,
  env: `env:
  LOG_PRETTY: "true"`,
  defaults: null,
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
      - name: Audit dependencies (fail on high/critical)
        run: ${AUDIT_COMMAND}`,
};

// .npmrc settings that change what `npm audit` checks: whether it runs, its
// level, which dependencies it covers and which registry it asks.
export const NPMRC_AUDIT_KEYS = [
  "audit",
  "audit-level",
  "omit",
  "include",
  "production",
  "only",
  "registry",
];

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

/**
 * How `block` (blocksOf()) differs from `canonical` (text), or null when it
 * does not: the first line that differs, as { line, expected, found }.
 */
export function differenceFrom(block, canonical) {
  const found = significantLines(block.lines, block.line);
  const expected = significantLines(canonical.split("\n"));
  for (let i = 0; i < Math.max(found.length, expected.length); i++) {
    if (found[i]?.text !== expected[i]?.text) {
      return {
        line: found[i]?.line ?? found.at(-1)?.line ?? block.line,
        expected: expected[i]?.text.trim() ?? null,
        found: found[i]?.text.trim() ?? null,
      };
    }
  }
  return null;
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
    if (!runs.includes(command)) {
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
  const differs = (what, block, canonical) => {
    const difference = differenceFrom(block, canonical);
    if (!difference) return;
    const { line, expected, found } = difference;
    problems.push(
      `${WORKFLOW}:${line}: ${what} differs from its canonical copy in scripts/check-dependency-policy.mjs: expected ${expected === null ? "no more lines" : `\`${expected}\``}, found ${found === null ? "nothing" : `\`${found}\``}. Anything that changes how the audit runs needs a person's approval (AGENTS.md, section 7); if it is approved, change the canonical copy too.`,
    );
  };
  differs(`the "${AUDIT_JOB}" job`, job, CANONICAL[AUDIT_JOB]);
  for (const key of ["on", "env", "defaults"]) {
    const blocks = blocksOf(workflow, key, 0);
    if (CANONICAL[key] === null) {
      for (const block of blocks) {
        problems.push(
          `${WORKFLOW}:${block.line}: a workflow-level "${key}:" is not allowed; it would change how the audit step runs.`,
        );
      }
      continue;
    }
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

// --- 4: .npmrc leaves the audit alone -------------------------------------

/**
 * The npm setting a line of an .npmrc sets, normalised (lower case, `-` for
 * `_`, without quotes or a trailing `[]`), or null for blank lines and
 * comments. A key without `=` sets it to true.
 */
export function npmrcKey(line) {
  const text = line.trim();
  if (text === "" || text.startsWith("#") || text.startsWith(";")) return null;
  const equals = text.indexOf("=");
  return (equals === -1 ? text : text.slice(0, equals))
    .trim()
    .replace(/\[\]$/, "")
    .replace(/^(["'])(.*)\1$/, "$2")
    .replace(/\[\]$/, "")
    .toLowerCase()
    .replaceAll("_", "-");
}

/** Whether an .npmrc key (npmrcKey()) changes what the audit checks. */
export const isAuditSetting = (key) =>
  key !== null && (NPMRC_AUDIT_KEYS.includes(key) || key.endsWith(":registry"));

/** Problems with the text of .npmrc, or none when there is none (null). */
export function checkNpmrc(npmrc) {
  const problems = [];
  if (npmrc === null) return problems;
  npmrc.split("\n").forEach((line, index) => {
    if (isAuditSetting(npmrcKey(line))) {
      problems.push(
        `${NPMRC}:${index + 1}: "${line.trim()}" would change the audit; remove it.`,
      );
    }
  });
  return problems;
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
    ...checkNpmrc(readIfExists(NPMRC)),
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
