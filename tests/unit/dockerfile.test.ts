import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The runtime image carries no package manager (docs-internal/DECISIONS.md,
// "The runtime image carries no package manager"): its start command runs the
// Prisma CLI with node, not npx. CI's "Docker Image Build" job builds the image
// and checks that it has no npm or npx, but no CI job starts it, so a start
// command that needs one would only fail on the server.

const rootDir = path.resolve(import.meta.dirname, "../..");

/** The instructions of one stage of the Dockerfile, by its `AS` name. */
function dockerStage(name: string): string {
  const dockerfile = readFileSync(path.join(rootDir, "Dockerfile"), "utf8");
  const stage = dockerfile
    .split(/^(?=FROM\s)/m)
    .find((part) =>
      new RegExp(`^FROM\\s+\\S+\\s+AS\\s+${name}\\s*$`, "im").test(part),
    );
  if (!stage) throw new Error(`Dockerfile has no stage "${name}"`);
  return stage;
}

/** The arguments of a stage's CMD, which must use the exec (JSON) form. */
function stageCmd(stage: string): string[] {
  const cmds = [...stage.matchAll(/^CMD\s+(.*)$/gm)];
  if (cmds.length !== 1) throw new Error("the stage needs exactly one CMD");
  return JSON.parse(cmds[0][1]) as string[];
}

/** The Prisma CLI below node_modules, as prisma's package.json names it. */
function prismaCli(): string {
  const manifest = createRequire(import.meta.url)("prisma/package.json") as {
    bin: { prisma: string };
  };
  return path.posix.join("node_modules/prisma", manifest.bin.prisma);
}

describe("the start command of the Docker image", () => {
  it("applies the migrations with the Prisma CLI run by node, then execs the server", () => {
    expect(stageCmd(dockerStage("runner"))).toEqual([
      "sh",
      "-c",
      `node ${prismaCli()} migrate deploy && exec node server.js`,
    ]);
  });

  it("names a Prisma CLI file that exists", () => {
    expect(existsSync(path.join(rootDir, prismaCli()))).toBe(true);
  });
});

// The node base image lags behind Alpine's security fixes, so the stage that
// production runs upgrades its Alpine packages (DECISIONS.md, "The runner
// stage upgrades Alpine's packages at build time"). apk needs root, so the
// upgrade comes before the stage switches to its user, and it comes before
// the npm removal, so that the removal is the last change to what the base
// image holds. tests/unit/deploy-workflow.test.ts checks that every deploy
// builds this stage without cache.
describe("the Alpine packages of the Docker image", () => {
  it("are upgraded as root, before npm is removed", () => {
    const lines = dockerStage("runner").split("\n");
    const upgrade = lines.indexOf("RUN apk upgrade --no-cache");
    const npmRemoval = lines.findIndex((line) =>
      line.startsWith("RUN rm -rf /usr/local/lib/node_modules/npm "),
    );
    const userSwitch = lines.findIndex((line) => /^USER\s/.test(line));
    expect(upgrade).toBeGreaterThan(0);
    expect(npmRemoval).toBeGreaterThan(upgrade);
    expect(userSwitch).toBeGreaterThan(upgrade);
  });
});
