import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  commandChange,
  contentAfter,
  decide,
  fileChange,
  main,
  overridesOf,
  policySection,
  readCurrent,
  respond,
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

## 7. DEPENDENCY OVERRIDES AND THE AUDIT GATE

Never do any of the following without asking:

- run \`npm audit fix --force\`

### Enforcement

The hook asks.

## 8. LATER

Something else.
`;
const FILES = {
  [`${ROOT}/package.json`]: PACKAGE_JSON,
  [`${ROOT}/.github/workflows/ci.yml`]: CI,
  [`${ROOT}/.github/dependency-overrides.json`]: '{ "overrides": {} }\n',
  [`${ROOT}/.npmrc`]: "fund=false\naudit-level=high\n",
  [`${ROOT}/AGENTS.md`]: AGENTS,
  [`${ROOT}/.claude/settings.json`]: "{}\n",
  [`${ROOT}/.claude/hooks/dependency-guard.mjs`]: "// guard\n",
  [`${ROOT}/scripts/check-dependency-policy.mjs`]: "// check\n",
  [`${ROOT}/src/lib/a.ts`]: "export const a = 1;\n",
};
const readFile = (path) => FILES[path] ?? "";

/** The hook's answer to a call in a permission mode (default: "default"). */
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
const multiEdit = (path, edits) => ({
  tool_name: "MultiEdit",
  tool_input: { file_path: `${ROOT}/${path}`, edits },
});
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
const packageWith = (patch) =>
  JSON.stringify({ ...JSON.parse(PACKAGE_JSON), ...patch }, null, 2);

/** Asserts the call is asked about (default mode) and the reason names it. */
function expectAsked(call, what) {
  const answer = hook(call)?.hookSpecificOutput;
  expect(answer).toMatchObject({
    hookEventName: "PreToolUse",
    permissionDecision: "ask",
  });
  expect(answer.permissionDecisionReason).toContain(`this call ${what}`);
  // ... and denied where no one would be asked.
  const denied = hook(call, "acceptEdits")?.hookSpecificOutput;
  expect(denied.permissionDecision).toBe("deny");
  expect(denied.permissionDecisionReason).toContain(`this call ${what}`);
}

const expectAllowed = (call) => {
  expect(hook(call)).toBeNull();
  expect(hook(call, "bypassPermissions")).toBeNull();
};

// --- The decision ----------------------------------------------------------

describe("permission modes", () => {
  const call = bash("npm audit fix --force");

  it.each([["default"], ["plan"], ["auto"], [undefined]])(
    "asks the user in %s mode, with the risks",
    (mode) => {
      const answer = hook(call, mode);
      expect(Object.keys(answer)).toEqual(["hookSpecificOutput"]);
      expect(answer.hookSpecificOutput).toEqual({
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: expect.stringMatching(
          /^Dependency policy: this call runs `npm audit fix --force`.*An npm override forces a package version.*See AGENTS\.md, section 7\.$/,
        ),
        additionalContext: expect.stringContaining(
          "If you have not explained it in the chat yet, do it now",
        ),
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

  it("respond() puts what the call does into the answer", () => {
    expect(respond("plan", "does x").hookSpecificOutput).toMatchObject({
      permissionDecision: "ask",
      permissionDecisionReason: expect.stringContaining("this call does x."),
    });
    expect(respond("dontAsk", "does x").hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("this call does x."),
    });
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
    expectAllowed(edit("package.json", "not in the file", '"overrides": {}'));
    expectAllowed(edit("package.json", "", '"overrides": {"x": "1"}'));
    expectAllowed({
      tool_name: "MultiEdit",
      tool_input: { file_path: `${ROOT}/package.json` },
    });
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

  it("asks before the CI trigger changes", () => {
    expectAsked(
      edit(
        ".github/workflows/ci.yml",
        "    branches: [main]",
        "    branches: [release]",
      ),
      "changes the CI trigger or the dependency-audit job in .github/workflows/ci.yml",
    );
  });

  it("asks before the dependency-audit job changes", () => {
    const what =
      "changes the CI trigger or the dependency-audit job in .github/workflows/ci.yml";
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

  it("lets other jobs in ci.yml change", () => {
    expectAllowed(edit(".github/workflows/ci.yml", "app:ci", "app:test"));
    expectAllowed(edit(".github/workflows/ci.yml", "name: CI", "name: Checks"));
  });

  it("asks before the audit settings in .npmrc change", () => {
    const what = "changes npm's audit settings in .npmrc";
    expectAsked(
      edit(".npmrc", "audit-level=high", "audit-level=critical"),
      what,
    );
    expectAsked(edit(".npmrc", "fund=false", "fund=false\naudit=false"), what);
    expectAsked(edit(".npmrc", "audit-level=high\n", ""), what);
  });

  it("lets other .npmrc settings change", () => {
    expectAllowed(edit(".npmrc", "fund=false", "fund=true"));
  });

  it("asks before section 7 of AGENTS.md changes, subsections included", () => {
    const what = "changes the dependency policy section of AGENTS.md";
    expectAsked(edit("AGENTS.md", "without asking", "freely"), what);
    expectAsked(edit("AGENTS.md", "The hook asks.", "The hook may ask."), what);
    expectAsked(
      edit(
        "AGENTS.md",
        "## 7. DEPENDENCY OVERRIDES AND THE AUDIT GATE",
        "## 7. DEPENDENCIES",
      ),
      what,
    );
    expectAsked(write("AGENTS.md", "# Rules\n"), what);
  });

  it("lets the other sections of AGENTS.md change", () => {
    expectAllowed(edit("AGENTS.md", "Write tests.", "Write good tests."));
    expectAllowed(edit("AGENTS.md", "Something else.", "Something new."));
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

  it.each([
    ["sed -i '' 's/3.22.4/3.23.0/' package.json", "package.json"],
    ["sed --in-place 's/a/b/' .npmrc", ".npmrc"],
    ["perl -pi -e 's/a/b/' AGENTS.md", "AGENTS.md"],
    ["awk -i inplace '{print}' .github/workflows/ci.yml", "workflows/ci.yml"],
    [
      "echo '{}' | tee .github/dependency-overrides.json",
      "dependency-overrides.json",
    ],
    ["mv /tmp/x package.json", "package.json"],
    ["cp /tmp/x .claude/settings.json", ".claude/settings.json"],
    ["cp /tmp/x .claude/settings.local.json", ".claude/settings.local.json"],
    ["rm scripts/check-dependency-policy.mjs", "check-dependency-policy.mjs"],
    [
      "truncate -s 0 .claude/hooks/dependency-guard.mjs",
      "dependency-guard.mjs",
    ],
    ["echo audit=false >> .npmrc", ".npmrc"],
    ['echo x > "AGENTS.md"', "AGENTS.md"],
    ["git checkout HEAD~1 -- package.json", "package.json"],
    ["git restore .github/workflows/ci.yml", "workflows/ci.yml"],
    ["git apply fix.patch && cat package.json", "package.json"],
    ["git stash pop && cat package.json", "package.json"],
    ["git stash apply && cat .npmrc", ".npmrc"],
    ["git cherry-pick abc && cat package.json", "package.json"],
    [
      `node -e "require('fs').writeFileSync('package.json', '{}')"`,
      "package.json",
    ],
    [`python3 -c "open('package.json','w').write('{}')"`, "package.json"],
  ])("asks before `%s`", (command, file) => {
    expectAsked(
      bash(command),
      `may change ${file} from the shell, where the guard cannot see what changes`,
    );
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
    expect(answer.hookSpecificOutput.permissionDecisionReason).toContain(
      "this call touches a guarded file, and the guard could not check it (disk on fire)",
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

  it("finds a key with an inline value, and none that is missing", () => {
    expect(yamlBlock("on: [push]\njobs:\n", "on", 0)).toBe("on: [push]");
    expect(yamlBlock(CI, "missing", 2)).toBeNull();
  });
});

describe("policySection", () => {
  it("runs from the heading to the next heading of level 1 or 2", () => {
    const section = policySection(AGENTS);
    expect(
      section.startsWith("## 7. DEPENDENCY OVERRIDES AND THE AUDIT GATE"),
    ).toBe(true);
    expect(section).toContain("### Enforcement");
    expect(section).not.toContain("## 8. LATER");
  });

  it("runs to the end without a next heading, and is null without the heading", () => {
    const last = AGENTS.slice(0, AGENTS.indexOf("## 8."));
    expect(policySection(last)).toBe(last.slice(last.indexOf("## 7.")));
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

describe("readCurrent", () => {
  it("reads a file, and is empty for a missing one", () => {
    expect(readCurrent(HOOK)).toContain("PreToolUse");
    expect(readCurrent(join(dirname(HOOK), "no-such-file"))).toBe("");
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
    const [text, ...rest] = run(JSON.stringify(bash("npm audit fix --force")));
    expect(rest).toEqual([]);
    expect(JSON.parse(text).hookSpecificOutput.permissionDecision).toBe("ask");
  });

  it("writes nothing for a call it lets through", () => {
    expect(run(JSON.stringify(bash("npm ci")))).toEqual([]);
  });

  it.each([["not json"], [""], ["[]"], ["5"], ['"x"']])(
    "writes nothing for the input %j",
    (stdin) => {
      expect(run(stdin)).toEqual([]);
    },
  );

  it("writes nothing when stdin cannot be read", () => {
    const written = [];
    main({
      readStdin: () => {
        throw new Error("EAGAIN");
      },
      write: (text) => written.push(text),
    });
    expect(written).toEqual([]);
  });

  it("throws on null, so the hook fails and the call is blocked", () => {
    expect(() => run("null")).toThrow(TypeError);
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
