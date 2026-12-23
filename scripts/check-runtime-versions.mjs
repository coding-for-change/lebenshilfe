// Fails when CI, the local databases and production could run different
// versions of Node or of the database.
//
//   node scripts/check-runtime-versions.mjs
//
// CI tests what production runs, and the versions must not drift apart again
// (docs-internal/DECISIONS.md, "CI tests what production runs"). Production
// runs the image of our Dockerfile, so the Dockerfile names its Node. The
// production database runs outside this repository, so
// docs-internal/ARCHITECTURE.md names it in one line, which this check reads:
// `Production database: <server> <release series>`.
//
// Node. .nvmrc names the major for everything but the Dockerfile, which keeps
// its own pinned tag and digest (Dependabot updates them there):
// 1. .nvmrc holds a major version only, such as `26`.
// 2. Production runs the last stage of the Dockerfile, so that stage starts
//    from a `node:` image with that major, itself or through an earlier stage
//    it builds on (`FROM builder AS runner`). Every other `node:` image of the
//    Dockerfile has that major too: those stages install the dependencies and
//    build the app that production runs. Earlier stages may start from other
//    images (`FROM alpine:3.22 AS certs`), which are not compared: the check
//    cannot tell which Node such an image has, and for the same reason the
//    last stage must not start from one (distroless `nodejs22`, Alpine with
//    `apk add nodejs`). A FROM line the check cannot read fails, such as an
//    image from a build argument (`FROM ${NODE}`) or a line split with `\`.
// 3. Every actions/setup-node step of the workflows reads it
//    (`node-version-file: .nvmrc` in its `with:`), and no workflow names a
//    Node version itself (`node-version:`).
// 4. In package.json, `engines.node` (when there is one) starts at that
//    major, and `@types/node` has it: the app claims no other Node, and its
//    types offer no API that production lacks.
//
// Database. The server (Percona Server, MySQL or MariaDB) and the release
// series of production. For MySQL the series is major.minor: 8.0 and 8.4 are
// different long-term releases, with different defaults.
// 5. Every database image of the workflows (the MySQL services of the test
//    and e2e jobs), of the Compose files (the local database) and of the
//    browser tests' own database (`mysql:` in e2e/env.ts) runs that server in
//    that series. The database tests' throwaway database runs the image of
//    the CI test job (tests/test-database-container.ts), so 5. covers it too.
//
// Only the Node major and the database's server and series count: digests and
// patch versions may differ, so Dependabot's digest updates pass. When
// Dependabot proposes a new major in the Dockerfile (node:28-alpine), this
// check fails until .nvmrc (and @types/node) say 28 too, in the same pull
// request.
//
// Plain Node, no dependencies, and line by line like the other checks in
// scripts/: the files it reads write these keys plainly (no YAML anchors or
// flow style). The rules are functions of the file contents, tested in
// check-runtime-versions.test.mjs; main() reads the files and reports. CI runs
// it as the last step of the dependency-audit job, which
// check-dependency-policy.mjs freezes: the audit, test and e2e jobs take their
// Node from .nvmrc, so the step that holds .nvmrc cannot be dropped or
// weakened either.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SELF = "scripts/check-runtime-versions.mjs";
export const NVMRC = ".nvmrc";
export const DOCKERFILE = "Dockerfile";
export const WORKFLOWS = ".github/workflows";
export const PACKAGE_JSON = "package.json";
export const E2E_ENV = "e2e/env.ts";
export const ARCHITECTURE = "docs-internal/ARCHITECTURE.md";
/** What a setup-node step must say, in its `with:`. */
export const NODE_VERSION_FILE = "node-version-file: .nvmrc";

/** The server each database image runs, by image repository. */
export const DATABASE_IMAGES = {
  mysql: "MySQL",
  "percona/percona-server": "Percona Server",
  percona: "Percona Server",
  mariadb: "MariaDB",
};
/** The servers a production line may name. */
export const SERVERS = [...new Set(Object.values(DATABASE_IMAGES))];

// The production line of ARCHITECTURE.md, on a line of its own.
const PRODUCTION_LINE = /^Production database: (.+?) (\S+?)\.?[ \t]*$/gm;
const SERIES = /^(\d+\.\d+)(?:[.-]|$)/;
// A FROM instruction of the Dockerfile.
const FROM = /^\s*FROM(?:\s|$)/i;
// One the check can read: flags, the image (or an earlier stage) written out,
// and an optional stage name, all on one line. Docker allows no comment after
// it, and a build argument (`${NODE}`) or a `\` at the end fails to match.
const FROM_READABLE =
  /^\s*FROM\s+(?:--\S+\s+)*([A-Za-z0-9][\w./:@-]*)(?:\s+AS\s+[A-Za-z][\w.-]*)?\s*$/i;
// The stage's name, also on a line the check cannot read otherwise.
const STAGE_NAME = /\sAS\s+([A-Za-z][\w.-]*)\s*$/i;
// The first word after the flags, to tell a build argument in the message.
const FROM_IMAGE = /^\s*FROM\s+(?:--\S+\s+)*([^\s-]\S*)?/i;
const NODE_MAJOR = /^(\d+)(?:[.-]|$)/;
const SETUP_NODE =
  /^(\s*)(- )?uses:\s*["']?actions\/setup-node(?:@[^\s"'#]*)?["']?\s*(?:#.*)?$/;
const HARD_CODED_NODE = /^\s*(?:- )?["']?node-version["']?\s*:/;
const READS_NVMRC =
  /^\s+["']?node-version-file["']?\s*:\s*(?:"\.nvmrc"|'\.nvmrc'|\.nvmrc)\s*(?:#.*)?$/;
const IMAGE_LINE = /^\s*(?:- )?image:\s*["']?([^\s"'#]+)/;
// The image of the browser tests' own MySQL: `mysql: "<image>"` in
// e2e/env.ts, also with the string on the next line.
const E2E_MYSQL = /\bmysql:\s*["'`]([^"'`]+)["'`]/g;
// The first number of each version in a range (26 of ">=26.1.0 <28").
const MAJORS = /(?<![\d.])(\d+)/g;

/** Whether a line counts: not blank and not a comment only. */
const isSignificant = (line) => {
  const text = line.trim();
  return text !== "" && !text.startsWith("#");
};
const indentOf = (line) => line.search(/\S/);

/**
 * The repository (without Docker Hub's `docker.io/` and `library/`) and the
 * tag (null without one) of an image reference; the digest does not count.
 */
export function parseImage(reference) {
  const name = reference.replace(/^["']|["']$/g, "").split("@")[0];
  const slash = name.lastIndexOf("/");
  const colon = name.lastIndexOf(":");
  const hasTag = colon > slash;
  const repository = (hasTag ? name.slice(0, colon) : name)
    .replace(/^(?:docker\.io|index\.docker\.io|registry-1\.docker\.io)\//, "")
    .replace(/^library\//, "")
    .toLowerCase();
  return { repository, tag: hasTag ? name.slice(colon + 1) : null };
}

/**
 * The server and the release series (null when the tag names none, as
 * `latest` or `8`) of a database image, or null when it is no database image.
 */
export function databaseOf(reference) {
  const { repository, tag } = parseImage(reference);
  const server = DATABASE_IMAGES[repository];
  if (server === undefined) return null;
  return { server, series: SERIES.exec(tag ?? "")?.[1] ?? null };
}

// --- Node -----------------------------------------------------------------

/** The major of .nvmrc (`text`, null when it is missing), or a problem. */
export function readNvmrc(text) {
  if (text === null) {
    return {
      problem: `${NVMRC} is missing. It names the Node major that CI and production run, such as 26.`,
    };
  }
  const value = text.trim();
  if (!/^\d+$/.test(value)) {
    return {
      problem: `${NVMRC} must hold the Node major version only, such as 26, as the Dockerfile's tag does; found ${JSON.stringify(value)}.`,
    };
  }
  return { major: Number(value) };
}

/**
 * The stages of a Dockerfile, one for each FROM line: { line, from (the
 * line), image (as written, null when the check cannot read the line), name
 * (after AS, in lower case, or null), fromStage (the name of the earlier stage
 * that `image` names, or null), base (the image the stage starts from: that
 * of the earlier stage it names, null when the check cannot read it) }.
 */
export function dockerfileStages(dockerfile) {
  const stages = [];
  dockerfile.split("\n").forEach((text, index) => {
    if (!FROM.test(text)) return;
    const image = FROM_READABLE.exec(text)?.[1] ?? null;
    // Docker reads a FROM that names an earlier stage as that stage.
    const earlier =
      image === null
        ? undefined
        : stages.find((stage) => stage.name === image.toLowerCase());
    stages.push({
      line: index + 1,
      from: text.trim(),
      image,
      name: STAGE_NAME.exec(text)?.[1].toLowerCase() ?? null,
      fromStage: earlier?.name ?? null,
      base: earlier === undefined ? image : earlier.base,
    });
  });
  return stages;
}

/**
 * Problems with the Node of the Dockerfile (`text`) against the major of
 * .nvmrc: a FROM line the check cannot read, a `node:` image with another
 * major or none, and a last stage (the image production runs) that does not
 * start from a `node:` image.
 */
export function dockerfileProblems(text, major) {
  const stages = dockerfileStages(text);
  const cannotTell = "so this check cannot tell which Node production runs";
  if (stages.length === 0) {
    return [`${DOCKERFILE} has no FROM line, ${cannotTell}.`];
  }
  const problems = [];
  for (const stage of stages) {
    const at = `${DOCKERFILE}:${stage.line}`;
    if (stage.image === null) {
      const written = FROM_IMAGE.exec(stage.from)?.[1] ?? "";
      problems.push(
        written.includes("$")
          ? `${at}: \`${stage.from}\` takes its image from a build argument, ${cannotTell}. Name the image itself, such as \`FROM node:${major}-alpine\`.`
          : `${at}: cannot read \`${stage.from}\`, ${cannotTell}. Write it on one line as \`FROM [--platform=…] <image> [AS <name>]\`, such as \`FROM node:${major}-alpine AS runner\`.`,
      );
      continue;
    }
    // A stage that builds on an earlier one has that stage's image, checked there.
    if (stage.fromStage !== null) continue;
    const { repository, tag } = parseImage(stage.image);
    if (repository !== "node") continue;
    const found = NODE_MAJOR.exec(tag ?? "")?.[1];
    if (found === undefined) {
      problems.push(
        `${at}: \`${stage.image}\` names no Node major in its tag; use a tag that starts with it, such as node:${major}-alpine.`,
      );
    } else if (Number(found) !== major) {
      problems.push(
        `${at}: production runs Node ${found} (\`${stage.image}\`), but ${NVMRC} says ${major}. Change both in the same pull request, so that CI tests the Node that production runs.`,
      );
    }
  }
  const last = stages.at(-1);
  if (last.base !== null && parseImage(last.base).repository !== "node") {
    problems.push(
      `${DOCKERFILE}:${last.line}: production runs the last stage (\`${last.from}\`), which starts from \`${last.base}\`, not from a node image, ${cannotTell}. Start it from node:${major}, such as node:${major}-alpine, or from a stage that does.`,
    );
  }
  return problems;
}

/**
 * The actions/setup-node steps of a workflow: { line (of `uses:`), first,
 * last (its lines), readsNvmrc }, readsNvmrc true when its `with:` has
 * `node-version-file: .nvmrc`.
 */
export function setupNodeSteps(workflow) {
  const lines = workflow.split("\n");
  const steps = [];
  lines.forEach((text, index) => {
    const match = SETUP_NODE.exec(text);
    if (match === null) return;
    const [, spaces, item = ""] = match;
    // The keys of the step are indented like the key `uses:`, and its first
    // line (`- `) two spaces less.
    const keys = spaces.length + item.length;
    // The step runs from its `- ` line (`with:` may come before `uses:`) to
    // the line before the next step or the next key of the job.
    let start = index;
    if (item === "") {
      for (let i = index - 1; i >= 0; i--) {
        if (!isSignificant(lines[i])) continue;
        if (
          indentOf(lines[i]) === keys - 2 &&
          lines[i].trim().startsWith("- ")
        ) {
          start = i;
          break;
        }
        if (indentOf(lines[i]) < keys) break;
      }
    }
    let end = index + 1;
    while (
      end < lines.length &&
      !(isSignificant(lines[end]) && indentOf(lines[end]) < keys)
    ) {
      end++;
    }
    const step = lines.slice(start, end);
    const withLine = new RegExp(
      `^(?: {${keys}}| {${Math.max(keys - 2, 0)}}- )with:\\s*(?:#.*)?$`,
    );
    const withAt = step.findIndex((line) => withLine.test(line));
    let readsNvmrc = false;
    if (withAt !== -1) {
      for (const line of step.slice(withAt + 1)) {
        if (isSignificant(line) && indentOf(line) <= keys) break;
        if (READS_NVMRC.test(line)) readsNvmrc = true;
      }
    }
    steps.push({ line: index + 1, first: start + 1, last: end, readsNvmrc });
  });
  return steps;
}

/**
 * Problems with the Node of a workflow (`text`, at the repository path
 * `file`): a setup-node step that does not read .nvmrc, or that names a
 * version itself (setup-node prefers `node-version:` to the file), and any
 * other line that names one. `major`: the major of .nvmrc, for the messages
 * (null when it has none).
 */
export function workflowNodeProblems(file, text, major = null) {
  const hardCoded = text
    .split("\n")
    .map((line, index) => ({ line: index + 1, text: line.trim() }))
    .filter(({ text: line }) => HARD_CODED_NODE.test(line));
  const problems = [];
  const reported = new Set();
  const named = ({ text: found }) => {
    const value = lowestMajor(found.slice(found.indexOf(":") + 1));
    return `\`${found}\`${major !== null && value !== major ? `, while production runs Node ${major}` : ""}`;
  };
  const fix = `Read it from ${NVMRC} (\`with:\` and \`${NODE_VERSION_FILE}\`), so that CI runs the Node that production runs.`;
  for (const step of setupNodeSteps(text)) {
    const own = hardCoded.filter(
      ({ line }) => line >= step.first && line <= step.last,
    );
    for (const { line } of own) reported.add(line);
    if (own.length > 0) {
      problems.push(
        `${file}:${own[0].line}: this actions/setup-node step names a Node version itself (${named(own[0])}). ${fix}`,
      );
    } else if (!step.readsNvmrc) {
      problems.push(
        `${file}:${step.line}: this actions/setup-node step does not say which Node to run. ${fix}`,
      );
    }
  }
  for (const found of hardCoded) {
    if (!reported.has(found.line)) {
      problems.push(
        `${file}:${found.line}: names a Node version itself (${named(found)}). ${fix}`,
      );
    }
  }
  return problems;
}

/** The lowest major a version or range names (26 of ">=26 <28"), or null. */
export function lowestMajor(range) {
  const majors = [...String(range).matchAll(MAJORS)].map(([, n]) => Number(n));
  return majors.length === 0 ? null : Math.min(...majors);
}

/** Problems with `engines.node` and `@types/node` of package.json (`pkg`, parsed). */
export function packageProblems(pkg, major) {
  const problems = [];
  const engines = pkg.engines?.node;
  if (engines !== undefined && lowestMajor(engines) !== major) {
    problems.push(
      `${PACKAGE_JSON}: "engines.node" is ${JSON.stringify(engines)}, but CI and production run Node ${major} (${NVMRC}). Make it start at ${major}, such as ">=${major}".`,
    );
  }
  const types =
    pkg.devDependencies?.["@types/node"] ?? pkg.dependencies?.["@types/node"];
  if (types !== undefined && lowestMajor(types) !== major) {
    problems.push(
      `${PACKAGE_JSON}: "@types/node" is ${JSON.stringify(types)}, but CI and production run Node ${major} (${NVMRC}). Use the types of Node ${major}, such as "^${major}", so that the code cannot use an API that production lacks.`,
    );
  }
  return problems;
}

// --- Database -------------------------------------------------------------

/** The production database documented in ARCHITECTURE.md (`text`), or a problem. */
export function readProduction(text) {
  const found = text === null ? [] : [...text.matchAll(PRODUCTION_LINE)];
  const how = `${ARCHITECTURE} must have one line \`Production database: <server> <release series>\`, such as \`Production database: Percona Server 8.4\`, with the server one of ${SERVERS.join(", ")}`;
  if (found.length !== 1) {
    return {
      problem: `${how}; found ${found.length}. The database runs outside this repository, so that line is what CI is compared with.`,
    };
  }
  const [, server, version] = found[0];
  const series = SERIES.exec(version)?.[1];
  if (!SERVERS.includes(server) || series === undefined) {
    return { problem: `${how}; found \`${found[0][0].trim()}\`.` };
  }
  return { server, series };
}

/** The database images of a YAML file (`text`): { line, image, server, series }. */
export function yamlDatabaseImages(text) {
  return text.split("\n").flatMap((line, index) => {
    const match = IMAGE_LINE.exec(line);
    const database = match === null ? null : databaseOf(match[1]);
    return database === null
      ? []
      : [{ line: index + 1, image: match[1], ...database }];
  });
}

/** The MySQL images of the browser tests' own database in e2e/env.ts (`text`). */
export function e2eDatabaseImages(text) {
  return [...text.matchAll(E2E_MYSQL)].map((match) => ({
    line: text.slice(0, match.index + match[0].indexOf(match[1])).split("\n")
      .length,
    image: match[1],
    ...(databaseOf(match[1]) ?? { server: null, series: null }),
  }));
}

/** Problems with database images (`images`, at `file`) against `production`. */
export function databaseProblems(file, images, production) {
  return images
    .filter(
      (image) =>
        image.server !== production.server ||
        image.series !== production.series,
    )
    .map((image) => {
      const runs =
        image.server === null
          ? "an image that is no known database server"
          : image.series === null
            ? `${image.server} without a release series in its tag`
            : `${image.server} ${image.series}`;
      return `${file}:${image.line}: runs ${runs} (\`${image.image}\`), but production runs ${production.server} ${production.series} (${ARCHITECTURE}). Use the same server and release series; the digest may differ.`;
    });
}

// --- CLI ------------------------------------------------------------------

/** The workflow files (repository paths) below `cwd`, sorted. */
function workflowFiles(cwd) {
  const dir = join(cwd, WORKFLOWS);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => `${WORKFLOWS}/${name}`);
}

/** The Compose files (repository paths) at the top of `cwd`, sorted. */
function composeFiles(cwd) {
  return readdirSync(cwd)
    .filter((name) => /^(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml$/.test(name))
    .sort();
}

/**
 * Reads the files below `cwd`, prints the result and returns the exit code:
 * 1 when the versions disagree, 2 on an unknown argument, 0 otherwise.
 */
export function main({
  cwd = ".",
  argv = [],
  log = console.log,
  error = console.error,
} = {}) {
  if (argv.length > 0) {
    error(`Unknown argument: ${argv[0]}\n\nUsage: node ${SELF}`);
    return 2;
  }
  const read = (file) => readFileSync(join(cwd, file), "utf8");
  const readIfExists = (file) =>
    existsSync(join(cwd, file)) ? read(file) : null;
  const problems = [];
  const workflows = workflowFiles(cwd).map((file) => [file, read(file)]);
  const composes = composeFiles(cwd).map((file) => [file, read(file)]);

  // Node. The workflows need no major: they must read .nvmrc.
  const nvmrc = readNvmrc(readIfExists(NVMRC));
  let setupNodeCount = 0;
  if (nvmrc.problem !== undefined) problems.push(nvmrc.problem);
  for (const [file, text] of workflows) {
    problems.push(...workflowNodeProblems(file, text, nvmrc.major ?? null));
    setupNodeCount += setupNodeSteps(text).length;
  }
  if (nvmrc.problem === undefined) {
    const dockerfile = readIfExists(DOCKERFILE);
    problems.push(
      ...(dockerfile === null
        ? [
            `${DOCKERFILE} is missing, so this check cannot tell which Node production runs.`,
          ]
        : dockerfileProblems(dockerfile, nvmrc.major)),
      ...packageProblems(JSON.parse(read(PACKAGE_JSON)), nvmrc.major),
    );
  }

  // Database
  const production = readProduction(readIfExists(ARCHITECTURE));
  const counts = { ci: 0, compose: 0, e2e: 0 };
  if (production.problem !== undefined) {
    problems.push(production.problem);
  } else {
    const check = (kind, file, images) => {
      counts[kind] += images.length;
      problems.push(...databaseProblems(file, images, production));
    };
    for (const [file, text] of workflows) {
      check("ci", file, yamlDatabaseImages(text));
    }
    for (const [file, text] of composes) {
      check("compose", file, yamlDatabaseImages(text));
    }
    const e2e = readIfExists(E2E_ENV);
    const e2eImages = e2e === null ? [] : e2eDatabaseImages(e2e);
    if (e2eImages.length !== 1) {
      problems.push(
        `${E2E_ENV} must name the image of the browser tests' own MySQL once (\`mysql: "<image>"\`); found ${e2eImages.length}.`,
      );
    }
    check("e2e", E2E_ENV, e2eImages);
    if (counts.ci === 0) {
      problems.push(
        `${WORKFLOWS} has no database service, so this check cannot tell which database CI tests with.`,
      );
    }
    if (counts.compose === 0) {
      problems.push(
        `No Compose file (docker-compose.yml) has a database image, so this check cannot tell which database runs locally.`,
      );
    }
  }

  if (problems.length > 0) {
    error("Runtime versions disagree:\n");
    for (const problem of problems) error(`  - ${problem}`);
    error(
      '\nCI must test what production runs (docs-internal/DECISIONS.md, "CI tests what production runs"). Change the versions together, in one pull request.',
    );
    return 1;
  }
  log(
    `Runtime versions: Node ${nvmrc.major} in ${NVMRC}, the ${DOCKERFILE} and ${setupNodeCount} setup-node step${setupNodeCount === 1 ? "" : "s"}; ${production.server} ${production.series} as in production, in ${counts.ci} CI service${counts.ci === 1 ? "" : "s"}, ${counts.compose} local and ${counts.e2e} browser-test database${counts.e2e === 1 ? "" : "s"}.`,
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
  process.exitCode = main({ argv: process.argv.slice(2) });
}
