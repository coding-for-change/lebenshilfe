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
// Changing this script, the approval list or the workflow is a decision for a
// person: see "Dependency overrides and the audit gate" in AGENTS.md.
import { existsSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const PACKAGE_JSON = "package.json";
const APPROVALS = ".github/dependency-overrides.json";
const WORKFLOW = ".github/workflows/ci.yml";
const NPMRC = ".npmrc";
const AUDIT_JOB = "dependency-audit";
const REQUIRED_RUNS = [
  "npm audit --audit-level=high",
  "node scripts/check-dependency-policy.mjs",
];
const ADVISORY_ID = /^(GHSA(-[0-9a-z]{4}){3}|CVE-\d{4}-\d{4,})$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_REVIEW_DAYS = 366;

const problems = [];
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// --- 1 and 2: overrides against their approvals ---------------------------
const pkg = readJson(PACKAGE_JSON);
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

const approvals = existsSync(APPROVALS)
  ? (readJson(APPROVALS).overrides ?? {})
  : {};
const today = new Date(new Date().toISOString().slice(0, 10));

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

// --- 3: the audit job runs unconditionally --------------------------------
const lines = readFileSync(WORKFLOW, "utf8").split("\n");
const start = lines.findIndex((line) => line === `  ${AUDIT_JOB}:`);
if (start === -1) {
  problems.push(`${WORKFLOW}: the "${AUDIT_JOB}" job is missing.`);
} else {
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
}

// --- 4: .npmrc leaves the audit alone -------------------------------------
if (existsSync(NPMRC)) {
  readFileSync(NPMRC, "utf8")
    .split("\n")
    .forEach((line, index) => {
      if (/^\s*audit(-level)?\s*=/.test(line)) {
        problems.push(
          `${NPMRC}:${index + 1}: "${line.trim()}" would change the audit; remove it.`,
        );
      }
    });
}

if (problems.length > 0) {
  console.error("Dependency policy violations:\n");
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    '\nSee "Dependency overrides and the audit gate" in AGENTS.md: fix the cause (upgrade, replace or remove the package); an override needs a person\'s approval.',
  );
  process.exit(1);
}
const count = Object.keys(overrides).length;
console.log(
  `Dependency policy: ${count} override${count === 1 ? "" : "s"}, all approved; the audit job runs unconditionally.`,
);
