import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ARCHITECTURE,
  databaseOf,
  dockerfileStages,
  e2eDatabaseImages,
  lowestMajor,
  main,
  parseImage,
  setupNodeSteps,
} from "./check-runtime-versions.mjs";

// scripts/check-runtime-versions.mjs compares the Node major of .nvmrc with
// the Dockerfile, the workflows' setup-node steps and package.json, and the
// database images with the production database documented in
// docs-internal/ARCHITECTURE.md. Each test writes a small repository into a
// temporary folder (an aligned one, changed where the test says) and runs the
// check there in this process, so its coverage counts. The last tests run it
// on this repository, also as a child process, the way CI runs it.

const SCRIPT = fileURLToPath(
  new URL("./check-runtime-versions.mjs", import.meta.url),
);
const REPOSITORY = fileURLToPath(new URL("..", import.meta.url));
const DIGEST = `sha256:${"ab".repeat(32)}`;
const PERCONA = `percona/percona-server:8.4@${DIGEST}`;

const DOCKERFILE = `# ---- Dependencies ----
FROM node:26-alpine@${DIGEST} AS deps
RUN npm ci

FROM node:26-alpine@${DIGEST} AS builder
COPY --from=deps /app/node_modules ./node_modules

FROM node:26-alpine@${DIGEST} AS runner
`;

/** A setup-node step, with `with` the lines of its `with:` (none: no `with:`). */
const setupNode = (...with_) =>
  [
    "      - name: Setup Node.js",
    "        uses: actions/setup-node@v7",
    ...(with_.length === 0 ? [] : ["        with:", ...with_]),
  ].join("\n");
const READS_NVMRC = "          node-version-file: .nvmrc";

/** ci.yml with the setup-node step `step` in each job, and these database images. */
const ci = ({
  step = setupNode(READS_NVMRC, '          cache: "npm"'),
  testImage = PERCONA,
  e2eImage = PERCONA,
} = {}) => `name: CI

on:
  push:
    branches: [main]

jobs:
  test:
    name: Tests
    runs-on: ubuntu-latest
    services:
      mysql:
        image: ${testImage}
        env:
          MYSQL_ROOT_PASSWORD: lebenshilfe
    steps:
      - name: Checkout repository
        uses: actions/checkout@v7
${step}
      - name: Install dependencies
        run: npm ci
        shell: bash

  e2e:
    name: E2E
    runs-on: ubuntu-latest
    services:
      mysql:
        image: ${e2eImage}
      s3:
        image: rustfs/rustfs:1.0.4@${DIGEST}
    steps:
${step}
      - name: Build the app and run the E2E tests
        run: npm run test:e2e
        shell: bash
`;

const DEPLOY = `name: Deploy
jobs:
  build:
    steps:
      - name: Build and push the image
        uses: docker/build-push-action@v7
`;

const compose = (image = PERCONA) => `services:
  db:
    # Percona Server 8.4 LTS, the same server as production.
    image: ${image}
    ports:
      - "127.0.0.1:3306:3306"
  mailpit:
    image: axllent/mailpit:latest@${DIGEST}
`;

const e2eEnv = (image = PERCONA) => `export const IMAGES = {
  mysql:
    "${image}",
  s3: "rustfs/rustfs:1.0.4@${DIGEST}",
} as const;

export const databaseUrl = "mysql://root:x@127.0.0.1:3306/lebenshilfe_e2e";
`;

const architecture = (line = "Production database: Percona Server 8.4") =>
  `# Architecture\n\n## Runtime versions\n\nCI tests what production runs.\n\n${line}\n\n- The check reads the line above.\n`;

const packageJson = (patch = {}) =>
  `${JSON.stringify({ name: "app", devDependencies: { "@types/node": "^26" }, ...patch }, null, 2)}\n`;

/** An aligned repository: Node 26 and Percona Server 8.4 everywhere. */
const ALIGNED = {
  ".nvmrc": "26\n",
  Dockerfile: DOCKERFILE,
  ".github/workflows/ci.yml": ci(),
  ".github/workflows/deploy.yml": DEPLOY,
  "docker-compose.yml": compose(),
  "e2e/env.ts": e2eEnv(),
  "package.json": packageJson(),
  [ARCHITECTURE]: architecture(),
};

let root;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-runtime-versions-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/**
 * Writes ALIGNED with `changes` (repository path → text, null: no such file)
 * into the test's folder, over what an earlier call wrote, and runs the check
 * on it: { code, out, err }.
 */
function check(changes = {}, argv = []) {
  for (const [path, text] of Object.entries({ ...ALIGNED, ...changes })) {
    if (text === null) {
      rmSync(join(root, path), { force: true });
      continue;
    }
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const out = [];
  const err = [];
  const code = main({
    cwd: root,
    argv,
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** The problems the check listed (its lines that start with "  - "). */
const problems = ({ err }) =>
  err
    .split("\n")
    .filter((line) => line.startsWith("  - "))
    .map((line) => line.slice(4));

describe("an aligned repository", () => {
  it("passes, and says what it compared", () => {
    const result = check();
    expect(result).toEqual({
      code: 0,
      out: "Runtime versions: Node 26 in .nvmrc, the Dockerfile and 2 setup-node steps; Percona Server 8.4 as in production, in 2 CI services, 1 local and 1 browser-test database.",
      err: "",
    });
  });

  it("passes with other digests and patch versions: only the major and the release series count", () => {
    const other = `sha256:${"cd".repeat(32)}`;
    const result = check({
      Dockerfile: DOCKERFILE.replace(
        `node:26-alpine@${DIGEST} AS runner`,
        `node:26.3.1-alpine3.22@${other} AS runner`,
      ),
      ".github/workflows/ci.yml": ci({
        testImage: `percona/percona-server:8.4.7-7@${other}`,
      }),
      "docker-compose.yml": compose("docker.io/percona/percona-server:8.4"),
      "package.json": packageJson({
        engines: { node: ">=26.1.0" },
        devDependencies: { "@types/node": "26.0.3" },
      }),
    });
    expect(problems(result)).toEqual([]);
    expect(result.code).toBe(0);
  });
});

describe("Node", () => {
  it("fails when Dependabot proposes node:28 in the Dockerfile, until .nvmrc and @types/node say 28 too", () => {
    const dockerfile28 = DOCKERFILE.replaceAll(
      "node:26-alpine",
      "node:28-alpine",
    );
    const proposed = check({ Dockerfile: dockerfile28 });
    expect(proposed.code).toBe(1);
    expect(problems(proposed)).toEqual(
      [2, 5, 8].map(
        (line) =>
          `Dockerfile:${line}: production runs Node 28 (\`node:28-alpine@${DIGEST}\`), but .nvmrc says 26. Change both in the same pull request, so that CI tests the Node that production runs.`,
      ),
    );
    expect(proposed.err).toContain(
      'CI must test what production runs (docs-internal/DECISIONS.md, "CI tests what production runs").',
    );

    const typesBehind = check({ Dockerfile: dockerfile28, ".nvmrc": "28\n" });
    expect(problems(typesBehind)).toEqual([
      'package.json: "@types/node" is "^26", but CI and production run Node 28 (.nvmrc). Use the types of Node 28, such as "^28", so that the code cannot use an API that production lacks.',
    ]);

    const aligned = check({
      Dockerfile: dockerfile28,
      ".nvmrc": "28\n",
      "package.json": packageJson({
        devDependencies: { "@types/node": "^28" },
      }),
    });
    expect(aligned.code).toBe(0);
    expect(aligned.out).toContain("Node 28 in .nvmrc");
  });

  it("fails on a workflow that names a Node version itself", () => {
    const result = check({
      ".github/workflows/ci.yml": ci({
        step: setupNode(
          '          node-version: "26"',
          '          cache: "npm"',
        ),
      }),
    });
    expect(result.code).toBe(1);
    expect(problems(result)).toEqual(
      [22, 40].map(
        (line) =>
          `.github/workflows/ci.yml:${line}: this actions/setup-node step names a Node version itself (\`node-version: "26"\`). Read it from .nvmrc (\`with:\` and \`node-version-file: .nvmrc\`), so that CI runs the Node that production runs.`,
      ),
    );
  });

  it("fails on today's main: CI names Node 22 and runs MySQL 8.0, while production runs Node 26 and Percona Server 8.4", () => {
    const MYSQL_80 = `mysql:8.0@sha256:${"7d".repeat(32)}`;
    const result = check({
      ".github/workflows/ci.yml": ci({
        step: setupNode(
          '          node-version: "22"',
          '          cache: "npm"',
        ),
        testImage: MYSQL_80,
        e2eImage: MYSQL_80,
      }),
    });
    expect(result.code).toBe(1);
    expect(problems(result)).toEqual([
      ...[22, 40].map(
        (line) =>
          `.github/workflows/ci.yml:${line}: this actions/setup-node step names a Node version itself (\`node-version: "22"\`, while production runs Node 26). Read it from .nvmrc (\`with:\` and \`node-version-file: .nvmrc\`), so that CI runs the Node that production runs.`,
      ),
      ...[13, 33].map(
        (line) =>
          `.github/workflows/ci.yml:${line}: runs MySQL 8.0 (\`${MYSQL_80}\`), but production runs Percona Server 8.4 (docs-internal/ARCHITECTURE.md). Use the same server and release series; the digest may differ.`,
      ),
    ]);
  });

  // The e2e job's step starts lower when the test job's step is shorter.
  it.each([
    ["no `with:`", setupNode(), 35],
    ["a `with:` without the file", setupNode('          cache: "npm"'), 37],
    [
      "another file",
      setupNode("          node-version-file: package.json"),
      37,
    ],
    [
      "the file commented out",
      setupNode(
        "          # node-version-file: .nvmrc",
        '          cache: "npm"',
      ),
      38,
    ],
  ])("fails on a setup-node step with %s", (_, step, e2eLine) => {
    const result = check({ ".github/workflows/ci.yml": ci({ step }) });
    expect(problems(result)).toEqual(
      [20, e2eLine].map(
        (line) =>
          `.github/workflows/ci.yml:${line}: this actions/setup-node step does not say which Node to run. Read it from .nvmrc (\`with:\` and \`node-version-file: .nvmrc\`), so that CI runs the Node that production runs.`,
      ),
    );
  });

  it("fails on a step that has both: setup-node prefers the version it names", () => {
    const step = setupNode(READS_NVMRC, '          node-version: "26"');
    const result = check({ ".github/workflows/ci.yml": ci({ step }) });
    expect(problems(result)).toHaveLength(2);
    expect(problems(result)[0]).toMatch(
      /^\.github\/workflows\/ci\.yml:23: this actions\/setup-node step names a Node version itself \(`node-version: "26"`\)\./,
    );
  });

  it("fails on a Node version named outside a setup-node step", () => {
    const result = check({
      ".github/workflows/deploy.yml": `${DEPLOY}    strategy:\n      matrix:\n        node-version: [22]\n`,
    });
    expect(problems(result)).toEqual([
      ".github/workflows/deploy.yml:9: names a Node version itself (`node-version: [22]`, while production runs Node 26). Read it from .nvmrc (`with:` and `node-version-file: .nvmrc`), so that CI runs the Node that production runs.",
    ]);
  });

  it("reads the steps however their keys are ordered, quoted or commented", () => {
    const workflow = [
      "jobs:",
      "  a:",
      "    steps:",
      "      - uses: actions/setup-node@v7 # pinned by Dependabot",
      "        with:",
      '          node-version-file: ".nvmrc"',
      "      - name: Setup Node.js",
      "        with:",
      "          # The major production runs.",
      "          node-version-file: '.nvmrc' # see the Dockerfile",
      "        uses: 'actions/setup-node@v7'",
      "      - name: Setup Node.js without a version",
      "        uses: actions/setup-node@v7",
      "      - name: Next",
      "        with:",
      "          node-version-file: .nvmrc",
      "        uses: actions/checkout@v7",
      "  b:",
      "    steps:",
      "      - uses: actions/setup-node@v7",
      "  c:",
      "    with:",
      "      node-version-file: .nvmrc",
      "  d:",
      "    steps:",
      "      - uses: actions/setup-node@v7",
      "        with:",
      "          # node-version-file: .nvmrc",
      "          #node-version-file: .nvmrc",
      '          cache: "npm"',
      "",
    ].join("\n");
    expect(setupNodeSteps(workflow)).toEqual([
      { line: 4, first: 4, last: 6, readsNvmrc: true },
      { line: 11, first: 7, last: 11, readsNvmrc: true },
      { line: 13, first: 12, last: 13, readsNvmrc: false },
      { line: 20, first: 20, last: 20, readsNvmrc: false },
      // A commented-out file is no file: setup-node would run the runner's Node.
      { line: 26, first: 26, last: 31, readsNvmrc: false },
    ]);
  });

  it.each([
    [
      null,
      ".nvmrc is missing. It names the Node major that CI and production run, such as 26.",
    ],
    [
      "lts/*\n",
      '.nvmrc must hold the Node major version only, such as 26, as the Dockerfile\'s tag does; found "lts/*".',
    ],
    [
      "26.1.0\n",
      '.nvmrc must hold the Node major version only, such as 26, as the Dockerfile\'s tag does; found "26.1.0".',
    ],
  ])("fails on an .nvmrc of %j", (nvmrc, problem) => {
    const result = check({ ".nvmrc": nvmrc });
    expect(problems(result)).toEqual([problem]);
  });

  it("fails on a Dockerfile without a Node major, or without Node", () => {
    expect(
      problems(check({ Dockerfile: "FROM node:lts-alpine AS deps\n" })),
    ).toEqual([
      "Dockerfile:1: `node:lts-alpine` names no Node major in its tag; use a tag that starts with it, such as node:26-alpine.",
    ]);
    expect(problems(check({ Dockerfile: "FROM node AS runner\n" }))).toEqual([
      "Dockerfile:1: `node` names no Node major in its tag; use a tag that starts with it, such as node:26-alpine.",
    ]);
    expect(
      problems(check({ Dockerfile: "FROM alpine:3.22\nFROM deps\n" })),
    ).toEqual([
      "Dockerfile:2: production runs the last stage (`FROM deps`), which starts from `deps`, not from a node image, so this check cannot tell which Node production runs. Start it from node:26, such as node:26-alpine, or from a stage that does.",
    ]);
    expect(
      problems(check({ Dockerfile: "# No image yet.\nRUN echo\n" })),
    ).toEqual([
      "Dockerfile has no FROM line, so this check cannot tell which Node production runs.",
    ]);
    expect(problems(check({ Dockerfile: null }))).toEqual([
      "Dockerfile is missing, so this check cannot tell which Node production runs.",
    ]);
  });

  it("fails on engines.node that starts at another major", () => {
    const result = check({
      "package.json": packageJson({ engines: { node: ">=22" } }),
    });
    expect(problems(result)).toEqual([
      'package.json: "engines.node" is ">=22", but CI and production run Node 26 (.nvmrc). Make it start at 26, such as ">=26".',
    ]);
    expect(
      check({
        "package.json": packageJson({ engines: { node: "^26 || ^28" } }),
      }).code,
    ).toBe(0);
  });

  it("reads @types/node from the dependencies too, and needs it in neither", () => {
    expect(
      problems(
        check({
          "package.json": packageJson({
            devDependencies: {},
            dependencies: { "@types/node": "^24.3.0" },
          }),
        }),
      ),
    ).toEqual([
      'package.json: "@types/node" is "^24.3.0", but CI and production run Node 26 (.nvmrc). Use the types of Node 26, such as "^26", so that the code cannot use an API that production lacks.',
    ]);
    expect(
      check({ "package.json": packageJson({ devDependencies: {} }) }).code,
    ).toBe(0);
  });
});

// Production runs the last stage of the Dockerfile (line 8 of DOCKERFILE).
describe("the Dockerfile's stages", () => {
  const RUNNER = `FROM node:26-alpine@${DIGEST} AS runner`;
  const withRunner = (runner) => DOCKERFILE.replace(RUNNER, runner);
  const lastStage = (line, from, base) =>
    `Dockerfile:${line}: production runs the last stage (\`${from}\`), which starts from \`${base}\`, not from a node image, so this check cannot tell which Node production runs. Start it from node:26, such as node:26-alpine, or from a stage that does.`;
  const unreadable = (line, from) =>
    `Dockerfile:${line}: cannot read \`${from}\`, so this check cannot tell which Node production runs. Write it on one line as \`FROM [--platform=…] <image> [AS <name>]\`, such as \`FROM node:26-alpine AS runner\`.`;
  const fromBuildArgument = (line, from) =>
    `Dockerfile:${line}: \`${from}\` takes its image from a build argument, so this check cannot tell which Node production runs. Name the image itself, such as \`FROM node:26-alpine\`.`;

  it.each([
    [
      "a distroless Node",
      "FROM gcr.io/distroless/nodejs22-debian12 AS runner",
      "gcr.io/distroless/nodejs22-debian12",
    ],
    [
      "Alpine with Node from apk",
      "FROM alpine:3.21 AS runner\nRUN apk add --no-cache nodejs",
      "alpine:3.21",
    ],
    ["an empty image", "FROM scratch AS runner", "scratch"],
  ])(
    "fails when the last stage starts from %s, though the build stages run node:26",
    (_, runner, base) => {
      const result = check({ Dockerfile: withRunner(runner) });
      expect(result.code).toBe(1);
      expect(problems(result)).toEqual([
        lastStage(8, runner.split("\n")[0], base),
      ]);
    },
  );

  it("fails on a FROM that takes its image from a build argument, in any stage", () => {
    const runner = "ARG NODE=node:26-alpine\nFROM ${NODE} AS runner";
    expect(problems(check({ Dockerfile: withRunner(runner) }))).toEqual([
      fromBuildArgument(9, "FROM ${NODE} AS runner"),
    ]);
    const deps = DOCKERFILE.replace(
      `FROM node:26-alpine@${DIGEST} AS deps`,
      "ARG MAJOR=26\nFROM --platform=$BUILDPLATFORM node:${MAJOR}-alpine AS deps",
    );
    expect(problems(check({ Dockerfile: deps }))).toEqual([
      fromBuildArgument(
        3,
        "FROM --platform=$BUILDPLATFORM node:${MAJOR}-alpine AS deps",
      ),
    ]);
    // The last stage builds on a stage the check cannot read: one problem.
    const base =
      "ARG NODE=node:22-alpine\nFROM ${NODE} AS base\nFROM base AS runner";
    expect(problems(check({ Dockerfile: withRunner(base) }))).toEqual([
      fromBuildArgument(9, "FROM ${NODE} AS base"),
    ]);
  });

  it.each([
    [
      "split over two lines",
      "FROM \\\n    node:26-alpine AS runner",
      "FROM \\",
    ],
    [
      "with a comment after it",
      "FROM node:26-alpine AS runner # the image production runs",
      "FROM node:26-alpine AS runner # the image production runs",
    ],
    ["without an image", "FROM", "FROM"],
    [
      "with a flag only",
      "FROM --platform=linux/amd64",
      "FROM --platform=linux/amd64",
    ],
  ])("fails on a FROM line %s, naming the line", (_, runner, from) => {
    const result = check({ Dockerfile: withRunner(runner) });
    expect(result.code).toBe(1);
    expect(problems(result)).toEqual([unreadable(8, from)]);
  });

  it("passes with an earlier stage on another image and a last stage that builds on a node:26 stage", () => {
    const certs = `FROM alpine:3.22@${DIGEST} AS certs\nRUN apk add --no-cache ca-certificates\n`;
    const result = check({
      Dockerfile: `${certs}${withRunner("FROM Builder AS runner")}COPY --from=certs /etc/ssl/certs /etc/ssl/certs\n# FROM node:22-alpine AS runner\n`,
    });
    expect(result.err).toBe("");
    expect(result.code).toBe(0);

    // The last stage builds on the other image: refused.
    expect(
      problems(
        check({ Dockerfile: `${certs}${withRunner("FROM certs AS runner")}` }),
      ),
    ).toEqual([lastStage(10, "FROM certs AS runner", `alpine:3.22@${DIGEST}`)]);
    // A build stage on another Node: refused, though the last stage is right.
    expect(
      problems(
        check({
          Dockerfile: DOCKERFILE.replace(
            `node:26-alpine@${DIGEST} AS builder`,
            "node:22-alpine AS builder",
          ),
        }),
      ),
    ).toEqual([
      "Dockerfile:5: production runs Node 22 (`node:22-alpine`), but .nvmrc says 26. Change both in the same pull request, so that CI tests the Node that production runs.",
    ]);
  });
});

describe("the database", () => {
  it.each([
    [
      "the CI test job",
      { ".github/workflows/ci.yml": ci({ testImage: `mysql:8.0@${DIGEST}` }) },
      `.github/workflows/ci.yml:13: runs MySQL 8.0 (\`mysql:8.0@${DIGEST}\`)`,
    ],
    [
      "the CI e2e job",
      {
        ".github/workflows/ci.yml": ci({
          e2eImage: "percona/percona-server:8.0",
        }),
      },
      ".github/workflows/ci.yml:33: runs Percona Server 8.0 (`percona/percona-server:8.0`)",
    ],
    [
      "the local database",
      { "docker-compose.yml": compose(`percona/percona-server:9.4@${DIGEST}`) },
      `docker-compose.yml:4: runs Percona Server 9.4 (\`percona/percona-server:9.4@${DIGEST}\`)`,
    ],
    [
      "the browser tests' own database",
      { "e2e/env.ts": e2eEnv("mysql:8.0") },
      "e2e/env.ts:3: runs MySQL 8.0 (`mysql:8.0`)",
    ],
  ])("fails on another release series in %s", (_, changes, start) => {
    const result = check(changes);
    expect(result.code).toBe(1);
    expect(problems(result)).toEqual([
      `${start}, but production runs Percona Server 8.4 (docs-internal/ARCHITECTURE.md). Use the same server and release series; the digest may differ.`,
    ]);
  });

  it("fails on another server in the same series, and on a tag without a series", () => {
    expect(
      problems(check({ "docker-compose.yml": compose("mysql:8.4") })),
    ).toEqual([
      "docker-compose.yml:4: runs MySQL 8.4 (`mysql:8.4`), but production runs Percona Server 8.4 (docs-internal/ARCHITECTURE.md). Use the same server and release series; the digest may differ.",
    ]);
    expect(
      problems(
        check({
          ".github/workflows/ci.yml": ci({
            testImage: "percona/percona-server:latest",
          }),
        }),
      ),
    ).toEqual([
      ".github/workflows/ci.yml:13: runs Percona Server without a release series in its tag (`percona/percona-server:latest`), but production runs Percona Server 8.4 (docs-internal/ARCHITECTURE.md). Use the same server and release series; the digest may differ.",
    ]);
  });

  it("follows the documented production database", () => {
    const result = check({
      [ARCHITECTURE]: architecture("Production database: MySQL 8.4"),
    });
    expect(problems(result)).toHaveLength(4);
    expect(problems(result)[0]).toBe(
      `.github/workflows/ci.yml:13: runs Percona Server 8.4 (\`${PERCONA}\`), but production runs MySQL 8.4 (docs-internal/ARCHITECTURE.md). Use the same server and release series; the digest may differ.`,
    );
  });

  it.each([
    ["no line", "No line here.", "found 0"],
    [
      "two lines",
      "Production database: Percona Server 8.4\n\nProduction database: Percona Server 8.4",
      "found 2",
    ],
    [
      "an unknown server",
      "Production database: PostgreSQL 17",
      "found `Production database: PostgreSQL 17`",
    ],
    [
      "no release series",
      "Production database: Percona Server 8",
      "found `Production database: Percona Server 8`",
    ],
  ])("fails on a documentation with %s", (_, line, found) => {
    const result = check({ [ARCHITECTURE]: architecture(line) });
    expect(problems(result)).toEqual([
      expect.stringMatching(
        /^docs-internal\/ARCHITECTURE\.md must have one line `Production database: <server> <release series>`, such as `Production database: Percona Server 8\.4`, with the server one of MySQL, Percona Server, MariaDB; /,
      ),
    ]);
    expect(problems(result)[0]).toContain(found);
  });

  it("fails when a place has no database image to compare", () => {
    expect(
      problems(
        check({
          ".github/workflows/ci.yml": ci().replaceAll(
            PERCONA,
            `redis:7@${DIGEST}`,
          ),
          "docker-compose.yml": compose(`redis:7@${DIGEST}`),
          "e2e/env.ts": "export const IMAGES = {} as const;\n",
        }),
      ),
    ).toEqual([
      'e2e/env.ts must name the image of the browser tests\' own MySQL once (`mysql: "<image>"`); found 0.',
      ".github/workflows has no database service, so this check cannot tell which database CI tests with.",
      "No Compose file (docker-compose.yml) has a database image, so this check cannot tell which database runs locally.",
    ]);
    expect(problems(check({ "e2e/env.ts": null }))[0]).toContain("found 0");
    expect(
      problems(
        check({
          "e2e/env.ts": `${e2eEnv()}export const OTHER = { mysql: "${PERCONA}" };\n`,
        }),
      ),
    ).toEqual([
      'e2e/env.ts must name the image of the browser tests\' own MySQL once (`mysql: "<image>"`); found 2.',
    ]);
  });

  it("fails on an e2e image that is no database", () => {
    expect(problems(check({ "e2e/env.ts": e2eEnv("redis:7") }))).toEqual([
      "e2e/env.ts:3: runs an image that is no known database server (`redis:7`), but production runs Percona Server 8.4 (docs-internal/ARCHITECTURE.md). Use the same server and release series; the digest may differ.",
    ]);
  });

  it("reads every Compose file", () => {
    const result = check({
      "compose.override.yml": `services:\n  db:\n    image: "mysql:8.0" # old\n`,
    });
    expect(problems(result)).toEqual([
      "compose.override.yml:3: runs MySQL 8.0 (`mysql:8.0`), but production runs Percona Server 8.4 (docs-internal/ARCHITECTURE.md). Use the same server and release series; the digest may differ.",
    ]);
  });
});

describe("reading image references and versions", () => {
  it.each([
    [`node:26-alpine@${DIGEST}`, { repository: "node", tag: "26-alpine" }],
    ["docker.io/library/mysql:8.4", { repository: "mysql", tag: "8.4" }],
    ["localhost:5000/node", { repository: "localhost:5000/node", tag: null }],
    [
      '"Percona/Percona-Server:8.4"',
      { repository: "percona/percona-server", tag: "8.4" },
    ],
  ])("parseImage(%j)", (reference, parsed) => {
    expect(parseImage(reference)).toEqual(parsed);
  });

  it("databaseOf() names the server and the series", () => {
    expect(databaseOf(PERCONA)).toEqual({
      server: "Percona Server",
      series: "8.4",
    });
    expect(databaseOf("percona:8.0.36-28")).toEqual({
      server: "Percona Server",
      series: "8.0",
    });
    expect(databaseOf("mariadb:11.4")).toEqual({
      server: "MariaDB",
      series: "11.4",
    });
    expect(databaseOf("mysql")).toEqual({ server: "MySQL", series: null });
    expect(databaseOf("rustfs/rustfs:1.0.4")).toBeNull();
  });

  it("dockerfileStages() reads FROM lines with flags, registries and stage names, and no other lines", () => {
    const platform =
      "FROM --platform=$BUILDPLATFORM docker.io/library/node:26.3-alpine AS deps";
    expect(
      dockerfileStages(
        [
          platform,
          "from node:26 as Builder",
          "FROM DEPS AS runner",
          "FROM alpine:3.22",
          "COPY --from=node:24 /usr/local/bin/node /node",
          "# FROM node:22 AS old",
          "  FROM ${NODE} AS later",
          "FROM later",
        ].join("\n"),
      ),
    ).toEqual([
      {
        line: 1,
        from: platform,
        image: "docker.io/library/node:26.3-alpine",
        name: "deps",
        fromStage: null,
        base: "docker.io/library/node:26.3-alpine",
      },
      {
        line: 2,
        from: "from node:26 as Builder",
        image: "node:26",
        name: "builder",
        fromStage: null,
        base: "node:26",
      },
      {
        line: 3,
        from: "FROM DEPS AS runner",
        image: "DEPS",
        name: "runner",
        fromStage: "deps",
        base: "docker.io/library/node:26.3-alpine",
      },
      {
        line: 4,
        from: "FROM alpine:3.22",
        image: "alpine:3.22",
        name: null,
        fromStage: null,
        base: "alpine:3.22",
      },
      {
        line: 7,
        from: "FROM ${NODE} AS later",
        image: null,
        name: "later",
        fromStage: null,
        base: null,
      },
      {
        line: 8,
        from: "FROM later",
        image: "later",
        name: null,
        fromStage: "later",
        base: null,
      },
    ]);
  });

  it("e2eDatabaseImages() finds the image on the line after its key, not the database URL", () => {
    expect(e2eDatabaseImages(e2eEnv())).toEqual([
      { line: 3, image: PERCONA, server: "Percona Server", series: "8.4" },
    ]);
  });

  it.each([
    [">=26.1.0 <28", 26],
    ["^28 || ^26", 26],
    ["26.x", 26],
    ["latest", null],
  ])("lowestMajor(%j) is %j", (range, major) => {
    expect(lowestMajor(range)).toBe(major);
  });
});

describe("the command", () => {
  it("refuses an unknown argument", () => {
    const result = check({}, ["--fix"]);
    expect(result.code).toBe(2);
    expect(result.err).toBe(
      "Unknown argument: --fix\n\nUsage: node scripts/check-runtime-versions.mjs",
    );
  });

  // This repository: CI runs the Node and the database that production runs.
  it("passes on this repository", () => {
    const out = [];
    const err = [];
    const code = main({
      cwd: REPOSITORY,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
    });
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^Runtime versions: Node \d+ in \.nvmrc/);
  });

  it("runs as a script the way CI runs it, with its exit code", () => {
    const passing = spawnSync(process.execPath, [SCRIPT], {
      cwd: REPOSITORY,
      encoding: "utf8",
    });
    expect(passing.stderr).toBe("");
    expect(passing.status).toBe(0);
    check({ ".nvmrc": "24\n" });
    const failing = spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      encoding: "utf8",
    });
    expect(failing.status).toBe(1);
    expect(failing.stderr).toContain(
      "Dockerfile:2: production runs Node 26 (`node:26-alpine@",
    );
  });
});
