import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NPMRC_AUDIT_KEYS } from "../../scripts/check-dependency-policy.mjs";
import {
  auditSettingsOf,
  commandChange,
  contentAfter,
  decide,
  fileChange,
  getopt,
  isAuditSetting,
  main,
  overridesOf,
  parseShell,
  pathMatcher,
  policySection,
  readCurrent,
  respond,
  ShellSyntaxError,
  simpleCommands,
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
      "changes the CI trigger, the workflow-level env or defaults, or the dependency-audit job in .github/workflows/ci.yml",
    );
  });

  it("asks before the dependency-audit job changes", () => {
    const what =
      "changes the CI trigger, the workflow-level env or defaults, or the dependency-audit job in .github/workflows/ci.yml";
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

  it("asks before the workflow-level env or defaults change, which reach the audit job", () => {
    const what =
      "changes the CI trigger, the workflow-level env or defaults, or the dependency-audit job in .github/workflows/ci.yml";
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

  it.each([
    ["omit=dev"],
    ["omit[]=dev"],
    ["production=true"],
    ["production"],
    ["only=prod"],
    ["include=prod"],
    ["registry=https://mirror.example/"],
    ["@acme:registry=https://mirror.example/"],
    ["AUDIT_LEVEL=none"],
  ])("asks before `%s` is added to .npmrc", (line) => {
    expectAsked(
      edit(".npmrc", "fund=false", `fund=false\n${line}`),
      "changes npm's audit settings in .npmrc",
    );
  });

  it("lets other .npmrc settings change", () => {
    expectAllowed(edit(".npmrc", "fund=false", "fund=true"));
    expectAllowed(edit(".npmrc", "fund=false", "fund=false\n# omit=dev"));
    expectAllowed(edit(".npmrc", "fund=false", "save-exact=true"));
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
    ['echo x > "AGENTS.md"', "AGENTS.md"],
    ["git checkout HEAD~1 -- package.json", "package.json"],
    ["git restore .github/workflows/ci.yml", ".github/workflows/ci.yml"],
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
      ["git checkout -- ."],
      ["git switch main && git pull && cat .npmrc"],
      ["cp package.json /tmp/package.json.bak"],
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
      ["cd .github/workflows && sed -i '' 's/high/low/' ci.yml", "ci.yml"],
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
      ["git rm -r scripts", "scripts"],
      ["git mv AGENTS.md docs/AGENTS.md", "docs/AGENTS.md"],
      ["git checkout HEAD~3 -- .", "."],
      ["git checkout main .", "."],
      ["git restore --source=HEAD~2 .", "."],
      ["git checkout -- package.json", "package.json"],
      ["echo omit=dev >> .npmrc", ".npmrc"],
      ["printf 'x' 2>/dev/null 1> AGENTS.md", "AGENTS.md"],
      ["cat > .npmrc <<'EOF'\nomit=dev\nEOF", ".npmrc"],
      ["> .npmrc", ".npmrc"],
      ["echo package.json | xargs sed -i s/a/b/", "package.json"],
      ["find . -name package.json -exec sed -i s/a/b/ {} \;", "package.json"],
      ["find . -name .npmrc -delete", ".npmrc"],
      ['bash -c "sed -i s/a/b/ package.json"', "package.json"],
      ["sudo -u root sh -lc 'rm .npmrc'", ".npmrc"],
      ["env FOO=1 timeout 10 sed -i s/a/b/ AGENTS.md", "AGENTS.md"],
      ["eval 'rm .npmrc'", ".npmrc"],
      ['echo "$(rm package.json)"', "package.json"],
      ["cat <<EOF\n$(rm .npmrc)\nEOF", ".npmrc"],
      ["diff <(sed -i s/a/b/ AGENTS.md) /dev/null", "AGENTS.md"],
      ["bash <<'EOF'\nsed -i s/a/b/ package.json\nEOF", "package.json"],
      ["if true; then rm .npmrc; fi", ".npmrc"],
      ["(cd /tmp && true) && rm .npmrc", ".npmrc"],
      ['f=package.json; sed -i s/a/b/ "$f"', "package.json"],
      ['sed -i s/a/b/ "$HOME/repo/package.json"', "$HOME/repo/package.json"],
      [
        "node <<'EOF'\nrequire('fs').writeFileSync('package.json', '{}')\nEOF",
        "package.json",
      ],
      ["awk '{print > \"package.json\"}' x", "package.json"],
      ["perl -e 'open(F, \">.npmrc\")'", ".npmrc"],
      ["git stash pop && cat package.json", "package.json"],
      ["patch -p1 < fix.diff && cat package.json", "package.json"],
      // Backticks inside double quotes run, also in a PR body.
      ['gh pr edit 1 --body "Stops `rm .npmrc`."', ".npmrc"],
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
    ])("asks before `%s`", (command) => {
      expectAsked(bash(command), "changes npm's audit configuration");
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
    expect(writes("git -C repo -c a=b restore -- f")).toEqual(["f"]);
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

describe(".npmrc settings", () => {
  it("are the same list as the policy check's", () => {
    for (const key of NPMRC_AUDIT_KEYS) {
      expect(isAuditSetting(key)).toBe(true);
    }
    expect(isAuditSetting("fund")).toBe(false);
    expect(isAuditSetting("'Omit'[]")).toBe(true);
  });

  it("are found in .npmrc text", () => {
    expect(
      auditSettingsOf("fund=false\n# omit=dev\n; audit=false\n omit = dev \n"),
    ).toBe("omit = dev");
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
