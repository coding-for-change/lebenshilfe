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
//   for the CI run of the push to main for the commit and goes on only when it
//   passed; nothing lets the run go on past a failure of that job;
// - every other job needs that job, directly or through another job, and
//   checks the ref itself as well;
// - the deploy job runs in the protected `production` environment, whose
//   branch rule and required approval live in the repository settings;
// - deploys from main queue one at a time, and a refused run stays out of
//   that queue.
// The workflows are read line by line with the helper the dependency policy
// uses for ci.yml, so the lines below must keep exactly this form. The wait
// for CI runs here as GitHub runs it, with a stand-in for `gh`.

const WORKFLOWS = path.resolve(import.meta.dirname, "../../.github/workflows");
const DEPLOY = readFileSync(path.join(WORKFLOWS, "deploy.yml"), "utf8");
const GATE = "gate";
const WAIT_STEP = "Wait for CI on this commit";
const ON_MAIN = "    if: github.ref == 'refs/heads/main'";
const OFF_MAIN = "        if: github.ref != 'refs/heads/main'";
const REFUSAL = "::error::Production deploys run only from main.";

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

/** A `key:` block at `indent` spaces, its blank lines and comments left out. */
function blockOf(lines: string[] | string, key: string, indent: number) {
  const text = typeof lines === "string" ? lines : lines.join("\n");
  return significant(blocksOf(text, key, indent)[0]?.lines);
}

/**
 * A step of a job, by name: its `env:` values and its `run:` script. The
 * script ends at the first line indented less than its own lines, so a
 * comment above the next step is not part of it.
 */
function stepOf(lines: string[], name: string) {
  const start = lines.indexOf(`      - name: ${name}`);
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith("      - "),
  );
  const step = start < 0 ? [] : lines.slice(start, end < 0 ? undefined : end);
  const env: Record<string, string> = {};
  for (const line of blockOf(step, "env", 8)) {
    const match = /^ {10}([A-Z_]+): (.*)$/.exec(line);
    if (match) env[match[1]] = match[2];
  }
  const runAt = step.findIndex((line) => line.startsWith("        run:"));
  const script: string[] = [];
  for (const line of runAt < 0 ? [] : step.slice(runAt + 1)) {
    if (line.trim() !== "" && !line.startsWith(" ".repeat(10))) break;
    script.push(line.slice(10));
  }
  return { env, run: script.join("\n").trimEnd() };
}

const jobs = jobsOf(DEPLOY);
const gate = jobs.get(GATE) ?? [];
const wait = stepOf(gate, WAIT_STEP);

describe("the Deploy workflow", () => {
  it("is started by hand only", () => {
    expect(blockOf(DEPLOY, "on", 0)).toEqual(["on:", "  workflow_dispatch:"]);
  });

  it("has the gate job, a build job and a deploy job", () => {
    expect([...jobs.keys()]).toEqual(
      expect.arrayContaining([GATE, "build", "deploy"]),
    );
  });

  it("fails its first job with a clear message outside main", () => {
    expect(needsOf(gate)).toEqual([]);
    expect(gate).toContain(OFF_MAIN);
    expect(stepOf(gate, "Refuse any branch or tag but main").run).toBe(
      [`echo "${REFUSAL} This run is on $GITHUB_REF."`, "exit 1"].join("\n"),
    );
  });

  it("stops the run when its first job fails", () => {
    const refusal = gate.findIndex((line) => line.includes(REFUSAL));
    expect(gate.slice(refusal + 1, refusal + 2)).toEqual(["          exit 1"]);
    expect(gate.filter((line) => /^\s+continue-on-error:/.test(line))).toEqual(
      [],
    );
    // Only the refusal is conditional: the wait for CI runs on every run that
    // gets past it.
    expect(gate.filter((line) => /^\s+if:/.test(line))).toEqual([OFF_MAIN]);
  });

  it("waits in its first job for the CI run of the push to main", () => {
    expect(wait.env).toMatchObject({
      SHA: "${{ github.sha }}",
      GH_TOKEN: "${{ github.token }}",
    });
    expect(wait.run).toContain("/actions/workflows/$CI_WORKFLOW/runs");
    // CI_WORKFLOW names a workflow in this repository that runs on every
    // push to main, so every commit on main gets a run to wait for.
    const ci = path.join(WORKFLOWS, wait.env.CI_WORKFLOW ?? "");
    expect(existsSync(ci), `${ci} exists`).toBe(true);
    const on = blockOf(readFileSync(ci, "utf8"), "on", 0);
    expect(blockOf(on, "push", 2)).toEqual(["  push:", "    branches: [main]"]);
  });

  it("gives its first job time to end the wait with its own message", () => {
    const timeout = gate.find((line) =>
      line.startsWith("    timeout-minutes: "),
    );
    expect(Number(wait.env.WAIT_SECONDS)).toBeGreaterThan(0);
    expect(Number(timeout?.split(": ")[1]) * 60).toBeGreaterThan(
      Number(wait.env.WAIT_SECONDS) + Number(wait.env.POLL_SECONDS),
    );
  });

  it("lets only its first job read Actions runs, and everything else only the contents", () => {
    expect(blockOf(gate, "permissions", 4)).toEqual([
      "    permissions:",
      "      contents: read",
      "      actions: read",
    ]);
    expect(blockOf(DEPLOY, "permissions", 0)).toEqual([
      "permissions:",
      "  contents: read",
    ]);
    for (const [id, lines] of jobs) {
      if (id !== GATE) expect(blockOf(lines, "permissions", 4)).toEqual([]);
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

  it("deploys from main one at a time, and keeps refused runs out of that queue", () => {
    expect(blockOf(DEPLOY, "concurrency", 0)).toEqual([
      "concurrency:",
      "  group: ${{ github.ref == 'refs/heads/main' && 'deploy-production' || format('deploy-refused-{0}', github.ref) }}",
      "  cancel-in-progress: false",
    ]);
  });

  // The stage production runs upgrades its Alpine packages (Dockerfile,
  // `apk upgrade`). From the build cache, that layer would stay as it was
  // until the next digest bump, so the build step leaves the cache out for
  // that stage (DECISIONS.md, "The runner stage upgrades Alpine's packages at
  // build time"). tests/unit/dockerfile.test.ts checks that the stage is
  // called runner and runs the upgrade.
  it("builds the stage production runs without cache", () => {
    const build = jobs.get("build") ?? [];
    const start = build.indexOf("      - name: Build and push");
    const end = build.findIndex(
      (line, index) => index > start && line.startsWith("      - "),
    );
    const step = start < 0 ? [] : build.slice(start, end < 0 ? undefined : end);
    expect(
      step.some((line) =>
        line.startsWith("        uses: docker/build-push-action@"),
      ),
    ).toBe(true);
    expect(blockOf(step, "with", 8)).toContain(
      "          no-cache-filters: runner",
    );
  });
});

describe("the wait for CI in the Deploy workflow", () => {
  const SHA = "0123abcd";
  const REPOSITORY = "example/app";
  const CI_WORKFLOW = wait.env.CI_WORKFLOW;
  const MISSING = `no ${CI_WORKFLOW} run of the push to main yet`;
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "deploy-wait-ci-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A workflow run as the API lists it; by default CI of the push to main. */
  type WorkflowRun = {
    id: number;
    status: string;
    conclusion?: string;
    event?: string;
    head_branch?: string;
    head_sha?: string;
    run_attempt?: number;
  };

  /**
   * Runs the step's script as GitHub does (bash -e -o pipefail), with a `gh`
   * that answers each call with the next of `responses` (the last one again
   * once they run out), or fails when that response is "error".
   */
  function runWait(
    responses: (WorkflowRun[] | "error")[],
    { waitSeconds = 60 } = {},
  ) {
    expect(wait.run, `the gate job has a step "${WAIT_STEP}"`).toContain(
      "/runs",
    );
    rmSync(path.join(dir, "calls"), { force: true });
    responses.forEach((response, index) => {
      const body =
        response === "error"
          ? "error"
          : JSON.stringify({
              total_count: response.length,
              workflow_runs: response.map((run) => ({
                event: "push",
                head_branch: "main",
                head_sha: SHA,
                run_attempt: 1,
                conclusion: null,
                ...run,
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
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", wait.run],
      {
        encoding: "utf8",
        // A broken deadline must fail the test, not hang the job.
        timeout: 10_000,
        env: {
          ...process.env,
          PATH: `${dir}${path.delimiter}${process.env.PATH}`,
          GITHUB_REPOSITORY: REPOSITORY,
          CI_WORKFLOW,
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

  it("asks GitHub for the CI runs of the push of the commit to main", () => {
    const { calls } = runWait([
      [{ id: 1, status: "completed", conclusion: "success" }],
    ]);
    expect(calls).toEqual([
      `api -X GET repos/${REPOSITORY}/actions/workflows/${CI_WORKFLOW}/runs -f event=push -f branch=main -f head_sha=${SHA} -F per_page=100`,
    ]);
  });

  it("goes on when CI passed", () => {
    const { status, output, calls } = runWait([
      [{ id: 1, status: "completed", conclusion: "success" }],
    ]);
    expect(status).toBe(0);
    expect(calls).toHaveLength(1);
    expect(output).toContain(`CI passed for ${SHA}.`);
  });

  it("waits while there is no run yet, or it is queued or in progress", () => {
    const { status, output, calls } = runWait([
      [],
      [{ id: 1, status: "queued" }],
      [{ id: 1, status: "in_progress" }],
      [{ id: 1, status: "completed", conclusion: "success" }],
    ]);
    expect(status).toBe(0);
    expect(calls).toHaveLength(4);
    expect(output).toContain(`CI on ${SHA}: ${MISSING}.`);
    expect(output).toContain(`CI on ${SHA}: queued.`);
    expect(output).toContain(`CI on ${SHA}: in_progress.`);
    expect(output).toContain(`CI passed for ${SHA}.`);
  });

  it.each([
    "failure",
    "cancelled",
    "skipped",
    "timed_out",
    "neutral",
    "startup_failure",
  ])("fails at once when CI ended with %s", (conclusion) => {
    const { status, output, calls } = runWait([
      [{ id: 1, status: "completed", conclusion }],
    ]);
    expect(status).toBe(1);
    expect(calls).toHaveLength(1);
    expect(output).toContain(
      `::error::CI has not passed for ${SHA}: ${conclusion}. Fix main or wait for CI, then start the deploy again.`,
    );
    expect(output).not.toContain("CI passed");
  });

  it("waits for CI started again after a failure, and goes on when it passed", () => {
    const { status, output, calls } = runWait([
      [{ id: 1, status: "in_progress", run_attempt: 2 }],
      [{ id: 1, status: "completed", conclusion: "success", run_attempt: 2 }],
    ]);
    expect(status).toBe(0);
    expect(calls).toHaveLength(2);
    expect(output).toContain(`CI on ${SHA}: in_progress.`);
    expect(output).toContain(`CI passed for ${SHA}.`);
  });

  it("counts only the newest run", () => {
    const failedAgain = runWait([
      [
        { id: 7, status: "completed", conclusion: "failure" },
        { id: 5, status: "completed", conclusion: "success" },
      ],
    ]);
    expect(failedAgain.status).toBe(1);
    const passedAgain = runWait([
      [
        { id: 5, status: "completed", conclusion: "failure" },
        { id: 7, status: "completed", conclusion: "success" },
      ],
    ]);
    expect(passedAgain.status).toBe(0);
  });

  it("ignores the CI of a pull request on the same commit", () => {
    // A pull request from main into another branch: its CI runs on the same
    // commit and the same head branch, but tests main merged into that branch.
    const pullRequest = { event: "pull_request", head_branch: "main" };
    const passedInPullRequestOnly = runWait(
      [[{ id: 9, status: "completed", conclusion: "success", ...pullRequest }]],
      { waitSeconds: 0 },
    );
    expect(passedInPullRequestOnly.status).toBe(1);
    expect(passedInPullRequestOnly.output).toContain(
      `::error::CI has not passed for ${SHA}: still ${MISSING} after 0 minutes.`,
    );
    const failedInPullRequestLater = runWait([
      [
        { id: 9, status: "completed", conclusion: "failure", ...pullRequest },
        { id: 5, status: "completed", conclusion: "success" },
      ],
    ]);
    expect(failedInPullRequestLater.status).toBe(0);
  });

  it("ignores runs of another branch or another commit", () => {
    const { status, output } = runWait(
      [
        [
          {
            id: 8,
            status: "completed",
            conclusion: "success",
            head_sha: "f00",
          },
          {
            id: 9,
            status: "completed",
            conclusion: "success",
            head_branch: "x",
          },
        ],
      ],
      { waitSeconds: 0 },
    );
    expect(status).toBe(1);
    expect(output).toContain(`still ${MISSING} after 0 minutes.`);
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
