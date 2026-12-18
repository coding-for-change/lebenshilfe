import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  commandChange,
  contentChange,
  coverageChange,
  decide,
  fileChange,
  main,
  respond,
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

const hook = (call, mode = "default") =>
  decide(
    { session_id: "s", cwd: ROOT, permission_mode: mode, ...call },
    { readFile },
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

/** Asserts the call is asked about (default mode) and denied without a person, naming `what`. */
function expectAsked(call, what) {
  const answer = hook(call)?.hookSpecificOutput;
  expect(answer).toMatchObject({
    hookEventName: "PreToolUse",
    permissionDecision: "ask",
  });
  expect(answer.permissionDecisionReason).toContain(`this call ${what}`);
  const denied = hook(call, "dontAsk")?.hookSpecificOutput;
  expect(denied.permissionDecision).toBe("deny");
  expect(denied.permissionDecisionReason).toContain(`this call ${what}`);
}

const expectAllowed = (call) => {
  expect(hook(call)).toBeNull();
  expect(hook(call, "bypassPermissions")).toBeNull();
};

// --- The decision ----------------------------------------------------------

describe("permission modes", () => {
  const call = edit("vitest.config.mts", "branches: 3,", "branches: 2,");

  it.each([["default"], ["plan"], ["auto"], [undefined]])(
    "asks in %s mode, with the risks",
    (mode) => {
      expect(hook(call, mode).hookSpecificOutput).toEqual({
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: expect.stringMatching(
          /^Quality gates: this call lowers coverage thresholds in vitest\.config\.mts \(branches 3 to 2\)\. The coverage floor.*why adding or fixing tests is not possible\. See AGENTS\.md, section 7\.$/,
        ),
        additionalContext: expect.stringContaining(
          ".github/quality-gate-exceptions.json",
        ),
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

  it("respond() puts what the call does into the answer", () => {
    expect(
      respond("plan", "does x").hookSpecificOutput.permissionDecisionReason,
    ).toContain("this call does x.");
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
    [".claude/hooks/quality-gate-guard.mjs", "quality-gate-guard.mjs"],
  ])("asks before %s changes", (path, name) => {
    expectAsked(
      write(path, "// off\n"),
      `changes the enforcement of the test gates (${name})`,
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
    "skips, focuses or postpones tests in a.test.ts (.skip, .only, .todo, .fails, skipIf/runIf, xit/xdescribe, fit or ctx.skip())";

  it.each([
    ['it.skip("works", () => {});'],
    ['it.only("works", () => {});'],
    ['it.todo("works");'],
    ['it.fails("works", () => {});'],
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
      "skips, focuses or postpones tests in helpers.ts",
    );
    expectAsked(
      write("src/lib/new.test.ts", 'describe.only("x", () => {});\n'),
      "skips, focuses or postpones tests in new.test.ts",
    );
  });

  it("lets normal test edits through", () => {
    expectAllowed(skipped('it("works well", () => {});'));
    expectAllowed(
      skipped(
        'it("works", () => {});\nit("names .skip in a string", () => {});',
      ),
    );
    expectAllowed(skipped('it("works", () => {}); // .only while debugging'));
    expectAllowed(
      edit(
        "tests/db/helpers.ts",
        "export const x = 1;",
        "export const describeDb = describe.skipIf(!process.env.TEST_DATABASE_URL);",
      ),
    );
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
  it.each([
    [
      "sed -i '' 's/branches: 3/branches: 2/' vitest.config.mts",
      "vitest.config.mts",
    ],
    ["echo 'x' >> scripts/coverage-scope.mjs", "coverage-scope.mjs"],
    ["rm scripts/check-changed-coverage.mjs", "check-changed-coverage.mjs"],
    [
      "git checkout main -- scripts/check-quality-gates.mjs",
      "check-quality-gates.mjs",
    ],
    [
      "cp /tmp/x .github/quality-gate-exceptions.json",
      "quality-gate-exceptions.json",
    ],
    [
      "tee .claude/hooks/quality-gate-guard.mjs < /dev/null",
      "quality-gate-guard.mjs",
    ],
  ])("asks before `%s`", (command, file) => {
    expectAsked(
      bash(command),
      `may change ${file} from the shell, where the guard cannot see what changes`,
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
      expect(answer.hookSpecificOutput.permissionDecisionReason).toContain(
        "this call touches a file the quality gate guard checks, and the guard could not check it (disk on fire)",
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

describe("helpers", () => {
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

  it("workflowChange compares only the test and all-required jobs", () => {
    expect(workflowChange(CI, CI.replace("pull_request", "push"))).toBeNull();
    expect(workflowChange("", "")).toBeNull();
    expect(workflowChange("", CI)).toBe(
      'changes the "test" job in .github/workflows/ci.yml',
    );
  });
});

// --- The command line ------------------------------------------------------

describe("main", () => {
  const run = (stdin) => {
    const written = [];
    main({
      readStdin: () => stdin,
      write: (text) => written.push(text),
      readFile,
    });
    return written;
  };

  it("writes the answer as one JSON object", () => {
    const [text, ...rest] = run(
      JSON.stringify(edit("vitest.config.mts", "lines: 3", "lines: 0")),
    );
    expect(rest).toEqual([]);
    expect(JSON.parse(text).hookSpecificOutput.permissionDecision).toBe("ask");
  });

  it("writes nothing for calls it lets through or input that is not JSON", () => {
    expect(run(JSON.stringify(bash("npm ci")))).toEqual([]);
    expect(run("not json")).toEqual([]);
    expect(run("")).toEqual([]);
  });

  it("throws on null, so the hook fails and the call is blocked", () => {
    expect(() => run("null")).toThrow(TypeError);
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
