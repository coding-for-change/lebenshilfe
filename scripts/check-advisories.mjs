// The audit gate: judges each high or critical advisory of the lockfile
// against its deadline, so that new risk fails at once and a new advisory on
// a package we already have does not stop every pull request the day it is
// published. The dependency-audit job runs it (ADVISORY_COMMAND in
// check-dependency-policy.mjs), and so does the daily run on main
// (.github/workflows/advisory-deadlines.yml). See "Dependency overrides and
// the audit gate" in AGENTS.md and "Advisories get deadlines; new risk blocks
// at once" in DECISIONS.md.
//
// `npm audit` (AUDIT_ARGS: every dependency type, against the registry, on
// the locked versions) lists the advisories of package-lock.json. Each
// advisory counts once per package it is about. Only the severities in
// DEADLINES.grace count (high and critical); moderate and low never fail.
//
// 1. New risk fails at once. In a pull request, an advisory that the pull
//    request's lockfile has and the base branch's does not (by package and
//    GHSA id): the pull request adds or upgrades a package into an affected
//    version. Both lockfiles are audited now, so an advisory published after
//    the base commit is in both, and not new.
// 2. An existing advisory gets a grace period from its publication in
//    GitHub's advisory database (GET /advisories/{ghsa_id}): 14 days for
//    high, 3 for critical (DEADLINES.grace). Publication is `published_at`,
//    or `github_reviewed_at` when later: npm audit reports only reviewed
//    advisories, so that is the day it could first fail here. During the
//    grace period the check passes with a warning (a ::warning:: line and the
//    job summary); after it, it fails. Outside a pull request (a push to
//    main, the daily run) every advisory is an existing one.
// 3. An acceptance in .github/accepted-advisories.json passes an advisory for
//    the packages it names, new or existing. Each entry needs `package` or
//    `packages`, a `reason`, `approvedBy` (@login), `approvedOn` and
//    `expires`, at most DEADLINES.acceptanceDays (90) after `approvedOn`. An
//    entry that is malformed or expired fails. So does an obsolete one (the
//    advisory no longer appears for a package it names), when the pull
//    request made it obsolete or added the entry, and always outside a pull
//    request; otherwise (the advisory database changed, not the pull
//    request) it warns, so that it does not stop unrelated pull requests.
// 4. Each npm override, each inner key separately, must still be needed:
//    without it (npm install --package-lock-only --ignore-scripts on a copy:
//    registry metadata only, no install scripts), npm must resolve a high or
//    critical advisory that the lockfile does not have now. An override that
//    is no longer needed fails at once when the pull request made it so (it
//    was needed on the base branch, or it is new), or when removing it
//    changes nothing in the lockfile. Otherwise the fix came from upstream:
//    the override gets DEADLINES.overrideGraceDays (14) from the release of
//    the newest package version that npm would install without it (the
//    registry's `time`), with a warning until then.
// 5. In a pull request, DEADLINES may only get stricter than in the base
//    branch's copy of this check: shorter periods, more severities. A
//    looser one needs a deliberate change to this comparison, approved by
//    the code owner (AGENTS.md, section 7).
//
// Whatever it cannot find out (npm audit or npm install fails, GitHub's
// advisory database or the registry cannot be reached, the base cannot be
// compared with) fails the check, with exit code 2: it never passes without
// having checked.
//
//   node scripts/check-advisories.mjs [--base <git ref>]
//
// Without --base, the base is origin/$GITHUB_BASE_REF in a pull request run;
// with neither, every advisory is an existing one. GITHUB_TOKEN, when set,
// authenticates the requests to GitHub's advisory database (the job's token
// in CI; unauthenticated requests have a low rate limit).
//
// The rules are pure functions (tested in check-advisories.test.mjs with made
// up audits, dates and registry times); main() gathers the facts through
// `world` (realWorld()) and reports.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  baseOf,
  dateOf,
  exportsAtCommit,
  git,
  UsageError,
  utcDay,
} from "./check-dependency-policy.mjs";

export const SELF = "scripts/check-advisories.mjs";
export const PACKAGE_JSON = "package.json";
export const LOCKFILE = "package-lock.json";
export const ACCEPTANCES = ".github/accepted-advisories.json";
export const OVERRIDE_RECORDS = ".github/dependency-overrides.json";

// The model. Later copies of this check read it, when it is on their base
// branch, through the name DEADLINES (checkDeadlines()): keep it, as JSON
// values.
export const DEADLINES = {
  // Days from an advisory's publication until it fails, by severity. A
  // severity not listed never fails.
  grace: { high: 14, critical: 3 },
  // An acceptance lasts at most this many days after its approval.
  acceptanceDays: 90,
  // Days from the release of a fix until an override it makes unnecessary
  // fails.
  overrideGraceDays: 14,
};
/** An acceptance that expires within this many days prints a warning. */
export const ACCEPTANCE_WARN_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** npm's severities, from the least to the most severe. */
export const SEVERITIES = ["info", "low", "moderate", "high", "critical"];

// The command line wins over .npmrc files and NPM_CONFIG_* variables, so these
// flags hold whatever npm finds there (the repository may not have an .npmrc,
// and the workflow's `env:` is frozen; this is a second layer):
// - `--include` wins over `omit`, `production` and `only`: the dev, optional
//   and peer dependencies count too. The production image ships them all.
// - `--offline=false`: with `offline=true`, npm audit never asks the registry
//   and reports no findings.
// - `--package-lock=true`: with `package-lock=false`, npm audit checks the
//   versions a fresh install would pick instead of the locked ones, which
//   `npm ci` and the Docker image use.
const INCLUDE = [
  "--include=dev",
  "--include=optional",
  "--include=peer",
  "--offline=false",
  "--package-lock=true",
];
export const AUDIT_ARGS = ["audit", "--json", ...INCLUDE];
// Re-resolves the lockfile from registry metadata only: no node_modules, no
// install scripts, no audit of its own.
export const RESOLVE_ARGS = [
  "install",
  "--package-lock-only",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  ...INCLUDE,
];

const GHSA_ID = /^GHSA(-[0-9a-z]{4}){3}$/;
const GHSA_URL = /\/(GHSA(?:-[0-9a-z]{4}){3})$/;
const LOGIN = /^@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ACCEPTANCE_KEYS = new Set([
  "package",
  "packages",
  "reason",
  "approvedBy",
  "approvedOn",
  "expires",
]);

/** Something this check could not find out; it fails with exit code 2. */
export class CheckError extends Error {}

// --- Reading the audit ------------------------------------------------------

/** The key of an advisory on a package. */
export const findingKey = (pkg, id) => `${pkg} ${id}`;

/**
 * The advisories of an `npm audit --json` report, as a Map from findingKey()
 * to { package, id, severity }: one per advisory and the package it is
 * about. A package that npm flags only because it depends on a flagged one
 * (a `via` that names a package) adds nothing of its own. Throws a
 * CheckError for anything else than a readable report (npm failed, another
 * report version, an advisory without a GHSA id or with an unknown
 * severity): the check cannot judge what it cannot read.
 */
export function findingsOf(report) {
  if (report?.error) {
    throw new CheckError(
      `npm audit failed: ${report.error.summary || report.error.code || JSON.stringify(report.error)}`,
    );
  }
  if (
    report?.auditReportVersion !== 2 ||
    typeof report.vulnerabilities !== "object" ||
    report.vulnerabilities === null
  ) {
    throw new CheckError(
      "npm audit gave no report this check can read (auditReportVersion 2 with vulnerabilities).",
    );
  }
  const findings = new Map();
  for (const vulnerability of Object.values(report.vulnerabilities)) {
    for (const via of vulnerability?.via ?? []) {
      if (typeof via !== "object" || via === null) continue;
      const id = GHSA_URL.exec(via.url ?? "")?.[1];
      if (id === undefined || typeof via.name !== "string") {
        throw new CheckError(
          `npm audit lists an advisory without a package or a GHSA id (${JSON.stringify(via.url ?? via.source ?? null)}), so this check cannot date or accept it.`,
        );
      }
      if (!SEVERITIES.includes(via.severity)) {
        throw new CheckError(
          `npm audit gives ${id} on ${via.name} the unknown severity ${JSON.stringify(via.severity)}.`,
        );
      }
      const key = findingKey(via.name, id);
      const known = findings.get(key);
      if (
        known === undefined ||
        SEVERITIES.indexOf(via.severity) > SEVERITIES.indexOf(known.severity)
      ) {
        findings.set(key, { package: via.name, id, severity: via.severity });
      }
    }
  }
  return findings;
}

/** The findings that can fail (a severity in DEADLINES.grace), sorted. */
export function counted(findings, deadlines = DEADLINES) {
  return [...findings.values()]
    .filter((finding) => Object.hasOwn(deadlines.grace, finding.severity))
    .sort(
      (a, b) => a.package.localeCompare(b.package) || a.id.localeCompare(b.id),
    );
}

/**
 * When npm audit could first report the advisory `advisory` (GitHub's
 * /advisories/{ghsa_id} answer): `published_at`, or `github_reviewed_at`
 * when later. Throws a CheckError without a readable `published_at`.
 */
export function publishedOf(advisory) {
  const times = [advisory?.published_at, advisory?.github_reviewed_at];
  const dates = times
    .filter((time) => typeof time === "string")
    .map((time) => new Date(time));
  if (
    typeof times[0] !== "string" ||
    dates.some((date) => Number.isNaN(date.getTime()))
  ) {
    throw new CheckError(
      `GitHub's advisory database gives ${advisory?.ghsa_id ?? "an advisory"} no publication date this check can read.`,
    );
  }
  return new Date(Math.max(...dates.map((date) => date.getTime())));
}

/** A point in time for a message: `YYYY-MM-DD HH:MM UTC`. */
export const formatTime = (date) =>
  `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;

// --- 3: acceptances -----------------------------------------------------------

/** The acceptances (the "advisories" object) of the file's text, or {} without the file (null). */
export function acceptancesOf(text) {
  if (text === null) return {};
  let file;
  try {
    file = JSON.parse(text);
  } catch (e) {
    throw new CheckError(`${ACCEPTANCES} is not valid JSON (${e.message}).`);
  }
  const advisories = file?.advisories ?? {};
  if (typeof advisories !== "object" || Array.isArray(advisories)) {
    throw new CheckError(`${ACCEPTANCES}: "advisories" must be an object.`);
  }
  return advisories;
}

/** The packages an acceptance names, or null when it names none correctly. */
export function packagesOf(entry) {
  const name = (value) => typeof value === "string" && value.trim() !== "";
  const hasOne = Object.hasOwn(entry, "package");
  const hasMany = Object.hasOwn(entry, "packages");
  if (hasOne === hasMany) return null;
  if (hasOne) return name(entry.package) ? [entry.package] : null;
  const list = entry.packages;
  return Array.isArray(list) &&
    list.length > 0 &&
    list.every(name) &&
    new Set(list).size === list.length
    ? list
    : null;
}

/**
 * Problems and warnings of the acceptances on the day `today` (utcDay()),
 * and the ids of those that accept (well-formed and not expired). An
 * acceptance is valid through the day `expires`.
 */
export function checkAcceptances(acceptances, today, deadlines = DEADLINES) {
  const problems = [];
  const warnings = [];
  const valid = new Set();
  for (const [id, entry] of Object.entries(acceptances)) {
    const where = `${ACCEPTANCES}: "${id}"`;
    if (!GHSA_ID.test(id)) {
      problems.push(`${where} is no GHSA id (GHSA-xxxx-xxxx-xxxx).`);
      continue;
    }
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      problems.push(`${where} must be an object.`);
      continue;
    }
    const own = [];
    const unknown = Object.keys(entry).filter(
      (key) => !ACCEPTANCE_KEYS.has(key),
    );
    if (unknown.length > 0) {
      own.push(
        `${where} has unknown keys (${unknown.join(", ")}); it may only have ${[...ACCEPTANCE_KEYS].join(", ")}.`,
      );
    }
    if (packagesOf(entry) === null) {
      own.push(
        `${where} must name its package in "package", or its packages in "packages" (a list without repeats), not both.`,
      );
    }
    if (typeof entry.reason !== "string" || entry.reason.trim().length < 20) {
      own.push(
        `${where}: "reason" must say in at least a sentence why the advisory does not hurt us.`,
      );
    }
    if (typeof entry.approvedBy !== "string" || !LOGIN.test(entry.approvedBy)) {
      own.push(
        `${where}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
      );
    }
    const approvedOn = dateOf(entry.approvedOn);
    const expires = dateOf(entry.expires);
    if (approvedOn === null) {
      own.push(`${where}: "approvedOn" must be a date (YYYY-MM-DD).`);
    } else if (approvedOn > today) {
      own.push(`${where}: "approvedOn" ${entry.approvedOn} is in the future.`);
    }
    if (expires === null) {
      own.push(`${where}: "expires" must be a date (YYYY-MM-DD).`);
    } else if (approvedOn !== null) {
      const days = Math.round((expires - approvedOn) / DAY_MS);
      if (days <= 0) {
        own.push(`${where}: "expires" must come after "approvedOn".`);
      } else if (days > deadlines.acceptanceDays) {
        own.push(
          `${where}: "expires" may be at most ${deadlines.acceptanceDays} days after "approvedOn" (${entry.approvedOn}); it is ${days}.`,
        );
      }
    }
    if (own.length === 0 && expires < today) {
      own.push(
        `${where} expired on ${entry.expires}: fix the advisory (upgrade, replace or remove the package), or ask the developer to renew the acceptance.`,
      );
    }
    problems.push(...own);
    if (own.length > 0) continue;
    valid.add(id);
    const days = Math.round((expires - today) / DAY_MS);
    if (days <= ACCEPTANCE_WARN_DAYS) {
      warnings.push(
        `${where} expires on ${entry.expires} (${days === 0 ? "today" : `in ${days} day${days === 1 ? "" : "s"}`}); after that the advisory fails like any other. Fix it, or ask the developer to renew the acceptance.`,
      );
    }
  }
  return { problems, warnings, valid };
}

/** Whether a valid acceptance (checkAcceptances().valid) covers `finding`. */
export function isAccepted(finding, acceptances, valid) {
  return (
    valid.has(finding.id) &&
    packagesOf(acceptances[finding.id]).includes(finding.package)
  );
}

/**
 * Problems and warnings for valid acceptances that no longer accept
 * anything: a package they name has no counted advisory of their id in
 * `head` (findingsOf()). It fails when the pull request made it obsolete
 * (`base`, the base branch's findings, had it) or added or changed the
 * entry (`baseAcceptances`), and always without a base (null); otherwise it
 * warns: the advisory database changed, not the pull request.
 */
export function obsoleteAcceptances({
  acceptances,
  valid,
  head,
  base,
  baseAcceptances,
  deadlines = DEADLINES,
}) {
  const problems = [];
  const warnings = [];
  const counts = (findings, pkg, id) => {
    const finding = findings.get(findingKey(pkg, id));
    return (
      finding !== undefined && Object.hasOwn(deadlines.grace, finding.severity)
    );
  };
  for (const id of valid) {
    const gone = packagesOf(acceptances[id]).filter(
      (pkg) => !counts(head, pkg, id),
    );
    if (gone.length === 0) continue;
    const text = `${ACCEPTANCES}: "${id}" is no longer needed: the lockfile has no high or critical ${id} for ${gone.join(", ")}. Remove ${gone.length === 1 && packagesOf(acceptances[id]).length === 1 ? "the entry" : "those packages from the entry, or the entry"}; git keeps its history.`;
    const causedHere =
      base === null ||
      !isDeepStrictEqual(acceptances[id], baseAcceptances?.[id]) ||
      gone.some((pkg) => counts(base, pkg, id));
    if (causedHere) {
      problems.push(text);
    } else {
      warnings.push(
        `${text} The advisory database changed, not this pull request, so it only warns here; it fails on main.`,
      );
    }
  }
  return { problems, warnings };
}

// --- 1 and 2: new and existing advisories --------------------------------------

/**
 * Sorts the counted findings of `head`: "accepted" (a valid acceptance
 * covers it), "new" (`base`, the base branch's findings, does not have it)
 * or "existing" (it does, or there is no base: null). Returns
 * [{ finding, status }].
 */
export function classify({
  head,
  base,
  acceptances,
  valid,
  deadlines = DEADLINES,
}) {
  return counted(head, deadlines).map((finding) => ({
    finding,
    status: isAccepted(finding, acceptances, valid)
      ? "accepted"
      : base !== null && !base.has(findingKey(finding.package, finding.id))
        ? "new"
        : "existing",
  }));
}

/**
 * The verdict on each classified finding (classify()) at `now`, with the
 * publication of each existing advisory in `published` (a Map from GHSA id
 * to a Date, see publishedOf()): { problems, warnings, rows }, `rows` for
 * the job summary ({ package, id, severity, state }).
 */
export function judgeFindings({
  classified,
  published,
  acceptances,
  now,
  deadlines = DEADLINES,
}) {
  const problems = [];
  const warnings = [];
  const rows = [];
  for (const { finding, status } of classified) {
    const { package: pkg, id, severity } = finding;
    const name = `${pkg}: ${id} (${severity})`;
    const row = (state) => rows.push({ package: pkg, id, severity, state });
    if (status === "accepted") {
      row(`accepted until ${acceptances[id].expires}`);
      continue;
    }
    if (status === "new") {
      row("new in this pull request: fails");
      problems.push(
        `${name} is new: the base branch's lockfile does not have it, and new risk fails at once. Upgrade, replace or remove the package; if the advisory does not hurt us, ask the developer for an acceptance in ${ACCEPTANCES}.`,
      );
      continue;
    }
    const since = published.get(id);
    if (!(since instanceof Date)) {
      throw new CheckError(`No publication date for ${id}.`);
    }
    const days = deadlines.grace[severity];
    const deadline = new Date(since.getTime() + days * DAY_MS);
    if (now < deadline) {
      row(`fails from ${formatTime(deadline)}`);
      warnings.push(
        `${name}, published ${formatTime(since)}: fails from ${formatTime(deadline)} (${days} days for ${severity}) unless it is fixed, accepted or overridden. Upgrade, replace or remove the package; an accepted advisory needs the developer's yes.`,
      );
    } else {
      row(`grace period ended ${formatTime(deadline)}: fails`);
      problems.push(
        `${name}, published ${formatTime(since)}: its ${days}-day grace period ended ${formatTime(deadline)}. Upgrade, replace or remove the package; if the advisory does not hurt us, ask the developer for an acceptance in ${ACCEPTANCES}.`,
      );
    }
  }
  return { problems, warnings, rows };
}

// --- 4: overrides ---------------------------------------------------------------

/** The package an override key names: `x`, `@scope/x`, also with `@<range>`. */
export const packageOfKey = (key) => key.replace(/(.)@.*$/, "$1");

/**
 * Each value of package.json's `overrides` that pins a version, as
 * { path (the keys down to it), name (for messages), package (the package
 * it pins) }; a "." key pins the package of the object it is in.
 */
export function overrideLeaves(overrides, path = []) {
  const leaves = [];
  for (const [key, value] of Object.entries(overrides ?? {})) {
    const here = [...path, key];
    if (typeof value === "object" && value !== null) {
      leaves.push(...overrideLeaves(value, here));
    } else {
      leaves.push({
        path: here,
        name: here.join(" > "),
        package: packageOfKey(key === "." ? (path.at(-1) ?? key) : key),
      });
    }
  }
  return leaves;
}

/** Whether `overrides` has the leaf at `path`. */
export function hasLeaf(overrides, path) {
  let node = overrides;
  for (const key of path) {
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, key))
      return false;
    node = node[key];
  }
  return typeof node !== "object" || node === null;
}

/**
 * A copy of the parsed package.json `pkg` without the override at `path`:
 * objects it leaves empty go too, and `overrides` when nothing is left.
 */
export function withoutOverride(pkg, path) {
  const copy = structuredClone(pkg);
  const chain = [copy.overrides];
  for (const key of path.slice(0, -1)) chain.push(chain.at(-1)[key]);
  delete chain.at(-1)[path.at(-1)];
  for (let i = chain.length - 1; i > 0; i--) {
    if (Object.keys(chain[i]).length > 0) break;
    delete chain[i - 1][path[i - 1]];
  }
  if (Object.keys(copy.overrides).length === 0) delete copy.overrides;
  return copy;
}

/**
 * The package versions that the parsed lockfile `after` has and `before`
 * does not, as sorted [{ name, version }]: what npm would install instead.
 */
export function addedVersions(before, after) {
  const versions = (lock) =>
    new Set(
      Object.entries(lock?.packages ?? {})
        .filter(([path, entry]) => path !== "" && !entry.link && entry.version)
        .map(([path, entry]) => {
          const name =
            entry.name ??
            path.slice(
              path.lastIndexOf("node_modules/") + "node_modules/".length,
            );
          return `${name}@${entry.version}`;
        }),
    );
  const had = versions(before);
  return [...versions(after)]
    .filter((each) => !had.has(each))
    .sort()
    .map((each) => {
      const at = each.lastIndexOf("@");
      return { name: each.slice(0, at), version: each.slice(at + 1) };
    });
}

/**
 * Whether an override is still needed: the findings without it (`without`)
 * have a counted advisory (by package and id) that the findings with it
 * (`with_`) do not count. So the check never asks to remove an override
 * whose removal would bring back a high or critical advisory, on any
 * package.
 */
export function stillNeeded(with_, without, deadlines = DEADLINES) {
  const now = new Set(
    counted(with_, deadlines).map(({ package: pkg, id }) =>
      findingKey(pkg, id),
    ),
  );
  return counted(without, deadlines).some(
    (finding) => !now.has(findingKey(finding.package, finding.id)),
  );
}

/**
 * The verdict on an override (overrideLeaves()) that is no longer needed on
 * this lockfile: { problem } or { warning }. `onBase`: "needed" (on the base
 * branch it still was), "absent" (the base branch has no such override),
 * "obsolete" (it was not needed there either) or null (no base, or the same
 * package.json and lockfile). `added`: what npm would install without it
 * (addedVersions()), each with `published`, its release (a Date).
 */
export function judgeObsoleteOverride({
  leaf,
  onBase,
  added,
  now,
  deadlines = DEADLINES,
}) {
  const what = `override "${leaf.name}" in ${PACKAGE_JSON} is no longer needed: without it, npm resolves no high or critical advisory that the lockfile does not have now.`;
  const remove = `Remove it and its record in ${OVERRIDE_RECORDS}; git keeps their history.`;
  if (onBase === "needed") {
    return {
      problem: `${what} On the base branch it was still needed, so this pull request made it unnecessary. ${remove}`,
    };
  }
  if (onBase === "absent") {
    return {
      problem: `${what} The base branch has no such override, so this pull request adds one that is not needed. ${remove}`,
    };
  }
  if (added.length === 0) {
    return {
      problem: `${what} Removing it changes nothing in the lockfile. ${remove}`,
    };
  }
  const newest = added.reduce((a, b) => (b.published > a.published ? b : a));
  const deadline = new Date(
    newest.published.getTime() + deadlines.overrideGraceDays * DAY_MS,
  );
  const list = added
    .map(({ name, version }) => `${name}@${version}`)
    .join(", ");
  const instead = `Without it, npm installs ${list}; the newest, ${newest.name}@${newest.version}, was released ${formatTime(newest.published)}.`;
  return now < deadline
    ? {
        warning: `${what} ${instead} ${remove} From ${formatTime(deadline)} this check fails.`,
      }
    : {
        problem: `${what} ${instead} Its ${deadlines.overrideGraceDays}-day grace period ended ${formatTime(deadline)}. ${remove}`,
      };
}

// --- 5: the model against the base branch's --------------------------------------

/**
 * Problems with `current` (DEADLINES) against `base`, the DEADLINES of the
 * base branch's copy of this check (`where` names the base): every period
 * the same or shorter, every severity of the base still there, more
 * severities fine.
 */
export function checkDeadlines(current, base, where) {
  if (base === null || typeof base !== "object") {
    return [
      `${SELF} on ${where} has no DEADLINES to compare this copy's with, so this check cannot tell whether they got looser.`,
    ];
  }
  const problems = [];
  const floor = (what, now, was) => {
    if (!(Number.isFinite(now) && now >= 0 && now <= was)) {
      problems.push(
        `${SELF}: ${what} is ${now === undefined ? "gone" : JSON.stringify(now)}, but ${was} on ${where}. The deadlines may only get shorter (AGENTS.md, section 7); a looser one needs a deliberate change to this comparison, approved by the code owner.`,
      );
    }
  };
  for (const [severity, days] of Object.entries(base.grace ?? {})) {
    floor(`the grace period for ${severity}`, current.grace?.[severity], days);
  }
  floor("the longest acceptance", current.acceptanceDays, base.acceptanceDays);
  floor(
    "the grace period of an override that is no longer needed",
    current.overrideGraceDays,
    base.overrideGraceDays,
  );
  return problems;
}

// --- The world: npm, git, GitHub --------------------------------------------------

/**
 * Runs npm with `args` in `cwd`: { status, stdout, stderr }. Throws a
 * CheckError when npm cannot be started or times out.
 */
export function runNpm(args, cwd, { spawn = spawnSync } = {}) {
  const result = spawn("npm", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: 300_000,
  });
  if (result.error) {
    throw new CheckError(
      `npm ${args[0]} could not run: ${result.error.message}`,
    );
  }
  return result;
}

/** The last lines of npm's error output, for a message. */
const tail = (text) =>
  String(text ?? "")
    .trim()
    .split("\n")
    .slice(-5)
    .join("\n");

/** The findings of `npm audit` in `dir` (findingsOf()). */
export function auditIn(dir, options) {
  const result = runNpm(AUDIT_ARGS, dir, options);
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    throw new CheckError(
      `npm audit gave no JSON (exit ${result.status}): ${tail(result.stderr) || "no output"}`,
    );
  }
  return findingsOf(report);
}

/** Re-resolves the lockfile in `dir` (RESOLVE_ARGS) and returns it, parsed. */
export function resolveIn(dir, options) {
  const result = runNpm(RESOLVE_ARGS, dir, options);
  if (result.status !== 0) {
    throw new CheckError(
      `npm could not re-resolve the lockfile without an override (exit ${result.status}): ${tail(result.stderr) || "no output"}`,
    );
  }
  return JSON.parse(readFileSync(join(dir, LOCKFILE), "utf8"));
}

/** When `name@version` was released, from the registry's `time` (npm view). */
export function releaseTime(name, version, options) {
  const result = runNpm(["view", name, "time", "--json"], tmpdir(), options);
  let time;
  try {
    time = JSON.parse(result.stdout);
  } catch {
    time = null;
  }
  const date = new Date(time?.[version] ?? Number.NaN);
  if (result.status !== 0 || Number.isNaN(date.getTime())) {
    throw new CheckError(
      `The registry gives no release time for ${name}@${version} (npm view, exit ${result.status}): ${tail(result.stderr) || "no output"}`,
    );
  }
  return date;
}

/**
 * The advisory `id` from GitHub's advisory database, with `token` when
 * given. Throws a CheckError when it cannot be reached or answers with an
 * error: the check does not pass without the date.
 */
export async function fetchAdvisory(id, { token, fetch = globalThis.fetch }) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "advisory-deadline-check",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(`https://api.github.com/advisories/${id}`, {
      headers,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new CheckError(
      `GitHub's advisory database could not be reached for ${id} (${e.message}).`,
    );
  }
  if (!response.ok) {
    const limited = response.status === 403 || response.status === 429;
    throw new CheckError(
      `GitHub's advisory database answered ${response.status} for ${id}${limited ? `: probably its rate limit${token ? "" : "; set GITHUB_TOKEN"}` : ""}.`,
    );
  }
  try {
    return await response.json();
  } catch (e) {
    throw new CheckError(
      `GitHub's advisory database gave no JSON for ${id} (${e.message}).`,
    );
  }
}

/** Writes `files` ({ name: text }) into a temporary folder, runs `task` there, and removes it. */
export function inTemporaryFolder(files, task) {
  const dir = mkdtempSync(join(tmpdir(), "advisories-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
    }
    return task(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The facts main() needs, from npm, the registry and GitHub. Each takes a
 * package.json and a lockfile as text, and audits or re-resolves a copy of
 * them in a temporary folder, never the checkout.
 */
export function realWorld(env, { spawn = spawnSync, fetch } = {}) {
  const times = new Map();
  return {
    audit: ({ pkg, lock }) =>
      inTemporaryFolder({ [PACKAGE_JSON]: pkg, [LOCKFILE]: lock }, (dir) =>
        auditIn(dir, { spawn }),
      ),
    resolve: ({ pkg, lock }) =>
      inTemporaryFolder({ [PACKAGE_JSON]: pkg, [LOCKFILE]: lock }, (dir) => {
        const lockfile = resolveIn(dir, { spawn });
        return { lockfile, findings: auditIn(dir, { spawn }) };
      }),
    advisory: (id) => fetchAdvisory(id, { token: env.GITHUB_TOKEN, fetch }),
    released: (name, version) => {
      const key = `${name}@${version}`;
      if (!times.has(key))
        times.set(key, releaseTime(name, version, { spawn }));
      return times.get(key);
    },
  };
}

// --- main ---------------------------------------------------------------------

/** The base branch's side: its files and model at the merge base with HEAD, or null. */
function baseSide(cwd, base) {
  let root;
  let mergeBase;
  try {
    root = git(["rev-parse", "--show-toplevel"], cwd).trim();
    mergeBase = git(["merge-base", base, "HEAD"], root).trim();
  } catch (e) {
    throw new CheckError(
      `Could not compare with ${base}. Is the base fetched, with enough history for a merge base (fetch-depth: 0)?\n${String(e.stderr ?? e.message).trim()}`,
    );
  }
  const show = (path) => {
    try {
      git(["cat-file", "-e", `${mergeBase}:${path}`], root);
    } catch {
      return null;
    }
    return git(["show", `${mergeBase}:${path}`], root);
  };
  let model;
  try {
    model = exportsAtCommit({
      root,
      ref: mergeBase,
      entry: "check-advisories.mjs",
      files: ["check-dependency-policy.mjs"],
      names: ["DEADLINES"],
    });
  } catch (e) {
    throw new CheckError(e.message);
  }
  return {
    ref: base,
    mergeBase,
    pkg: show(PACKAGE_JSON),
    lock: show(LOCKFILE),
    acceptances: show(ACCEPTANCES),
    hasCheck: model !== null,
    deadlines: model?.DEADLINES ?? null,
  };
}

/** The job summary, as Markdown. */
export function summaryOf({ rows, overrides, problems, warnings, note }) {
  const lines = ["## Dependency advisories", "", note, ""];
  if (rows.length === 0) {
    lines.push("No high or critical advisory in the lockfile.", "");
  } else {
    lines.push(
      "| Package | Advisory | Severity | State |",
      "| --- | --- | --- | --- |",
    );
    for (const row of rows) {
      lines.push(
        `| ${row.package} | [${row.id}](https://github.com/advisories/${row.id}) | ${row.severity} | ${row.state} |`,
      );
    }
    lines.push("");
  }
  if (overrides.length > 0) {
    lines.push("| npm override | State |", "| --- | --- |");
    for (const { name, state } of overrides)
      lines.push(`| ${name} | ${state} |`);
    lines.push("");
  }
  for (const [title, list] of [
    ["Fails", problems],
    ["Warnings", warnings],
  ]) {
    if (list.length === 0) continue;
    lines.push(`### ${title}`, "", ...list.map((item) => `- ${item}`), "");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Checks the repository at `cwd`, prints the result and returns the exit
 * code: 1 when an advisory, acceptance or override fails, 2 on bad
 * arguments or when something could not be found out, 0 otherwise
 * (warnings included). `world`: realWorld() unless a test gives another.
 */
export async function main({
  cwd = ".",
  now = new Date(),
  log = console.log,
  error = console.error,
  argv = [],
  env = process.env,
  world = realWorld(env),
} = {}) {
  let baseRef;
  try {
    baseRef = baseOf(argv, env);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    error(`${e.message}\n`);
    error(
      "Usage: node scripts/check-advisories.mjs [--base <git ref>] (in a pull request run the base is origin/$GITHUB_BASE_REF)",
    );
    return 2;
  }
  try {
    return await check({ cwd, now, log, error, env, world, baseRef });
  } catch (e) {
    if (!(e instanceof CheckError)) throw e;
    error(`Advisory check: could not check. ${e.message}`);
    error(
      "\nThe check fails rather than pass without knowing. If a service was unreachable, run the job again.",
    );
    return 2;
  }
}

async function check({ cwd, now, log, error, env, world, baseRef }) {
  const read = (file) =>
    existsSync(join(cwd, file)) ? readFileSync(join(cwd, file), "utf8") : null;
  const pkgText = read(PACKAGE_JSON);
  const lockText = read(LOCKFILE);
  if (pkgText === null || lockText === null) {
    throw new CheckError(`${PACKAGE_JSON} and ${LOCKFILE} are needed.`);
  }
  const pkg = JSON.parse(pkgText);
  const acceptances = acceptancesOf(read(ACCEPTANCES));
  const today = utcDay(now);

  const base = baseRef === null ? null : baseSide(cwd, baseRef);
  const sameDeps =
    base !== null && base.pkg === pkgText && base.lock === lockText;
  const problems = [];
  const warnings = [];
  let note =
    "No base branch: every advisory counts as an existing one (outside a pull request).";
  if (base !== null) {
    note = `Compared with the lockfile on ${base.ref} (merge base ${base.mergeBase.slice(0, 7)}).`;
    if (!base.hasCheck) {
      note += ` ${base.ref} has no ${SELF} yet, so its deadlines are not compared.`;
    } else {
      problems.push(...checkDeadlines(DEADLINES, base.deadlines, base.ref));
    }
  }

  const head = world.audit({ pkg: pkgText, lock: lockText });
  const baseFindings =
    base === null
      ? null
      : sameDeps
        ? head
        : base.lock === null || base.pkg === null
          ? new Map()
          : world.audit({ pkg: base.pkg, lock: base.lock });

  // 3: acceptances.
  const accepted = checkAcceptances(acceptances, today);
  problems.push(...accepted.problems);
  warnings.push(...accepted.warnings);
  const obsolete = obsoleteAcceptances({
    acceptances,
    valid: accepted.valid,
    head,
    base: baseFindings,
    baseAcceptances: base === null ? null : acceptancesOf(base.acceptances),
  });
  problems.push(...obsolete.problems);
  warnings.push(...obsolete.warnings);

  // 1 and 2: new and existing advisories.
  const classified = classify({
    head,
    base: baseFindings,
    acceptances,
    valid: accepted.valid,
  });
  const ids = [
    ...new Set(
      classified
        .filter(({ status }) => status === "existing")
        .map(({ finding }) => finding.id),
    ),
  ];
  const published = new Map(
    await Promise.all(
      ids.map(async (id) => [id, publishedOf(await world.advisory(id))]),
    ),
  );
  const judged = judgeFindings({ classified, published, acceptances, now });
  problems.push(...judged.problems);
  warnings.push(...judged.warnings);

  // 4: overrides.
  const lock = JSON.parse(lockText);
  const basePkg =
    base?.pkg != null && base.lock !== null ? JSON.parse(base.pkg) : null;
  const overrides = [];
  for (const leaf of overrideLeaves(pkg.overrides)) {
    const without = world.resolve({
      pkg: `${JSON.stringify(withoutOverride(pkg, leaf.path), null, 2)}\n`,
      lock: lockText,
    });
    if (stillNeeded(head, without.findings)) {
      overrides.push({ name: leaf.name, state: "still needed" });
      continue;
    }
    let onBase = null;
    if (base !== null && !sameDeps) {
      if (basePkg === null || !hasLeaf(basePkg.overrides, leaf.path)) {
        onBase = "absent";
      } else {
        const atBase = world.resolve({
          pkg: `${JSON.stringify(withoutOverride(basePkg, leaf.path), null, 2)}\n`,
          lock: base.lock,
        });
        onBase = stillNeeded(baseFindings, atBase.findings)
          ? "needed"
          : "obsolete";
      }
    }
    const added =
      onBase === "needed" || onBase === "absent"
        ? []
        : addedVersions(lock, without.lockfile).map((each) => ({
            ...each,
            published: world.released(each.name, each.version),
          }));
    const verdict = judgeObsoleteOverride({ leaf, onBase, added, now });
    if (verdict.problem) {
      problems.push(verdict.problem);
      overrides.push({ name: leaf.name, state: "no longer needed: fails" });
    } else {
      warnings.push(verdict.warning);
      overrides.push({ name: leaf.name, state: "no longer needed: warns" });
    }
  }

  // Report.
  for (const row of judged.rows) {
    log(
      `Advisory check: ${row.package} ${row.id} (${row.severity}): ${row.state}.`,
    );
  }
  for (const { name, state } of overrides) {
    log(`Advisory check: npm override "${name}": ${state}.`);
  }
  for (const warning of warnings) {
    log(`::warning file=${LOCKFILE}::Advisory check: ${warning}`);
  }
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      summaryOf({ rows: judged.rows, overrides, problems, warnings, note }),
    );
  }
  if (problems.length > 0) {
    error("Advisory check failed:\n");
    for (const problem of problems) error(`  - ${problem}`);
    error(
      '\nSee "Dependency overrides and the audit gate" in AGENTS.md: fix the cause (upgrade, replace or remove the package); an acceptance or an override needs the developer\'s yes.',
    );
    log(note);
    return 1;
  }
  const count = counted(head).length;
  log(
    `Advisory check: ${count === 0 ? "no high or critical advisory" : `${count} high or critical advisor${count === 1 ? "y" : "ies"}, none failing yet`}; ${overrides.length === 0 ? "no npm overrides" : `${overrides.length} npm override${overrides.length === 1 ? "" : "s"} checked`}.`,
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
