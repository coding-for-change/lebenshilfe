// Warns before the Node.js and the database release we run reach their end
// of life (no more security fixes), and fails once they have.
// The composite action .github/actions/image-check runs it in the weekly and
// manual runs of .github/workflows/image.yml, with the versions the start
// test actually ran: Node from the built image, the database from the
// throwaway database of production's server and release series.
//
//   node scripts/check-end-of-life.mjs --node <version> --database <version>
//
// --node is what `node --version` prints (v26.15.1), --database what the
// database's `SELECT VERSION()` returns (8.4.6-6 for Percona Server, 8.4.6
// for MySQL, 11.4.2-MariaDB for MariaDB).
//
// The end-of-life dates come from endoflife.date
// (https://endoflife.date/api/v1/products/<product>/releases/<release>):
// Node.js by its major (nodejs, 26), the database by its release series
// (mysql, 8.4; mariadb, 11.4). endoflife.date has no entry of its own for
// Percona Server, which follows MySQL's release series, so Percona Server
// counts with MySQL's dates.
//
// Each release:
// - past its end of life: fails ("move to a supported release");
// - within WARN_DAYS of it: warns (a ::warning:: line and the job summary);
// - otherwise, or without an end-of-life date yet: passes.
//
// Whatever it cannot find out (a version it cannot read, endoflife.date not
// reachable, a release it does not know) stops it with exit code 2: it never
// passes without having checked. GITHUB_STEP_SUMMARY, when set, gets the job
// summary.
//
// The rules are pure functions (tested in check-end-of-life.test.mjs with
// made-up answers); main() asks endoflife.date through `fetch` and reports.
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dateOf, utcDay } from "./check-dependency-policy.mjs";

export const SELF = "scripts/check-end-of-life.mjs";
export const API = "https://endoflife.date/api/v1/products";
/** Days before the end of life from which a release warns. */
export const WARN_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Something the check could not find out: exit code 2. */
export class CheckError extends Error {}

/**
 * The releases to look up, from the versions the run used:
 * [{ what, product, release, version }].
 */
export function releasesOf({ node, database }) {
  const nodeMatch = /^v?(\d+)\.\d+\.\d+$/.exec(node ?? "");
  if (nodeMatch === null) {
    throw new CheckError(
      `--node must be a Node.js version as \`node --version\` prints it (v26.15.1), got "${node ?? ""}".`,
    );
  }
  const databaseMatch = /^(\d+\.\d+)\.\d+(?:-\S*)?$/.exec(database ?? "");
  if (databaseMatch === null) {
    throw new CheckError(
      `--database must be a version as the database's SELECT VERSION() returns it (8.4.6-6), got "${database ?? ""}".`,
    );
  }
  const mariadb = /mariadb/i.test(database);
  return [
    {
      what: "Node.js",
      product: "nodejs",
      release: nodeMatch[1],
      version: node,
    },
    {
      what: mariadb ? "MariaDB" : "MySQL release series (Percona Server too)",
      product: mariadb ? "mariadb" : "mysql",
      release: databaseMatch[1],
      version: database,
    },
  ];
}

/**
 * The verdict for a release (`item` from releasesOf()) on the day `today`,
 * given endoflife.date's `answer` (the `result` of its release endpoint):
 * { verdict: "fail" | "warn" | "pass", state }.
 */
export function judgeRelease(item, answer, today) {
  const name = `${item.what} ${item.release}`;
  const eol = dateOf(answer?.eolFrom);
  if (eol === null) {
    return answer?.isEol === true
      ? {
          verdict: "fail",
          state: `${name} is past its end of life: move to a supported release.`,
        }
      : {
          verdict: "pass",
          state: `${name} has no end-of-life date yet.`,
        };
  }
  const days = Math.round((eol - today) / DAY_MS);
  const when = answer.eolFrom;
  if (days < 0) {
    return {
      verdict: "fail",
      state: `${name} is past its end of life since ${when} and gets no more security fixes: move to a supported release.`,
    };
  }
  if (days <= WARN_DAYS) {
    return {
      verdict: "warn",
      state: `${name} reaches its end of life on ${when} (in ${days} day${days === 1 ? "" : "s"}): plan the move to a supported release.`,
    };
  }
  return {
    verdict: "pass",
    state: `${name} is supported until ${when} (in ${days} days).`,
  };
}

/** endoflife.date's answer for a release, or a CheckError. */
export async function fetchRelease(item, { fetch = globalThis.fetch } = {}) {
  const url = `${API}/${item.product}/releases/${item.release}`;
  let response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new CheckError(
      `endoflife.date could not be reached for ${item.what} ${item.release} (${e.message}). Run the check again later.`,
    );
  }
  if (response.status === 404) {
    throw new CheckError(
      `endoflife.date knows no release ${item.release} of ${item.product} (${url}).`,
    );
  }
  if (!response.ok) {
    throw new CheckError(
      `endoflife.date answered ${response.status} for ${url}. Run the check again later.`,
    );
  }
  let body;
  try {
    body = await response.json();
  } catch (e) {
    throw new CheckError(
      `endoflife.date's answer for ${url} is not JSON (${e.message}).`,
    );
  }
  if (typeof body?.result !== "object" || body.result === null) {
    throw new CheckError(`endoflife.date's answer for ${url} has no "result".`);
  }
  return body.result;
}

const MARK = { fail: "❌ fails", warn: "⚠️ warns", pass: "✅ passes" };

/** The job summary, as Markdown. */
export function summaryOf(rows) {
  const lines = [
    "## End of life",
    "",
    `Dates from endoflife.date. Warns ${WARN_DAYS} days ahead, fails after the end of life.`,
    "",
    "| What | Version | Verdict |",
    "| --- | --- | --- |",
    ...rows.map(
      ({ item, verdict, state }) =>
        `| ${item.what} ${item.release} | ${item.version} | ${MARK[verdict]}: ${state} |`,
    ),
  ];
  return `${lines.join("\n")}\n\n`;
}

/** The versions of `argv` ({ node, database }), or a CheckError. */
export function argumentsOf(argv) {
  const values = {};
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (flag !== "--node" && flag !== "--database") {
      throw new CheckError(`Unknown argument: ${argv[i]}`);
    }
    values[flag.slice(2)] = inline ?? argv[++i];
  }
  return values;
}

const USAGE =
  "Usage: node scripts/check-end-of-life.mjs --node <node --version> --database <SELECT VERSION()>";

/** Checks the versions of `argv`, prints the result and returns the exit code. */
export async function main({
  now = new Date(),
  log = console.log,
  error = console.error,
  argv = [],
  env = process.env,
  fetch = globalThis.fetch,
} = {}) {
  const rows = [];
  try {
    const today = utcDay(now);
    for (const item of releasesOf(argumentsOf(argv))) {
      const answer = await fetchRelease(item, { fetch });
      rows.push({ item, ...judgeRelease(item, answer, today) });
    }
  } catch (e) {
    if (!(e instanceof CheckError)) throw e;
    error(`End of life: ${e.message}`);
    error(USAGE);
    return 2;
  }
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, summaryOf(rows));
  }
  for (const { verdict, state } of rows) {
    if (verdict === "warn") log(`::warning title=End of life::${state}`);
    if (verdict === "fail") log(`::error title=End of life::${state}`);
    if (verdict === "pass") log(`End of life: ${state}`);
  }
  return rows.some((row) => row.verdict === "fail") ? 1 : 0;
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
