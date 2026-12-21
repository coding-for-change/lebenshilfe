import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  ASK_MODES as DEPENDENCY_ASK_MODES,
  decide as dependencyDecide,
  EXPLAINED,
  promptText,
} from "./dependency-guard.mjs";
import {
  ASK_MODES,
  commandChange,
  contentChange,
  coverageChange,
  decide,
  fallback,
  fileChange,
  findingOf,
  load,
  main,
  readCurrent,
  respond,
  selectionChange,
  SHARED,
  workflowChange,
} from "./quality-gate-guard.mjs";

const HOOK = fileURLToPath(
  new URL("./quality-gate-guard.mjs", import.meta.url),
);

// --- Fixtures: a small repository, held in memory -------------------------

const ROOT = "/repo";
const CONFIG = `import { defineConfig } from "vitest/config";
import { coverageExclude, coverageInclude } from "./scripts/coverage-scope.mjs";

export default defineConfig({
  resolve: { alias: { "@": "./src" } },
  test: {
    setupFiles: ["./tests/setup.ts"],
    coverage: {
      provider: "v8",
      include: coverageInclude,
      exclude: coverageExclude,
      reporter: ["text-summary", "json"],
      thresholds: {
        statements: 3,
        branches: 3,
        functions: 1,
        lines: 3,
      },
    },
  },
});
`;
const CI = `name: CI

on:
  pull_request:

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: npm run lint

  test:
    runs-on: ubuntu-latest
    steps:
      - run: npm run test:coverage
      - name: Check coverage of changed lines
        run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80

  all-required:
    if: always()
    needs: [lint, test]
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
`;
const AGENTS = `# Rules

## 7. QUALITY GATES

### DEPENDENCY OVERRIDES AND THE AUDIT GATE

Ask before overrides.

### TEST COVERAGE AND THE TEST GATES

Ask before lowering a threshold.

## 8. LATER

Something else.
`;
const PACKAGE_JSON = `${JSON.stringify(
  {
    scripts: { test: "vitest run", "test:coverage": "vitest run --coverage" },
    overrides: { a: "1" },
  },
  null,
  2,
)}\n`;
const TEST_FILE = 'import { it } from "vitest";\n\nit("works", () => {});\n';
const CODE_FILE = "export function a(x) {\n  return x ? 1 : 2;\n}\n";
const FILES = {
  [`${ROOT}/vitest.config.mts`]: CONFIG,
  [`${ROOT}/.github/workflows/ci.yml`]: CI,
  [`${ROOT}/AGENTS.md`]: AGENTS,
  [`${ROOT}/package.json`]: PACKAGE_JSON,
  [`${ROOT}/scripts/coverage-scope.mjs`]:
    "export const coverageExclude = [];\n",
  [`${ROOT}/scripts/check-changed-coverage.mjs`]: "// changed lines\n",
  [`${ROOT}/scripts/check-quality-gates.mjs`]: "// quality gates\n",
  [`${ROOT}/.github/quality-gate-exceptions.json`]: '{ "exceptions": [] }\n',
  [`${ROOT}/.claude/hooks/quality-gate-guard.mjs`]: "// guard\n",
  [`${ROOT}/src/lib/a.ts`]: CODE_FILE,
  [`${ROOT}/src/lib/a.test.ts`]: TEST_FILE,
  [`${ROOT}/tests/db/helpers.ts`]: "export const x = 1;\n",
};
const readFile = (path) => FILES[path] ?? "";

const hook = (call, mode = "default", read = readFile) =>
  decide(
    { session_id: "s", cwd: ROOT, permission_mode: mode, ...call },
    { readFile: read },
  );
const edit = (path, old_string, new_string, extra = {}) => ({
  tool_name: "Edit",
  tool_input: {
    file_path: `${ROOT}/${path}`,
    old_string,
    new_string,
    ...extra,
  },
});
const write = (path, content) => ({
  tool_name: "Write",
  tool_input: { file_path: `${ROOT}/${path}`, content },
});
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });

/**
 * Asserts the call is asked about (default mode) and denied without a person,
 * naming `what`; `read` reads the files (default: the fixtures above).
 */
function expectAsked(call, what, read = readFile) {
  const answer = hook(call, "default", read)?.hookSpecificOutput;
  expect(answer).toMatchObject({
    hookEventName: "PreToolUse",
    permissionDecision: "ask",
  });
  expect(answer.additionalContext).toContain(`this call ${what}`);
  expect(answer.permissionDecisionReason).toMatch(
    /^[A-Z].*\. Approve only if Claude has explained this change in the chat first\.$/,
  );
  const denied = hook(call, "dontAsk", read)?.hookSpecificOutput;
  expect(denied.permissionDecision).toBe("deny");
  expect(denied.permissionDecisionReason).toContain(`this call ${what}`);
  return answer.permissionDecisionReason;
}

/**
 * Asserts a shell command is refused in every mode, as one that writes
 * `target` itself, and told to use the Edit tool.
 */
function expectShellRefused(call, target, how = "from the shell") {
  for (const mode of ["default", "auto", "bypassPermissions"]) {
    expect(hook(call, mode)?.hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `Refused by the quality gate guard (.claude/hooks/quality-gate-guard.mjs): this call writes ${target} ${how}. Change this file with the Edit tool, so the developer sees a short, readable diff.`,
    });
  }
}

const expectAllowed = (call) => {
  expect(hook(call)).toBeNull();
  expect(hook(call, "bypassPermissions")).toBeNull();
};

// --- The decision ----------------------------------------------------------

describe("permission modes", () => {
  const call = edit("vitest.config.mts", "branches: 3,", "branches: 2,");

  it.each([["default"], ["plan"], ["auto"], [undefined]])(
    "asks in %s mode, in plain words with the risk",
    (mode) => {
      expect(hook(call, mode).hookSpecificOutput).toEqual({
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason:
          "Lowers the coverage thresholds (branches 3 to 2) in vitest.config.mts. Less of the code then needs tests, so bugs can reach production unnoticed. Approve only if Claude has explained this change in the chat first.",
        additionalContext:
          "The guard asked because this call lowers coverage thresholds in vitest.config.mts (branches 3 to 2). If you have not explained it in the chat yet, do it now: what changes, why, why tests cannot do instead, and the risks (AGENTS.md, section 7). A weakened gate also needs an entry in .github/quality-gate-exceptions.json, or CI fails.",
      });
    },
  );

  it.each([["acceptEdits"], ["bypassPermissions"], ["dontAsk"], ["unknown"]])(
    "denies in %s mode, where no one would be asked",
    (mode) => {
      const answer = hook(call, mode).hookSpecificOutput;
      expect(answer.permissionDecision).toBe("deny");
      expect(answer.permissionDecisionReason).toMatch(
        /^Blocked by the quality gate guard \(\.claude\/hooks\/quality-gate-guard\.mjs\): this call lowers coverage thresholds/,
      );
      expect(answer.permissionDecisionReason).toContain(
        `In the "${mode}" permission mode no one would be asked to approve it. Do not try another way`,
      );
      expect(answer).not.toHaveProperty("additionalContext");
    },
  );

  it("respond() asks in plain words, and tells Claude what the call does", () => {
    const finding = {
      decision: "ask",
      why: "does x",
      say: { verb: "Changes", part: "x", file: "y.ts" },
      risk: "X is risky.",
      context: "Explain x.",
    };
    expect(respond("plan", finding).hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason:
        "Changes x in y.ts. X is risky. Approve only if Claude has explained this change in the chat first.",
      additionalContext: "Explain x.",
    });
    expect(
      respond("dontAsk", finding).hookSpecificOutput.permissionDecisionReason,
    ).toContain("this call does x.");
  });

  it("says one finding as the dependency guard's promptText() does", () => {
    for (const finding of [
      fileChange(
        `${ROOT}/vitest.config.mts`,
        CONFIG,
        CONFIG.replace("lines: 3", "lines: 1"),
        "vitest.config.mts",
      ),
      commandChange("git checkout -- vitest.config.mts"),
      commandChange("git stash pop && cat AGENTS.md"),
    ]) {
      expect(
        respond("default", finding).hookSpecificOutput.permissionDecisionReason,
      ).toBe(promptText([finding]));
    }
    expect(EXPLAINED).toBe(
      "Approve only if Claude has explained this change in the chat first.",
    );
  });
});

describe("vitest.config.mts", () => {
  it("asks before a threshold is lowered or removed", () => {
    expectAsked(
      edit(
        "vitest.config.mts",
        "branches: 3,\n        functions: 1,",
        "branches: 2,\n        functions: 0,",
      ),
      "lowers coverage thresholds in vitest.config.mts (branches 3 to 2, functions 1 to 0)",
    );
    expectAsked(
      edit("vitest.config.mts", "        lines: 3,\n", ""),
      "lowers coverage thresholds in vitest.config.mts (lines 3 to none)",
    );
  });

  it("asks before the rest of the coverage section changes", () => {
    const what = "changes the coverage section of vitest.config.mts";
    expectAsked(
      edit(
        "vitest.config.mts",
        "exclude: coverageExclude,",
        'exclude: [...coverageExclude, "src/x/**"],',
      ),
      what,
    );
    expectAsked(edit("vitest.config.mts", '"text-summary", ', ""), what);
    expectAsked(
      edit("vitest.config.mts", 'provider: "v8",', 'provider: "istanbul",'),
      what,
    );
  });

  it("lets thresholds be raised and new ones added", () => {
    expectAllowed(edit("vitest.config.mts", "branches: 3,", "branches: 4,"));
    expectAllowed(
      edit(
        "vitest.config.mts",
        "lines: 3,",
        "lines: 3,\n        perFile: true,",
      ),
    );
  });

  it("lets the rest of the config change", () => {
    expectAllowed(edit("vitest.config.mts", '"./src"', '"./src/"'));
    expectAllowed(
      edit(
        "vitest.config.mts",
        'setupFiles: ["./tests/setup.ts"],',
        'setupFiles: ["./tests/setup.ts"],\n    testTimeout: 10000,',
      ),
    );
    expectAllowed(
      write(
        "vitest.config.mts",
        CONFIG.replace("resolve: {", "plugins: [],\n  resolve: {"),
      ),
    );
  });

  it("asks before an ignore hint goes into the config", () => {
    expectAsked(
      edit(
        "vitest.config.mts",
        "export default",
        "/* v8 ignore next */\nexport default",
      ),
      "adds a coverage ignore hint to vitest.config.mts",
    );
  });
});

// Code review of #392: an exclude in vitest.config.mts or a second config
// took tests out of the run, and the guard let the edit through.
describe("which tests run", () => {
  const what =
    "changes which test files vitest.config.mts runs (include, exclude or projects), which can take tests out of the run";

  it("asks before include, exclude or projects change", () => {
    const setup = 'setupFiles: ["./tests/setup.ts"],';
    expectAsked(
      edit(
        "vitest.config.mts",
        setup,
        `${setup}\n    exclude: ["tests/db/**"],`,
      ),
      what,
    );
    expectAsked(
      edit(
        "vitest.config.mts",
        setup,
        `${setup}\n    projects: [{ test: { include: ["src/**/*.test.ts"] } }],`,
      ),
      what,
    );
    expectAsked(
      edit("vitest.config.mts", setup, `${setup}\n    dir: "src",`),
      what,
    );
  });

  it("lets other test settings change", () => {
    expectAllowed(
      edit(
        "vitest.config.mts",
        'setupFiles: ["./tests/setup.ts"],',
        'setupFiles: ["./tests/setup.ts", "./tests/more.ts"],',
      ),
    );
    expect(selectionChange("v.mts", CONFIG, CONFIG)).toBeNull();
  });

  it.each([
    ["vitest.config.ts"],
    ["vitest.config.js"],
    ["vitest.workspace.ts"],
    ["vitest.projects.json"],
    ["packages/x/vitest.config.ts"],
  ])("asks before %s is created or changed", (path) => {
    const name = path.split("/").at(-1);
    expectAsked(
      write(path, "export default {};\n"),
      `creates or changes ${name}, another Vitest config: Vitest loads vitest.config.ts before vitest.config.mts`,
    );
  });

  it("asks before vitest.config.mts is created where there is none", () => {
    expectAsked(
      write(
        "packages/x/vitest.config.mts",
        'export default { test: { include: ["a"] } };\n',
      ),
      "changes which test files vitest.config.mts runs",
    );
  });
});

describe("guarded files", () => {
  it("asks before the coverage scope changes", () => {
    expectAsked(
      edit("scripts/coverage-scope.mjs", "[]", '["src/legacy/**"]'),
      "changes which files count for coverage (scripts/coverage-scope.mjs)",
    );
  });

  it.each([
    ["scripts/check-changed-coverage.mjs", "check-changed-coverage.mjs"],
    ["scripts/check-quality-gates.mjs", "check-quality-gates.mjs"],
    // Its comparison decides which job changes count as stricter.
    ["scripts/check-dependency-policy.mjs", "check-dependency-policy.mjs"],
    [".claude/hooks/quality-gate-guard.mjs", "quality-gate-guard.mjs"],
    // What it reports decides whether a test marked fails fails the build.
    ["scripts/test-modes-reporter.mjs", "test-modes-reporter.mjs"],
  ])("asks before %s changes", (path, name) => {
    expectAsked(
      write(path, "// off\n"),
      `changes the enforcement of the test gates (${name})`,
    );
  });

  it("refuses a change of the test-modes reporter from the shell", () => {
    expectShellRefused(
      bash("echo > scripts/test-modes-reporter.mjs"),
      "scripts/test-modes-reporter.mjs",
    );
  });

  it("asks before the exceptions change", () => {
    expectAsked(
      edit(".github/quality-gate-exceptions.json", "[]", "[{}]"),
      "changes the exceptions to the test gates (.github/quality-gate-exceptions.json)",
    );
  });

  it("asks before the test job changes", () => {
    const what = 'changes the "test" job in .github/workflows/ci.yml';
    expectAsked(edit(".github/workflows/ci.yml", "--min 80", "--min 70"), what);
    expectAsked(
      edit(
        ".github/workflows/ci.yml",
        "      - run: npm run test:coverage\n",
        "",
      ),
      what,
    );
    expectAsked(
      edit(
        ".github/workflows/ci.yml",
        "  test:\n    runs-on: ubuntu-latest\n",
        "  test:\n    runs-on: ubuntu-latest\n    continue-on-error: true\n",
      ),
      what,
    );
  });

  it("asks before the all-required job is weakened", () => {
    const what = 'changes the "all-required" job in .github/workflows/ci.yml';
    expectAsked(
      edit(".github/workflows/ci.yml", "needs: [lint, test]", "needs: [test]"),
      what,
    );
    expectAsked(
      edit(".github/workflows/ci.yml", "    if: always()\n", ""),
      what,
    );
    expectAsked(edit(".github/workflows/ci.yml", "echo ok", "exit 0"), what);
  });

  // Each step of the test and all-required jobs that runs a command names its
  // shell, so that no `defaults: run: shell:` reaches it: with
  // `shell: "true {0}"` there, the tests and the gates would pass without
  // running. On the repository's own ci.yml.
  describe("the shell of the steps that run the checks", () => {
    const CI_YML = readFileSync(
      new URL("../../.github/workflows/ci.yml", import.meta.url),
      "utf8",
    );
    const read = (path) =>
      path === `${ROOT}/.github/workflows/ci.yml` ? CI_YML : readFile(path);
    const NO_OP = 'shell: "true {0}"';
    const TEST_JOB = 'changes the "test" job in .github/workflows/ci.yml';
    const AGGREGATOR =
      'changes the "all-required" job in .github/workflows/ci.yml';
    const GATE_STEP =
      '        run: node scripts/check-quality-gates.mjs --base "origin/$BASE_REF" --test-report coverage/test-report.json\n        shell: bash\n';
    const TEST_STEP =
      "        run: npm run test:coverage\n        shell: bash\n";
    const AGGREGATOR_STEP = "        shell: bash\n        run: |\n";
    const E2E_JOB = 'changes the "e2e" job in .github/workflows/ci.yml';
    const E2E_STEP = "        run: npm run test:e2e\n        shell: bash\n";

    it.each([
      [
        "removes `shell: bash` from the test step",
        TEST_STEP,
        "        run: npm run test:coverage\n",
        TEST_JOB,
      ],
      [
        "gives the quality-gate step a no-op shell",
        GATE_STEP,
        GATE_STEP.replace("shell: bash", NO_OP),
        TEST_JOB,
      ],
      [
        "adds a job-level defaults: to the test job",
        "    name: Tests\n",
        `    name: Tests\n    defaults:\n      run:\n        ${NO_OP}\n`,
        TEST_JOB,
      ],
      [
        "removes `shell: bash` from the all-required step",
        AGGREGATOR_STEP,
        "        run: |\n",
        AGGREGATOR,
      ],
      [
        "gives the all-required step a no-op shell",
        AGGREGATOR_STEP,
        AGGREGATOR_STEP.replace("shell: bash", NO_OP),
        AGGREGATOR,
      ],
      [
        "adds a job-level defaults: to the all-required job",
        "    name: All required CI passed\n",
        `    name: All required CI passed\n    defaults:\n      run:\n        ${NO_OP}\n`,
        AGGREGATOR,
      ],
      [
        "removes `shell: bash` from the browser-test step",
        E2E_STEP,
        "        run: npm run test:e2e\n",
        E2E_JOB,
      ],
      [
        "lets the browser-test step fail without failing the job",
        E2E_STEP,
        `${E2E_STEP}        continue-on-error: true\n`,
        E2E_JOB,
      ],
      [
        "adds a job-level defaults: to the e2e job",
        "    name: E2E\n",
        `    name: E2E\n    defaults:\n      run:\n        ${NO_OP}\n`,
        E2E_JOB,
      ],
    ])("asks before an edit that %s", (_, from, to, what) => {
      expect(CI_YML.split(from)).toHaveLength(2);
      expectAsked(edit(".github/workflows/ci.yml", from, to), what, read);
    });

    it("lets a raised --min and check steps at the end of both jobs through", () => {
      const upload = "          path: coverage/\n";
      const step =
        "\n      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n";
      expect(CI_YML.split(upload)).toHaveLength(2);
      expect(CI_YML.endsWith('echo "Every required job succeeded."\n')).toBe(
        true,
      );
      const call = write(
        ".github/workflows/ci.yml",
        `${CI_YML.replace("--min 80", "--min 85").replace(upload, `${upload}${step}`)}${step}`,
      );
      expect(hook(call, "default", read)).toBeNull();
      expect(hook(call, "bypassPermissions", read)).toBeNull();
    });

    it("lets a check step at the end of the e2e job through", () => {
      const end = "          retention-days: 14\n";
      const step =
        "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n";
      expect(CI_YML.split(end)).toHaveLength(2);
      const call = edit(".github/workflows/ci.yml", end, `${end}${step}`);
      expect(hook(call, "default", read)).toBeNull();
      expect(hook(call, "bypassPermissions", read)).toBeNull();
    });

    // The workflow-level `defaults:` reaches every job; the dependency guard,
    // which runs next to this one, asks about it.
    it("leaves a workflow-level defaults: to the dependency guard, which asks", () => {
      const call = edit(
        ".github/workflows/ci.yml",
        "\njobs:\n",
        `\ndefaults:\n  run:\n    ${NO_OP}\n\njobs:\n`,
      );
      expect(CI_YML.split("\njobs:\n")).toHaveLength(2);
      expect(hook(call, "default", read)).toBeNull();
      const answer = dependencyDecide(
        { session_id: "s", cwd: ROOT, permission_mode: "default", ...call },
        { readFile: read },
      )?.hookSpecificOutput;
      expect(answer).toMatchObject({ permissionDecision: "ask" });
      expect(answer.additionalContext).toContain(
        "this call changes the CI trigger, the workflow-level env, defaults or another top-level key",
      );
    });
  });

  // Changes that only make the test or the all-required job stricter pass
  // CI without a new canonical copy (scripts/check-quality-gates.mjs), so
  // the guard lets them through too; it asked before. Stricter than the file
  // as it is.
  describe("stricter changes to the test and all-required jobs", () => {
    const TEST_JOB = 'changes the "test" job in .github/workflows/ci.yml';
    const AGGREGATOR =
      'changes the "all-required" job in .github/workflows/ci.yml';
    const GATE =
      '        run: node scripts/check-changed-coverage.mjs --base "origin/$BASE_REF" --min 80\n';
    const STEP =
      "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n";
    const afterTests = (lines) =>
      edit(".github/workflows/ci.yml", GATE, `${GATE}${lines}`);
    const afterAggregator = (lines) =>
      edit(
        ".github/workflows/ci.yml",
        "      - run: echo ok\n",
        `      - run: echo ok\n${lines}`,
      );

    it.each([["85"], ["100"], ["80.5"]])("lets --min be raised: %s", (min) => {
      expectAllowed(
        edit(".github/workflows/ci.yml", "--min 80", `--min ${min}`),
      );
    });

    it("lets a check step be added after the last step of either job", () => {
      expectAllowed(afterTests(STEP));
      expectAllowed(afterAggregator(STEP));
      expectAllowed(
        afterAggregator(
          "\n      # Also the schema.\n      - shell: bash\n        run: |\n          npx prisma validate\n",
        ),
      );
    });

    it.each([["101"], ["79"], ["80 || true"]])(
      "asks before --min becomes %s",
      (min) => {
        expectAsked(
          edit(".github/workflows/ci.yml", "--min 80", `--min ${min}`),
          TEST_JOB,
        );
      },
    );

    it("asks before a raised --min goes down again, also above the canonical one", () => {
      const read = (path) =>
        path === `${ROOT}/.github/workflows/ci.yml`
          ? CI.replace("--min 80", "--min 90")
          : readFile(path);
      expectAsked(
        edit(".github/workflows/ci.yml", "--min 90", "--min 85"),
        TEST_JOB,
        read,
      );
    });

    it.each([
      [
        "with `continue-on-error:`",
        "      - run: echo x\n        shell: bash\n        continue-on-error: true\n",
      ],
      [
        "with `if:`",
        "      - if: always()\n        run: echo x\n        shell: bash\n",
      ],
      ["without `shell: bash`", "      - run: echo x\n"],
      [
        "with its own TEST_DATABASE_URL",
        '      - run: echo x\n        shell: bash\n        env:\n          TEST_DATABASE_URL: ""\n',
      ],
      ["as a key of the last step", "          more: x\n"],
      ["as only a comment", "      # Nothing.\n"],
    ])("asks before a step added at the end %s", (_, lines) => {
      expectAsked(afterTests(lines), TEST_JOB);
      expectAsked(afterAggregator(lines), AGGREGATOR);
    });

    it("asks before a step added before the existing ones", () => {
      expectAsked(
        edit(
          ".github/workflows/ci.yml",
          "      - run: npm run test:coverage\n",
          `${STEP}      - run: npm run test:coverage\n`,
        ),
        TEST_JOB,
      );
      expectAsked(
        edit(
          ".github/workflows/ci.yml",
          "      - run: echo ok\n",
          `${STEP}      - run: echo ok\n`,
        ),
        AGGREGATOR,
      );
    });

    it("still asks before a comment in either job changes", () => {
      expectAsked(
        edit(
          ".github/workflows/ci.yml",
          "  test:\n    runs-on: ubuntu-latest\n",
          "  test:\n    # The tests.\n    runs-on: ubuntu-latest\n",
        ),
        TEST_JOB,
      );
      expectAsked(
        edit(
          ".github/workflows/ci.yml",
          "    if: always()\n",
          "    # Always.\n    if: always()\n",
        ),
        AGGREGATOR,
      );
    });
  });

  it("lets a job be added to the needs, and other jobs change", () => {
    expectAllowed(
      edit(
        ".github/workflows/ci.yml",
        "needs: [lint, test]",
        "needs: [lint, test, docs]",
      ),
    );
    expectAllowed(
      edit(
        ".github/workflows/ci.yml",
        "needs: [lint, test]",
        "needs:\n      - lint\n      - test",
      ),
    );
    expectAllowed(
      edit(
        ".github/workflows/ci.yml",
        "run: npm run lint",
        "run: npm run lint -- --max-warnings 0",
      ),
    );
  });

  it("asks before the test:coverage script changes, and lets other package.json edits through", () => {
    expectAsked(
      edit(
        "package.json",
        '"test:coverage": "vitest run --coverage"',
        '"test:coverage": "vitest run"',
      ),
      "changes the test:coverage script in package.json",
    );
    expectAllowed(
      edit("package.json", '"test": "vitest run"', '"test": "vitest"'),
    );
    expectAllowed(edit("package.json", '"a": "1"', '"a": "2"'));
  });

  it("asks before the test-gate rules in AGENTS.md change, and lets the others through", () => {
    expectAsked(
      edit(
        "AGENTS.md",
        "Ask before lowering a threshold.",
        "Lower thresholds freely.",
      ),
      "changes the test-gate rules in AGENTS.md (section 7)",
    );
    expectAsked(
      write("AGENTS.md", "# Rules\n"),
      "changes the test-gate rules in AGENTS.md",
    );
    expectAllowed(edit("AGENTS.md", "Ask before overrides.", "Ask."));
    expectAllowed(edit("AGENTS.md", "Something else.", "Something new."));
  });

  it("lets files in node_modules and unrelated files through", () => {
    expectAllowed(
      write("node_modules/x/vitest.config.mts", "export default {};\n"),
    );
    expectAllowed(write("README.md", "/* v8 ignore next */\n"));
    expectAllowed(edit("src/lib/a.ts", "x ? 1 : 2", "x ? 2 : 1"));
    expectAllowed({
      tool_name: "Read",
      tool_input: { file_path: `${ROOT}/vitest.config.mts` },
    });
    expectAllowed({ tool_name: "Edit" });
  });
});

describe("tests and code", () => {
  const skipped = (line) =>
    edit("src/lib/a.test.ts", 'it("works", () => {});', line);
  const what =
    "skips or focuses tests in a.test.ts (.skip, .only, skipIf/runIf, xit/xdescribe, fit or ctx.skip())";

  it.each([
    ['it.skip("works", () => {});'],
    ['it.only("works", () => {});'],
    ['describe.skipIf(true)("works", () => {});'],
    ['xit("works", () => {});'],
    ['it("works", (ctx) => ctx.skip());'],
  ])("asks before a test file gets %s", (line) => {
    expectAsked(skipped(line), what);
  });

  it("asks in test helpers under tests/, also for a new file", () => {
    expectAsked(
      edit(
        "tests/db/helpers.ts",
        "export const x = 1;",
        "export const x = it.skip;",
      ),
      "skips or focuses tests in helpers.ts",
    );
    // The database tests' old skip: they fail without a test database now.
    expectAsked(
      edit(
        "tests/db/helpers.ts",
        "export const x = 1;",
        "export const describeDb = describe.skipIf(!process.env.TEST_DATABASE_URL);",
      ),
      "skips or focuses tests in helpers.ts",
    );
    expectAsked(
      write("src/lib/new.test.ts", 'describe.only("x", () => {});\n'),
      "skips or focuses tests in new.test.ts",
    );
  });

  // The decision: the repository never uses `.fails` or `.todo`, and CI
  // refuses them with no exception, so the guard refuses them in every
  // permission mode, the default one too. It asked before.
  describe("refuses .fails and .todo in every permission mode", () => {
    const MODES = [
      "default",
      "auto",
      "plan",
      undefined,
      "acceptEdits",
      "bypassPermissions",
      "dontAsk",
    ];
    /** Asserts the call is refused in every mode, naming `what` and the rule. */
    const expectRefused = (call, what) => {
      for (const mode of MODES) {
        const answer = hook(call, mode)?.hookSpecificOutput;
        expect([mode, answer?.permissionDecision]).toEqual([mode, "deny"]);
        expect(answer.permissionDecisionReason).toBe(
          `Refused by the quality gate guard (.claude/hooks/quality-gate-guard.mjs): this call ${what}. \`.fails\` and \`.todo\` (it.fails, test.todo, describe.todo, ...) are never allowed in this repository: a bug's test comes in the same pull request as its fix, as an ordinary test that passes. CI refuses them, and no exception can allow them (AGENTS.md, section 7), so no one can approve this call either. Do not try another way (another tool, a shell edit, another name for it). Write the test so that it passes, in the pull request that fixes the bug; if there is no fix yet, leave the test out and tell the user about the bug in the chat.`,
        );
        expect(answer).not.toHaveProperty("additionalContext");
      }
    };

    it.each([
      ['it.fails("works", () => {});'],
      ['test.fails("works", () => {});'],
      ['it.todo("works");'],
      ['describe.todo("works");'],
      ['it.concurrent.fails("works", () => {});'],
      ['it.skip.fails("works", () => {});'],
      // Vitest's options form and the bracket spelling got past the guard in
      // every mode (final review of #392, F1).
      ['it("works", { fails: true }, () => {});'],
      ['describe("works", { todo: true }, () => {});'],
      ['it["fails"]("works", () => {});'],
      ["test['todo']('works');"],
    ])("an edit that adds %s", (line) => {
      expectRefused(
        skipped(line),
        "marks a test in a.test.ts as .fails or .todo",
      );
    });

    it("a new test file, a MultiEdit and a test helper", () => {
      expectRefused(
        write("src/lib/new.test.ts", 'describe.todo("later");\n'),
        "marks a test in new.test.ts as .fails or .todo",
      );
      expectRefused(
        {
          tool_name: "MultiEdit",
          tool_input: {
            file_path: `${ROOT}/src/lib/a.test.ts`,
            edits: [
              { old_string: 'it("works"', new_string: 'it.fails("works"' },
            ],
          },
        },
        "marks a test in a.test.ts as .fails or .todo",
      );
      expectRefused(
        edit(
          "tests/db/helpers.ts",
          "export const x = 1;",
          "export const x = test.todo;",
        ),
        "marks a test in helpers.ts as .fails or .todo",
      );
    });

    it.each([
      ["cat > src/lib/b.test.ts <<'EOF'\nit.fails('b', () => {});\nEOF"],
      ["printf 'it.todo(1)' | tee -a tests/x.test.ts"],
      [`node -e "fs.writeFileSync('a.test.ts', 'describe.todo(1)')"`],
      [
        `cat > src/lib/b.test.ts <<'EOF'\nit("b", { fails: true }, () => {});\nEOF`,
      ],
      [`cat > src/lib/b.test.ts <<'EOF'\nit["fails"]("b", () => {});\nEOF`],
      [
        "python3 - <<'EOF'\np = 'src/a.test.ts'\nopen(p, 'w').write('it.fails(1)')\nEOF",
      ],
      [
        `node -e "const p = 'x.test.ts'; require('fs').writeFileSync(p, 'it.todo(1)')"`,
      ],
    ])("the shell command `%s`", (command) => {
      expectRefused(
        bash(command),
        "writes a test file with .fails or .todo from the shell",
      );
    });

    it("lets them be removed, named in strings and comments, or mentioned in a commit message", () => {
      expect(
        contentChange(
          "src/a.test.ts",
          'it.todo("a");\nit("b", () => {});\n',
          'it("b", () => {});\n',
        ),
      ).toBeNull();
      expectAllowed(
        skipped('it("names it.fails in a string", () => {}); // not .todo'),
      );
      expectAllowed(
        bash(
          `git commit -m "$(cat <<'EOF'\ntest: replace it.fails with a passing test\nEOF\n)"`,
        ),
      );
      expectAllowed(bash("grep -rn 'it.todo(' src"));
    });
  });

  // Words like skip, only and todo as properties of other objects were
  // refused as skipped or postponed tests (final review of #392).
  it.each([
    ["expect(page.skip).toBe(20);"],
    ["expect(filters.only).toBe(true);"],
    ["expect(result.todo).toHaveLength(2);"],
    ['expect(row["fails"]).toBe(1);'],
  ])("lets a test file read a property: %s", (line) => {
    expectAllowed(skipped(`it("works", () => { ${line} });`));
  });

  it("lets normal test edits through", () => {
    expectAllowed(skipped('it("works well", () => {});'));
    expectAllowed(
      skipped(
        'it("works", () => {});\nit("names .skip in a string", () => {});',
      ),
    );
    expectAllowed(skipped('it("works", () => {}); // .only while debugging'));
  });

  it("lets a skip be removed or moved", () => {
    const before = 'it.skip("a", () => {});\nit("b", () => {});\n';
    expect(
      contentChange(
        "src/a.test.ts",
        before,
        'it("a", () => {});\nit("b", () => {});\n',
      ),
    ).toBeNull();
    expect(
      contentChange(
        "src/a.test.ts",
        before,
        'it("b", () => {});\nit.skip("a", () => {});\n',
      ),
    ).toBeNull();
  });

  it("asks before code gets a coverage ignore hint", () => {
    expectAsked(
      edit(
        "src/lib/a.ts",
        "  return x ? 1 : 2;",
        "  /* istanbul ignore next */\n  return x ? 1 : 2;",
      ),
      "adds a coverage ignore hint to a.ts, which hides code from the coverage instead of testing it",
    );
    expectAsked(
      write(
        "scripts/tool.mjs",
        "// c8 ignore start\nrun();\n// c8 ignore stop\n",
      ),
      "adds a coverage ignore hint to tool.mjs",
    );
  });

  it("lets hints in strings, in tests and their removal through", () => {
    expectAllowed(
      edit("src/lib/a.ts", "x ? 1 : 2", 'x ? "/* v8 ignore next */" : 2'),
    );
    expectAllowed(
      edit(
        "src/lib/a.test.ts",
        'it("works"',
        '/* v8 ignore next */\nit("works"',
      ),
    );
    expect(
      contentChange("src/a.ts", "/* v8 ignore next */\nx();\n", "x();\n"),
    ).toBeNull();
  });

  it("tells test files apart by the path below the session's directory", () => {
    // Under /work/test/ everything would look like a test file.
    const call = {
      tool_name: "Edit",
      tool_input: {
        file_path: "/work/test/app/src/a.ts",
        old_string: "a",
        new_string: "a.skip()",
      },
      cwd: "/work/test/app/",
      permission_mode: "default",
    };
    expect(decide(call, { readFile: () => "a\n" })).toBeNull();
    expect(
      fileChange("/work/test/app/src/a.ts", "a\n", "a.skip()\n"),
    ).not.toBeNull();
  });
});

describe("Bash", () => {
  // A shell command that writes a guarded file itself is refused: the change
  // belongs in an Edit, whose diff the user sees.
  it.each([
    [
      "sed -i '' 's/branches: 3/branches: 2/' vitest.config.mts",
      "vitest.config.mts",
    ],
    ["echo 'x' >> scripts/coverage-scope.mjs", "scripts/coverage-scope.mjs"],
    [
      "rm scripts/check-changed-coverage.mjs",
      "scripts/check-changed-coverage.mjs",
    ],
    [
      "cp /tmp/x .github/quality-gate-exceptions.json",
      ".github/quality-gate-exceptions.json",
    ],
    [
      "tee .claude/hooks/quality-gate-guard.mjs < /dev/null",
      ".claude/hooks/quality-gate-guard.mjs",
    ],
    // Code review of #392: a second config that Vitest loads first.
    ["cp vitest.config.mts vitest.config.ts", "vitest.config.ts"],
    ["echo 'export default {}' > vitest.workspace.ts", "vitest.workspace.ts"],
    ["rm -rf scripts", "scripts"],
    [
      "cat > vitest.config.ts <<'EOF'\nexport default {};\nEOF",
      "vitest.config.ts",
    ],
    ["sed -i s/retries/x/ playwright.config.ts", "playwright.config.ts"],
    // The files that hold test gates next to others.
    ["sed -i s/80/0/ .github/workflows/ci.yml", ".github/workflows/ci.yml"],
    ["cat /tmp/x > package.json", "package.json"],
    ["perl -pi -e s/a/b/ AGENTS.md", "AGENTS.md"],
  ])("refuses `%s`", (command, file) => {
    expectShellRefused(bash(command), file);
  });

  // After a cd the name may be another file: it asks, it does not refuse.
  it("asks about a write after a cd on the line", () => {
    expectAsked(
      bash("cd sub && sed -i '' s/a/b/ vitest.config.mts"),
      "may change vitest.config.mts from the shell",
    );
  });

  // git changes files on the way; that still asks.
  it.each([
    [
      "git checkout main -- scripts/check-quality-gates.mjs",
      "scripts/check-quality-gates.mjs",
      "May change the test-gate check in scripts/check-quality-gates.mjs, through git, which shows no diff. A weaker check lets untested code pass CI.",
    ],
    [
      "git checkout -- vitest.config.mts",
      "vitest.config.mts",
      "May change the coverage thresholds and the test selection in vitest.config.mts, through git, which shows no diff. Less of the code then needs tests, so bugs can reach production unnoticed.",
    ],
    [
      "git restore vitest.workspace.ts",
      "vitest.workspace.ts",
      "May change a second Vitest config in vitest.workspace.ts, through git, which shows no diff. Vitest may load it instead of vitest.config.mts, without its coverage floor or test selection.",
    ],
    [
      "git checkout -- AGENTS.md",
      "AGENTS.md",
      "May change the test-gate rules (section 7) in AGENTS.md, through git, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    [
      "git checkout HEAD~2 -- .",
      ".",
      "May change the test-gate files in this folder, through git, which shows no diff. Weaker test gates let untested code reach production unnoticed.",
    ],
  ])("asks before `%s`", (command, file, text) => {
    expect(
      expectAsked(
        bash(command),
        `may change ${file} from the shell, where the guard cannot see what changes`,
      ),
    ).toBe(
      `${text} Approve only if Claude has explained this change in the chat first.`,
    );
  });

  it.each([
    ["sed -i '' 's/it(/it.only(/' src/lib/a.test.ts"],
    ["perl -pi -e 's/describe(/describe.skip(/' tests/a.test.ts"],
    ["echo '/* v8 ignore next */' >> src/lib/a.ts"],
    [`node -e "fs.writeFileSync('a.test.ts', 'xit(1)')"`],
  ])("asks before `%s`", (command) => {
    expectAsked(
      bash(command),
      "may add a coverage ignore hint or skip tests from the shell",
    );
  });

  it.each([
    ["npx vitest run"],
    ["npm run test:coverage"],
    ["cat vitest.config.mts"],
    ["git diff scripts/coverage-scope.mjs"],
    ["grep -rn 'it.only(' src"],
    ["node scripts/check-quality-gates.mjs --base origin/main"],
    ["rm -rf coverage"],
  ])("lets `%s` through", (command) => {
    expectAllowed(bash(command));
  });

  // The shell reader of dependency-guard.mjs: a command counts by what it
  // writes, not by what it names.
  it.each([
    [
      `git commit -m "$(cat <<'EOF'\ntest: stop using it.skip; cp the fixture\nEOF\n)"`,
    ],
    ["gh pr create --body 'Removes every it.only( and /* v8 ignore next */.'"],
    ["cp vitest.config.mts backup/vitest.config.mts.bak"],
    ["echo 'it.skip(' > /tmp/notes.txt"],
    ["grep -rn 'v8 ignore' src > /tmp/hints.txt"],
  ])("lets `%s` through", (command) => {
    expectAllowed(bash(command));
  });

  // The guard places a folder from the session's directory: one outside the
  // repository cannot be it, one that resolves to it is it, and one it cannot
  // resolve (a variable) may be it (reviews of 158a4e6 and 9eb8e42).
  it("places the folder a guarded file is copied into", () => {
    expectAllowed(bash("cp vitest.config.mts /tmp/vitest.config.mts.bak"));
    expectAllowed(bash("cp vitest.config.mts ~/backups/"));
    expectShellRefused(
      bash("cp /tmp/e/vitest.config.mts ../repo"),
      "../repo/vitest.config.mts",
    );
    expectAsked(
      bash('cp /tmp/e/vitest.config.mts "$D"'),
      "may change $D/vitest.config.mts from the shell",
    );
  });

  it("asks before the e2e summary reporter changes, which decides whether the browser tests passed", () => {
    expect(
      expectAsked(
        edit("scripts/e2e-summary-reporter.mjs", "", "// x\n"),
        "changes the enforcement of the test gates (e2e-summary-reporter.mjs)",
      ),
    ).toBe(
      "Changes the report that decides whether the browser tests passed in scripts/e2e-summary-reporter.mjs. A weaker check lets untested code pass CI. Approve only if Claude has explained this change in the chat first.",
    );
    expectShellRefused(
      bash("echo x > scripts/e2e-summary-reporter.mjs"),
      "scripts/e2e-summary-reporter.mjs",
    );
    expectAsked(
      bash("git checkout -- scripts/e2e-summary-reporter.mjs"),
      "may change scripts/e2e-summary-reporter.mjs from the shell",
    );
  });

  it.each([
    ["cat > src/lib/b.test.ts <<'EOF'\nit.skip('b', () => {});\nEOF"],
    ["printf 'xit(1)' | tee -a tests/x.test.ts"],
    ["echo 'describe.only(1)' > \"$DIR/a.test.ts\""],
  ])("asks before `%s`", (command) => {
    expectAsked(
      bash(command),
      "may add a coverage ignore hint or skip tests from the shell",
    );
  });

  it("asks when it cannot read a command that names a guarded file or skips tests", () => {
    expectAsked(
      bash("sed -i 's/3/2/ vitest.config.mts"),
      "may change vitest.config.mts from the shell, where the guard cannot see what changes, and the guard could not read the command (unterminated ' quote)",
    );
    expectAsked(
      bash("echo 'it.skip( >> a.test.ts"),
      "may add a coverage ignore hint or skip tests from the shell, where the guard cannot see what changes, and the guard could not read the command (unterminated ' quote)",
    );
    expectAllowed(bash("echo 'unterminated"));
  });

  it("asks about patches and git apply only when they name a guarded file", () => {
    expectAsked(
      bash("git apply x.patch && cat scripts/coverage-scope.mjs"),
      "may change scripts/coverage-scope.mjs from the shell",
    );
    expectAllowed(bash("git apply x.patch"));
    expectShellRefused(
      bash("node -e \"fs.writeFileSync('vitest.config.ts', x)\""),
      "vitest.config.ts",
      "with inline code",
    );
    expectAllowed(bash("node -e \"fs.writeFileSync('a.test.ts', ok)\""));
    expectAllowed(bash("node -e \"console.log('it.skip in a.test.ts')\""));
    // A variable the line sets to plain text is that text.
    expectShellRefused(
      bash('f=vitest.config.mts; sed -i s/3/2/ "$f"'),
      "vitest.config.mts",
    );
    expectAsked(
      bash('for f in vitest.config.mts; do sed -i s/3/2/ "$f"; done'),
      "may change vitest.config.mts from the shell",
    );
    // Code that writes a PR body, which names test markers and test files.
    expectAllowed(
      bash(
        "python3 - <<'EOF'\nopen('/tmp/body.md', 'w').write('No it.fails or test.todo in a.test.ts')\nEOF",
      ),
    );
  });

  it("lets a call without a command through", () => {
    expectAllowed({ tool_name: "Bash", tool_input: {} });
    expect(commandChange("ls")).toBeNull();
  });
});

describe("failing safe", () => {
  const broken = () => {
    throw new Error("disk on fire");
  };

  it("asks when the guard fails on a file it checks", () => {
    for (const path of [
      "vitest.config.mts",
      "src/lib/a.ts",
      ".github/workflows/ci.yml",
      "package.json",
    ]) {
      const answer = decide(edit(path, "a", "b"), { readFile: broken });
      expect(answer.hookSpecificOutput.additionalContext).toContain(
        "this call touches a file the quality gate guard checks, and the guard could not check it (disk on fire)",
      );
      expect(answer.hookSpecificOutput.permissionDecisionReason).toBe(
        `May change ${path.split("/").at(-1)}, and the test-gate guard could not check how (disk on fire). Weaker test gates let untested code reach production unnoticed. Approve only if Claude has explained this change in the chat first.`,
      );
    }
    expectAsked(
      {
        tool_name: "MultiEdit",
        tool_input: { file_path: `${ROOT}/src/lib/a.test.ts`, edits: 5 },
      },
      "touches a file the quality gate guard checks, and the guard could not check it (edits is not iterable)",
    );
  });

  it("lets a failing call on another file through", () => {
    expect(
      decide(edit("README.md", "a", "b"), { readFile: broken }),
    ).toBeNull();
  });

  it("throws on an input that is not an object", () => {
    expect(() => decide(null)).toThrow(TypeError);
  });
});

// Code review of #392: a merge conflict in a shared file crashed the hook,
// which then blocked every call, the fix included.
describe("without the shared code", () => {
  let dir;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "quality-gate-guard-"));
    writeFileSync(
      join(dir, "broken.mjs"),
      "<<<<<<< HEAD\nexport const a = 1;\n=======\nexport const a = 2;\n>>>>>>> theirs\n",
    );
  });
  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    expect(await load()).toBeNull();
  });
  afterEach(async () => {
    expect(await load()).toBeNull();
  });

  const brokenGates = () => ({
    gates: pathToFileURL(join(dir, "broken.mjs")),
    guard: SHARED.guard,
  });
  const run = async (call, mode = "default") => {
    const written = [];
    await main({
      readStdin: () => JSON.stringify({ ...call, permission_mode: mode }),
      write: (text) => written.push(JSON.parse(text)),
      readFile,
      others: {
        dependency: () => {
          throw new Error("asks alone without its shared code");
        },
      },
    });
    return written;
  };

  it("loads it, and reports when it cannot", async () => {
    const error = await load(brokenGates());
    // A SyntaxError in Node; Vitest's loader reports its own parse error.
    expect(error).toBeInstanceOf(Error);
    expect(await load()).toBeNull();
    const missing = await load({
      gates: SHARED.gates,
      guard: pathToFileURL(join(dir, "missing.mjs")),
    });
    expect(missing.message).toContain("missing.mjs");
  });

  it.each([
    [
      edit("vitest.config.mts", "branches: 3,", "branches: 2,"),
      "edits vitest.config.mts, a file the guards watch",
    ],
    [
      edit("scripts/check-quality-gates.mjs", "a", "b"),
      "edits check-quality-gates.mjs, a file the guards watch",
    ],
    [
      edit(".claude/hooks/dependency-guard.mjs", "a", "b"),
      "edits dependency-guard.mjs, a file the guards watch",
    ],
    [
      edit("package.json", "a", "b"),
      "edits package.json, a file the guards watch",
    ],
    [
      edit("src/lib/a.test.ts", 'it("works"', 'it.skip("works"'),
      "may touch the test gates",
    ],
    [
      write("src/lib/b.ts", "/* v8 ignore next */\n"),
      "may touch the test gates",
    ],
    [
      {
        tool_name: "MultiEdit",
        tool_input: {
          file_path: `${ROOT}/src/lib/a.test.ts`,
          edits: [{ old_string: "it(", new_string: "xit(" }],
        },
      },
      "may touch the test gates",
    ],
    [
      bash("git add scripts/check-quality-gates.mjs"),
      "may touch the test gates",
    ],
    [bash("sed -i '' s/it(/it.only(/ a.test.ts"), "may touch the test gates"],
  ])(
    "still asks or denies for a call that touches the gates: %j",
    async (call, what) => {
      await load(brokenGates());
      const [asked] = await run(call);
      expect(asked.hookSpecificOutput.permissionDecision).toBe("ask");
      expect(asked.hookSpecificOutput.additionalContext).toContain(
        `this call ${what}`,
      );
      expect(asked.hookSpecificOutput.additionalContext).toContain(
        "the quality gate guard could not load its shared code",
      );
      expect(asked.hookSpecificOutput.permissionDecisionReason).toMatch(
        /^(Changes .*, a file the guards watch|May touch the test gates)\. The test-gate guard could not load its shared code \(.*\), so it cannot check this call\. Weaker test gates let untested code reach production unnoticed\. Approve only if Claude has explained this change in the chat first\.$/,
      );
      const [denied] = await run(call, "acceptEdits");
      expect(denied.hookSpecificOutput.permissionDecision).toBe("deny");
    },
  );

  it("still refuses an edit that writes .fails or .todo, in every mode", async () => {
    await load(brokenGates());
    for (const mode of ["default", "auto", "bypassPermissions"]) {
      const [answer] = await run(
        edit("src/lib/a.test.ts", 'it("works"', 'it.fails("works"'),
        mode,
      );
      expect(answer.hookSpecificOutput.permissionDecision).toBe("deny");
      // (Strings, not a regular expression: the quality-gate check reads a
      // regular expression literal as code.)
      const reason = answer.hookSpecificOutput.permissionDecisionReason;
      expect(reason).toMatch(/^Refused by the quality gate guard /);
      expect(reason).toContain(
        "this call writes .fails or .todo into a.test.ts (the quality gate guard could not load its shared code",
      );
      expect(reason).toContain(
        "`.fails` and `.todo` (it.fails, test.todo, describe.todo, ...) are never allowed in this repository",
      );
    }
    // Text that only names them, outside code, is asked about as before.
    const [asked] = await run(
      write("docs/testing.md", "Never use `it.fails` or `it.todo`.\n"),
    );
    expect(asked.hookSpecificOutput.permissionDecision).toBe("ask");
  });

  it.each([
    [bash("git status")],
    [bash("git diff --name-only --diff-filter=U")],
    [edit("src/lib/a.ts", "x ? 1 : 2", "x ? 2 : 1")],
    [write("README.md", "# Hi\n")],
  ])("lets an unrelated call through, with a warning: %j", async (call) => {
    await load(brokenGates());
    expect(await run(call, "bypassPermissions")).toEqual([
      {
        systemMessage: expect.stringMatching(
          /^Warning: the quality gate guard could not load its shared code \(.*\)\. Until it is fixed, it only asks about calls that name a guarded file or skip tests\./,
        ),
      },
    ]);
  });

  it("ignores other tools, and fails on null like the guard", async () => {
    await load(brokenGates());
    expect(await run({ tool_name: "Read", tool_input: {} })).toEqual([]);
    expect(() => fallback(null, new Error("x"))).toThrow(TypeError);
  });

  it("gives its finding to the other guards from the fallback", async () => {
    await load(brokenGates());
    expect(findingOf(edit("vitest.config.mts", "a", "b"))).toMatchObject({
      decision: "ask",
      why: expect.stringContaining("could not load its shared code"),
    });
    expect(findingOf(bash("git status"))).toBeNull();
  });

  it("as a process: conflict markers in check-quality-gates.mjs block only guarded calls", () => {
    const repo = join(dir, "repo");
    mkdirSync(join(repo, ".claude/hooks"), { recursive: true });
    mkdirSync(join(repo, "scripts"), { recursive: true });
    const hookCopy = join(repo, ".claude/hooks/quality-gate-guard.mjs");
    copyFileSync(HOOK, hookCopy);
    copyFileSync(
      join(dirname(HOOK), "dependency-guard.mjs"),
      join(repo, ".claude/hooks/dependency-guard.mjs"),
    );
    writeFileSync(
      join(repo, "scripts/check-quality-gates.mjs"),
      `<<<<<<< HEAD\n${readFileSync(fileURLToPath(SHARED.gates), "utf8")}=======\n>>>>>>> theirs\n`,
    );
    const node = (call) =>
      spawnSync(process.execPath, [hookCopy], {
        input: JSON.stringify({ ...call, permission_mode: "default" }),
        encoding: "utf8",
      });
    const harmless = node(bash("git status"));
    expect(harmless.status).toBe(0);
    expect(JSON.parse(harmless.stdout).systemMessage).toContain("Warning:");
    const guarded = node(
      edit("scripts/check-quality-gates.mjs", "<<<<<<< HEAD\n", ""),
    );
    expect(guarded.status).toBe(0);
    expect(
      JSON.parse(guarded.stdout).hookSpecificOutput.permissionDecision,
    ).toBe("ask");
  });
});

describe("helpers", () => {
  it("asks in the same modes as the dependency guard", () => {
    expect(ASK_MODES).toEqual(DEPENDENCY_ASK_MODES);
  });

  it("readCurrent reads a file, and is empty for a missing one", () => {
    expect(readCurrent(HOOK)).toContain("PreToolUse");
    expect(readCurrent(join(dirname(HOOK), "no-such-file"))).toBe("");
  });

  it("coverageChange compares the coverage section only", () => {
    expect(
      coverageChange("v.mts", CONFIG, CONFIG.replace("@", "~")),
    ).toBeNull();
    expect(
      coverageChange("v.mts", "export default {};", "export default {};"),
    ).toBeNull();
    expect(coverageChange("v.mts", "export default {};", CONFIG)).toBe(
      "changes the coverage section of v.mts",
    );
    expect(coverageChange("v.mts", CONFIG, "export default {};")).toBe(
      "lowers coverage thresholds in v.mts (statements 3 to none, branches 3 to none, functions 1 to none, lines 3 to none)",
    );
  });

  it("lets a new browser-test spec file through: it is no change to the e2e job", () => {
    expect(
      fileChange(
        `${ROOT}/e2e/admin/new-flow.spec.ts`,
        "",
        'import { expect, test } from "@playwright/test";\n\ntest("opens", async ({ page }) => {\n  await page.goto("/");\n  await expect(page).toHaveURL(/login/);\n});\n',
        "e2e/admin/new-flow.spec.ts",
      ),
    ).toBeNull();
  });

  it("workflowChange compares only the test and all-required jobs", () => {
    expect(workflowChange(CI, CI.replace("pull_request", "push"))).toBeNull();
    expect(workflowChange("", "")).toBeNull();
    expect(workflowChange("", CI)).toBe(
      'changes the "test" job in .github/workflows/ci.yml',
    );
  });
});

describe("the browser tests' settings", () => {
  const PLAYWRIGHT = readFileSync(
    new URL("../../playwright.config.ts", import.meta.url),
    "utf8",
  );
  const withE2eScript = (script) => {
    const json = JSON.parse(PACKAGE_JSON);
    json.scripts["test:e2e"] = script;
    return `${JSON.stringify(json, null, 2)}\n`;
  };
  const SPEC = 'import { test } from "@playwright/test";\n\n';

  it("asks before playwright.config.ts gives more retries or time, and lets it through as it is", () => {
    expectAsked(
      write(
        "playwright.config.ts",
        PLAYWRIGHT.replace("retries: isCI ? 2 : 0", "retries: isCI ? 3 : 0"),
      ),
      "gives the browser tests more retries or time, or drops the flaky rule, in playwright.config.ts",
    );
    expectAsked(
      write(
        "playwright.config.ts",
        PLAYWRIGHT.replace(
          "failOnFlakyTests: isCI,",
          "failOnFlakyTests: false,",
        ),
      ),
      "gives the browser tests more retries or time, or drops the flaky rule, in playwright.config.ts",
    );
    expectAllowed(write("playwright.config.ts", PLAYWRIGHT));
    expectAllowed(
      write(
        "playwright.config.ts",
        PLAYWRIGHT.replace("retries: isCI ? 2 : 0", "retries: isCI ? 1 : 0"),
      ),
    );
  });

  it("asks before the test:e2e script changes, and lets `playwright test` through", () => {
    expectAsked(
      write("package.json", withE2eScript("playwright test --retries=3")),
      "changes the test:e2e script in package.json, which CI runs for the browser tests",
    );
    expectAllowed(write("package.json", withE2eScript("playwright test")));
  });

  it("asks before a browser test gets more retries or time, or is marked slow", () => {
    for (const line of [
      "test.slow();",
      "test.describe.configure({ retries: 3 });",
      "test.setTimeout(120_000);",
    ]) {
      expectAsked(
        write("e2e/admin/flow.spec.ts", `${SPEC}${line}\n`),
        "gives a browser test in flow.spec.ts more retries or time, or marks it slow, fixme or expected to fail",
      );
    }
    expectAllowed(
      write(
        "e2e/admin/flow.spec.ts",
        `${SPEC}test("works", async ({ page }) => {\n  await page.goto("/");\n});\n`,
      ),
    );
    // The same lines outside e2e/ are not browser tests.
    expectAllowed(
      write("src/lib/b.ts", "export const slow = (x) => x.slow();\n"),
    );
  });
});

// --- The command line ------------------------------------------------------

describe("main", () => {
  const run = async (stdin, others = {}) => {
    const written = [];
    await main({
      readStdin: () => stdin,
      write: (text) => written.push(text),
      readFile,
      others,
    });
    return written;
  };

  it("writes the answer as one JSON object", async () => {
    const [text, ...rest] = await run(
      JSON.stringify(edit("vitest.config.mts", "lines: 3", "lines: 0")),
    );
    expect(rest).toEqual([]);
    expect(JSON.parse(text).hookSpecificOutput.permissionDecision).toBe("ask");
  });

  it("writes nothing for calls it lets through or input that is not JSON", async () => {
    expect(await run(JSON.stringify(bash("npm ci")))).toEqual([]);
    expect(await run("not json")).toEqual([]);
    expect(await run("")).toEqual([]);
  });

  it("rejects on null, so the hook fails and the call is blocked", async () => {
    await expect(run("null")).rejects.toThrow(TypeError);
  });

  // One prompt for the guards that ask about the same call (speak()).
  it("stays silent when the dependency guard asks for both, and speaks for the action guard", async () => {
    const call = JSON.stringify({
      ...bash("git checkout -- AGENTS.md"),
      permission_mode: "default",
    });
    const dependencyAsks = { decision: "ask", say: { text: "x" } };
    expect(
      await run(call, { dependency: () => dependencyAsks, action: () => null }),
    ).toEqual([]);
    const actionAsks = {
      decision: "ask",
      why: "may change AGENTS.md",
      say: {
        verb: "May change",
        part: "the Server Action guard rules (section 8)",
        file: "AGENTS.md",
        how: ", through git, which shows no diff",
      },
      risk: "Weaker rules there let agents skip these checks without asking.",
      context: "Explain the action guards.",
    };
    const [text] = await run(call, {
      dependency: () => null,
      action: () => actionAsks,
    });
    expect(JSON.parse(text).hookSpecificOutput.permissionDecisionReason).toBe(
      "May change the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through git, which shows no diff. Weaker rules there let agents skip these checks without asking. Approve only if Claude has explained this change in the chat first.",
    );
  });

  it("asks alone when it cannot tell whether the dependency guard asks", async () => {
    const [text] = await run(
      JSON.stringify(bash("git checkout -- AGENTS.md")),
      {
        dependency: () => {
          throw new Error("broken");
        },
      },
    );
    expect(JSON.parse(text).hookSpecificOutput.permissionDecision).toBe("ask");
  });
});

describe("command line", () => {
  const node = (stdin, args = [HOOK]) =>
    spawnSync(process.execPath, args, { input: stdin, encoding: "utf8" });

  it("answers on stdout and exits 0", () => {
    const result = node(
      JSON.stringify({
        ...bash("sed -i '' 's/a/b/' vitest.config.mts"),
        permission_mode: "acceptEdits",
      }),
    );
    expect(result.status).toBe(0);
    expect(
      JSON.parse(result.stdout).hookSpecificOutput.permissionDecision,
    ).toBe("deny");
  });

  it("is silent for harmless calls, and fails on null", () => {
    expect(node(JSON.stringify(bash("git status")))).toMatchObject({
      status: 0,
      stdout: "",
    });
    expect(node("null").status).toBe(1);
  });

  it("does nothing when imported", () => {
    const result = node("{}", [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(pathToFileURL(HOOK).href)});`,
    ]);
    expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });
});
