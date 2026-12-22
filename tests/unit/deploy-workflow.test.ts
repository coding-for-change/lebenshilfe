import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blocksOf } from "../../scripts/check-dependency-policy.mjs";

// Production deploys (docs-internal/DECISIONS.md, "Production deploys only
// from main") are started by hand only, run only from main, and only once CI
// passed on the commit. A manual start can pick any branch or tag, so:
// - the workflow has no trigger but `workflow_dispatch`;
// - its first job, gate, fails with a clear message outside main, then waits
//   for ci.yml's all-required check on the commit and goes on only when it
//   passed;
// - every other job needs that job, directly or through another job, and
//   checks the ref itself as well;
// - the deploy job runs in the protected `production` environment, whose
//   branch rule and required approval live in the repository settings.
// The workflows are read line by line with the helper the dependency policy
// uses for ci.yml, so the lines below must keep exactly this form. The wait
// for CI runs here as GitHub runs it, with a stand-in for `gh`.

const ROOT = path.resolve(import.meta.dirname, "../..");
const DEPLOY = readFileSync(
  path.join(ROOT, ".github/workflows/deploy.yml"),
  "utf8",
);
const CI = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
const GATE = "gate";
const WAIT_STEP = "Wait for CI on this commit";
const ON_MAIN = "    if: github.ref == 'refs/heads/main'";
const OFF_MAIN = "        if: github.ref != 'refs/heads/main'";

/** The workflow's jobs by id, each with its lines. */
function jobsOf(workflow: string): Map<string, string[]> {
  const [jobs] = blocksOf(workflow, "jobs", 0);
  const body = (jobs?.lines ?? []).join("\n");
  const ids = [...body.matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1]);
  return new Map(ids.map((id) => [id, blocksOf(body, id, 2)[0].lines]));
}

/** The job ids a job's `needs:` names, in its one-line forms. */
function needsOf(lines: string[]): string[] {
  const needs = lines.find((line) => line.startsWith("    needs: "));
  if (!needs) return [];
  return needs
    .slice("    needs: ".length)
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

/** Whether `id` needs `target`, directly or through other jobs. */
function dependsOn(jobs: Map<string, string[]>, id: string, target: string) {
  const seen = new Set<string>();
  const queue = needsOf(jobs.get(id) ?? []);
  while (queue.length > 0) {
    const next = queue.shift() as string;
    if (next === target) return true;
    if (seen.has(next)) continue;
    seen.add(next);
    queue.push(...needsOf(jobs.get(next) ?? []));
  }
  return false;
}

/** The lines that count: no blank lines or full-line comments. */
function significant(lines: string[] = []): string[] {
  return lines.filter(
    (line) => line.trim() !== "" && !line.trim().startsWith("#"),
  );
}

/** A job's `key:` block, such as its permissions. */
function jobBlock(lines: string[], key: string): string[] {
  return significant(blocksOf(lines.join("\n"), key, 4)[0]?.lines);
}

/** A step of a job, by name: its `env:` values and its `run:` script. */
function stepOf(lines: string[], name: string) {
  const start = lines.indexOf(`      - name: ${name}`);
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith("      - "),
  );
  const step = start < 0 ? [] : lines.slice(start, end < 0 ? undefined : end);
  const env: Record<string, string> = {};
  for (const line of blocksOf(step.join("\n"), "env", 8)[0]?.lines ?? []) {
    const match = /^ {10}([A-Z_]+): (.*)$/.exec(line);
    if (match) env[match[1]] = match[2];
  }
  const runLines: string[] =
    blocksOf(step.join("\n"), "run", 8)[0]?.lines ?? [];
  const run = runLines
    .slice(1)
    .map((line) => line.slice(10))
    .join("\n");
  return { env, run };
}

/** The `name:` of ci.yml's all-required job, the check that needs every job. */
function allRequiredName(): string | undefined {
  const job = jobsOf(CI).get("all-required") ?? [];
  return job
    .find((line) => line.startsWith("    name: "))
    ?.slice("    name: ".length);
}

const jobs = jobsOf(DEPLOY);

describe("the Deploy workflow", () => {
  it("is started by hand only", () => {
    const [on] = blocksOf(DEPLOY, "on", 0);
    expect(significant(on?.lines)).toEqual(["on:", "  workflow_dispatch:"]);
  });

  it("has the gate job, a build job and a deploy job", () => {
    expect([...jobs.keys()]).toEqual(
      expect.arrayContaining([GATE, "build", "deploy"]),
    );
  });

  it("fails its first job with a clear message outside main", () => {
    const gate = jobs.get(GATE) ?? [];
    expect(needsOf(gate)).toEqual([]);
    const step = gate.findIndex((line) => line === OFF_MAIN);
    expect(step).toBeGreaterThan(-1);
    const rest = gate.slice(step).join("\n");
    expect(rest).toContain("::error::Production deploys run only from main.");
    expect(rest).toMatch(/^\s+exit 1$/m);
  });

  it("waits in its first job for ci.yml's all-required check on the commit", () => {
    const name = allRequiredName();
    // Not a fixed text: renaming the job in both files together stays fine.
    expect(name, "the name: of ci.yml's all-required job").toMatch(/\S/);
    const { env, run } = stepOf(jobs.get(GATE) ?? [], WAIT_STEP);
    expect(env).toMatchObject({
      CHECK: name,
      SHA: "${{ github.sha }}",
      GH_TOKEN: "${{ github.token }}",
    });
    expect(run).toContain("/check-runs");
  });

  it("gives its first job time to end the wait with its own message", () => {
    const gate = jobs.get(GATE) ?? [];
    const timeout = gate.find((line) =>
      line.startsWith("    timeout-minutes: "),
    );
    const { env } = stepOf(gate, WAIT_STEP);
    expect(Number(env.WAIT_SECONDS)).toBeGreaterThan(0);
    expect(Number(timeout?.split(": ")[1]) * 60).toBeGreaterThan(
      Number(env.WAIT_SECONDS) + Number(env.POLL_SECONDS),
    );
  });

  it("lets only its first job read checks, and everything else only the contents", () => {
    expect(jobBlock(jobs.get(GATE) ?? [], "permissions")).toEqual([
      "    permissions:",
      "      contents: read",
      "      checks: read",
    ]);
    expect(significant(blocksOf(DEPLOY, "permissions", 0)[0]?.lines)).toEqual([
      "permissions:",
      "  contents: read",
    ]);
    for (const [id, lines] of jobs) {
      if (id !== GATE) expect(jobBlock(lines, "permissions")).toEqual([]);
    }
  });

  it.each([...jobs.keys()].filter((id) => id !== GATE))(
    "runs the %s job only on main, after the gate",
    (id) => {
      const lines = jobs.get(id) ?? [];
      expect(lines).toContain(ON_MAIN);
      expect(dependsOn(jobs, id, GATE)).toBe(true);
    },
  );

  it("deploys in the protected production environment", () => {
    expect(jobs.get("deploy")).toContain("    environment: production");
  });
});

describe("the wait for CI in the Deploy workflow", () => {
  const SHA = "0123abcd";
  const REPOSITORY = "example/app";
  const CHECK = allRequiredName();
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "deploy-wait-ci-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  type CheckRun = {
    id: number;
    status: string;
    conclusion?: string | null;
    name?: string;
    app?: string;
  };

  /**
   * Runs the step's script as GitHub does (bash -e -o pipefail), with a `gh`
   * that answers each call with the next of `responses` (the last one again
   * once they run out), or fails when that response is "error".
   */
  function runWait(
    responses: (CheckRun[] | "error")[],
    { waitSeconds = 60 } = {},
  ) {
    const { env, run } = stepOf(jobs.get(GATE) ?? [], WAIT_STEP);
    expect(run, `the gate job has a step "${WAIT_STEP}"`).toContain(
      "/check-runs",
    );
    responses.forEach((response, index) => {
      const body =
        response === "error"
          ? "error"
          : JSON.stringify({
              total_count: response.length,
              check_runs: response.map((checkRun) => ({
                id: checkRun.id,
                name: checkRun.name ?? env.CHECK,
                status: checkRun.status,
                conclusion: checkRun.conclusion ?? null,
                app: { slug: checkRun.app ?? "github-actions" },
              })),
            });
      writeFileSync(path.join(dir, `response-${index + 1}`), body);
    });
    writeFileSync(path.join(dir, "count"), String(responses.length));
    const gh = path.join(dir, "gh");
    writeFileSync(
      gh,
      [
        "#!/bin/bash",
        'dir=$(dirname "$0")',
        'printf "%s\\n" "$*" >> "$dir/calls"',
        'n=$(wc -l < "$dir/calls" | tr -d " ")',
        'last=$(cat "$dir/count")',
        'if [ "$n" -gt "$last" ]; then n=$last; fi',
        'if [ "$(cat "$dir/response-$n")" = error ]; then',
        '  echo "HTTP 502" >&2',
        "  exit 1",
        "fi",
        'cat "$dir/response-$n"',
        "",
      ].join("\n"),
    );
    chmodSync(gh, 0o755);
    const result = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", run],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}${path.delimiter}${process.env.PATH}`,
          GITHUB_REPOSITORY: REPOSITORY,
          CHECK: env.CHECK,
          SHA,
          POLL_SECONDS: "0",
          WAIT_SECONDS: String(waitSeconds),
        },
      },
    );
    const callsFile = path.join(dir, "calls");
    const calls = existsSync(callsFile)
      ? readFileSync(callsFile, "utf8").split("\n").filter(Boolean)
      : [];
    return {
      status: result.status,
      output: result.stdout + result.stderr,
      calls,
    };
  }

  it("asks GitHub for the check runs of that name on the commit", () => {
    const { calls } = runWait([
      [{ id: 1, status: "completed", conclusion: "success" }],
    ]);
    expect(calls).toEqual([
      `api -X GET repos/${REPOSITORY}/commits/${SHA}/check-runs -f check_name=${CHECK} -f filter=all -F per_page=100`,
    ]);
  });

  it("goes on when CI passed", () => {
    const { status, output } = runWait([
      [{ id: 1, status: "completed", conclusion: "success" }],
    ]);
    expect(status).toBe(0);
    expect(output).toContain(`CI passed for ${SHA}.`);
  });

  it("waits while the check is missing, queued or in progress", () => {
    const { status, output, calls } = runWait([
      [],
      [{ id: 1, status: "queued" }],
      [{ id: 1, status: "in_progress" }],
      [{ id: 1, status: "completed", conclusion: "success" }],
    ]);
    expect(status).toBe(0);
    expect(calls).toHaveLength(4);
    expect(output).toContain(`CI on ${SHA}: no "${CHECK}" check yet.`);
    expect(output).toContain(`CI on ${SHA}: queued.`);
    expect(output).toContain(`CI on ${SHA}: in_progress.`);
    expect(output).toContain(`CI passed for ${SHA}.`);
  });

  it.each(["failure", "cancelled", "skipped", "timed_out", "neutral"])(
    "fails at once when CI ended with %s",
    (conclusion) => {
      const { status, output, calls } = runWait([
        [{ id: 1, status: "completed", conclusion }],
      ]);
      expect(status).toBe(1);
      expect(calls).toHaveLength(1);
      expect(output).toContain(
        `::error::CI has not passed for ${SHA}: ${conclusion}. Fix main or wait for CI, then start the deploy again.`,
      );
      expect(output).not.toContain("CI passed");
    },
  );

  it("counts only the newest check run of that name", () => {
    const failedAgain = runWait([
      [
        { id: 7, status: "completed", conclusion: "failure" },
        { id: 5, status: "completed", conclusion: "success" },
      ],
    ]);
    expect(failedAgain.status).toBe(1);
    rmSync(path.join(dir, "calls"));
    const passedAgain = runWait([
      [
        { id: 5, status: "completed", conclusion: "failure" },
        { id: 7, status: "completed", conclusion: "success" },
      ],
    ]);
    expect(passedAgain.status).toBe(0);
  });

  it("ignores check runs of another name or from another app", () => {
    const { status, output } = runWait(
      [
        [
          { id: 8, status: "completed", conclusion: "success", name: "Tests" },
          { id: 9, status: "completed", conclusion: "success", app: "other" },
        ],
      ],
      { waitSeconds: 0 },
    );
    expect(status).toBe(1);
    expect(output).toContain(
      `::error::CI has not passed for ${SHA}: still no "${CHECK}" check yet after 0 minutes.`,
    );
  });

  it("fails when CI is still running at the end of the wait", () => {
    const { status, output } = runWait([[{ id: 1, status: "in_progress" }]], {
      waitSeconds: 0,
    });
    expect(status).toBe(1);
    expect(output).toContain(
      `::error::CI has not passed for ${SHA}: still in_progress after 0 minutes. Fix main or wait for CI, then start the deploy again.`,
    );
  });

  it("fails when GitHub cannot be asked", () => {
    const { status, output } = runWait(["error"]);
    expect(status).not.toBe(0);
    expect(output).toContain("HTTP 502");
    expect(output).not.toContain("CI passed");
  });
});
