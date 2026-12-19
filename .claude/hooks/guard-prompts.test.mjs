// The three guards together, as Claude Code runs them side by side: a
// command line that only reads passes, a shell command that writes a guarded
// file itself is refused (the change belongs in an Edit, whose diff the user
// sees), and everything else that needs a person asks once, in a short,
// plain text: what changes, and its risk.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as action from "./action-guards-guard.mjs";
import * as dependency from "./dependency-guard.mjs";
import * as quality from "./quality-gate-guard.mjs";

const GUARDS = { dependency, quality, action };
const ROOT = "/repo";
const AGENTS = `# Rules

## 7. QUALITY GATES

### DEPENDENCY OVERRIDES AND THE AUDIT GATE

Ask before overrides.

### TEST COVERAGE AND THE TEST GATES

Ask before lowering a threshold.

## 8. SERVER ACTION GUARDS AND LOOSENING APPROVALS

Ask before loosening.
`;
const PACKAGE_JSON = `${JSON.stringify(
  {
    scripts: { test: "vitest run", "test:coverage": "vitest run --coverage" },
    overrides: { a: "1" },
  },
  null,
  2,
)}\n`;
const FILES = {
  [`${ROOT}/AGENTS.md`]: AGENTS,
  [`${ROOT}/package.json`]: PACKAGE_JSON,
  [`${ROOT}/.claude/settings.json`]: "{}\n",
  [`${ROOT}/scripts/check-dependency-policy.mjs`]: "// check\n",
};
const readFile = (path) => FILES[path] ?? "";
const readCommitted = () => null;
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
const edit = (path, old_string, new_string) => ({
  tool_name: "Edit",
  tool_input: { file_path: `${ROOT}/${path}`, old_string, new_string },
});
const ASKED =
  " Approve only if Claude has explained this change in the chat first.";

/** Every guard's own answer to a call, by name, without the others. */
const answers = (call, mode = "default") =>
  Object.fromEntries(
    Object.entries(GUARDS).map(([name, guard]) => [
      name,
      guard.decide(
        { session_id: "s", cwd: ROOT, permission_mode: mode, ...call },
        { readFile, readCommitted },
      )?.hookSpecificOutput ?? null,
    ]),
  );

/**
 * What the guards write for a call, as Claude Code runs them: each guard's
 * main(), with the others as they are; [name, answer] for each that writes.
 */
async function written(call, mode = "default") {
  const input = JSON.stringify({
    session_id: "s",
    cwd: ROOT,
    permission_mode: mode,
    ...call,
  });
  const others = (self) =>
    Object.fromEntries(
      Object.entries(GUARDS)
        .filter(([name]) => name !== self)
        .map(([name, guard]) => [
          name,
          (parsed, options) =>
            guard.findingOf(parsed, { ...options, readCommitted }),
        ]),
    );
  const out = [];
  for (const [name, guard] of Object.entries(GUARDS)) {
    await guard.main({
      readStdin: () => input,
      write: (text) => out.push([name, JSON.parse(text).hookSpecificOutput]),
      readFile,
      readCommitted,
      others: others(name),
    });
  }
  return out;
}

/** The one prompt the user sees for a call (and that there is only one). */
async function prompt(call) {
  const out = await written(call);
  const asks = out.filter(([, answer]) => answer.permissionDecision === "ask");
  expect(
    out.filter(([, answer]) => answer.permissionDecision === "deny"),
  ).toEqual([]);
  expect(asks).toHaveLength(1);
  return asks[0][1].permissionDecisionReason;
}

describe("command lines that only read", () => {
  it.each([
    ["git status"],
    ["git status --short -- AGENTS.md"],
    ["git diff origin/main -- AGENTS.md package.json"],
    ["git diff --stat HEAD~1"],
    ["git log --oneline -5 -- scripts/action-guards.json"],
    ["git show HEAD:AGENTS.md"],
    ["git rev-parse --show-toplevel"],
    ["git merge-base HEAD origin/main"],
    ["git branch"],
    ["git branch -a --list 'fix/*'"],
    ["git branch --show-current"],
    ["git stash list"],
    ["git stash show -p stash@{0} -- AGENTS.md"],
    ["git -C /repo status"],
    ["git --no-pager log -1"],
    ["git ls-files .claude"],
    ["git blame AGENTS.md"],
    ["cat AGENTS.md"],
    ["head -50 AGENTS.md"],
    ["tail -n 20 .github/workflows/ci.yml"],
    ["wc -l AGENTS.md package.json"],
    ["ls -la .claude/hooks"],
    ["grep -n 'Claude Code' AGENTS.md"],
    ["grep -rn overrides package.json .github/dependency-overrides.json"],
    ["rg -n requireAuth scripts/action-guards.json"],
    ["sed -n p AGENTS.md"],
    ["sed -n '/^## 7/,/^## 8/p' AGENTS.md"],
    ["sed -n 90,120p AGENTS.md"],
    ["sed -ne '1,5p' -e '$p' AGENTS.md"],
    ["sed 5q AGENTS.md"],
    ["awk '/^## 7/,/^## 8/' AGENTS.md"],
    ["awk 'NR>=90 && NR<=120' AGENTS.md"],
    ["awk -F: '{print $1}' package.json"],
    ["awk '{ if (NR > 5) print }' AGENTS.md"],
    ["awk -v n=3 'NR==n' AGENTS.md"],
    ["cat AGENTS.md | sort | uniq -c | sort -rn | head"],
    ["nl AGENTS.md | sed -n 90,120p"],
    ["cut -c1-80 AGENTS.md"],
    ["tr a b < AGENTS.md"],
    ["diff AGENTS.md /tmp/agents.md"],
    ["cmp AGENTS.md /tmp/agents.md"],
    ["jq .overrides package.json"],
    ['for f in AGENTS.md package.json; do wc -l "$f"; done'],
    ["cd .claude/hooks && ls"],
    ["pwd && echo done && printf '%s\\n' AGENTS.md"],
    ["basename AGENTS.md && dirname scripts/action-guards.json"],
    ["realpath AGENTS.md"],
    ["test -f AGENTS.md && [ -s package.json ] && true || false"],
    ["timeout 5 cat AGENTS.md"],
    // Chained, with $(...) and process substitution.
    ["git status && grep -n x AGENTS.md"],
    ["git status; cat AGENTS.md"],
    ["git stash list && cat AGENTS.md"],
    ["cat $(git rev-parse --show-toplevel)/AGENTS.md"],
    ["diff <(git show HEAD:AGENTS.md) AGENTS.md"],
    // Redirects that write no file.
    ["grep -c x AGENTS.md 2>/dev/null"],
    ["grep x AGENTS.md > /dev/null 2>&1"],
    ["cat AGENTS.md >&2"],
    // The repository's checks and tests.
    ["node scripts/check-quality-gates.mjs --base origin/main"],
    ["node ./scripts/check-dependency-policy.mjs"],
    ["node scripts/check-action-guards.mjs --base origin/main 2>&1 | tail -5"],
    ["npx vitest run scripts .claude/hooks"],
    ["npx vitest --run .claude/hooks/dependency-guard.test.mjs"],
    ["npm test"],
    ["npm run test:coverage"],
    ["npm run lint"],
    ["npm run format:check"],
    ["npx tsc --noEmit"],
    ["npx tsc --noEmit -p tsconfig.scripts.json"],
    ["npx eslint .claude/hooks"],
    ["npx prettier --check AGENTS.md .claude/hooks"],
    ["npx prettier -l AGENTS.md"],
  ])("lets `%s` through, in every guard", (command) => {
    expect(dependency.isReadOnly(dependency.simpleCommands(command))).toBe(
      true,
    );
    for (const mode of ["default", "bypassPermissions"]) {
      expect(answers(bash(command), mode)).toEqual({
        dependency: null,
        quality: null,
        action: null,
      });
    }
  });

  it.each([
    // git that writes a file or runs a command of its choice.
    ["git diff --output=AGENTS.md"],
    ["git log -p --output AGENTS.md"],
    ["git diff --ext-diff"],
    ["git -c core.fsmonitor=x status"],
    ["git --git-dir=/x status"],
    ["git branch -D old"],
    ["git branch new-branch"],
    ["git stash"],
    ["git stash pop"],
    ["git checkout -- AGENTS.md"],
    ["git fetch"],
    ["git"],
    // sed that writes, runs or reads a script the guard cannot see.
    ["sed -i '' p AGENTS.md"],
    ["sed -n -i p AGENTS.md"],
    ["sed -ni p AGENTS.md"],
    ["sed -I '' p AGENTS.md"],
    ["sed --in-place p AGENTS.md"],
    ["sed -n 'w AGENTS.md' x"],
    ["sed -n 's/a/b/w AGENTS.md' x"],
    ["sed 1e x"],
    ["sed -f script.sed AGENTS.md"],
    ['sed -n "$S" AGENTS.md'],
    ["sed -n '/a[/]b/p' x"],
    ["sed"],
    // awk that writes, pipes, runs a command or reads a program file.
    ["awk '{print > \"AGENTS.md\"}' x"],
    ["awk '{print $0 >> \"AGENTS.md\"}' x"],
    ['awk \'{printf "%s", $0 > "x"}\' y'],
    ["awk 'BEGIN { system(\"rm AGENTS.md\") }'"],
    ["awk '{ print | \"sh\" }' x"],
    ["awk '{ \"date\" | getline d }' x"],
    ["awk -f prog.awk AGENTS.md"],
    ["awk -i inplace '{print}' AGENTS.md"],
    ['awk "$PROG" AGENTS.md'],
    ["awk"],
    // Output to a file, also through a pipe.
    ["sort -o AGENTS.md AGENTS.md"],
    ["sort -ro AGENTS.md x"],
    ["sort --output=AGENTS.md x"],
    ["uniq x AGENTS.md"],
    ["rg --pre ./x.sh pattern"],
    ["cat x > AGENTS.md"],
    ["cat x >> y"],
    ["cat x | tee AGENTS.md"],
    ["grep x AGENTS.md > /tmp/y"],
    ["head -1 AGENTS.md &> out.txt"],
    ['grep x AGENTS.md > "$OUT/y.txt"'],
    // Code the guards cannot read, and tools that write.
    ['node -e "1"'],
    ["node scripts/other.mjs"],
    ["node --import x scripts/check-quality-gates.mjs"],
    ["npx prettier --write AGENTS.md"],
    ["npx prettier --check --write AGENTS.md"],
    ["npx prettier AGENTS.md"],
    ["npx eslint --fix ."],
    ["npx eslint -o report.json ."],
    ["npx vitest"],
    ["npx vitest run -u"],
    ["npx vitest run --outputFile=x.json"],
    ["npx tsc"],
    ["npx tsc --noEmit --outDir x"],
    ["npx --yes vitest run"],
    ["npx playwright test"],
    ["npm run lint -- --fix"],
    ["npm run format"],
    ["npm test -- -u"],
    ["npm install foo"],
    ["npm"],
    ["./cat AGENTS.md"],
    ["$CAT AGENTS.md"],
    ["xargs cat < list"],
    ["find . -name x"],
    ["sh -c 'cat AGENTS.md'"],
    ["python3 x.py"],
    ["touch AGENTS.md"],
    // A variable can make a reading command run other code.
    ["f=AGENTS.md"],
    ["PATH=./bin:$PATH cat AGENTS.md"],
    ["GIT_EXTERNAL_DIFF=./x git diff"],
    ["env NODE_OPTIONS=--require=./x.js node scripts/check-quality-gates.mjs"],
  ])("does not count `%s` as only reading", (command) => {
    expect(dependency.isReadOnly(dependency.simpleCommands(command))).toBe(
      false,
    );
  });

  // What is not read-only is judged as before: a command that writes no
  // guarded file still passes.
  it.each([
    ['f=AGENTS.md; cat "$f"'],
    ["grep x AGENTS.md > /tmp/y"],
    ["npx prettier --write AGENTS.md"],
    ["npm install foo"],
    ["git merge origin/main"],
    ["git rebase origin/main"],
    ["git stash pop"],
  ])("still lets `%s` through, as before", (command) => {
    expect(answers(bash(command))).toEqual({
      dependency: null,
      quality: null,
      action: null,
    });
  });

  it("reads sed scripts and awk programs strictly", () => {
    expect(dependency.sedScriptReadsOnly("/a\\/b/,$p")).toBe(true);
    expect(dependency.sedScriptReadsOnly("1~2{p;q}")).toBe(true);
    expect(dependency.sedScriptReadsOnly("/write/p")).toBe(true);
    expect(dependency.sedScriptReadsOnly("/x/w out")).toBe(false);
    expect(dependency.sedScriptReadsOnly("s/a/b/")).toBe(false);
    expect(dependency.awkProgramReadsOnly('{ print "a > b" }')).toBe(true);
    expect(dependency.awkProgramReadsOnly("NR > 5 { print }")).toBe(true);
    expect(dependency.awkProgramReadsOnly("{ print; if (x > 5) y = 1 }")).toBe(
      true,
    );
    expect(dependency.awkProgramReadsOnly("{ print (a > b) }")).toBe(false);
    expect(dependency.awkProgramReadsOnly('@include "x"')).toBe(false);
    expect(dependency.awkProgramReadsOnly("a || b")).toBe(false);
  });
});

describe("shell commands that write a guarded file", () => {
  const refusal = (guard, target, how = "from the shell") =>
    `Refused by the ${guard}: this call writes ${target} ${how}. Change this file with the Edit tool, so the developer sees a short, readable diff.`;
  const DEPENDENCY =
    "dependency policy guard (.claude/hooks/dependency-guard.mjs)";
  const QUALITY = "quality gate guard (.claude/hooks/quality-gate-guard.mjs)";
  const ACTION =
    "Server Action guard hook (.claude/hooks/action-guards-guard.mjs)";

  it.each([
    // A redirect onto it, also of git show.
    ["cat a > AGENTS.md", "AGENTS.md", [DEPENDENCY, QUALITY, ACTION]],
    ["echo x >> package.json", "package.json", [DEPENDENCY, QUALITY]],
    [
      "git show HEAD:AGENTS.md > AGENTS.md",
      "AGENTS.md",
      [DEPENDENCY, QUALITY, ACTION],
    ],
    // sed -i, tee, cp, mv, patch, perl -i.
    ["sed -i '' s/a/b/ AGENTS.md", "AGENTS.md", [DEPENDENCY, QUALITY, ACTION]],
    [
      "sed -i.bak -e s/a/b/ scripts/action-guards.json",
      "scripts/action-guards.json",
      [ACTION],
    ],
    ["echo x | tee AGENTS.md", "AGENTS.md", [DEPENDENCY, QUALITY, ACTION]],
    ["cp /tmp/x vitest.config.mts", "vitest.config.mts", [QUALITY]],
    [
      "mv /tmp/x .claude/settings.json",
      ".claude/settings.json",
      [DEPENDENCY, ACTION],
    ],
    [
      "patch AGENTS.md < /tmp/x.diff",
      "AGENTS.md",
      [DEPENDENCY, QUALITY, ACTION],
    ],
    ["perl -pi -e s/a/b/ package.json", "package.json", [DEPENDENCY, QUALITY]],
    ["rm AGENTS.md", "AGENTS.md", [DEPENDENCY, QUALITY, ACTION]],
    // Chained with ;, && and $(...).
    [
      "git status; sed -i '' s/a/b/ AGENTS.md",
      "AGENTS.md",
      [DEPENDENCY, QUALITY, ACTION],
    ],
    [
      "git status && cat a > AGENTS.md",
      "AGENTS.md",
      [DEPENDENCY, QUALITY, ACTION],
    ],
    [
      "echo \"$(sed -i '' s/a/b/ AGENTS.md)\"",
      "AGENTS.md",
      [DEPENDENCY, QUALITY, ACTION],
    ],
    [
      "ls && cp /tmp/x .github/workflows/ci.yml",
      ".github/workflows/ci.yml",
      [DEPENDENCY, QUALITY, ACTION],
    ],
    [
      "grep x AGENTS.md | tee AGENTS.md",
      "AGENTS.md",
      [DEPENDENCY, QUALITY, ACTION],
    ],
  ])(
    "refuses `%s` in every guard that watches it",
    async (command, target, guards) => {
      for (const mode of ["default", "auto", "bypassPermissions"]) {
        const out = await written(bash(command), mode);
        expect(out.map(([, answer]) => answer)).toEqual(
          guards.map((guard) => ({
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: refusal(guard, target),
          })),
        );
      }
    },
  );

  it.each([
    [
      `python3 -c "open('AGENTS.md','w').write('x')"`,
      "AGENTS.md",
      [DEPENDENCY, QUALITY, ACTION],
    ],
    [
      `node -e "require('fs').writeFileSync('scripts/action-guards.json','{}')"`,
      "action-guards.json",
      [ACTION],
    ],
    [
      "python3 - <<'EOF'\nopen('vitest.config.mts', 'w').write('')\nEOF",
      "vitest.config.mts",
      [QUALITY],
    ],
    [
      "node <<'EOF'\nrequire('fs').appendFileSync('AGENTS.md', 'x')\nEOF",
      "AGENTS.md",
      [DEPENDENCY, QUALITY, ACTION],
    ],
  ])(
    "refuses inline code that writes it: `%s`",
    async (command, target, guards) => {
      const out = await written(bash(command));
      expect(out.map(([, answer]) => answer.permissionDecisionReason)).toEqual(
        guards.map((guard) => refusal(guard, target, "with inline code")),
      );
    },
  );

  it("lets a command that only reads a guarded file write elsewhere, as before", async () => {
    expect(await written(bash("grep x AGENTS.md > /tmp/y"))).toEqual([]);
    expect(
      await written(bash("cat package.json | jq .overrides > /tmp/o.json")),
    ).toEqual([]);
  });
});

// What the user reads. Each text names what changes and one risk matched to
// that file, never the text of another guard; when more guards ask about one
// call, one of them asks for all.
describe("the prompt the user sees", () => {
  it.each([
    [
      "git checkout -- AGENTS.md",
      "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through git, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    [
      "git stash pop && cat AGENTS.md",
      "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through git, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    [
      "git restore package.json",
      "May change the npm overrides and the test scripts in package.json, through git, which shows no diff. An override forces a package version that its parent package was never tested with, and it can hide a known vulnerability. CI runs this script for the tests and the coverage, so a change can skip them.",
    ],
    [
      "git checkout main -- scripts/action-guards.json",
      "May change the Server Action guards in scripts/action-guards.json, through git, which shows no diff. More people could then call the action, and it may read or change other people's data, including data about children.",
    ],
    [
      "git apply fix.patch && cat vitest.config.mts",
      "May change the coverage thresholds and the test selection in vitest.config.mts, through git, which shows no diff. Less of the code then needs tests, so bugs can reach production unnoticed.",
    ],
    [
      "npm install foo && npm pkg set overrides.foo=1.0.0",
      "Changes the npm overrides in package.json, through npm. An override forces a package version that its parent package was never tested with, and it can hide a known vulnerability.",
    ],
    [
      "npm audit fix --force",
      "Runs npm audit fix --force. It installs breaking upgrades or downgrades without review (for exceljs it proposed going back to 1.7.0).",
    ],
    [
      "npm config set audit false",
      "Changes npm's audit settings, through npm config. npm settings such as offline, omit or registry can make the audit pass with vulnerable packages.",
    ],
    [
      'f=AGENTS.md; sed -i s/a/b/ "$f"',
      "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    [
      `node -e "process.stdout.write(require('fs').readFileSync('AGENTS.md', 'utf8'))"`,
      "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    [
      "cp AGENTS.md /tmp/agents.md",
      "May change the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
  ])("for `%s`", async (command, text) => {
    expect(await prompt(bash(command))).toBe(`${text}${ASKED}`);
  });

  it.each([
    [
      "the dependency rules alone",
      edit("AGENTS.md", "Ask before overrides.", "Overrides are fine."),
      "Changes the npm override and audit rules (section 7) in AGENTS.md. Weaker rules there let agents skip these checks without asking.",
    ],
    [
      "both rules of section 7",
      edit(
        "AGENTS.md",
        "Ask before overrides.\n\n### TEST COVERAGE AND THE TEST GATES\n\nAsk before lowering a threshold.",
        "Overrides are fine.\n\n### TEST COVERAGE AND THE TEST GATES\n\nLower it.",
      ),
      "Changes the npm override and audit rules (section 7) and the test-gate rules (section 7) in AGENTS.md. Weaker rules there let agents skip these checks without asking.",
    ],
    [
      "section 8",
      edit("AGENTS.md", "Ask before loosening.", "Loosen freely."),
      "Changes the Server Action guard rules (section 8) in AGENTS.md. Weaker rules there let agents skip these checks without asking.",
    ],
    [
      "the hook settings",
      edit(".claude/settings.json", "{}", '{ "hooks": {} }'),
      "Changes the hook settings in .claude/settings.json. A change there can switch the guard hooks off.",
    ],
    [
      "an override and the test script",
      edit(
        "package.json",
        '"test:coverage": "vitest run --coverage"',
        '"test:coverage": "vitest run"',
      ),
      "Changes the test:coverage script in package.json. CI runs this script for the tests and the coverage, so a change can skip them.",
    ],
    [
      "the policy check, which both guards use",
      edit("scripts/check-dependency-policy.mjs", "// check", "// checked"),
      "Changes the dependency policy check and the job comparison the test gates use in scripts/check-dependency-policy.mjs. A weaker check lets unapproved overrides or a weaker audit pass CI. A weaker check lets untested code pass CI.",
    ],
  ])("for an Edit of %s", async (_, call, text) => {
    expect(await prompt(call)).toBe(`${text}${ASKED}`);
  });

  it("names each guard's own file with the same risk, in the same words", async () => {
    const risks = await Promise.all(
      [
        ".claude/hooks/dependency-guard.mjs",
        ".claude/hooks/quality-gate-guard.mjs",
        ".claude/hooks/action-guards-guard.mjs",
      ].map(async (file) =>
        (await prompt(edit(file, "", "// x\n"))).replace(/^.*? in \S+\. /, ""),
      ),
    );
    expect(risks).toEqual([
      `A weaker guard stops asking before such changes.${ASKED}`,
      `A weaker guard stops asking before such changes.${ASKED}`,
      `A weaker guard stops asking before such changes.${ASKED}`,
    ]);
  });

  it("never shows one guard's text for another guard's file", async () => {
    expect(await prompt(bash("git checkout -- vitest.config.mts"))).not.toMatch(
      /override|Server Action/,
    );
    expect(
      await prompt(bash("git checkout -- scripts/action-guards.json")),
    ).not.toMatch(/override|test/);
    expect(await prompt(bash("npm audit fix --force"))).not.toMatch(
      /test|Server Action/,
    );
  });

  it("is the same in the modes where no one is asked, as a refusal for Claude", async () => {
    const out = await written(bash("git checkout -- AGENTS.md"), "dontAsk");
    expect(
      out.map(([name, answer]) => [name, answer.permissionDecision]),
    ).toEqual([
      ["dependency", "deny"],
      ["quality", "deny"],
      ["action", "deny"],
    ]);
  });
});

// The hooks as processes, as Claude Code starts them: each finds the others
// next to it, and only one of them asks.
describe("as processes", () => {
  const HOOKS = {
    dependency: fileURLToPath(
      new URL("./dependency-guard.mjs", import.meta.url),
    ),
    quality: fileURLToPath(
      new URL("./quality-gate-guard.mjs", import.meta.url),
    ),
    action: fileURLToPath(
      new URL("./action-guards-guard.mjs", import.meta.url),
    ),
  };
  const run = (call) =>
    Object.fromEntries(
      Object.entries(HOOKS).map(([name, hook]) => {
        const result = spawnSync(process.execPath, [hook], {
          input: JSON.stringify({ permission_mode: "default", ...call }),
          encoding: "utf8",
        });
        expect(result.status).toBe(0);
        return [name, result.stdout];
      }),
    );

  it("asks once about a command that touches the files of three guards", () => {
    const out = run(bash("git checkout -- AGENTS.md"));
    expect(out.quality).toBe("");
    expect(out.action).toBe("");
    expect(JSON.parse(out.dependency).hookSpecificOutput).toMatchObject({
      permissionDecision: "ask",
      permissionDecisionReason:
        "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through git, which shows no diff. Weaker rules there let agents skip these checks without asking. Approve only if Claude has explained this change in the chat first.",
    });
  });

  it("lets a guard that asks alone speak for itself", () => {
    const out = run(bash("git checkout -- scripts/action-guards.json"));
    expect(out.dependency).toBe("");
    expect(out.quality).toBe("");
    expect(JSON.parse(out.action).hookSpecificOutput.permissionDecision).toBe(
      "ask",
    );
  });
});
