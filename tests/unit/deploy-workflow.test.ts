import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { blocksOf } from "../../scripts/check-dependency-policy.mjs";

// Production deploys run only from main (docs-internal/DECISIONS.md,
// "Production deploys only from main"). The Deploy workflow can be started by
// hand on any branch or tag, so:
// - its first job, main-only, fails with a clear message outside main;
// - every other job needs that job, directly or through another job, and
//   checks the ref itself as well;
// - the deploy job runs in the protected `production` environment, whose
//   branch rule (repository settings) allows only main.
// The workflow is read line by line with the helper the dependency policy
// uses for ci.yml, so the expressions below must keep exactly this form.

const WORKFLOW = path.resolve(
  import.meta.dirname,
  "../../.github/workflows/deploy.yml",
);
const GATE = "main-only";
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

describe("the Deploy workflow runs only from main", () => {
  const jobs = jobsOf(readFileSync(WORKFLOW, "utf8"));

  it("has the check job, a build job and a deploy job", () => {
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

  it.each([...jobs.keys()].filter((id) => id !== GATE))(
    "runs the %s job only on main, after the check",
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
