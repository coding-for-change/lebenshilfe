// Fails when the dependency audit could be passed by hiding a finding instead
// of fixing it.
//
// 1. Every npm override in package.json must be approved in
//    .github/dependency-overrides.json, with exactly the same value, a reason,
//    the advisories it addresses, when it can go and a review date that has
//    not passed (and lies at most a year ahead). Approved entries without an
//    override fail too, so the list stays true.
// 2. package.json must not use yarn `resolutions` or `pnpm.overrides`, which
//    this check would not see.
// 3. The audit job in .github/workflows/ci.yml must run
//    `npm audit --audit-level=high` and this script, unconditionally and
//    without continue-on-error.
// 4. .npmrc must not switch the audit off or change its level.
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
export const REQUIRED_RUNS = [
  "npm audit --audit-level=high",
  "node scripts/check-dependency-policy.mjs",
];
const ADVISORY_ID = /^(GHSA(-[0-9a-z]{4}){3}|CVE-\d{4}-\d{4,})$/;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_REVIEW_DAYS = 366;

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
    const reviewBy = /^\d{4}-\d{2}-\d{2}$/.test(approval.reviewBy ?? "")
      ? new Date(approval.reviewBy)
      : null;
    if (!reviewBy || Number.isNaN(reviewBy.getTime())) {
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

// --- 3: the audit job runs unconditionally --------------------------------

/** Problems with the audit job in the text of ci.yml. */
export function checkAuditJob(workflow) {
  const problems = [];
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line === `  ${AUDIT_JOB}:`);
  if (start === -1) {
    problems.push(`${WORKFLOW}: the "${AUDIT_JOB}" job is missing.`);
    return problems;
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(
    (line) => /^ {2}\S/.test(line) || /^\S/.test(line),
  );
  const job = end === -1 ? rest : rest.slice(0, end);
  const runs = job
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
  job.forEach((line, index) => {
    if (
      /^\s*(continue-on-error|if)\s*:/.test(line.replace(/^(\s*)-\s*/, "$1"))
    ) {
      problems.push(
        `${WORKFLOW}:${start + index + 2}: "${line.trim()}" is not allowed in the "${AUDIT_JOB}" job; it must always run and fail the build.`,
      );
    }
  });
  return problems;
}

// --- 4: .npmrc leaves the audit alone -------------------------------------

/** Problems with the text of .npmrc, or none when there is none (null). */
export function checkNpmrc(npmrc) {
  const problems = [];
  if (npmrc === null) return problems;
  npmrc.split("\n").forEach((line, index) => {
    if (/^\s*audit(-level)?\s*=/.test(line)) {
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
 * 1 when the policy is violated, 0 otherwise. A file that cannot be read or
 * parsed throws.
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
  const problems = [
    ...checkOverrides(pkg, approvals, utcDay(now)),
    ...checkAuditJob(read(WORKFLOW)),
    ...checkNpmrc(readIfExists(NPMRC)),
  ];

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
