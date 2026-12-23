import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  askAnswer,
  auditJobKept,
  codeLanguage,
  codeWrites,
  commandChange,
  contentAfter,
  decide,
  dynamicFile,
  EditMismatch,
  expandLine,
  EXPLAINED,
  fileChange,
  findingOf,
  findingsOf,
  functionNames,
  getopt,
  gitChanged,
  GUARD_ORDER,
  isAuditSetting,
  isReadOnly,
  joinAnd,
  judgeCode,
  lf,
  loadPolicy,
  main,
  namedFile,
  NPMRC_AUDIT_KEYS,
  OTHERS,
  otherTopLevel,
  outsideCheckouts,
  overridesOf,
  parseShell,
  pathMatcher,
  POLICY,
  policySection,
  promptText,
  readCurrent,
  readLine,
  refuse,
  respond,
  run,
  runGit,
  scanCode,
  ShellSyntaxError,
  shownPath,
  shownWord,
  simpleCommands,
  speak,
  USE_EDIT,
  writesOf,
  yamlBlock,
} from "./dependency-guard.mjs";

const HOOK = fileURLToPath(new URL("./dependency-guard.mjs", import.meta.url));

// --- Fixtures: a small repository, held in memory -------------------------

const ROOT = "/repo";
const PACKAGE_JSON = `${JSON.stringify(
  {
    name: "app",
    version: "0.1.0",
    dependencies: { next: "^16.0.0" },
    overrides: { "@prisma/config": { effect: "3.22.4" } },
  },
  null,
  2,
)}\n`;
const CI = `name: CI

on:
  push:
    branches: [main]
  pull_request:

env:
  LOG_PRETTY: "true"

jobs:
  dependency-audit:
    name: Dependency Vulnerability Audit
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/check-dependency-policy.mjs
      - run: npm audit --audit-level=high

  docker-build:
    runs-on: ubuntu-latest
    steps:
      - run: docker build -t app:ci .
`;
const AGENTS = `# Rules

## 6. AI OPERATIONAL RULES

Write tests.

## 7. QUALITY GATES

### DEPENDENCY OVERRIDES AND THE AUDIT GATE

Never do any of the following without asking:

- run \`npm audit fix --force\`

#### Enforcement

The hook asks.

### TEST COVERAGE AND THE TEST GATES

Add tests.

## 8. LATER

Something else.
`;
// A package.json as a Windows checkout (core.autocrlf) has it: CRLF line
// endings, and no overrides yet.
const PACKAGE_JSON_CRLF = `${JSON.stringify(
  { name: "app", version: "0.1.0", dependencies: { next: "^16.0.0" } },
  null,
  2,
)}\n`.replaceAll("\n", "\r\n");
const FILES = {
  [`${ROOT}/package.json`]: PACKAGE_JSON,
  [`${ROOT}/win/package.json`]: PACKAGE_JSON_CRLF,
  [`${ROOT}/.github/workflows/ci.yml`]: CI,
  [`${ROOT}/.github/dependency-overrides.json`]: '{ "overrides": {} }\n',
  [`${ROOT}/.github/accepted-advisories.json`]: '{ "advisories": {} }\n',
  [`${ROOT}/scripts/check-advisories.mjs`]: "// advisories\n",
  [`${ROOT}/.npmrc`]: "fund=false\naudit-level=high\n",
  [`${ROOT}/AGENTS.md`]: AGENTS,
  [`${ROOT}/.claude/settings.json`]: "{}\n",
  [`${ROOT}/.claude/hooks/dependency-guard.mjs`]: "// guard\n",
  [`${ROOT}/scripts/check-dependency-policy.mjs`]: "// check\n",
  [`${ROOT}/src/lib/a.ts`]: "export const a = 1;\n",
};
const readFile = (path) => FILES[path] ?? "";

/** The hook's answer to a call in a permission mode (default: "default"). */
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
const multiEdit = (path, edits) => ({
  tool_name: "MultiEdit",
  tool_input: { file_path: `${ROOT}/${path}`, edits },
});
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
const packageWith = (patch) =>
  JSON.stringify({ ...JSON.parse(PACKAGE_JSON), ...patch }, null, 2);

/**
 * Asserts the call is asked about (default mode), in a plain prompt, and that
 * Claude learns why; `read` reads the files (default: the fixtures above).
 * Returns the prompt.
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
  // ... and denied where no one would be asked.
  const denied = hook(call, "acceptEdits", read)?.hookSpecificOutput;
  expect(denied.permissionDecision).toBe("deny");
  expect(denied.permissionDecisionReason).toContain(`this call ${what}`);
  return answer.permissionDecisionReason;
}

/**
 * Asserts a shell command is refused in every mode, as one that writes
 * `target` itself, and told to use the Edit tool.
 */
function expectRefused(call, target, how = "from the shell") {
  for (const mode of ["default", "auto", "bypassPermissions"]) {
    const answer = hook(call, mode)?.hookSpecificOutput;
    expect(answer).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `Refused by the dependency policy guard (.claude/hooks/dependency-guard.mjs): this call writes ${target} ${how}. Change this file with the Edit tool, so the developer sees a short, readable diff.`,
    });
  }
}

const expectAllowed = (call) => {
  expect(hook(call)).toBeNull();
  expect(hook(call, "bypassPermissions")).toBeNull();
};

// --- The decision ----------------------------------------------------------

describe("permission modes", () => {
  const call = bash("npm audit fix --force");

  it.each([["default"], ["plan"], ["auto"], [undefined]])(
    "asks the user in %s mode, in plain words with the risk",
    (mode) => {
      const answer = hook(call, mode);
      expect(Object.keys(answer)).toEqual(["hookSpecificOutput"]);
      expect(answer.hookSpecificOutput).toEqual({
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason:
          "Runs npm audit fix --force. It installs breaking upgrades or downgrades without review (for exceljs it proposed going back to 1.7.0). Approve only if Claude has explained this change in the chat first.",
        additionalContext:
          "The guard asked because this call runs `npm audit fix --force`, which installs breaking upgrades or downgrades (for exceljs it proposed going back to 1.7.0). If you have not explained it in the chat yet, do it now: what changes, which advisory it addresses, why no real fix is possible, and the risks (AGENTS.md, section 7).",
      });
    },
  );

  it.each([["acceptEdits"], ["bypassPermissions"], ["dontAsk"], ["unknown"]])(
    "denies in %s mode, where no one would be asked",
    (mode) => {
      const answer = hook(call, mode).hookSpecificOutput;
      expect(Object.keys(answer)).toEqual([
        "hookEventName",
        "permissionDecision",
        "permissionDecisionReason",
      ]);
      expect(answer.permissionDecision).toBe("deny");
      expect(answer.permissionDecisionReason).toMatch(
        /^Blocked by the dependency policy guard \(\.claude\/hooks\/dependency-guard\.mjs\): this call runs `npm audit fix --force`/,
      );
      expect(answer.permissionDecisionReason).toContain(
        `In the "${mode}" permission mode no one would be asked to approve it. Do not try another way`,
      );
      expect(answer.permissionDecisionReason).toContain(
        "switch to the default permission mode",
      );
    },
  );

  it("respond() asks in plain words, and tells Claude what the call does", () => {
    const finding = {
      decision: "ask",
      why: "does x",
      say: { text: "Does x." },
      risk: "X is risky.",
      context: "Explain x.",
    };
    expect(respond("plan", finding).hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason:
        "Does x. X is risky. Approve only if Claude has explained this change in the chat first.",
      additionalContext: "Explain x.",
    });
    expect(respond("dontAsk", finding).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("this call does x."),
    });
  });

  it("respond() refuses a deny finding in every mode", () => {
    const finding = refuse("package.json");
    for (const mode of ["default", "dontAsk", undefined]) {
      expect(respond(mode, finding).hookSpecificOutput).toEqual({
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          "Refused by the dependency policy guard (.claude/hooks/dependency-guard.mjs): this call writes package.json from the shell. Change this file with the Edit tool, so the developer sees a short, readable diff.",
      });
    }
  });
});

describe("package.json", () => {
  it("asks before an override is added", () => {
    expectAsked(
      edit(
        "package.json",
        '"overrides": {',
        '"overrides": {\n    "lodash": "4.17.21",',
      ),
      "adds or changes an override in package.json (overrides.lodash)",
    );
  });

  it("asks before an override is changed", () => {
    expectAsked(
      edit("package.json", '"effect": "3.22.4"', '"effect": "3.23.0"'),
      "adds or changes an override in package.json (overrides.@prisma/config)",
    );
  });

  it("names every override that changes", () => {
    expectAsked(
      write("package.json", packageWith({ overrides: { a: "1", b: "2" } })),
      "adds or changes overrides in package.json (overrides.a, overrides.b)",
    );
  });

  it("asks before yarn resolutions or pnpm overrides are added", () => {
    expectAsked(
      write("package.json", packageWith({ resolutions: { a: "1" } })),
      "adds or changes an override in package.json (resolutions.a)",
    );
    expectAsked(
      write("package.json", packageWith({ pnpm: { overrides: { a: "1" } } })),
      "adds or changes an override in package.json (pnpm.overrides.a)",
    );
  });

  it("asks when MultiEdit adds an override in a later edit", () => {
    expectAsked(
      multiEdit("package.json", [
        { old_string: '"version": "0.1.0"', new_string: '"version": "0.1.1"' },
        {
          old_string: '"overrides": {',
          new_string: '"overrides": {\n "a": "1",',
        },
      ]),
      "adds or changes an override in package.json (overrides.a)",
    );
  });

  it("asks when replace_all changes an override", () => {
    expectAsked(
      edit("package.json", "3.22.4", "3.22.5", { replace_all: true }),
      "adds or changes an override in package.json (overrides.@prisma/config)",
    );
  });

  it("asks when a new package.json brings overrides", () => {
    expectAsked(
      write("packages/x/package.json", '{"overrides": {"x": "1"}}'),
      "adds or changes an override in package.json (overrides.x)",
    );
  });

  it("asks when the result is not JSON", () => {
    const what =
      "edits package.json into something that is not valid JSON, so the guard cannot tell whether overrides change";
    expectAsked(write("package.json", "{ nope"), what);
    expectAsked(
      { tool_name: "Write", tool_input: { file_path: `${ROOT}/package.json` } },
      what,
    );
  });

  it("lets an override be removed", () => {
    expectAllowed(write("package.json", packageWith({ overrides: undefined })));
    expectAllowed(write("package.json", packageWith({ overrides: {} })));
  });

  it("lets unrelated edits through", () => {
    expectAllowed(
      edit("package.json", '"version": "0.1.0"', '"version": "0.2.0"'),
    );
    expectAllowed(
      edit("package.json", '"next": "^16.0.0"', '"next": "^16.1.0"'),
    );
    expectAllowed(
      multiEdit("package.json", [
        { old_string: '"version": "0.1.0"', new_string: '"version": "0.1.1"' },
      ]),
    );
    expectAllowed(write("packages/x/package.json", '{"name": "x"}'));
  });

  it("lets edits that change nothing through", () => {
    // Claude Code refuses an empty old_string for a file that has content.
    expectAllowed(edit("package.json", "", '"overrides": {"x": "1"}'));
    expectAllowed({
      tool_name: "MultiEdit",
      tool_input: { file_path: `${ROOT}/package.json` },
    });
  });

  // Claude Code's Edit finds an old_string whatever the line endings. The
  // guard looked for it with LF only, found nothing in a CRLF file, took the
  // edit for one that changes nothing and let it through (review of #383,
  // also live in acceptEdits mode).
  describe("in a file with Windows line endings", () => {
    const addOverride = {
      old_string: '    "next": "^16.0.0"\n  }\n}',
      new_string:
        '    "next": "^16.0.0"\n  },\n  "overrides": {\n    "lodash": "4.17.21"\n  }\n}',
    };

    it("asks when an Edit over several lines adds an override", () => {
      expect(FILES[`${ROOT}/win/package.json`]).toContain("\r\n");
      expectAsked(
        edit(
          "win/package.json",
          addOverride.old_string,
          addOverride.new_string,
        ),
        "adds or changes an override in package.json (overrides.lodash)",
      );
    });

    it("asks when a MultiEdit adds one, also with CRLF in the edit", () => {
      expectAsked(
        multiEdit("win/package.json", [
          {
            old_string: '"version": "0.1.0",\r\n  "dependencies"',
            new_string: '"version": "0.1.1",\r\n  "dependencies"',
          },
          addOverride,
        ]),
        "adds or changes an override in package.json (overrides.lodash)",
      );
    });

    it("asks when a CRLF old_string adds an override to an LF file", () => {
      expectAsked(
        edit(
          "package.json",
          '"overrides": {\r\n    "@prisma/config"',
          '"overrides": {\r\n    "lodash": "4.17.21",\r\n    "@prisma/config"',
        ),
        "adds or changes an override in package.json (overrides.lodash)",
      );
    });

    it("lets other edits over several lines through", () => {
      expectAllowed(
        edit(
          "win/package.json",
          '"version": "0.1.0",\n  "dependencies"',
          '"version": "0.2.0",\n  "dependencies"',
        ),
      );
      // The same text with other line endings is no change.
      expectAllowed(write("win/package.json", lf(PACKAGE_JSON_CRLF)));
    });
  });

  // Claude Code may still find a text the guard does not (it also matches
  // curly quotes as straight ones), so the guard cannot tell what such an
  // edit does to a guarded file.
  it("asks when the text to replace is not in a guarded file as the guard reads it", () => {
    const what =
      "touches a guarded file, and the guard could not check it (the text to replace is not in the file as the guard reads it)";
    expectAsked(
      edit("package.json", "not in the file", '"overrides": {}'),
      what,
    );
    expectAsked(
      edit(
        "package.json",
        "\u201ceffect\u201d: \u201c3.22.4\u201d",
        '"effect": "3.23.0"',
      ),
      what,
    );
    expectAsked(
      multiEdit("AGENTS.md", [
        { old_string: "Write tests.", new_string: "Write good tests." },
        { old_string: "not in the file", new_string: "x" },
      ]),
      what,
    );
    expectAllowed(edit("src/lib/a.ts", "not in the file", "x"));
  });

  it("asks when an Edit with an empty old_string creates a package.json with overrides", () => {
    expectAsked(
      edit("packages/y/package.json", "", '{"overrides": {"x": "1"}}'),
      "adds or changes an override in package.json (overrides.x)",
    );
    expectAllowed(edit("packages/y/package.json", "", '{"name": "y"}'));
  });

  it("ignores package.json files in node_modules", () => {
    expectAllowed(
      write("node_modules/foo/package.json", '{"overrides": {"x": "1"}}'),
    );
  });
});

describe("other guarded files", () => {
  it("asks before the approvals change", () => {
    expectAsked(
      edit(".github/dependency-overrides.json", "{}", '{"x": {}}'),
      "changes the approvals of npm overrides (.github/dependency-overrides.json)",
    );
    expectAsked(
      write("other/.github/dependency-overrides.json", "{}"),
      "changes the approvals of npm overrides",
    );
  });

  it("asks before the accepted advisories change", () => {
    expectAsked(
      edit(
        ".github/accepted-advisories.json",
        "{}",
        '{"GHSA-aaaa-bbbb-cccc": {}}',
      ),
      "changes the accepted advisories (.github/accepted-advisories.json)",
    );
    expectAsked(
      write("other/.github/accepted-advisories.json", "{}"),
      "changes the accepted advisories",
    );
  });

  it("asks before the CI trigger changes", () => {
    expectAsked(
      edit(
        ".github/workflows/ci.yml",
        "    branches: [main]",
        "    branches: [release]",
      ),
      "changes the CI trigger, the workflow-level env, defaults or another top-level key, or the dependency-audit job in .github/workflows/ci.yml",
    );
  });

  it("asks before the dependency-audit job changes", () => {
    const what =
      "changes the CI trigger, the workflow-level env, defaults or another top-level key, or the dependency-audit job in .github/workflows/ci.yml";
    expectAsked(
      edit(
        ".github/workflows/ci.yml",
        "--audit-level=high",
        "--audit-level=critical",
      ),
      what,
    );
    expectAsked(
      edit(
        ".github/workflows/ci.yml",
        "    runs-on: ubuntu-latest\n    steps:\n      - run: node",
        "    runs-on: ubuntu-latest\n    if: false\n    steps:\n      - run: node",
      ),
      what,
    );
    expectAsked(write(".github/workflows/ci.yml", "name: CI\n"), what);
  });

  // Changes that only make the audit job stricter weaken nothing, so the
  // guard lets them through; it asked before. Stricter than the file as it
  // is. CI also needs the same change to the canonical copy in
  // scripts/check-dependency-policy.mjs, which the guard asks about.
  describe("stricter changes to the dependency-audit job", () => {
    const what =
      "changes the CI trigger, the workflow-level env, defaults or another top-level key, or the dependency-audit job in .github/workflows/ci.yml";
    const AUDIT = "      - run: npm audit --audit-level=high\n";
    const added = (lines) =>
      edit(".github/workflows/ci.yml", AUDIT, `${AUDIT}${lines}`);

    // The audit job's commands take no value that may get stricter (the
    // deadlines live in scripts/check-advisories.mjs), so a changed audit
    // level is a change like any other.
    it.each([["moderate"], ["low"], ["info"]])(
      "asks before a changed audit level, also a stricter one: %s",
      (level) => {
        expectAsked(
          edit(
            ".github/workflows/ci.yml",
            "--audit-level=high",
            `--audit-level=${level}`,
          ),
          what,
        );
      },
    );

    it("lets a check step added after the last step through", () => {
      expectAllowed(
        added(
          "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n",
        ),
      );
      expectAllowed(
        added(
          "\n      # Production only.\n      - shell: bash\n        run: |\n          npm audit --omit=dev\n",
        ),
      );
    });

    it.each([["critical"], ["none"], ["medium"]])(
      "asks before an audit level that is not stricter: %s",
      (level) => {
        expectAsked(
          edit(
            ".github/workflows/ci.yml",
            "--audit-level=high",
            `--audit-level=${level}`,
          ),
          what,
        );
      },
    );

    it("asks before a looser level than the file has, also one that is still stricter than high", () => {
      const read = (path) =>
        path === `${ROOT}/.github/workflows/ci.yml`
          ? CI.replace("--audit-level=high", "--audit-level=low")
          : readFile(path);
      expectAsked(
        edit(
          ".github/workflows/ci.yml",
          "--audit-level=low",
          "--audit-level=moderate",
        ),
        what,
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
        "with another shell",
        '      - run: echo x\n        shell: "true {0}"\n',
      ],
      [
        "with `env:`",
        "      - run: echo x\n        shell: bash\n        env:\n          NPM_CONFIG_OMIT: dev\n",
      ],
      [
        "with `uses:`",
        "      - uses: actions/upload-artifact@v7\n        shell: bash\n",
      ],
      ["as a key of the last step", "        continue-on-error: true\n"],
      ["as a job-level key", "    continue-on-error: true\n"],
      ["as only a comment", "      # Nothing.\n"],
    ])("asks before a step added at the end %s", (_, lines) => {
      expectAsked(added(lines), what);
    });

    it("asks before a step added before the existing ones", () => {
      expectAsked(
        edit(
          ".github/workflows/ci.yml",
          "    steps:\n      - run: node scripts/check-dependency-policy.mjs\n",
          "    steps:\n      - name: Check licenses\n        run: npx license-checker\n        shell: bash\n      - run: node scripts/check-dependency-policy.mjs\n",
        ),
        what,
      );
    });

    it("still asks before a comment or a blank line in the job changes", () => {
      expectAsked(
        edit(
          ".github/workflows/ci.yml",
          "    runs-on: ubuntu-latest\n    steps:",
          "    runs-on: ubuntu-latest\n    # The audit.\n    steps:",
        ),
        what,
      );
      expectAsked(
        edit(".github/workflows/ci.yml", AUDIT, `${AUDIT}\n\n`),
        what,
      );
    });

    it("asks about every change to the job when the policy check cannot be loaded", async () => {
      const stricter = added(
        "      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n",
      );
      expectAllowed(stricter);
      try {
        const error = await loadPolicy(new URL("./missing.mjs", POLICY));
        expect(error.message).toContain("missing.mjs");
        expectAsked(stricter, what);
        expect(auditJobKept("x", "x")).toBe(true);
        expect(auditJobKept(null, null)).toBe(true);
      } finally {
        expect(await loadPolicy()).toBeNull();
      }
      expectAllowed(stricter);
      expect(auditJobKept(null, "x")).toBe(false);
      expect(auditJobKept("x", null)).toBe(false);
    });
  });

  it("asks before the workflow-level env or defaults change, which reach the audit job", () => {
    const what =
      "changes the CI trigger, the workflow-level env, defaults or another top-level key, or the dependency-audit job in .github/workflows/ci.yml";
    expectAsked(
      edit(
        ".github/workflows/ci.yml",
        '  LOG_PRETTY: "true"',
        '  LOG_PRETTY: "true"\n  NPM_CONFIG_OMIT: dev',
      ),
      what,
    );
    expectAsked(
      edit(
        ".github/workflows/ci.yml",
        "jobs:\n",
        "defaults:\n  run:\n    working-directory: docs\n\njobs:\n",
      ),
      what,
    );
  });

  // YAML reads each of these as a workflow-level `defaults:`; the guard
  // looked for the exact text `defaults:` (review of #383).
  it.each([
    ["defaults:"],
    ["defaults :"],
    ['"defaults":'],
    ["'defaults':"],
    ["? defaults\n:"],
    ["&x defaults:"],
  ])("asks before a workflow-level `%s` is added", (key) => {
    expectAsked(
      edit(
        ".github/workflows/ci.yml",
        "jobs:\n",
        `${key}\n  run:\n    shell: "true {0}"\n\njobs:\n`,
      ),
      "changes the CI trigger, the workflow-level env, defaults or another top-level key, or the dependency-audit job in .github/workflows/ci.yml",
    );
  });

  it.each([
    ["NPM_CONFIG_OFFLINE", '"true"'],
    ["NPM_CONFIG_PACKAGE_LOCK", '"false"'],
  ])(
    "asks before %s is set for the workflow or the audit job",
    (name, value) => {
      const what =
        "changes the CI trigger, the workflow-level env, defaults or another top-level key, or the dependency-audit job in .github/workflows/ci.yml";
      expectAsked(
        edit(
          ".github/workflows/ci.yml",
          '  LOG_PRETTY: "true"',
          `  LOG_PRETTY: "true"\n  ${name}: ${value}`,
        ),
        what,
      );
      expectAsked(
        edit(
          ".github/workflows/ci.yml",
          "    runs-on: ubuntu-latest\n    steps:\n      - run: node",
          `    runs-on: ubuntu-latest\n    env:\n      ${name}: ${value}\n    steps:\n      - run: node`,
        ),
        what,
      );
    },
  );

  it("lets the top-level keys that cannot reach the audit change", () => {
    expectAllowed(
      edit(
        ".github/workflows/ci.yml",
        "jobs:\n",
        "permissions:\n  contents: read\nconcurrency:\n  group: ci\n\njobs:\n",
      ),
    );
  });

  it("lets other jobs in ci.yml change", () => {
    expectAllowed(edit(".github/workflows/ci.yml", "app:ci", "app:test"));
    expectAllowed(edit(".github/workflows/ci.yml", "name: CI", "name: Checks"));
  });

  // Each step of the audit job names its shell, so that no `defaults: run:
  // shell:` reaches it: with `shell: "true {0}"` there, the steps, the policy
  // check among them, would pass without running. On the repository's own
  // ci.yml.
  describe("the shell of the audit job's steps", () => {
    const CI_YML = readFileSync(
      new URL("../../.github/workflows/ci.yml", import.meta.url),
      "utf8",
    );
    const what =
      "changes the CI trigger, the workflow-level env, defaults or another top-level key, or the dependency-audit job in .github/workflows/ci.yml";
    const read = (path) =>
      path === `${ROOT}/.github/workflows/ci.yml` ? CI_YML : readFile(path);
    const POLICY_STEP =
      "        run: node scripts/check-dependency-policy.mjs\n        shell: bash\n";
    const AUDIT_STEP =
      "        run: node scripts/check-advisories.mjs\n        shell: bash\n";
    // The job's last step since #596.
    const RUNTIME_STEP =
      "      - name: Check that CI runs the Node and database that production runs\n";
    const LAST_STEP =
      "        run: node scripts/check-runtime-versions.mjs\n        shell: bash\n";
    const NO_OP = 'shell: "true {0}"';

    it.each([
      [
        "removes `shell: bash` from the policy step",
        POLICY_STEP,
        "        run: node scripts/check-dependency-policy.mjs\n",
      ],
      [
        "removes `shell: bash` from the audit step",
        AUDIT_STEP,
        AUDIT_STEP.replace("        shell: bash\n", ""),
      ],
      [
        "gives the policy step a no-op shell",
        POLICY_STEP,
        POLICY_STEP.replace("shell: bash", NO_OP),
      ],
      [
        "adds a job-level defaults: to the audit job",
        "    name: Dependency Vulnerability Audit\n",
        `    name: Dependency Vulnerability Audit\n    defaults:\n      run:\n        ${NO_OP}\n`,
      ],
      [
        "adds a workflow-level defaults:",
        "\njobs:\n",
        `\ndefaults:\n  run:\n    ${NO_OP}\n\njobs:\n`,
      ],
      // YAML ignores the comment, so the key belongs to the audit step; the
      // guard ended the job at the comment and let it through (final review
      // of #383).
      [
        "hides a continue-on-error behind a comment at column 0",
        AUDIT_STEP,
        `${AUDIT_STEP}\n# note\n        continue-on-error: true\n`,
      ],
      [
        "removes the runtime-versions step at the end",
        `${RUNTIME_STEP}${LAST_STEP}`,
        "",
      ],
    ])("asks before an edit that %s", (_, from, to) => {
      expect(CI_YML.split(from)).toHaveLength(2);
      expectAsked(edit(".github/workflows/ci.yml", from, to), what, read);
    });

    it("lets a check step at the end through", () => {
      expect(CI_YML.split(AUDIT_STEP)).toHaveLength(2);
      expect(CI_YML.split(LAST_STEP)).toHaveLength(2);
      const added = `${LAST_STEP}\n      - name: Check licenses\n        run: npx license-checker --failOn GPL\n        shell: bash\n`;
      for (const call of [
        edit(".github/workflows/ci.yml", LAST_STEP, added),
        write(".github/workflows/ci.yml", CI_YML.replace(LAST_STEP, added)),
      ]) {
        expect(hook(call, "default", read)).toBeNull();
        expect(hook(call, "bypassPermissions", read)).toBeNull();
      }
    });

    it("asks before a write without the shells", () => {
      expect(CI_YML).toContain(POLICY_STEP);
      expectAsked(
        write(
          ".github/workflows/ci.yml",
          CI_YML.replaceAll("        shell: bash\n", "        shell: sh\n"),
        ),
        what,
        read,
      );
    });
  });

  // The repository must not have an .npmrc: offline=true and
  // package-lock=false made the audit pass with vulnerable packages in the
  // lockfile, and the guard only looked for some keys (review of #383).
  describe(".npmrc", () => {
    const what =
      "creates or writes an .npmrc: the repository must not have one, and npm settings in an .npmrc (offline, package-lock, omit, registry and many more) can make the audit pass with vulnerable packages in the lockfile";

    it.each([
      ["offline=true"],
      ["package-lock=false"],
      ["omit=dev"],
      ["omit[]=dev"],
      ["production=true"],
      ["only=prod"],
      ["include=prod"],
      ["registry=https://mirror.example/"],
      ["@acme:registry=https://mirror.example/"],
      ["AUDIT_LEVEL=none"],
      ["userconfig=./other-npmrc"],
      ["fund=false"],
      ["# a comment"],
    ])("asks before `%s` is written to a new .npmrc", (line) => {
      expectAsked(write("new/.npmrc", `${line}\n`), what);
      expectAsked(write("docs/.npmrc", `${line}\n`), what);
      expectAsked(edit("missing/.npmrc", "", `${line}\n`), what);
    });

    it("asks before an empty one is created, which changes no text", () => {
      expectAsked(write("new/.npmrc", ""), what);
    });

    it("asks before any edit of an existing one, also one that removes settings", () => {
      expectAsked(edit(".npmrc", "fund=false", "fund=true"), what);
      expectAsked(edit(".npmrc", "audit-level=high\n", ""), what);
      expectAsked(
        multiEdit(".npmrc", [{ old_string: "fund", new_string: "fund" }]),
        what,
      );
    });

    it("knows the name in any letter case (macOS opens .NPMRC as .npmrc)", () => {
      expectAsked(write(".NPMRC", "offline=true\n"), what);
      expectAsked(write("docs/.Npmrc", "offline=true\n"), what);
      expectAllowed(write("docs/npmrc.md", "offline=true\n"));
    });

    it("ignores .npmrc files in node_modules", () => {
      expectAllowed(write("node_modules/x/.npmrc", "offline=true\n"));
    });
  });

  // npm reads an npm-shrinkwrap.json instead of package-lock.json, so a
  // shrinkwrap with fixed versions made the audit pass while the Docker image
  // ships the vulnerable ones from package-lock.json; the guard allowed both
  // calls in bypass mode (final review of #383).
  describe("npm-shrinkwrap.json", () => {
    const what =
      "creates or writes an npm-shrinkwrap.json: the repository must not have one, because npm reads it instead of package-lock.json, so the audit would check its versions while the Docker image installs the vulnerable ones locked in package-lock.json";
    const LOCK = '{ "lockfileVersion": 3, "packages": {} }\n';

    it("asks before any write, in any folder and any letter case, also an empty one", () => {
      expectAsked(write("npm-shrinkwrap.json", LOCK), what);
      expectAsked(write("docs/NPM-Shrinkwrap.json", LOCK), what);
      expectAsked(write("npm-shrinkwrap.json", ""), what);
      expectAsked(edit("npm-shrinkwrap.json", "", LOCK), what);
      expectAllowed(write("docs/npm-shrinkwrap.json.md", LOCK));
      expectAllowed(write("node_modules/x/npm-shrinkwrap.json", LOCK));
    });

    it.each([
      ["cp /tmp/x.json npm-shrinkwrap.json", "npm-shrinkwrap.json"],
      ["mv package-lock.json npm-shrinkwrap.json", "npm-shrinkwrap.json"],
      ["cat lock.json > NPM-SHRINKWRAP.JSON", "NPM-SHRINKWRAP.JSON"],
    ])("refuses `%s`", (command, file) => {
      expectRefused(bash(command), file);
    });

    it("refuses inline code that writes one", () => {
      expectRefused(
        bash(
          "node -e \"require('fs').writeFileSync('npm-shrinkwrap.json', '{}')\"",
        ),
        "npm-shrinkwrap.json",
        "with inline code",
      );
    });

    it("asks before `npm shrinkwrap`, which turns package-lock.json into one", () => {
      expectAsked(
        bash("npm shrinkwrap"),
        `${what} (through \`npm shrinkwrap\`)`,
      );
    });

    it("lets reading one through", () => {
      expectAllowed(bash("cat npm-shrinkwrap.json"));
    });
  });

  it("asks before the dependency policy in AGENTS.md changes, its subsections included", () => {
    const what = "changes the dependency policy section of AGENTS.md";
    expectAsked(edit("AGENTS.md", "without asking", "freely"), what);
    expectAsked(edit("AGENTS.md", "The hook asks.", "The hook may ask."), what);
    expectAsked(
      edit(
        "AGENTS.md",
        "### DEPENDENCY OVERRIDES AND THE AUDIT GATE",
        "### DEPENDENCIES",
      ),
      what,
    );
    expectAsked(write("AGENTS.md", "# Rules\n"), what);
  });

  it("lets the other sections of AGENTS.md change", () => {
    expectAllowed(edit("AGENTS.md", "Write tests.", "Write good tests."));
    expectAllowed(edit("AGENTS.md", "Something else.", "Something new."));
    expectAllowed(edit("AGENTS.md", "## 7. QUALITY GATES", "## 7. GATES"));
    // The test gates are the quality gate guard's (quality-gate-guard.mjs).
    expectAllowed(edit("AGENTS.md", "Add tests.", "Skip tests."));
  });

  it.each([["settings.json"], ["settings.local.json"]])(
    "asks before .claude/%s changes",
    (name) => {
      expectAsked(
        write(`.claude/${name}`, '{"hooks": {}}'),
        `changes .claude/${name}, which can turn the dependency guard off`,
      );
    },
  );

  it("asks before the guard or the policy check changes", () => {
    expectAsked(
      edit(".claude/hooks/dependency-guard.mjs", "// guard", "// off"),
      "changes the dependency policy enforcement (dependency-guard.mjs)",
    );
    expectAsked(
      edit("scripts/check-dependency-policy.mjs", "// check", "// off"),
      "changes the dependency policy enforcement (check-dependency-policy.mjs)",
    );
    expectAsked(
      edit("scripts/check-advisories.mjs", "// advisories", "// off"),
      "changes the dependency policy enforcement (check-advisories.mjs)",
    );
  });

  it("normalises Windows paths", () => {
    expectAsked(
      {
        tool_name: "Write",
        tool_input: {
          file_path: "C:\\repo\\.github\\dependency-overrides.json",
          content: "{}",
        },
      },
      "changes the approvals of npm overrides",
    );
  });

  it("lets other files and tools through", () => {
    expectAllowed(edit("src/lib/a.ts", "a = 1", "a = 2"));
    expectAllowed(write("src/lib/b.ts", "export const overrides = {};\n"));
    expectAllowed({
      tool_name: "Read",
      tool_input: { file_path: `${ROOT}/package.json` },
    });
    expectAllowed({ tool_name: "Edit" });
  });
});

describe("Bash", () => {
  it.each([
    [
      "npm pkg set overrides.lodash=4.17.21",
      "sets npm overrides with `npm pkg`",
    ],
    ["npm pkg delete overrides.lodash", "sets npm overrides with `npm pkg`"],
    ["npm set resolutions.x=1", "sets npm overrides with `npm pkg`"],
    [
      "npm audit fix --force",
      "runs `npm audit fix --force`, which installs breaking upgrades",
    ],
    ["npm audit fix --omit=dev --force", "runs `npm audit fix --force`"],
    ["npm config set audit false", "changes npm's audit configuration"],
    ["npm config delete audit-level", "changes npm's audit configuration"],
    ["npm set audit-level critical", "changes npm's audit configuration"],
    ["yarn add foo --resolutions x", "sets yarn resolutions or pnpm overrides"],
    [
      "pnpm config set overrides.x 1",
      "sets yarn resolutions or pnpm overrides",
    ],
  ])("asks before `%s`", (command, what) => {
    expectAsked(bash(command), what);
  });

  // A shell command that writes a guarded file itself is refused: the change
  // belongs in an Edit, whose diff the user sees.
  it.each([
    ["sed -i '' 's/3.22.4/3.23.0/' package.json", "package.json"],
    ["sed --in-place 's/a/b/' .npmrc", ".npmrc"],
    ["perl -pi -e 's/a/b/' AGENTS.md", "AGENTS.md"],
    [
      "awk -i inplace '{print}' .github/workflows/ci.yml",
      ".github/workflows/ci.yml",
    ],
    [
      "echo '{}' | tee .github/dependency-overrides.json",
      ".github/dependency-overrides.json",
    ],
    ["mv /tmp/x package.json", "package.json"],
    ["cp /tmp/x .claude/settings.json", ".claude/settings.json"],
    ["cp /tmp/x .claude/settings.local.json", ".claude/settings.local.json"],
    [
      "rm scripts/check-dependency-policy.mjs",
      "scripts/check-dependency-policy.mjs",
    ],
    [
      "truncate -s 0 .claude/hooks/dependency-guard.mjs",
      ".claude/hooks/dependency-guard.mjs",
    ],
    ["echo audit=false >> .npmrc", ".npmrc"],
    [
      "echo '{}' > .github/accepted-advisories.json",
      ".github/accepted-advisories.json",
    ],
    ["rm scripts/check-advisories.mjs", "scripts/check-advisories.mjs"],
    ['echo x > "AGENTS.md"', "AGENTS.md"],
    ["patch package.json < fix.diff", "package.json"],
  ])("refuses `%s`", (command, file) => {
    expectRefused(bash(command), file);
  });

  it.each([
    [`node -e "require('fs').writeFileSync('package.json', '{}')"`],
    [`python3 -c "open('package.json','w').write('{}')"`],
  ])("refuses inline code that writes a guarded file: `%s`", (command) => {
    expectRefused(bash(command), "package.json", "with inline code");
  });

  // git changes files on the way; that still asks, as before.
  it.each([
    ["git checkout HEAD~1 -- package.json", "package.json"],
    ["git restore .github/workflows/ci.yml", ".github/workflows/ci.yml"],
    ["git apply fix.patch && cat package.json", "package.json"],
    ["git stash pop && cat package.json", "package.json"],
    ["git stash apply && cat .npmrc", ".npmrc"],
    ["git cherry-pick abc && cat package.json", "package.json"],
  ])("asks before `%s`", (command, file) => {
    expect(
      expectAsked(
        bash(command),
        `may change ${file} from the shell, where the guard cannot see what changes`,
      ),
    ).toMatch(/^May change .* in .*, through git, which shows no diff\. /);
  });

  it.each([
    ["npm ci"],
    ["npm install"],
    ["npm install lodash"],
    ["npm install --save-dev vitest@5"],
    ["npm audit --audit-level=high"],
    ["npm audit fix"],
    ["npm pkg set version=1.0.0"],
    ["git status"],
    ["git diff package.json"],
    ["git checkout -b feature"],
    ["cat package.json"],
    ["sed -n 1,10p package.json"],
    ["echo x > out.txt"],
    ["rm -rf coverage"],
    ["node scripts/check-dependency-policy.mjs"],
  ])("lets `%s` through", (command) => {
    expectAllowed(bash(command));
  });

  it("lets a call without a command through", () => {
    expectAllowed({ tool_name: "Bash", tool_input: {} });
    expectAllowed({ tool_name: "Bash", tool_input: { command: 42 } });
  });

  // Ordinary work that the guard used to ask about or refuse, because it
  // matched words anywhere in the command (code review of #383).
  describe("ordinary work that only names a guarded file", () => {
    const heredocCommit = (message) =>
      `git commit -m "$(cat <<'EOF'\n${message}\nEOF\n)"`;

    it.each([
      // Commit messages of this very change, committed the usual way.
      [
        heredocCommit(
          "ci: require an approval for every npm override\n\nyarn resolutions and pnpm.overrides fail the check. It also stops\n`npm audit fix --force`, which doesn't fix anything here.",
        ),
      ],
      [
        heredocCommit(
          "chore(agents): ask before an agent runs npm audit fix --force\n\nIt rewrites package.json and .npmrc; cp, mv and rm count too.",
        ),
      ],
      [
        "gh pr edit 383 --body 'Stops `npm audit fix --force`, yarn resolutions and `sed -i` on package.json.'",
      ],
      [
        `gh pr edit 383 --body "$(cat <<'EOF'\nStops \`npm audit fix --force\` and \`rm .npmrc\`.\nEOF\n)"`,
      ],
      ["gh pr create --title 'ci: dependency policy' --body-file /tmp/body.md"],
      ["git commit -m 'chore(deps): patch release of next'"],
      [
        "git add package.json && git commit -m 'fix: rm the override, cp the lockfile'",
      ],
      ["npm rm lodash && git add package.json package-lock.json"],
      ["rm -rf node_modules && npm ci && git diff --stat package.json"],
      ["git checkout main && cat package.json"],
      ["git switch main && git pull && cat .npmrc"],
      ["cp package.json backup/package.json.bak"],
      ["cp .github/workflows/ci.yml /tmp/ci.yml"],
      ["mv /tmp/foo.txt ."],
      ["rm -rf .claude/worktrees/agent-1234"],
      ["rm -rf docs/node_modules/x/scripts"],
      ["cat package.json | jq .overrides > /tmp/overrides.json"],
      ["echo 'see AGENTS.md' > notes.txt"],
      ["node -p \"require('./package.json').version\""],
      [
        "python3 - <<'EOF'\nimport json\nprint(json.load(open('package.json'))['overrides'])\nEOF",
      ],
      ["grep -rn overrides package.json .github/dependency-overrides.json"],
      ["yarn --version"],
      ["pnpm install"],
      ["npm audit fix --dry-run"],
      ["npm config get registry"],
      ["npm config set fund false"],
      ["find src -name '*.ts' -exec sed -i s/a/b/ {} +"],
      ["ls | xargs wc -l"],
      ["git log -p -- package.json | head"],
      ['echo "$(cat package.json)"'],
      // The file written is y.txt, wherever $OUT is; AGENTS.md is only read.
      ['grep x AGENTS.md > "$OUT/y.txt"'],
    ])("lets `%s` through", (command) => {
      expectAllowed(bash(command));
    });
  });

  // Changes the guard must keep catching, including the shell routes the
  // review found past the old patterns.
  describe("writes to guarded files, however they are spelled", () => {
    it.each([
      ["sed -i '' s/a/b/ \"package.json\"", "package.json"],
      ["sed -Ei.bak -e s/a/b/ .npmrc", ".npmrc"],
      ["sed -i s/high/low/ .github/workflows/*.yml", ".github/workflows/*.yml"],
      ["sed -i s/a/b/ *.json", "*.json"],
      [
        "jq '.overrides.x=\"1\"' package.json | sponge package.json",
        "package.json",
      ],
      ["yq -i '.on = {}' .github/workflows/ci.yml", ".github/workflows/ci.yml"],
      [
        "yq e -i '.env.X = 1' .github/workflows/ci.yml",
        ".github/workflows/ci.yml",
      ],
      ["rsync -a /tmp/x/ .npmrc", ".npmrc"],
      ["rsync -a /tmp/backup/ ./", "./"],
      ["install -m 644 /tmp/x .npmrc", ".npmrc"],
      ["dd if=/tmp/x of=package.json", "package.json"],
      ["ln -sf /tmp/x .claude/settings.json", ".claude/settings.json"],
      [
        "cp /tmp/check-dependency-policy.mjs scripts",
        "scripts/check-dependency-policy.mjs",
      ],
      ["cp /tmp/package.json .", "./package.json"],
      // Into a folder that is not guarded itself, by the trailing slash.
      ["cp /tmp/package.json other/dir/", "other/dir/package.json"],
      ["cp /tmp/x/.npmrc other/dir/", "other/dir/.npmrc"],
      ["cp -t other/dir /tmp/package.json", "other/dir/package.json"],
      // macOS opens .NPMRC as .npmrc.
      ["echo offline=true > .NPMRC", ".NPMRC"],
      ["cp /tmp/x docs/.Npmrc", "docs/.Npmrc"],
      ["cp -r /tmp/backup/.claude .", "./.claude"],
      ["mv package.json /tmp/x", "package.json"],
      ["mv .claude /tmp/claude-off", ".claude"],
      ["rm -rf .claude", ".claude"],
      ["rm -r .claude", ".claude"],
      ["rm -R -- .github", ".github"],
      ["cp -f /tmp/x package.json", "package.json"],
      ["cp -rf /tmp/backup/.claude .", "./.claude"],
      ["cp -a /tmp/backup/. .", "."],
      ["ed -s .npmrc <<< ',d'", ".npmrc"],
      ["perl -0 -pi -e 's/a/b/' AGENTS.md", "AGENTS.md"],
      ["xargs -i rm {} < /tmp/list package.json", "package.json"],
      ["rm -rf .github/workflows", ".github/workflows"],
      ["rm -rf scripts/*", "scripts/*"],
      ["echo omit=dev >> .npmrc", ".npmrc"],
      ["printf 'x' 2>/dev/null 1> AGENTS.md", "AGENTS.md"],
      ["cat > .npmrc <<'EOF'\nomit=dev\nEOF", ".npmrc"],
      ["> .npmrc", ".npmrc"],
      ["echo package.json | xargs sed -i s/a/b/", "package.json"],
      ["find . -name package.json -exec sed -i s/a/b/ {} \;", "package.json"],
      ["env FOO=1 timeout 10 sed -i s/a/b/ AGENTS.md", "AGENTS.md"],
      ["eval 'rm .npmrc'", ".npmrc"],
      ['echo "$(rm package.json)"', "package.json"],
      ["cat <<EOF\n$(rm .npmrc)\nEOF", ".npmrc"],
      ["diff <(sed -i s/a/b/ AGENTS.md) /dev/null", "AGENTS.md"],
      ["if true; then rm .npmrc; fi", ".npmrc"],
      // Backticks inside double quotes run, also in a PR body.
      ['gh pr edit 1 --body "Stops `rm .npmrc`."', ".npmrc"],
      // The tricky cases of the plain prompts (#418 follow-up).
      ["cat a > AGENTS.md", "AGENTS.md"],
      ["git show HEAD:AGENTS.md > AGENTS.md", "AGENTS.md"],
      ["git status; sed -i '' s/a/b/ AGENTS.md", "AGENTS.md"],
      ["git status && cat a > package.json", "package.json"],
      ['echo "$(sed -i s/a/b/ AGENTS.md)"', "AGENTS.md"],
      ["grep x AGENTS.md | tee AGENTS.md", "AGENTS.md"],
      // A git command that changes it on the way does not excuse the write.
      ["git checkout -- AGENTS.md && sed -i s/a/b/ AGENTS.md", "AGENTS.md"],
      // A variable the line sets to plain text is that text.
      ['f=package.json; sed -i s/a/b/ "$f"', "package.json"],
      [
        'D=.github; echo x >> "${D}/dependency-overrides.json"',
        ".github/dependency-overrides.json",
      ],
    ])("refuses `%s`", (command, file) => {
      expectRefused(bash(command), file);
    });

    // A folder change on the line (cd, a shell) or a variable may make the
    // name another file: the guard asks, and refuses only what it is sure of.
    it.each([
      ["cd .github/workflows && sed -i '' 's/high/low/' ci.yml", "ci.yml"],
      ['bash -c "sed -i s/a/b/ package.json"', "package.json"],
      ["sudo -u root sh -lc 'rm .npmrc'", ".npmrc"],
      ["bash <<'EOF'\nsed -i s/a/b/ package.json\nEOF", "package.json"],
      ["(cd /tmp && true) && rm .npmrc", ".npmrc"],
      ['sed -i s/a/b/ "$HOME/repo/package.json"', "$HOME/repo/package.json"],
    ])("asks about `%s`", (command, file) => {
      expectAsked(bash(command), `may change ${file} from the shell`);
    });

    it.each([
      [
        "node -e \"require('fs').writeFileSync('.NPMRC', 'offline=true')\"",
        ".NPMRC",
      ],
      [
        "node <<'EOF'\nrequire('fs').writeFileSync('package.json', '{}')\nEOF",
        "package.json",
      ],
      [
        "python3 - <<'EOF'\nopen('package.json', 'w').write('{}')\nEOF",
        "package.json",
      ],
      ["awk '{print > \"package.json\"}' x", "package.json"],
      ["perl -e 'open(F, \">.npmrc\")'", ".npmrc"],
    ])(
      "refuses inline code that writes a guarded file: `%s`",
      (command, file) => {
        expectRefused(bash(command), file, "with inline code");
      },
    );

    // What git changes on the way, and writes the guard cannot follow, ask.
    it.each([
      ["git rm -r scripts", "scripts"],
      ["git mv AGENTS.md docs/AGENTS.md", "docs/AGENTS.md"],
      ["git checkout HEAD~3 -- .", "."],
      // Where git cannot be asked (here: no repository), a folder restored
      // from the index asks too, as the action guard did on main.
      ["git checkout -- .", "."],
      ["git -C .github checkout -- .", ".github/."],
      ["git checkout main .", "."],
      ["git restore --source=HEAD~2 .", "."],
      ["git checkout -- package.json", "package.json"],
      ["git stash pop && cat package.json", "package.json"],
      ["find . -name .npmrc -delete", ".npmrc"],
      [
        'for f in a.md package.json; do sed -i s/a/b/ "$f"; done',
        "package.json",
      ],
      ['f=$(git ls-files package.json); sed -i s/a/b/ "$f"', "package.json"],
      ["patch -p1 < fix.diff && cat package.json", "package.json"],
      ['grep x AGENTS.md > "$(dirname x)/AGENTS.md"', "$(dirname x)/AGENTS.md"],
    ])("asks before `%s`", (command, file) => {
      expectAsked(
        bash(command),
        `may change ${file} from the shell, where the guard cannot see what changes`,
      );
    });

    it.each([
      ["npm audit fix -f"],
      ["npm audit fix --force=true"],
      ["NPM_CONFIG_FORCE=true npm audit fix"],
      ["export npm_config_force=true; npm audit fix"],
      ["npm --prefix docs audit fix --force"],
      ["cd docs && npm audit fix --force"],
    ])("asks before `%s`", (command) => {
      expectAsked(bash(command), "runs `npm audit fix --force`");
    });

    it.each([
      ["npm config set omit dev"],
      ["npm config set production=true --location=project"],
      ["npm config set registry https://mirror.example/"],
      ["npm c set include prod"],
      ["npm set only prod"],
      ["npm config set offline true"],
      ["npm set package-lock=false"],
      ["npm config set userconfig ./.npmrc"],
    ])("asks before `%s`", (command) => {
      expectAsked(bash(command), "changes npm's audit configuration");
    });

    it.each([
      ["npm config set fund false --location=project"],
      ["npm config set fund=false --location project"],
      ["npm config set fund false -L project"],
      ["npm set save-exact true --location=project"],
      ["npm config delete fund --location=project"],
      ["npm config edit --location=project"],
      ["npm config fix --location=project"],
      ["NPM_CONFIG_LOCATION=project npm config set fund false"],
      ["export npm_config_location=project; npm config set fund false"],
      ["npm config set fund false --userconfig .npmrc"],
      ["npm config set fund false --userconfig=./docs/.npmrc"],
      ["npm_config_userconfig=.npmrc npm config set fund false"],
      ["npm config set fund false --globalconfig ./.npmrc"],
    ])(
      "asks before `%s`, which writes an .npmrc in the repository",
      (command) => {
        expectAsked(
          bash(command),
          "creates or writes an .npmrc: the repository must not have one, and npm settings in an .npmrc (offline, package-lock, omit, registry and many more) can make the audit pass with vulnerable packages in the lockfile (through `npm config`)",
        );
      },
    );

    it.each([
      ["npm config set fund false --location=user"],
      ["npm config set fund false -g"],
      ["npm config get offline --location=project"],
      ["npm config list --location=project"],
      ["npm install --location=project"],
    ])("lets `%s` through", (command) => {
      expectAllowed(bash(command));
    });

    it("asks when it cannot read a command that names a guarded file", () => {
      expectAsked(
        bash("sed -i 's/a/b/ package.json"),
        "may change package.json from the shell, where the guard cannot see what changes, and the guard could not read the command (unterminated ' quote)",
      );
      expectAllowed(bash("echo 'unterminated"));
    });
  });
});

describe("parseShell", () => {
  const texts = (source) =>
    parseShell(source).commands.map((command) =>
      command.words.map((w) => w.text),
    );

  it("splits commands at ; && || | & and newlines, and keeps pipelines together", () => {
    const { commands } = parseShell("a 1; b && c || d | e & f\ng");
    expect(commands.map((c) => c.words[0].text)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
    ]);
    expect(commands[3].pipeline).toBe(commands[4].pipeline);
    expect(commands[2].pipeline).not.toBe(commands[3].pipeline);
  });

  it("removes quotes and escapes, and marks words that expand", () => {
    const [y, echo] = parseShell(
      `echo 'a b' "c \\"d\\"" e\\ f $HOME "x$(y)"`,
    ).commands;
    expect(y.words.map((w) => w.text)).toEqual(["y"]);
    const [a, b, c, d, e, f] = echo.words;
    expect([a.text, b.text, c.text, d.text]).toEqual([
      "echo",
      "a b",
      'c "d"',
      "e f",
    ]);
    expect(e).toMatchObject({ text: "$HOME", dynamic: true });
    expect(f).toMatchObject({ text: "x$(y)", dynamic: true, quoted: true });
    expect(texts(`echo $'g\\'h' "\\n"`)).toEqual([["echo", "g'h", "\\n"]]);
  });

  it("reads redirects, without the file descriptor number", () => {
    const [command] = parseShell("cmd 2>&1 >out >>log &>all <in 1>x").commands;
    expect(command.words.map((w) => w.text)).toEqual(["cmd"]);
    expect(
      command.redirects.map(({ op, target }) => `${op}${target.text}`),
    ).toEqual([">&1", ">out", ">>log", "&>all", "<in", ">x"]);
  });

  it("takes heredoc bodies and here-strings as input, not as commands", () => {
    const { commands } = parseShell(
      "cat <<'EOF' > out\nrm -rf /\nEOF\ntr a b <<< 'x y'\ncat <<-END\n\tz\n\tEND\necho done",
    );
    expect(commands.map((c) => c.words[0].text)).toEqual([
      "cat",
      "tr",
      "cat",
      "echo",
    ]);
    expect(commands[0].input).toEqual(["rm -rf /"]);
    expect(commands[1].input).toEqual(["x y"]);
    expect(commands[2].input).toEqual(["\tz"]);
  });

  it("runs the substitutions in an unquoted heredoc, not in a quoted one", () => {
    expect(texts("cat <<EOF\n$(rm a) `rm b`\nEOF")).toEqual([
      ["cat"],
      ["rm", "a"],
      ["rm", "b"],
    ]);
    expect(texts("cat <<'EOF'\n$(rm a)\nEOF")).toEqual([["cat"]]);
  });

  it("reads the commands inside substitutions, also with a heredoc and an apostrophe", () => {
    expect(
      texts(`git commit -m "$(cat <<'EOF'\nfix: don't (really)\nEOF\n)" && ls`),
    ).toEqual([["cat"], ["git", "commit", "-m", expect.any(String)], ["ls"]]);
    expect(texts("echo `date` $((1 + 2)) <(ls)")).toEqual([
      ["date"],
      ["1", "+", "2"],
      ["ls"],
      ["echo", "`date`", "$((1 + 2))", "<(ls)"],
    ]);
  });

  it("splits subshells and skips comments", () => {
    expect(texts("(cd x && make) # rm -rf /\nls a#b")).toEqual([
      ["cd", "x"],
      ["make"],
      ["ls", "a#b"],
    ]);
  });

  it("joins lines ending in a backslash", () => {
    expect(texts("sed -i \\\n  s/a/b/ f")).toEqual([
      ["sed", "-i", "s/a/b/", "f"],
    ]);
  });

  it.each([
    ["echo 'x", "unterminated ' quote"],
    ['echo "x', 'unterminated " quote'],
    ["echo $'x", "unterminated $' quote"],
    ["echo $(x", 'missing ")"'],
    ["echo `x", 'missing "`"'],
    ["echo x)", 'unmatched ")"'],
    ["echo >", '">" without a target'],
    ["echo > > x", '">" without a target'],
    ["cat <<EOF\nx", 'heredoc "EOF" is not closed'],
    ["cat <<EOF", "heredoc is not closed"],
    ["echo $(cat <<EOF)", "heredoc is not closed"],
  ])("throws on %j", (source, message) => {
    expect(() => parseShell(source)).toThrow(ShellSyntaxError);
    expect(() => parseShell(source)).toThrow(message);
  });
});

describe("getopt", () => {
  const w = (...texts) => texts.map((text) => ({ text }));

  it("reads clusters, values and operands", () => {
    const opts = getopt(w("-rf", "-t", "dir", "--suffix=.bak", "a", "-", "b"), [
      "-t",
      "--suffix",
    ]);
    expect(opts.options).toEqual([
      { name: "-r" },
      { name: "-f" },
      { name: "-t", value: "dir" },
      { name: "--suffix", value: ".bak" },
    ]);
    expect(opts.operands.map((o) => o.text)).toEqual(["a", "-", "b"]);
    expect(opts.has("-f", "-x")).toBe(true);
    expect(opts.values("-t")).toEqual(["dir"]);
  });

  it("takes an attached value, a long value from the next word, and stops at --", () => {
    const opts = getopt(w("-n10", "--prefix", "docs", "--", "-x"), [
      "-n",
      "--prefix",
    ]);
    expect(opts.values("-n", "--prefix")).toEqual(["10", "docs"]);
    expect(opts.operands.map((o) => o.text)).toEqual(["-x"]);
    expect(opts.operands.dashes).toBe(0);
    expect(getopt(w("-t"), ["-t"]).values("-t")).toEqual([]);
  });
});

describe("simpleCommands and writesOf", () => {
  const writes = (source) =>
    simpleCommands(source).flatMap((command) =>
      writesOf(command).map((write) =>
        write.target ? write.target.text : (write.unknown ?? write.code),
      ),
    );

  it("unwraps wrappers and keeps the variables set before a command", () => {
    const [command] = simpleCommands(
      "A=1 sudo -u me env -i B=2 nice -n 5 timeout -s KILL 10 npm ci",
    );
    expect(command.name).toBe("npm");
    expect(command.args.map((arg) => arg.text)).toEqual(["ci"]);
    expect(command.assignments).toEqual(["A=1", "B=2"]);
    expect(simpleCommands("timeout")).toEqual([]);
    expect(simpleCommands("> f")).toEqual([
      expect.objectContaining({ name: undefined }),
    ]);
  });

  it("knows what common commands write", () => {
    expect(writes("tee -a a b < in")).toEqual(["a", "b"]);
    expect(writes("cp -t dir a b")).toEqual(["dir", "dir/a", "dir/b"]);
    expect(writes("cp a b")).toEqual(["b", "b/a"]);
    expect(writes("mv a b/")).toEqual(["b/", "a", "b/a"]);
    expect(writes("truncate -s 0 f")).toEqual(["f"]);
    expect(writes("sed -n p f")).toEqual([]);
    expect(writes("sed -e s/a/b/ -i f g")).toEqual(["f", "g"]);
    expect(writes("awk -i inplace -f prog.awk f")).toEqual(["f"]);
    expect(writes("awk -i inplace '{print}' f")).toEqual(["{print}", "f"]);
    expect(writes("ruby -i -pe 'x' f")).toEqual(["x", "f"]);
    expect(writes("yq --from-file x.yq -i f")).toEqual(["f"]);
    expect(writes("yq '.a' f")).toEqual([]);
    // With -C, the path is in that folder.
    expect(writes("git -C repo -c a=b restore -- f")).toEqual(["repo/f"]);
    expect(writes("git checkout -b x origin/y")).toEqual(["origin/y"]);
    expect(writes("git am < x.mbox")).toEqual(["git am"]);
    expect(writes("git stash list")).toEqual([]);
    expect(writes("patch f < x.diff")).toEqual(["patch", "f"]);
    expect(writes("dd if=a")).toEqual([]);
    expect(writes("echo x 2>&1 >&-")).toEqual([]);
  });

  it("finds inline code of interpreters", () => {
    expect(writes("node -e 'a()'")).toEqual(["a()"]);
    expect(writes("node script.mjs")).toEqual([]);
    expect(writes("python3 -c 'b()'")).toEqual(["b()"]);
    expect(writes("python3 -m http.server")).toEqual([]);
    expect(writes("python3 <<< 'c()'")).toEqual(["c()"]);
    expect(writes("deno eval 'd()'")).toEqual(["d()"]);
    expect(writes("deno run x.ts")).toEqual([]);
    expect(writes("php -r 'e();'")).toEqual(["e();"]);
    expect(writes("perl -ne 'print' f")).toEqual(["print"]);
  });

  it("follows sh -c, eval, xargs and find -exec", () => {
    expect(writes("sh -c 'rm a'")).toEqual(["a"]);
    expect(writes("bash script.sh")).toEqual([]);
    expect(writes("eval rm b")).toEqual(["b"]);
    // xargs passes on what the commands before it print: their words stand in.
    expect(writes("printf 'c\\n' | xargs -n 1 rm")).toEqual(["printf", "c\\n"]);
    expect(writes("find d -name e -exec rm {} +")).toEqual(["d", "e"]);
    expect(writes("find . -type f -exec true \;")).toEqual([]);
  });
});

describe("pathMatcher", () => {
  const matches = pathMatcher(
    ["package.json", ".github/workflows/ci.yml", ".claude/settings.json"],
    (name) => name !== "settings.json",
  );

  it("matches the files by path, and distinct names anywhere", () => {
    expect(matches("package.json")).toBe(true);
    expect(matches("./package.json")).toBe(true);
    expect(matches("/repo/.github/workflows/ci.yml")).toBe(true);
    expect(matches("ci.yml")).toBe(true);
    expect(matches("packages/x/package.json")).toBe(true);
    expect(matches("/home/me/.claude/settings.json")).toBe(true);
    expect(matches("/tmp/ci.yml")).toBe(false);
    expect(matches("/tmp/package.json")).toBe(true);
    expect(matches(".vscode/settings.json")).toBe(false);
    expect(matches("package.json.bak")).toBe(false);
    expect(matches(".github/workflows")).toBe(false);
  });

  it("matches the directories above them only for whole trees", () => {
    expect(matches(".github", { tree: true })).toBe(true);
    expect(matches(".github/workflows/", { tree: true })).toBe(true);
    expect(matches(".", { tree: true })).toBe(true);
    expect(matches("/repo/.claude", { tree: true })).toBe(true);
    expect(matches("docs/.claude", { tree: true })).toBe(false);
    expect(matches(".claude/worktrees", { tree: true })).toBe(false);
  });

  it("matches globs that could name a file", () => {
    expect(matches("*.json")).toBe(true);
    expect(matches(".github/workflows/*.y*ml")).toBe(true);
    expect(matches(".github/workflows/*.y?ml")).toBe(false);
    expect(matches(".github/*/c[a-i].yml")).toBe(true);
    expect(matches("{package,tsconfig}.json")).toBe(true);
    expect(matches("**/ci.yml")).toBe(true);
    expect(matches("*.ts")).toBe(false);
    expect(matches("src/*.json")).toBe(false);
    expect(matches(".gith*", { tree: true })).toBe(true);
    expect(matches(".gith*")).toBe(false);
    expect(matches("[x")).toBe(false);
    expect(matches("{x")).toBe(false);
  });
});

describe("npm's audit settings", () => {
  it("include offline, package-lock and the settings that name another settings file", () => {
    expect(NPMRC_AUDIT_KEYS).toEqual([
      "audit",
      "audit-level",
      "omit",
      "include",
      "production",
      "only",
      "registry",
      "offline",
      "package-lock",
      "userconfig",
      "globalconfig",
    ]);
    for (const key of NPMRC_AUDIT_KEYS) {
      expect(isAuditSetting(key)).toBe(true);
    }
  });

  it("are known in any spelling npm accepts", () => {
    expect(isAuditSetting("'Omit'[]")).toBe(true);
    expect(isAuditSetting("PACKAGE_LOCK")).toBe(true);
    expect(isAuditSetting("@acme:registry")).toBe(true);
    expect(isAuditSetting("fund")).toBe(false);
    expect(isAuditSetting("package-lock-only")).toBe(false);
  });
});

// The registration in .claude/settings.json is what makes Claude Code run the
// guard at all: if it stops matching a tool, the guard silently stops.
describe(".claude/settings.json", () => {
  const settings = JSON.parse(
    readFileSync(new URL("../settings.json", import.meta.url), "utf8"),
  );
  const COMMAND =
    'node "$CLAUDE_PROJECT_DIR/.claude/hooks/dependency-guard.mjs"';
  const entries = (settings.hooks?.PreToolUse ?? []).filter((entry) =>
    entry.hooks?.some((hook) => hook.command === COMMAND),
  );
  /** Whether a matcher matches a tool name, as Claude Code reads it. */
  const covers = (matcher, tool) =>
    matcher === undefined ||
    matcher === "" ||
    matcher === "*" ||
    (/^[\w|]+$/.test(matcher)
      ? matcher.split("|").includes(tool)
      : new RegExp(`^(?:${matcher})$`).test(tool));

  it("registers the guard once, as a PreToolUse command hook", () => {
    expect(entries).toHaveLength(1);
    const hooks = entries[0].hooks.filter((hook) => hook.command === COMMAND);
    expect(hooks).toEqual([
      expect.objectContaining({ type: "command", command: COMMAND }),
    ]);
  });

  it.each([["Bash"], ["Edit"], ["Write"], ["MultiEdit"]])(
    "runs it before every %s call",
    (tool) => {
      expect(covers(entries[0]?.matcher, tool)).toBe(true);
    },
  );

  it("blocks the call when the guard itself fails", () => {
    const [hook] = entries[0].hooks.filter((h) => h.command === COMMAND);
    expect(hook.onFailure).toBe("block");
  });

  it("points at this hook, which answers through the registered command", () => {
    const result = spawnSync("sh", ["-c", COMMAND], {
      input: JSON.stringify({
        ...bash("npm audit fix --force"),
        permission_mode: "default",
      }),
      encoding: "utf8",
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: dirname(dirname(dirname(HOOK))),
      },
    });
    expect(result.status).toBe(0);
    expect(
      JSON.parse(result.stdout).hookSpecificOutput.permissionDecision,
    ).toBe("ask");
  });

  it("knows how Claude Code reads a matcher", () => {
    expect(covers("Edit|Write", "Write")).toBe(true);
    expect(covers("Edit|Write", "Bash")).toBe(false);
    expect(covers("Edit|Write|MultiEdit", "Edit")).toBe(true);
    expect(covers(".*", "Bash")).toBe(true);
    expect(covers("Ed.*", "Bash")).toBe(false);
    expect(covers(undefined, "Bash")).toBe(true);
  });
});

describe("failing safe", () => {
  const broken = () => {
    throw new Error("disk on fire");
  };

  it("asks when the guard fails on a guarded file", () => {
    const call = edit("package.json", "a", "b");
    const answer = decide(
      { ...call, permission_mode: "default" },
      { readFile: broken },
    );
    expect(answer.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(answer.hookSpecificOutput.additionalContext).toContain(
      "this call touches a guarded file, and the guard could not check it (disk on fire)",
    );
    expect(answer.hookSpecificOutput.permissionDecisionReason).toBe(
      "May change package.json, and the dependency guard could not check how (disk on fire). A weaker audit lets packages with known vulnerabilities merge unnoticed. Approve only if Claude has explained this change in the chat first.",
    );
    const denied = decide(
      { ...call, permission_mode: "dontAsk" },
      { readFile: broken },
    );
    expect(denied.hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("asks when a guarded edit is malformed", () => {
    expectAsked(
      multiEdit("package.json", 5),
      "touches a guarded file, and the guard could not check it (edits is not iterable)",
    );
  });

  it("lets a failing call on another file through", () => {
    expect(
      decide(edit("src/lib/a.ts", "a", "b"), { readFile: broken }),
    ).toBeNull();
    expectAllowed(multiEdit("src/lib/a.ts", 5));
  });

  it("throws on an input that is not an object", () => {
    expect(() => decide(null)).toThrow(TypeError);
  });
});

// --- Helpers ---------------------------------------------------------------

describe("contentAfter", () => {
  it("is the content of a Write", () => {
    expect(contentAfter("Write", { content: "new" }, "old")).toBe("new");
    expect(contentAfter("Write", {}, "old")).toBe("");
  });

  it("replaces the first match, or every match with replace_all", () => {
    expect(
      contentAfter("Edit", { old_string: "a", new_string: "b" }, "aa"),
    ).toBe("ba");
    expect(
      contentAfter(
        "Edit",
        { old_string: "a", new_string: "b", replace_all: true },
        "aa",
      ),
    ).toBe("bb");
  });

  it("inserts the new text literally", () => {
    expect(
      contentAfter("Edit", { old_string: "a", new_string: "$&$&" }, "a"),
    ).toBe("$&$&");
  });

  it("reads Windows line endings as Unix ones, in the file and in the edit", () => {
    expect(lf("a\r\nb\r\n")).toBe("a\nb\n");
    expect(lf("a\rb")).toBe("a\rb");
    expect(
      contentAfter("Edit", { old_string: "a\nb", new_string: "c" }, "a\r\nb"),
    ).toBe("c");
    expect(
      contentAfter(
        "Edit",
        { old_string: "a\r\nb", new_string: "c\r\nd" },
        "a\nb",
      ),
    ).toBe("c\nd");
    expect(contentAfter("Write", { content: "x\r\ny" }, "")).toBe("x\ny");
  });

  it("throws when a text to replace is not there", () => {
    expect(() =>
      contentAfter("Edit", { old_string: "z", new_string: "b" }, "a"),
    ).toThrow(EditMismatch);
    expect(() =>
      contentAfter(
        "MultiEdit",
        {
          edits: [
            { old_string: "a", new_string: "b" },
            { old_string: "a", new_string: "c" },
          ],
        },
        "a",
      ),
    ).toThrow("the text to replace is not in the file as the guard reads it");
  });

  it("creates a missing file from an empty old_string, and leaves an existing one", () => {
    expect(
      contentAfter("Edit", { old_string: "", new_string: "new" }, ""),
    ).toBe("new");
    expect(
      contentAfter("Edit", { old_string: "", new_string: "new" }, "old"),
    ).toBe("old");
  });

  it("applies MultiEdit edits in order", () => {
    expect(
      contentAfter(
        "MultiEdit",
        {
          edits: [
            { old_string: "a", new_string: "b" },
            { old_string: "b", new_string: "c" },
            { old_string: "", new_string: "ignored" },
          ],
        },
        "ab",
      ),
    ).toBe("cb");
  });
});

describe("overridesOf", () => {
  it("flattens npm, yarn and pnpm overrides by name", () => {
    expect(
      overridesOf(
        JSON.stringify({
          overrides: { a: "1" },
          resolutions: { b: "2" },
          pnpm: { overrides: { c: { d: "3" } } },
        }),
      ),
    ).toEqual({
      "overrides.a": "1",
      "resolutions.b": "2",
      "pnpm.overrides.c": { d: "3" },
    });
    expect(overridesOf("{}")).toEqual({});
  });
});

describe("yamlBlock", () => {
  it("runs from the key to the next key at its level or above", () => {
    expect(yamlBlock(CI, "on", 0)).toBe(
      "on:\n  push:\n    branches: [main]\n  pull_request:\n",
    );
    expect(yamlBlock(CI, "docker-build", 2)).toBe(
      "  docker-build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: docker build -t app:ci .\n",
    );
  });

  // YAML ignores comments, so a line after a comment at column 0 still
  // belongs to the step above it: the guard let a `continue-on-error: true`
  // there through in bypass mode (final review of #383).
  it("is not ended by a comment, wherever it starts", () => {
    const text =
      "jobs:\n  audit:\n    steps:\n      - run: x\n\n# note\n        continue-on-error: true\n  next:\n    steps: []\n";
    expect(yamlBlock(text, "audit", 2)).toBe(
      "  audit:\n    steps:\n      - run: x\n\n# note\n        continue-on-error: true",
    );
  });

  it("finds a key with an inline value, and none that is missing", () => {
    expect(yamlBlock("on: [push]\njobs:\n", "on", 0)).toBe("on: [push]");
    expect(yamlBlock(CI, "missing", 2)).toBeNull();
  });
});

describe("otherTopLevel", () => {
  it("is empty for the plain keys that cannot reach the audit, and for on: and env:", () => {
    expect(otherTopLevel(CI)).toEqual([]);
    expect(
      otherTopLevel(
        "# c\nname: x\nrun-name: y\npermissions: {}\nconcurrency:\n  group: g\n",
      ),
    ).toEqual([]);
  });

  it("is every other top-level line with the lines below it", () => {
    expect(
      otherTopLevel(
        'name: CI\ndefaults :\n  run:\n\n    # c\n    shell: "true {0}"\njobs:\n  x: 1\n? k\n: v\n\tenv:\n',
      ),
    ).toEqual([
      'defaults :\n  run:\n    shell: "true {0}"',
      "? k",
      ": v",
      "\tenv:",
    ]);
  });
});

describe("policySection", () => {
  it("runs from the heading to the next heading of level 1 to 3", () => {
    const section = policySection(AGENTS);
    expect(
      section.startsWith("### DEPENDENCY OVERRIDES AND THE AUDIT GATE"),
    ).toBe(true);
    expect(section).toContain("#### Enforcement");
    expect(section).not.toContain("### TEST COVERAGE");
    expect(section).not.toContain("## 8. LATER");
  });

  it("runs to the end without a next heading, and is null without the heading", () => {
    const last = AGENTS.slice(0, AGENTS.indexOf("### TEST COVERAGE"));
    expect(policySection(last)).toBe(
      last.slice(last.indexOf("### DEPENDENCY")),
    );
    expect(policySection("# Rules\n")).toBeNull();
  });
});

describe("fileChange and commandChange", () => {
  it("are null when nothing guarded changes", () => {
    expect(
      fileChange("/r/package.json", PACKAGE_JSON, PACKAGE_JSON),
    ).toBeNull();
    expect(fileChange("/r/README.md", "a", "b")).toBeNull();
    expect(commandChange("ls")).toBeNull();
  });
});

// --- The plain prompts --------------------------------------------------------

describe("promptText", () => {
  const finding = (part, file, risk, how) => ({
    decision: "ask",
    say: { verb: "Changes", part, file, how },
    risk,
    context: `Explain ${part}.`,
  });

  it("says what changes, then the risk, then that Claude must have explained it", () => {
    expect(
      promptText([finding("the npm overrides", "package.json", "Risky.")]),
    ).toBe(`Changes the npm overrides in package.json. Risky. ${EXPLAINED}`);
    expect(promptText([{ say: { text: "Runs x." }, risk: "Risky." }])).toBe(
      `Runs x. Risky. ${EXPLAINED}`,
    );
  });

  it("joins the parts of one file, and says each risk once", () => {
    expect(
      promptText([
        finding("a", "AGENTS.md", "Rules."),
        finding("b", "AGENTS.md", "Rules."),
        finding("c", "AGENTS.md", "Rules."),
        finding("a", "AGENTS.md", "Rules."),
        finding("d", "package.json", "Overrides."),
        finding("e", "AGENTS.md", "Rules.", ", through git"),
      ]),
    ).toBe(
      `Changes a, b and c in AGENTS.md. Changes d in package.json. Changes e in AGENTS.md, through git. Rules. Overrides. ${EXPLAINED}`,
    );
  });

  it("joins words like a sentence", () => {
    expect(joinAnd([])).toBe("");
    expect(joinAnd(["a"])).toBe("a");
    expect(joinAnd(["a", "b"])).toBe("a and b");
    expect(joinAnd(["a", "b", "c"])).toBe("a, b and c");
  });

  it("asks once for several findings, with each context for Claude", () => {
    expect(
      askAnswer([
        finding("a", "AGENTS.md", "Rules."),
        finding("b", "AGENTS.md", "Rules."),
      ]).hookSpecificOutput,
    ).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: `Changes a and b in AGENTS.md. Rules. ${EXPLAINED}`,
      additionalContext: "Explain a.\nExplain b.",
    });
  });

  it("tells Claude to use the Edit tool for a refused shell write", () => {
    expect(refuse("AGENTS.md", "with inline code")).toEqual({
      decision: "deny",
      why: "writes AGENTS.md with inline code",
      refusal: USE_EDIT,
    });
  });
});

describe("speak", () => {
  const asks = { decision: "ask", say: { text: "x" }, risk: "r", context: "c" };
  const own = { mine: true };

  it("runs the guards in the order of .claude/settings.json", () => {
    expect(GUARD_ORDER).toEqual(["dependency", "quality", "action"]);
  });

  it("lets the first guard that asks speak for all, and silences the others", () => {
    const all = { dependency: asks, quality: null, action: asks };
    expect(speak("dependency", all, own).hookSpecificOutput).toMatchObject({
      permissionDecision: "ask",
      additionalContext: "c",
    });
    expect(speak("action", all, own)).toBeNull();
  });

  it("speaks alone when no other guard asks", () => {
    expect(
      speak("quality", { dependency: null, quality: asks, action: null }, own),
    ).toBe(own);
    // A refusal wins over every ask anyway.
    expect(
      speak(
        "quality",
        { dependency: refuse("x"), quality: asks, action: null },
        own,
      ),
    ).toBe(own);
  });

  it("never relies on an earlier guard whose finding it could not work out", () => {
    expect(
      speak(
        "action",
        { dependency: undefined, quality: null, action: asks },
        own,
      ),
    ).toBe(own);
    // A later one that cannot be worked out speaks for itself.
    expect(
      speak(
        "dependency",
        { dependency: asks, quality: undefined, action: null },
        own,
      ),
    ).toBe(own);
  });
});

describe("findingOf", () => {
  it("is null for tools that change no file", () => {
    expect(findingOf({ tool_name: "Read", tool_input: {} })).toBeNull();
  });

  it("is the finding of a shell write that is refused", () => {
    expect(isReadOnly("cat package.json")).toBe(true);
    expect(findingOf(bash("cp /tmp/x package.json"))).toEqual(
      refuse("package.json"),
    );
  });
});

describe("the files as the user reads them", () => {
  it("shows a path relative to the session's directory", () => {
    expect(shownPath("/repo/a/package.json", "/repo")).toBe("a/package.json");
    expect(shownPath("/repo/a/package.json", "/repo/")).toBe("a/package.json");
    expect(shownPath("/other/package.json", "/repo")).toBe(
      "/other/package.json",
    );
    expect(shownPath("/repo/package.json", undefined)).toBe(
      "/repo/package.json",
    );
  });

  it("shows the current folder in words", () => {
    expect(shownWord(".")).toBe("this folder");
    expect(shownWord("./")).toBe("this folder");
    expect(shownWord("")).toBe("this folder");
    expect(shownWord("scripts")).toBe("scripts");
  });

  it("names the one guarded file a word names, or none", () => {
    const files = ["AGENTS.md", ".github/workflows/ci.yml"];
    expect(namedFile("docs/AGENTS.md", files, () => true)).toBe("AGENTS.md");
    expect(namedFile("/x/.github/workflows/ci.yml", files, () => true)).toBe(
      ".github/workflows/ci.yml",
    );
    expect(namedFile("*", files, () => true)).toBeNull();
    expect(namedFile("README.md", files, () => true)).toBeNull();
  });

  it("names what a shell command may change in plain words", () => {
    const said = (command) =>
      decide({ ...bash(command), permission_mode: "default" })
        ?.hookSpecificOutput.permissionDecisionReason;
    expect(said("git checkout -- docs/.Npmrc")).toBe(
      `May change npm's settings in docs/.Npmrc, through git, which shows no diff. Settings in an .npmrc can make the audit pass with vulnerable packages, so the repository must not have one. ${EXPLAINED}`,
    );
    expect(said("git checkout -- npm-shrinkwrap.json")).toBe(
      `May change a second npm lockfile in npm-shrinkwrap.json, through git, which shows no diff. npm would then audit other versions than the ones the Docker image installs, so the repository must not have one. ${EXPLAINED}`,
    );
    expect(said("cd .claude && git checkout -- settings.json")).toBe(
      `May change the hook settings in settings.json, through git, which shows no diff. A change there can switch the guard hooks off. ${EXPLAINED}`,
    );
    expect(said("git restore .github/dependency-overrides.json")).toMatch(
      /^May change the approvals of npm overrides in \.github\/dependency-overrides\.json, through git, which shows no diff\. An approval there lets an npm override pass CI\./,
    );
    expect(said("git checkout -- scripts/check-dependency-policy.mjs")).toMatch(
      /^May change the dependency policy check in scripts\/check-dependency-policy\.mjs, through git/,
    );
    expect(said("git restore .github/accepted-advisories.json")).toMatch(
      /^May change the accepted advisories in \.github\/accepted-advisories\.json, through git, which shows no diff\. An entry there lets a high or critical advisory pass CI\./,
    );
    expect(said("git checkout -- scripts/check-advisories.mjs")).toMatch(
      /^May change the advisory check in scripts\/check-advisories\.mjs, through git, which shows no diff\. A weaker check lets packages with known vulnerabilities pass CI\./,
    );
    expect(said("git checkout -- .claude/hooks/dependency-guard.mjs")).toMatch(
      /^May change the dependency guard in \.claude\/hooks\/dependency-guard\.mjs, through git, which shows no diff\. A weaker guard stops asking before such changes\./,
    );
    expect(said("git checkout -- .github/workflows/ci.yml")).toMatch(
      /^May change the dependency-audit job in \.github\/workflows\/ci\.yml, through git, which shows no diff\. A weaker audit lets packages with known vulnerabilities merge unnoticed\./,
    );
    expect(said("git checkout main -- .")).toMatch(
      /^May change the dependency policy files in this folder, through git/,
    );
    expect(said("sed -i 's/a/b/ package.json")).toBe(
      `May change the npm overrides in package.json, through a command the guard cannot read. An override forces a package version that its parent package was never tested with, and it can hide a known vulnerability. ${EXPLAINED}`,
    );
    expect(said('for f in AGENTS.md; do sed -i s/a/b/ "$f"; done')).toBe(
      `May change the npm override and audit rules (section 7) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking. ${EXPLAINED}`,
    );
  });

  it("names what an Edit changes in plain words", () => {
    const said = (call) =>
      hook(call)?.hookSpecificOutput.permissionDecisionReason;
    expect(said(write("new/.npmrc", "x=1\n"))).toBe(
      `Creates or changes new/.npmrc, an npm settings file. Settings in an .npmrc can make the audit pass with vulnerable packages, so the repository must not have one. ${EXPLAINED}`,
    );
    expect(said(write("npm-shrinkwrap.json", "{}"))).toMatch(
      /^Creates or changes npm-shrinkwrap\.json, a second npm lockfile\. npm would then audit/,
    );
    expect(said(write("package.json", "{ nope"))).toMatch(
      /^Makes package\.json invalid JSON, so the guard cannot check its npm overrides\. An override forces/,
    );
    expect(
      said(edit("package.json", '"effect": "3.22.4"', '"effect": "3.23.0"')),
    ).toBe(
      `Changes the npm overrides (overrides.@prisma/config) in package.json. An override forces a package version that its parent package was never tested with, and it can hide a known vulnerability. ${EXPLAINED}`,
    );
    expect(
      said(edit(".github/dependency-overrides.json", "{}", '{"x":1}')),
    ).toMatch(
      /^Changes the approvals of npm overrides in \.github\/dependency-overrides\.json\./,
    );
    expect(
      said(edit(".github/accepted-advisories.json", "{}", '{"x":1}')),
    ).toBe(
      "Changes the accepted advisories in .github/accepted-advisories.json. An entry there lets a high or critical advisory pass CI. Approve only if Claude has explained this change in the chat first.",
    );
    expect(said(edit("scripts/check-advisories.mjs", "advisories", "x"))).toBe(
      "Changes the advisory check in scripts/check-advisories.mjs. A weaker check lets packages with known vulnerabilities pass CI. Approve only if Claude has explained this change in the chat first.",
    );
    expect(
      said(edit("scripts/check-dependency-policy.mjs", "check", "x")),
    ).toMatch(
      /^Changes the dependency policy check in scripts\/check-dependency-policy\.mjs\. A weaker check lets unapproved overrides or a weaker audit pass CI\./,
    );
    expect(
      said(edit(".claude/hooks/dependency-guard.mjs", "guard", "x")),
    ).toMatch(
      /^Changes the dependency guard in \.claude\/hooks\/dependency-guard\.mjs\. A weaker guard stops asking/,
    );
    expect(said(edit(".claude/settings.json", "{}", '{"a":1}'))).toMatch(
      /^Changes the hook settings in \.claude\/settings\.json\. A change there can switch the guard hooks off\./,
    );
    expect(
      said(
        edit(
          ".github/workflows/ci.yml",
          "--audit-level=high",
          "--audit-level=critical",
        ),
      ),
    ).toMatch(
      /^Changes the dependency-audit job in \.github\/workflows\/ci\.yml\. A weaker audit/,
    );
    expect(
      said(edit(".github/workflows/ci.yml", "    branches: [main]\n", "")),
    ).toMatch(
      /^Changes the workflow's trigger or top-level settings in \.github\/workflows\/ci\.yml\./,
    );
    expect(
      said(edit("AGENTS.md", "- run `npm audit fix --force`", "- run x")),
    ).toBe(
      `Changes the npm override and audit rules (section 7) in AGENTS.md. Weaker rules there let agents skip these checks without asking. ${EXPLAINED}`,
    );
  });
});

describe("readCurrent", () => {
  it("reads a file, and is empty for a missing one", () => {
    expect(readCurrent(HOOK)).toContain("PreToolUse");
    expect(readCurrent(join(dirname(HOOK), "no-such-file"))).toBe("");
  });
});

// --- The command line ------------------------------------------------------

describe("main", () => {
  const runMain = async (stdin, others = {}) => {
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
    const [text, ...rest] = await runMain(
      JSON.stringify(bash("npm audit fix --force")),
    );
    expect(rest).toEqual([]);
    expect(JSON.parse(text).hookSpecificOutput.permissionDecision).toBe("ask");
  });

  it("writes nothing for a call it lets through", async () => {
    expect(await runMain(JSON.stringify(bash("npm ci")))).toEqual([]);
  });

  it.each([["not json"], [""], ["[]"], ["5"], ['"x"']])(
    "writes nothing for the input %j",
    async (stdin) => {
      expect(await runMain(stdin)).toEqual([]);
    },
  );

  it("writes nothing when stdin cannot be read", async () => {
    const written = [];
    await main({
      readStdin: () => {
        throw new Error("EAGAIN");
      },
      write: (text) => written.push(text),
    });
    expect(written).toEqual([]);
  });

  it("rejects on null, so the hook fails and the call is blocked", async () => {
    await expect(runMain("null")).rejects.toThrow(TypeError);
  });

  it("run() turns a failure into exit code 1 and an error on stderr", async () => {
    const errors = [];
    const log = console.error;
    console.error = (error) => errors.push(error);
    try {
      await run(() => Promise.reject(new TypeError("null input")));
    } finally {
      console.error = log;
    }
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    expect(String(errors[0])).toContain("TypeError: null input");
  });

  // When the other guards ask about the same call, one prompt says it all.
  describe("with the other guards", () => {
    const qualityAsks = {
      decision: "ask",
      why: "changes the test gates",
      say: {
        verb: "May change",
        part: "the test-gate rules (section 7)",
        file: "AGENTS.md",
        how: ", through git, which shows no diff",
      },
      risk: "Weaker rules there let agents skip these checks without asking.",
      context: "Explain the test gates.",
    };
    const revert = JSON.stringify({
      ...bash("git checkout -- AGENTS.md"),
      permission_mode: "default",
    });

    it("asks once for every guard that asks, in one text", async () => {
      const [text, ...rest] = await runMain(revert, {
        quality: () => qualityAsks,
        action: () => null,
      });
      expect(rest).toEqual([]);
      expect(JSON.parse(text).hookSpecificOutput).toEqual({
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason:
          "May change the npm override and audit rules (section 7) and the test-gate rules (section 7) in AGENTS.md, through git, which shows no diff. Weaker rules there let agents skip these checks without asking. Approve only if Claude has explained this change in the chat first.",
        additionalContext: expect.stringMatching(
          /^The guard asked because this call may change AGENTS\.md .*\nExplain the test gates\.$/s,
        ),
      });
    });

    it("asks alone when no other guard asks, or one cannot tell", async () => {
      const alone = await runMain(revert, {
        quality: () => null,
        action: () => {
          throw new Error("broken");
        },
      });
      expect(
        JSON.parse(alone[0]).hookSpecificOutput.permissionDecisionReason,
      ).toBe(
        "May change the npm override and audit rules (section 7) in AGENTS.md, through git, which shows no diff. Weaker rules there let agents skip these checks without asking. Approve only if Claude has explained this change in the chat first.",
      );
    });

    it("does not ask the others where no one is asked, or for a refusal", async () => {
      const others = {
        quality: () => {
          throw new Error("must not be asked");
        },
      };
      const denied = await runMain(
        JSON.stringify({
          ...bash("git checkout -- AGENTS.md"),
          permission_mode: "dontAsk",
        }),
        others,
      );
      expect(JSON.parse(denied[0]).hookSpecificOutput.permissionDecision).toBe(
        "deny",
      );
      const refused = await runMain(
        JSON.stringify(bash("sed -i s/a/b/ AGENTS.md")),
        others,
      );
      expect(JSON.parse(refused[0]).hookSpecificOutput.permissionDecision).toBe(
        "deny",
      );
    });

    it("loads the other guards from their files next to it", async () => {
      expect(Object.keys(OTHERS)).toEqual(["quality", "action"]);
      const found = await findingsOf(
        {
          ...OTHERS,
          missing: new URL("./no-such-guard.mjs", import.meta.url),
        },
        { ...bash("sed -i s/a/b/ AGENTS.md"), cwd: ROOT },
        { readFile },
      );
      expect(found.quality).toMatchObject({ decision: "deny" });
      expect(found.action).toMatchObject({ decision: "deny" });
      expect(found).toHaveProperty("missing", undefined);
    });
  });
});

// The hook as Claude Code runs it, as a process.
describe("command line", () => {
  const node = (stdin, script = HOOK) =>
    spawnSync(process.execPath, [script], { input: stdin, encoding: "utf8" });

  it("answers on stdout and exits 0", () => {
    const result = node(
      JSON.stringify({
        ...bash("npm pkg set overrides.x=1"),
        permission_mode: "dontAsk",
      }),
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    });
  });

  it("is silent for harmless calls and for input that is not JSON", () => {
    expect(node(JSON.stringify(bash("git status")))).toMatchObject({
      status: 0,
      stdout: "",
    });
    expect(node("not json")).toMatchObject({ status: 0, stdout: "" });
  });

  it("exits with an error on a null input", () => {
    const result = node("null");
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("TypeError");
  });

  describe("started through a symlink", () => {
    let dir;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "dependency-guard-"));
      symlinkSync(dirname(HOOK), join(dir, "hooks"));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("still answers", () => {
      const result = node(
        JSON.stringify(bash("npm audit fix --force")),
        join(dir, "hooks", "dependency-guard.mjs"),
      );
      expect(
        JSON.parse(result.stdout).hookSpecificOutput.permissionDecision,
      ).toBe("ask");
    });
  });

  it("does nothing when imported", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `await import(${JSON.stringify(pathToFileURL(HOOK).href)});`,
      ],
      {
        input: JSON.stringify(bash("npm audit fix --force")),
        encoding: "utf8",
      },
    );
    expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });
});

// --- Reading inline code -----------------------------------------------------

describe("inline code", () => {
  // The paths a piece of code writes, "?" for one the guard cannot work out,
  // and "!" when it runs other commands; null when it writes nothing.
  const written = (code, lang) => {
    const found = codeWrites(code, lang);
    return found === null
      ? null
      : [
          ...found.targets.map(({ text }) => text),
          ...(found.unresolved ? ["?"] : []),
          ...(found.commands ? ["!"] : []),
        ];
  };

  it("names the language of an interpreter", () => {
    expect(
      ["node", "python3", "perl", "ruby", "php", "gawk", "deno"].map(
        codeLanguage,
      ),
    ).toEqual(["js", "py", "perl", "ruby", "php", "awk", "js"]);
  });

  it("finds strings outside comments", () => {
    expect(
      scanCode(
        "x = 'a' # it's a 'b'\ny = \"\"\"c\nd\"\"\" + f'{e}'",
        "py",
      ).literals.map(({ text, prefix }) => `${prefix}${text}`),
    ).toEqual(["a", "c\nd", "f{e}"]);
    expect(
      scanCode("a('x\\'y') // it's\n/* 'z' */ b(`t${u}`)", "js").literals.map(
        ({ text }) => text,
      ),
    ).toEqual(["x\\'y", "t${u}"]);
    // $# is Perl's last index, not a comment.
    expect(
      scanCode("print $#a, 'p' # 'q'", "perl").literals.map(({ text }) => text),
    ).toEqual(["p"]);
  });

  it.each([
    // JavaScript
    ["require('fs').writeFileSync('a.md', 'see AGENTS.md')", "js", ["a.md"]],
    ["const p = '/tmp/b.md'; fs.appendFileSync(p, x)", "js", ["/tmp/b.md"]],
    [
      "fs.writeFileSync(path.join('scripts', 'x.json'), y)",
      "js",
      ["scripts/x.json"],
    ],
    ["fs.writeFileSync(`${dir}/AGENTS.md`, y)", "js", ["$/AGENTS.md"]],
    ["fs.renameSync('a', 'b')", "js", ["a", "b"]],
    ["fs.copyFileSync('a', 'b')", "js", ["b"]],
    ["fs.openSync('a', 'w')", "js", ["a"]],
    ["fs.openSync('a', 'r'); fs.openSync('b')", "js", null],
    ["fs.writeFileSync(process.argv[1], x)", "js", ["?"]],
    ["fs.writeFileSync(join(process.cwd(), 'a'), x)", "js", ["./a"]],
    ["fs.writeFileSync(p, x); let p = 'a'; p += 'b'", "js", ["?"]],
    ["require('child_process').execSync('ls')", "js", ["!"]],
    ["const { exec } = require('node:child_process'); exec('ls')", "js", ["!"]],
    ["console.log(/a/.exec('b'))", "js", null],
    ["process.stdout.write(fs.readFileSync('AGENTS.md'))", "js", null],
    // Python
    ["open('a', 'w').write(s)", "py", ["a"]],
    ["open('a', mode='a').write(s)", "py", ["a"]],
    ["print(open('a').read())", "py", null],
    ["p = 'a'\nwith open(p, m) as f: f.write(s)", "py", ["a"]],
    ["from pathlib import Path\nPath('a').write_text(s)", "py", ["a"]],
    ["(Path('a') / 'b').write_bytes(s)", "py", ["a/b"]],
    ["root = Path('/r')\n(root / 'c').touch()", "py", ["/r/c"]],
    ["os.remove(os.path.join('a', '/b'))", "py", ["/b"]],
    ["shutil.copy('a', 'b'); shutil.move('c', 'd')", "py", ["b", "c", "d"]],
    ["shutil.rmtree('a'); os.rename('b', 'c')", "py", ["a", "b", "c"]],
    ["Path('a').rename('b')", "py", ["a", "b"]],
    ["s = s.replace('a', 'b')", "py", null],
    ["open('a' + '.md', 'w')", "py", ["a.md"]],
    ["open(os.getcwd(), 'w')", "py", ["."]],
    ["open(f'{d}/AGENTS.md', 'w')", "py", ["$/AGENTS.md"]],
    ["def f(p):\n  open(p, 'w')", "py", ["?"]],
    ["print(a > b)", "py", ["?"]],
    ["import subprocess\nsubprocess.run(['ls'])", "py", ["!"]],
    // Perl and Ruby
    ["open(my $f, '>', 'a')", "perl", ["a"]],
    ["open my $f, '>>', $p or die", "perl", ["?"]],
    ["open(F, '>b'); open(G, '<c'); open(H, 'd')", "perl", ["b"]],
    // A mode the guard cannot read counts as one that writes.
    ["open(F, $mode, 'a')", "perl", ["a"]],
    ["unlink 'a', 'b'; rename('c', 'd')", "perl", ["a", "b", "c", "d"]],
    ['my $d = "/x"; open(F, ">$d/AGENTS.md")', "perl", ["$/AGENTS.md"]],
    ["my $o = `ls`", "perl", ["!"]],
    ["File.write('a', s); FileUtils.mv('b', 'c')", "ruby", ["a", "b", "c"]],
    ["File.open('a', 'w')", "ruby", ["a"]],
    // PHP and awk
    ["file_put_contents('a', $s); copy('b', 'c')", "php", ["a", "c"]],
    ["$f = fopen('a', 'w')", "php", ["a"]],
    ['{print > "a"}', "awk", ["a"]],
    ["{print >> out}", "awk", ["?"]],
    ['{system("ls")}', "awk", ["!"]],
  ])("reads what `%s` (%s) writes", (code, lang, expected) => {
    expect(written(code, lang)).toEqual(expected);
  });

  it("judges the files code writes like a shell write", () => {
    const guarded = (w) => /(^|\/)AGENTS\.md$/.test(w.text);
    const names = /AGENTS\.md/;
    const judged = (code, lang = "py", given = []) =>
      judgeCode({ code, lang, given }, ROOT, guarded, names);
    expect(judged("print(1)")).toBeNull();
    expect(judged("open('AGENTS.md', 'w')")).toMatchObject({
      refuse: "AGENTS.md",
    });
    // A file named by its name only: asked about, shown as written.
    expect(judged("open(f'{d}/AGENTS.md', 'w')")).toMatchObject({
      ask: "{d}/AGENTS.md",
    });
    // Text about AGENTS.md written elsewhere.
    expect(
      judged("open('/tmp/body.md', 'w').write('AGENTS.md, section 8')"),
    ).toMatchObject({ targets: [{ text: "/tmp/body.md" }] });
    // Where it writes is unknown: a path it names, or is given, may be it.
    expect(
      judged("open(sys.argv[1], 'w').write(open('AGENTS.md').read())"),
    ).toMatchObject({ ask: "AGENTS.md" });
    expect(
      judged("open(sys.argv[1], 'w').write('AGENTS.md, section 8')"),
    ).not.toHaveProperty("ask");
    expect(
      judged("open(sys.argv[1], 'w')", "py", [
        { text: "AGENTS.md", dynamic: false, quoted: false },
      ]),
    ).toMatchObject({ ask: "AGENTS.md" });
    // Given a file in a folder in no checkout: only one that exists, and is
    // a folder, is surely outside.
    const top = realpathSync(mkdtempSync(join(tmpdir(), "judge-code-")));
    try {
      writeFileSync(join(top, "file"), "x\n");
      const given = (path) =>
        judged("open(sys.argv[1], 'w')", "py", [
          { text: path, dynamic: false, quoted: false },
        ]);
      expect(given(`${top}/AGENTS.md`)).not.toHaveProperty("ask");
      expect(given(`${top}/no-such-folder/AGENTS.md`)).toMatchObject({
        ask: `${top}/no-such-folder/AGENTS.md`,
      });
      expect(given(`${top}/file/AGENTS.md`)).toMatchObject({
        ask: `${top}/file/AGENTS.md`,
      });
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
    // Other commands: any text that names it.
    expect(
      judged("import os\nos.system('sed -i s/a/b/ AGENTS.md')"),
    ).toMatchObject({ ask: "AGENTS.md" });
    expect(judged("open(p, 'w'); x = '>'")).not.toHaveProperty("ask");
    // Through a name, which a parameter or a loop may also bind: what the
    // code names as a path counts too (review of #523).
    expect(
      judged(
        "p = '/tmp/x'\nfor p in ['AGENTS.md']:\n    open(p, 'w').write('x')",
      ),
    ).toMatchObject({ viaName: true, ask: "AGENTS.md" });
    expect(
      judged(
        "p = 'notes.md'\nopen(p, 'w').write('About AGENTS.md, section 8')",
      ),
    ).toMatchObject({
      viaName: true,
      paths: expect.arrayContaining(["notes.md"]),
    });
    expect(judged("p = 'notes.md'")).toBeNull();
  });
});

// --- A whole command line ------------------------------------------------------

describe("a command line", () => {
  it("expands the variables it sets to plain text", () => {
    const { commands, values, loops } = expandLine(
      simpleCommands(
        'S=/tmp/s; export T="$S/t" U=$(pwd); read R; for f in a "$S"; do echo "${T}/x" > "$S/$f" "$R" $V; done; G=*.md',
      ),
    );
    expect(values).toEqual(
      new Map([
        ["S", "/tmp/s"],
        ["T", "/tmp/s/t"],
        ["U", null],
        ["R", null],
        ["f", null],
        ["G", null],
      ]),
    );
    expect(loops.get("f").map((w) => w.text)).toEqual(["a", "/tmp/s"]);
    const echo = commands.find((c) => c.name === "echo");
    expect(echo.args.map((w) => [w.text, w.dynamic])).toEqual([
      ["/tmp/s/t/x", false],
      ["$R", true],
      ["$V", true],
    ]);
    expect(echo.redirects[0].target).toMatchObject({
      text: "/tmp/s/$f",
      dynamic: true,
    });
  });

  it("knows the functions it defines, outside heredocs", () => {
    expect(
      [...functionNames("f() { x; }; function g { y; }; h () ( z )")].sort(),
    ).toEqual(["f", "g", "h"]);
    expect([
      ...readLine("python3 - <<'EOF'\nprint()\nEOF\nk(){ :; }", "/repo")
        .functions,
    ]).toEqual(["k"]);
  });

  it("reads a cd at the start of the line only into a plain folder that exists", () => {
    const top = realpathSync(tmpdir());
    const base = (source, cwd = "/repo") => {
      const { commands, line } = readLine(source, cwd);
      return line(commands.at(-1)).base;
    };
    expect(base(`cd ${top} && echo x > y`)).toBe(top);
    expect(base(`export D=${top}; cd "$D"; echo x > y`)).toBe(top);
    expect(base(`cd ${top}; echo x > y`, null)).toBeNull();
    for (const source of [
      "cd - && echo x > y",
      "cd ~other && echo x > y",
      `cd ${top}/* && echo x > y`,
      `cd -P ${top} && echo x > y`,
      `cd ${top}/no-such-folder && echo x > y`,
      "cd no-such-folder && echo x > y",
    ]) {
      expect(base(source)).toBeNull();
    }
    const home = process.env.HOME;
    try {
      process.env.HOME = top;
      expect(base("cd ~ && echo x > y")).toBe(top);
    } finally {
      process.env.HOME = home;
    }
  });

  it("says what a word that expands may stand for", () => {
    const names = /AGENTS\.md|package\.json/;
    const matches = (w) => names.test(w.text) && !w.dynamic;
    const stands = (source) => {
      const read = readLine(source, "/repo");
      const target = read.commands.flatMap((c) => c.redirects).at(-1).target;
      return dynamicFile(target, read, matches, names);
    };
    expect(stands("for f in a AGENTS.md; do echo > $f; done")).toBe(
      "AGENTS.md",
    );
    expect(stands("for f in a b; do echo > $f; done")).toBeNull();
    expect(
      stands("for f in $(ls *.json); do echo > $f; done; cat package.json"),
    ).toBe("package.json");
    expect(stands('cat package.json > "$1"')).toBe("package.json");
    expect(stands('cat package.json > "$(dirname x)/y"')).toBe("package.json");
    expect(stands('F=$(ls); cat package.json > "$F"')).toBe("package.json");
    expect(stands('cat package.json > "$OUT/y"')).toBeNull();
    // Set for one command, as sh -c sees it.
    expect(stands("G=1 F=AGENTS.md sh -c 'echo > \"$F\"'")).toBe("AGENTS.md");
    expect(stands('F="$D/AGENTS.md" sh -c \'echo > "$F"\'')).toBe("AGENTS.md");
    expect(stands("F=x sh -c 'echo > \"$F\"'")).toBeNull();
  });

  it("reads what git checkout and git restore would write", () => {
    const diff = (source) =>
      writesOf(simpleCommands(source)[0]).map(({ gitDiff, target }) => [
        gitDiff ?? null,
        target.text,
      ]);
    expect(diff("git checkout HEAD -- .")).toEqual([[["HEAD"], "."]]);
    expect(diff("git checkout main x y")).toEqual([
      [["main"], "x"],
      [["main"], "y"],
    ]);
    expect(diff("git checkout -- .")).toEqual([[[], "."]]);
    expect(diff("git restore x")).toEqual([[[], "x"]]);
    expect(diff("git restore --source=HEAD~1 x")).toEqual([[["HEAD~1"], "x"]]);
    expect(diff("git restore --staged x")).toEqual([
      [["--cached", "HEAD"], "x"],
    ]);
    expect(diff("git restore -S -W -s v1 x")).toEqual([[["v1"], "x"]]);
    // git -C: the paths are in that folder, and git can be asked there.
    expect(diff("git -C d checkout -- x")).toEqual([[[], "d/x"]]);
    expect(diff("git -C /w -C d --no-pager restore /x")).toEqual([[[], "/x"]]);
    expect(diff("git -C /w -C d restore x")).toEqual([[[], "/w/d/x"]]);
    expect(diff("git -C $D restore x")[0][1]).toBe("$D/x");
    for (const source of [
      "git --work-tree=w checkout -- x",
      "git -c core.worktree=w restore x",
      "git checkout --ours -- x",
      "git checkout a b -- x",
      "git checkout $REF -- x",
      "git restore --source=$REF x",
    ]) {
      expect(diff(source).every(([gitDiff]) => gitDiff === null)).toBe(true);
    }
  });

  it("asks git which files a checkout would write", () => {
    const calls = [];
    const fake = (out) => (dir, args) => {
      calls.push([dir, ...args]);
      return out;
    };
    const write = { gitDiff: ["HEAD"] };
    const elsewhere = { resolved: true, checkout: "/w", word: { text: "." } };
    expect(gitChanged(write, elsewhere, "/repo", fake("a\nb/c\n"))).toEqual([
      "a",
      "b/c",
    ]);
    expect(calls.at(-1)).toEqual([
      "/w",
      "diff",
      "--name-only",
      "--no-renames",
      "HEAD",
      "--",
      ".",
    ]);
    expect(gitChanged(write, elsewhere, "/repo", fake(null))).toBeNull();
    expect(gitChanged({}, elsewhere, "/repo", fake(""))).toBeNull();
    expect(gitChanged(write, elsewhere, undefined, fake(""))).toBeNull();
    // A plain path needs a real checkout around the session's folder.
    expect(
      gitChanged(write, { word: { text: "x" } }, "/repo", fake("")),
    ).toBeNull();
    const top = realpathSync(mkdtempSync(join(tmpdir(), "git-changed-")));
    try {
      mkdirSync(join(top, ".git"));
      mkdirSync(join(top, "sub"));
      const here = join(top, "sub");
      expect(
        gitChanged(write, { word: { text: "../.." } }, here, fake("")),
      ).toBeNull();
      expect(
        gitChanged(write, { word: { text: "x" } }, here, fake("")),
      ).toEqual([]);
      expect(calls.at(-1)).toEqual([
        top,
        "diff",
        "--name-only",
        "--no-renames",
        "HEAD",
        "--",
        "sub/x",
      ]);
      // The fake .git is no repository: git fails, and says nothing.
      expect(runGit(top, ["status"])).toBeNull();
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  describe("files the Edit and Write tools change outside every checkout", () => {
    let top;
    beforeEach(() => {
      top = realpathSync(mkdtempSync(join(tmpdir(), "outside-")));
      mkdirSync(join(top, "repo", ".git"), { recursive: true });
      mkdirSync(join(top, "notes"));
      writeFileSync(join(top, "notes", "AGENTS.md"), "x\n");
    });
    afterEach(() => rmSync(top, { recursive: true, force: true }));

    it("counts only files in no checkout", () => {
      const repo = join(top, "repo");
      expect(outsideCheckouts(join(top, "notes", "AGENTS.md"), repo)).toBe(
        true,
      );
      expect(outsideCheckouts(join(top, "notes", "new.json"), repo)).toBe(true);
      expect(outsideCheckouts(join(repo, "AGENTS.md"), repo)).toBe(false);
      expect(outsideCheckouts(join(top, "notes", ".npmrc"), repo)).toBe(false);
      expect(
        outsideCheckouts(join(top, "notes", ".claude", "settings.json"), repo),
      ).toBe(false);
      expect(outsideCheckouts("notes/AGENTS.md", repo)).toBe(false);
      expect(outsideCheckouts(join(top, "notes", "AGENTS.md"))).toBe(false);
      // The session's own folder, also without a .git (the test fixtures).
      expect(outsideCheckouts(`${ROOT}/AGENTS.md`, ROOT)).toBe(false);
    });

    it("lets a Write of such a file through", () => {
      expectAllowed({
        ...write("x", "# Draft\n"),
        tool_input: {
          file_path: join(top, "notes", "AGENTS.md"),
          content: "### DEPENDENCY OVERRIDES AND THE AUDIT GATE\n\nNone.\n",
        },
      });
    });
  });
});
