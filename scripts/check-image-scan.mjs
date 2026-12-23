// Judges what Trivy found in the container image, so that the scan fails on
// what we can fix and should have fixed by now, and only reports what waits
// for someone else. The composite action .github/actions/image-check runs it
// in ci.yml's "Docker Image Build" job, on every pull request and every push
// to main, and in .github/workflows/image.yml, every week on main and by
// hand. See "The container image is scanned on every pull request and every
// week" in docs-internal/DECISIONS.md.
//
//   node scripts/check-image-scan.mjs --image-report <file>
//     --base-report <file> --upstream-report <file>
//
// Each file is a Trivy JSON report of a container image (`trivy image
// --format json --scanners vuln`, schema version 2):
// - the image: our image, as built from the Dockerfile;
// - the base: the image the Dockerfile's last stage starts from, as pinned
//   there (node:<major>-alpine@sha256:…);
// - the upstream: the image that tag names today, without the pin.
// The base report must be the base of the image: its layers are the image's
// first layers. The image and base reports must name their operating system
// and have a result for its packages (class "os-pkgs", there even without a
// finding): a scan that did not detect the operating system did not look at
// its packages, and would pass without having checked them. Otherwise the
// check stops with exit code 2.
//
// Only high and critical findings count, the severities the npm audit fails
// on; the others are only counted in the job summary. Each counted finding
// gets one origin (base image, npm dependency or ours) and a verdict:
//
// 1. Accepted: a valid entry in the "image" object of
//    .github/accepted-advisories.json names its id and its package. Listed.
// 2. npm dependency: a package of package-lock.json, at the same place below
//    node_modules and in the same version. The dependency audit judges those
//    (the dependency-audit job in ci.yml); here they are only listed.
// 3. Alpine package (an OS package). The Dockerfile's last stage upgrades
//    every Alpine package when it is built (`apk upgrade`), and CI builds it
//    without cache, so each one is the newest that Alpine's mirror served at
//    build time (DECISIONS.md, "The runner stage upgrades Alpine's packages
//    at build time"). Its origin is the base image when the pinned base image
//    has the same finding in a package of the same name, whatever the
//    version: the upgrade may have moved it to a newer release that still
//    has the finding. Otherwise it is ours, a package our Dockerfile adds.
//    a. With a fixed version: the build could not install the fix, because
//       Alpine's mirror did not serve it yet. Alpine's security database,
//       which Trivy reads, can be some hours ahead of its mirror; the next
//       build installs it. That holds because the Dockerfile pins no Alpine
//       package and adds no repository (tests/unit/dockerfile.test.ts), and
//       the image is built without cache (docker build --no-cache in the
//       action). A pull request only warns, whatever its age.
//       Elsewhere it warns until POLICY.grace days after its publication,
//       then fails: if a new run still finds it, the fix does not reach the
//       mirror, and the developer decides (an acceptance with an expiry).
//    b. Without a fixed version, from the base image: listed; there is no
//       fix to install.
//    c. Without a fixed version, ours: as 5.
// 4. Other files of the base image: the pinned base image has the same
//    finding in the same file and version, outside Alpine's packages (since
//    the image has no npm, none today). Only a newer Node image fixes them,
//    which Dependabot's digest update brings, so a pull request never fails
//    on them. Elsewhere:
//    a. The image the tag names today no longer has it: the fix is one digest
//       update away. Warns until POLICY.pinUpdateDays after that image was
//       built, then fails: merge Dependabot's update, or update the pin.
//    b. The image of today has it too, and it has a fixed version: we wait
//       for the Node image. Listed, with a warning in its last
//       BASE_WARN_DAYS, until POLICY.baseImageWait days after its
//       publication; then it fails, and the developer decides: an acceptance
//       with an expiry, or a fix in our Dockerfile.
//    c. No fixed version exists: listed only, nobody can act on it.
// 5. Ours: everything else, such as a copy that an npm package bundles, or an
//    Alpine package our Dockerfile adds that Alpine has not fixed. Warns
//    until POLICY.grace days after its publication (14 for high, 3 for
//    critical), then fails, in pull requests too, and also without a fixed
//    version, as the npm audit does: upgrade or remove the package, or ask
//    the developer to accept the finding.
//
// A finding without a publication date counts as past its deadline: the
// check never passes a finding it cannot date.
//
// Acceptances. The "image" object of .github/accepted-advisories.json holds
// the image findings accepted for now, keyed by the finding's id (CVE-… or
// GHSA-…): `package` or `packages` (the package names Trivy reports),
// `reason` (why it does not hurt us), `approvedBy` ("@login" of who said
// yes), `approvedOn` and `expires` (YYYY-MM-DD, at most
// POLICY.acceptanceDays after approvedOn). Without the file there are no
// acceptances. A malformed entry fails. An entry that has expired, or that no
// longer matches a counted finding, warns in a pull request and fails
// elsewhere, so an entry leaves with its fix or its expiry. An acceptance is
// the developer's decision (AGENTS.md, section 7).
//
// The operating system of the image: when Trivy reports it as past its end of
// life (no more fixes), a pull request warns, and the other runs fail.
//
// Where it fails. The event that started the run (GITHUB_EVENT_NAME) sets
// the mode: one starting with "pull_request" is a pull request; push,
// schedule and workflow_dispatch judge as main does. A run whose event is in
// REPORT_ONLY_EVENTS (a push to main) reports those verdicts, in the job
// summary and as warnings, but does not fail: a new finding or a deadline
// passing must not hold back a deploy or a hotfix, which wait for CI on main.
// The weekly run fails on them instead. Exit code 2 fails everywhere.
// GITHUB_STEP_SUMMARY, when set, gets the job summary.
//
// Exit codes: 0 passed (warnings included, and what a push to main only
// reports), 1 failed, 2 could not check (an argument or report missing, a
// report that is not an image report, a report without its operating
// system, a base report that is not the base of the image, no lockfile).
//
// The rules are pure functions (tested in check-image-scan.test.mjs with made
// up reports); main() reads the files and reports.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dateOf, utcDay } from "./check-dependency-policy.mjs";

export const SELF = "scripts/check-image-scan.mjs";
export const ACCEPTANCES = ".github/accepted-advisories.json";
/** The object of ACCEPTANCES that holds the image findings. */
export const SECTION = "image";
export const LOCKFILE = "package-lock.json";
/**
 * The app's folder in the image (WORKDIR /app in the Dockerfile), as Trivy
 * writes paths: without the leading slash.
 */
export const APP_DIR = "app/";

export const POLICY = {
  // The severities that count, as Trivy writes them.
  severities: ["HIGH", "CRITICAL"],
  // Days from publication until a finding of ours fails, and until an Alpine
  // fix that the build still could not install fails outside a pull request.
  grace: { HIGH: 14, CRITICAL: 3 },
  // Days from the build of the image the tag names today until a finding of
  // the base image's other files that it no longer has fails outside a pull
  // request: one weekly Dependabot run.
  pinUpdateDays: 7,
  // Days from publication that we wait for the Node image to ship a fix in
  // the base image's other files, before the weekly run asks for a decision.
  baseImageWait: { HIGH: 90, CRITICAL: 30 },
  // An acceptance lasts at most this many days after its approval.
  acceptanceDays: 90,
};
/**
 * The events whose runs report the verdicts but do not fail on them: a push
 * to main, so that a new finding or a deadline passing cannot hold back a
 * deploy or a hotfix. Make it [] to fail there too.
 */
export const REPORT_ONLY_EVENTS = ["push"];
/** The class of Trivy's result for the operating system's packages. */
export const OS_PACKAGES = "os-pkgs";
/** A finding that waits for the Node image warns in its last this many days. */
export const BASE_WARN_DAYS = 14;
/** An acceptance that expires within this many days prints a warning. */
export const ACCEPTANCE_WARN_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

const ID = /^(?:CVE-\d{4}-\d{4,}|GHSA(?:-[0-9a-z]{4}){3})$/;
const LOGIN = /^@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ACCEPTANCE_KEYS = new Set([
  "package",
  "packages",
  "reason",
  "approvedBy",
  "approvedOn",
  "expires",
]);

/** Something the check could not find out or read: exit code 2. */
export class CheckError extends Error {}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const dayText = (date) => date.toISOString().slice(0, 10);
const addDays = (date, days) => new Date(date.getTime() + days * DAY_MS);

// --- Reports ---------------------------------------------------------------

/** A Trivy image report from its text, or a CheckError saying what is wrong. */
export function reportOf(text, what) {
  let report;
  try {
    report = JSON.parse(text);
  } catch (e) {
    throw new CheckError(
      `The ${what} report is not valid JSON (${e.message}).`,
    );
  }
  if (report?.SchemaVersion !== 2) {
    throw new CheckError(
      `The ${what} report is not a Trivy JSON report of schema version 2.`,
    );
  }
  if (report.ArtifactType !== "container_image") {
    throw new CheckError(
      `The ${what} report is not about a container image (ArtifactType ${JSON.stringify(report.ArtifactType)}).`,
    );
  }
  if (
    !Array.isArray(report.Metadata?.DiffIDs) ||
    report.Metadata.DiffIDs.length === 0
  ) {
    throw new CheckError(`The ${what} report lists no image layers.`);
  }
  return report;
}

/**
 * Throws a CheckError unless the report names its operating system and has a
 * result for its packages: without them, Trivy did not scan the Alpine
 * packages, and the check would pass without having checked them.
 */
export function requireOperatingSystem(report, what) {
  const os = report.Metadata?.OS;
  if (typeof os?.Family !== "string" || os.Family === "") {
    throw new CheckError(
      `The ${what} report names no operating system: Trivy did not detect it, so it did not scan the image's Alpine packages. A newer Trivy may be needed for a new Alpine release.`,
    );
  }
  if (!(report.Results ?? []).some((result) => result.Class === OS_PACKAGES)) {
    throw new CheckError(
      `The ${what} report has no result for the packages of its ${os.Name ? `${os.Family} ${os.Name}` : os.Family} ("${OS_PACKAGES}"): Trivy did not scan them.`,
    );
  }
}

/** Whether `base`'s layers are the first layers of `image` (two reports). */
export function isBaseOf(base, image) {
  const layers = base.Metadata.DiffIDs;
  const own = image.Metadata.DiffIDs;
  return layers.length <= own.length && layers.every((id, i) => own[i] === id);
}

/** The day of an ISO timestamp, or null without a valid one. */
function dayOf(timestamp) {
  if (typeof timestamp !== "string") return null;
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? null : utcDay(date);
}

/**
 * The findings of a report: one per vulnerability, package and place; `os`
 * tells a package of the operating system (Alpine's) from a file.
 */
export function findingsOf(report) {
  const findings = [];
  for (const result of report.Results ?? []) {
    for (const v of result.Vulnerabilities ?? []) {
      findings.push({
        id: v.VulnerabilityID,
        package: v.PkgName,
        version: v.InstalledVersion ?? "",
        fixedVersion: v.FixedVersion ?? "",
        path: v.PkgPath ?? "",
        severity: v.Severity ?? "UNKNOWN",
        published: dayOf(v.PublishedDate),
        url: v.PrimaryURL ?? "",
        os: result.Class === OS_PACKAGES,
      });
    }
  }
  return findings;
}

/**
 * A key of a finding, to find it in another report: an Alpine package by its
 * id and name only, since the build upgrades it to whatever version Alpine
 * has; a file by its id, package, place and (`withVersion`) version.
 */
const keyOf = (f, withVersion = true) =>
  (f.os
    ? [f.id, f.package]
    : [f.id, f.package, f.path, withVersion ? f.version : ""]
  ).join("\u0000");

/**
 * Whether `finding` is a package of the lockfile (`lock`, parsed
 * package-lock.json): the same folder below the app's node_modules, in the
 * same version.
 */
export function isLockfilePackage(finding, lock) {
  const prefix = `${APP_DIR}node_modules/`;
  const suffix = "/package.json";
  if (!finding.path.startsWith(prefix) || !finding.path.endsWith(suffix)) {
    return false;
  }
  const key = finding.path.slice(APP_DIR.length, -suffix.length);
  return lock?.packages?.[key]?.version === finding.version;
}

// --- Acceptances -------------------------------------------------------------

/** The image acceptances of the file's text, or {} without the file (null). */
export function acceptancesOf(text) {
  if (text === null) return {};
  let file;
  try {
    file = JSON.parse(text);
  } catch (e) {
    throw new CheckError(`${ACCEPTANCES} is not valid JSON (${e.message}).`);
  }
  const entries = file?.[SECTION] ?? {};
  if (
    typeof entries !== "object" ||
    entries === null ||
    Array.isArray(entries)
  ) {
    throw new CheckError(`${ACCEPTANCES}: "${SECTION}" must be an object.`);
  }
  return entries;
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
 * The acceptances on the day `today`: problems (malformed entries, and
 * expired ones outside a pull request), warnings (expired ones in a pull
 * request, and those that expire soon) and the ids of the valid ones (well
 * formed and not expired). An acceptance is valid through the day `expires`.
 */
export function checkAcceptances(
  entries,
  today,
  { pullRequest, policy = POLICY },
) {
  const problems = [];
  const warnings = [];
  const valid = new Set();
  for (const [id, entry] of Object.entries(entries)) {
    const where = `${ACCEPTANCES}: "${SECTION}" › "${id}"`;
    if (!ID.test(id)) {
      problems.push(`${where} is no CVE or GHSA id.`);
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
        `${where}: "reason" must say in at least a sentence why the finding does not hurt us.`,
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
      } else if (days > policy.acceptanceDays) {
        own.push(
          `${where}: "expires" may be at most ${policy.acceptanceDays} days after "approvedOn" (${entry.approvedOn}); it is ${days}.`,
        );
      }
    }
    if (own.length > 0) {
      problems.push(...own);
      continue;
    }
    if (expires < today) {
      const text = `${where} expired on ${entry.expires}: fix the finding, or ask the developer to renew the acceptance.`;
      (pullRequest ? warnings : problems).push(text);
      continue;
    }
    valid.add(id);
    const days = Math.round((expires - today) / DAY_MS);
    if (days <= ACCEPTANCE_WARN_DAYS) {
      warnings.push(
        `${where} expires on ${entry.expires} (${days === 0 ? "today" : `in ${plural(days, "day")}`}); after that the finding counts like any other. Fix it, or ask the developer to renew the acceptance.`,
      );
    }
  }
  return { problems, warnings, valid };
}

/** Whether a valid acceptance covers `finding`. */
function isAccepted(finding, entries, valid) {
  return (
    valid.has(finding.id) &&
    packagesOf(entries[finding.id]).includes(finding.package)
  );
}

/**
 * Valid acceptances that no longer match a counted finding of the image:
 * warnings in a pull request, problems otherwise.
 */
export function obsoleteAcceptances({ entries, valid, counted, pullRequest }) {
  const problems = [];
  const warnings = [];
  for (const id of valid) {
    const gone = packagesOf(entries[id]).filter(
      (name) => !counted.some((f) => f.id === id && f.package === name),
    );
    if (gone.length === 0) continue;
    const text = `${ACCEPTANCES}: "${SECTION}" › "${id}" is no longer needed: the image has no high or critical ${id} in ${gone.join(", ")}. Remove it from the entry, or the entry; git keeps its history.`;
    (pullRequest ? warnings : problems).push(text);
  }
  return { problems, warnings };
}

// --- The verdicts ------------------------------------------------------------

/**
 * Judges the counted findings of `image` (findingsOf() of the three reports).
 * Returns { rows, problems, warnings, other }: a row per counted finding
 * ({ finding, origin, verdict: "fail" | "warn" | "list", state }), and the
 * number of findings of each other severity.
 */
export function judge({
  image,
  base,
  upstream,
  upstreamBuilt,
  lock,
  entries,
  valid,
  today,
  pullRequest,
  policy = POLICY,
}) {
  const baseKeys = new Set(base.map((f) => keyOf(f)));
  const upstreamKeys = new Set(upstream.map((f) => keyOf(f, false)));
  const rows = [];
  const other = {};
  for (const finding of image) {
    if (!policy.severities.includes(finding.severity)) {
      other[finding.severity] = (other[finding.severity] ?? 0) + 1;
      continue;
    }
    rows.push(
      rowOf(finding, {
        baseKeys,
        upstreamKeys,
        upstreamBuilt,
        lock,
        entries,
        valid,
        today,
        pullRequest,
        policy,
      }),
    );
  }
  const problems = [];
  const warnings = [];
  for (const row of rows) {
    const text = `${row.finding.id} in ${describePackage(row.finding)} (${row.origin}): ${row.state}`;
    if (row.verdict === "fail") problems.push(text);
    if (row.verdict === "warn") warnings.push(text);
  }
  return { rows, problems, warnings, other };
}

/** The deadline text of a finding without a publication date. */
const UNDATED = "it has no publication date, so it counts as past its deadline";

function rowOf(finding, context) {
  const { baseKeys, lock, entries, valid } = context;
  const origin = baseKeys.has(keyOf(finding))
    ? "base image"
    : isLockfilePackage(finding, lock)
      ? "npm dependency"
      : "ours";
  const row = (verdict, state) => ({ finding, origin, verdict, state });

  if (isAccepted(finding, entries, valid)) {
    return row("list", `accepted until ${entries[finding.id].expires}`);
  }
  if (origin === "npm dependency") {
    return row("list", "judged by the dependency audit (package-lock.json)");
  }
  if (finding.os && finding.fixedVersion !== "") {
    return alpineFix(finding, context, row);
  }
  if (origin === "ours") return ours(finding, context, row);
  if (finding.os) {
    return row("list", "Alpine has no fix yet; there is nothing to install.");
  }
  return baseFile(finding, context, row);
}

/** 3a of the header: an Alpine package with a fix the build did not install. */
function alpineFix(finding, { today, pullRequest, policy }, row) {
  const missing = `Alpine lists a fix (${finding.fixedVersion}) that its mirror did not serve when this image was built`;
  if (pullRequest) {
    return row("warn", `${missing}; the next build installs it.`);
  }
  if (finding.published === null) {
    return row("fail", `${missing}; ${UNDATED}. ${ALPINE_STUCK}`);
  }
  const due = addDays(finding.published, policy.grace[finding.severity]);
  return today > due
    ? row(
        "fail",
        `${missing}, and its deadline (${dayText(due)}) has passed. ${ALPINE_STUCK}`,
      )
    : row(
        "warn",
        `${missing}; the next build installs it. It fails if it is still here after ${dayText(due)}.`,
      );
}

/** What to do about an Alpine fix that the build keeps missing. */
const ALPINE_STUCK =
  "Run the workflow again; if the fix is still missing, check that the Dockerfile's last stage still runs `apk upgrade`, or ask the developer to accept the finding until a date.";

/** 5 of the header: a finding of ours, with or without a fixed version. */
function ours(finding, { today, policy }, row) {
  if (finding.published === null) return row("fail", `${UNDATED}: fix it.`);
  const due = addDays(finding.published, policy.grace[finding.severity]);
  const fix =
    finding.fixedVersion === ""
      ? "there is no fixed version: remove the package, or ask the developer to accept it"
      : "upgrade or remove the package, or ask the developer to accept it";
  return today > due
    ? row("fail", `overdue since ${dayText(due)}: ${fix}.`)
    : row("warn", `fix it by ${dayText(due)}: ${fix}.`);
}

/** 4 of the header: a file the base image ships outside Alpine's packages. */
function baseFile(finding, context, row) {
  const { upstreamKeys, upstreamBuilt, today, pullRequest, policy } = context;
  if (!upstreamKeys.has(keyOf(finding, false))) {
    const fix =
      "the image the tag names today no longer has it: merge Dependabot's digest update of the Dockerfile";
    if (pullRequest) return row("warn", `${fix}.`);
    if (upstreamBuilt === null) {
      return row(
        "fail",
        `${fix}; that image has no build date, so it counts as overdue.`,
      );
    }
    const due = addDays(upstreamBuilt, policy.pinUpdateDays);
    return today > due
      ? row("fail", `${fix}; overdue since ${dayText(due)}.`)
      : row("warn", `${fix} by ${dayText(due)}.`);
  }
  if (finding.fixedVersion === "") {
    return row("list", "no fixed version yet; nothing to do.");
  }
  const waiting = "waiting for a Node image with the fix";
  if (finding.published === null) {
    return pullRequest
      ? row("list", `${waiting}.`)
      : row("fail", `${waiting}; ${UNDATED}: the developer decides.`);
  }
  const due = addDays(
    finding.published,
    policy.baseImageWait[finding.severity],
  );
  if (pullRequest) {
    return row("list", `${waiting}; decision due ${dayText(due)}.`);
  }
  if (today > due) {
    return row(
      "fail",
      `${waiting} since its publication on ${dayText(finding.published)}; the decision was due on ${dayText(due)}: ask the developer to accept it until a date, or fix it in our Dockerfile.`,
    );
  }
  return row(
    addDays(today, BASE_WARN_DAYS) >= due ? "warn" : "list",
    `${waiting}; decision due ${dayText(due)}.`,
  );
}

function describePackage(f) {
  const where = f.path.endsWith("/package.json")
    ? ` (${f.path.slice(0, -"/package.json".length)})`
    : "";
  return `${f.package} ${f.version}${where}`;
}

/** A problem or warning when the image's operating system is past its end of life. */
export function osEndOfLife(report, pullRequest) {
  const os = report.Metadata?.OS;
  if (os?.EOSL !== true) return { problems: [], warnings: [] };
  const text = `The image's ${os.Family} ${os.Name} is past its end of life and gets no more fixes: update the base image (Dependabot's digest update, or a newer tag).`;
  return pullRequest
    ? { problems: [], warnings: [text] }
    : { problems: [text], warnings: [] };
}

// --- Report ---------------------------------------------------------------

const VERDICT_MARK = { fail: "❌ fails", warn: "⚠️ warns", list: "listed" };
/** A run that only reports (REPORT_ONLY_EVENTS) says what would fail. */
const REPORTED_MARK = { ...VERDICT_MARK, fail: "❌ would fail" };

/**
 * The job summary, as Markdown. With `reportOnly`, the problems are what
 * would fail the weekly run.
 */
export function summaryOf({
  rows,
  other,
  problems,
  warnings,
  note,
  reportOnly = false,
}) {
  const marks = reportOnly ? REPORTED_MARK : VERDICT_MARK;
  const lines = ["## Container image scan", "", note, ""];
  if (rows.length === 0) {
    lines.push("No high or critical finding in the image.", "");
  } else {
    lines.push(
      "| Finding | Package | Severity | Origin | Verdict |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const { finding: f, origin, verdict, state } of rows) {
      const id = f.url === "" ? f.id : `[${f.id}](${f.url})`;
      const fixed = f.fixedVersion === "" ? "" : `, fixed in ${f.fixedVersion}`;
      lines.push(
        `| ${id} | ${describePackage(f)}${fixed} | ${f.severity.toLowerCase()} | ${origin} | ${marks[verdict]}: ${state} |`,
      );
    }
    lines.push("");
  }
  const counts = Object.entries(other).map(
    ([severity, count]) => `${count} ${severity.toLowerCase()}`,
  );
  if (counts.length > 0) {
    lines.push(`Not judged: ${counts.join(", ")}.`, "");
  }
  for (const [title, list] of [
    [
      reportOnly
        ? "Would fail the weekly run (a push to main only reports)"
        : "Fails",
      problems,
    ],
    ["Warnings", warnings],
  ]) {
    if (list.length === 0) continue;
    lines.push(`### ${title}`, "", ...list.map((item) => `- ${item}`), "");
  }
  return `${lines.join("\n")}\n`;
}

// --- CLI ------------------------------------------------------------------

const FLAGS = {
  "--image-report": "image",
  "--base-report": "base",
  "--upstream-report": "upstream",
};

/** The three report paths of `argv`, or a CheckError. */
export function argumentsOf(argv) {
  const paths = {};
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (!Object.hasOwn(FLAGS, flag)) {
      throw new CheckError(`Unknown argument: ${argv[i]}`);
    }
    const value = inline ?? argv[++i] ?? "";
    if (value === "" || value.startsWith("--")) {
      throw new CheckError(`${flag} needs a file.`);
    }
    paths[FLAGS[flag]] = value;
  }
  const missing = Object.entries(FLAGS)
    .filter(([, name]) => paths[name] === undefined)
    .map(([flag]) => flag);
  if (missing.length > 0) {
    throw new CheckError(`Missing: ${missing.join(", ")}.`);
  }
  return paths;
}

const USAGE =
  "Usage: node scripts/check-image-scan.mjs --image-report <file> --base-report <file> --upstream-report <file> (Trivy JSON reports; see the header of this script)";

/**
 * Checks the reports named in `argv` against the repository at `cwd`, prints
 * the result and returns the exit code (see the header).
 */
export function main({
  cwd = ".",
  now = new Date(),
  log = console.log,
  error = console.error,
  argv = [],
  env = process.env,
} = {}) {
  let inputs;
  try {
    inputs = readInputs(cwd, argv);
  } catch (e) {
    if (!(e instanceof CheckError)) throw e;
    error(`Image scan: ${e.message}`);
    error(USAGE);
    return 2;
  }
  const { reports, lock, entries } = inputs;
  const event = env.GITHUB_EVENT_NAME ?? "";
  const pullRequest = /^pull_request/.test(event);
  const reportOnly = REPORT_ONLY_EVENTS.includes(event);
  const today = utcDay(now);

  const acceptances = checkAcceptances(entries, today, { pullRequest });
  const image = findingsOf(reports.image);
  const judged = judge({
    image,
    base: findingsOf(reports.base),
    upstream: findingsOf(reports.upstream),
    upstreamBuilt: dayOf(reports.upstream.Metadata?.ImageConfig?.created),
    lock,
    entries,
    valid: acceptances.valid,
    today,
    pullRequest,
  });
  const obsolete = obsoleteAcceptances({
    entries,
    valid: acceptances.valid,
    counted: judged.rows.map((row) => row.finding),
    pullRequest,
  });
  const eol = osEndOfLife(reports.image, pullRequest);
  const problems = [
    ...acceptances.problems,
    ...obsolete.problems,
    ...eol.problems,
    ...judged.problems,
  ];
  const warnings = [
    ...acceptances.warnings,
    ...obsolete.warnings,
    ...eol.warnings,
    ...judged.warnings,
  ];

  const os = reports.image.Metadata.OS;
  const same =
    reports.base.Metadata?.ImageID !== undefined &&
    reports.base.Metadata.ImageID === reports.upstream.Metadata?.ImageID;
  const note = [
    `${os.Family} ${os.Name}, from ${reports.base.ArtifactName}; ${same ? "the tag names the same image today" : `the tag names a newer image today (${reports.upstream.ArtifactName}, built ${reports.upstream.Metadata?.ImageConfig?.created ?? "on an unknown day"})`}.`,
    pullRequest
      ? "A pull request: what waits for Alpine's mirror or a Node image only warns here."
      : reportOnly
        ? `A push to main: it reports what would fail and does not fail (REPORT_ONLY_EVENTS in ${SELF}); the weekly run fails on it.`
        : "The weekly or a manual run: what is past its deadline fails.",
  ].join(" ");
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      summaryOf({ ...judged, problems, warnings, note, reportOnly }),
    );
  }
  for (const warning of warnings) log(`::warning title=Image scan::${warning}`);
  for (const problem of problems) {
    log(
      reportOnly
        ? `::warning title=Image scan, would fail the weekly run::${problem}`
        : `::error title=Image scan::${problem}`,
    );
  }

  const count = (verdict) =>
    judged.rows.filter((row) => row.verdict === verdict).length;
  log(
    `Image scan: ${plural(judged.rows.length, "high or critical finding")} (${count("fail")} failing, ${count("warn")} warning, ${count("list")} listed). ${note}`,
  );
  if (problems.length > 0 && reportOnly) {
    log(
      `Image scan: ${plural(problems.length, "problem")} that would fail the weekly run (see above); a push to main only reports them.`,
    );
    return 0;
  }
  if (problems.length > 0) {
    error(
      `Image scan failed: ${plural(problems.length, "problem")} (see above). See "The container image is scanned on every pull request and every week" in docs-internal/DECISIONS.md.`,
    );
    return 1;
  }
  return 0;
}

function readInputs(cwd, argv) {
  const paths = argumentsOf(argv);
  const reports = {};
  for (const [name, path] of Object.entries(paths)) {
    let text;
    try {
      text = readFileSync(resolve(cwd, path), "utf8");
    } catch (e) {
      throw new CheckError(
        `The ${name} report ${path} cannot be read (${e.code ?? e.message}).`,
      );
    }
    reports[name] = reportOf(text, name);
  }
  requireOperatingSystem(reports.image, "image");
  requireOperatingSystem(reports.base, "base");
  if (!isBaseOf(reports.base, reports.image)) {
    throw new CheckError(
      `The base report (${reports.base.ArtifactName}) is not the base of the image: its layers are not the image's first layers. Scan the image of the Dockerfile's last FROM line, for the same platform.`,
    );
  }
  if (!existsSync(join(cwd, LOCKFILE))) {
    throw new CheckError(`${LOCKFILE} is missing.`);
  }
  let lock;
  try {
    lock = JSON.parse(readFileSync(join(cwd, LOCKFILE), "utf8"));
  } catch (e) {
    throw new CheckError(`${LOCKFILE} is not valid JSON (${e.message}).`);
  }
  const acceptanceFile = join(cwd, ACCEPTANCES);
  const entries = acceptancesOf(
    existsSync(acceptanceFile) ? readFileSync(acceptanceFile, "utf8") : null,
  );
  return { reports, lock, entries };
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
  process.exitCode = main({ argv: process.argv.slice(2) });
}
