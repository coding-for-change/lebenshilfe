// The three guards together, as Claude Code runs them side by side: a
// command line that only reads passes, a shell command that writes a guarded
// file itself is refused (the change belongs in an Edit, whose diff the user
// sees), and everything else that needs a person asks once, in a short,
// plain text: what changes, and its risk.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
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
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
const answers = (call, mode = "default", cwd = ROOT) =>
  Object.fromEntries(
    Object.entries(GUARDS).map(([name, guard]) => [
      name,
      guard.decide(
        { session_id: "s", cwd, permission_mode: mode, ...call },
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
  // On the short list, and plain: they pass before any other check.
  it.each([
    ["git status"],
    ["git status --short -- AGENTS.md"],
    ["git diff origin/main -- AGENTS.md package.json"],
    ["git diff --stat HEAD~1"],
    ["git diff --exit-code --stat"],
    ["git log --oneline -5 -- scripts/action-guards.json"],
    ["git show HEAD:AGENTS.md"],
    ["git rev-parse --show-toplevel"],
    ["git merge-base HEAD origin/main"],
    ["git branch"],
    ["git branch -a --list fix/x"],
    ["git branch --show-current"],
    ["git stash list"],
    ["git stash show -p -- AGENTS.md"],
    ["git -C /repo status"],
    ["git --no-pager log -1"],
    ["git ls-files .claude"],
    ["git blame AGENTS.md"],
    ["cat AGENTS.md"],
    ['cat "$f"'],
    ["head -50 AGENTS.md"],
    ["tail -n 20 .github/workflows/ci.yml"],
    ["wc -l AGENTS.md package.json"],
    ["ls -la .claude/hooks"],
    ["grep -n 'Claude Code' AGENTS.md"],
    ["grep -rn overrides package.json .github/dependency-overrides.json"],
    ["rg -n requireAuth scripts/action-guards.json"],
    ["cut -c1-80 AGENTS.md"],
    ["nl AGENTS.md"],
    ["tr a b < AGENTS.md"],
    ["diff AGENTS.md /tmp/agents.md"],
    ["cmp AGENTS.md /tmp/agents.md"],
    ["jq .overrides package.json"],
    ["cd .claude/hooks && ls"],
    ["pwd && echo done"],
    ["basename AGENTS.md && dirname scripts/action-guards.json"],
    ["realpath AGENTS.md"],
    ["test -f AGENTS.md && [ -s package.json ] && true || false"],
    // Chained with ;, && and pipes between commands of the list.
    ["git status && grep -n x AGENTS.md"],
    ["git status; cat AGENTS.md"],
    ["git stash list && cat AGENTS.md"],
    ["cat AGENTS.md | head -5 | wc -l"],
    // The repository's checks and tests, in their exact forms.
    ["node scripts/check-quality-gates.mjs --base origin/main"],
    [
      "node scripts/check-changed-coverage.mjs --base origin/test/e2e-smoke --min 80",
    ],
    [
      "node scripts/check-quality-gates.mjs --base origin/main --test-report coverage/test-report.json",
    ],
    ["node scripts/check-dependency-policy.mjs"],
    ["npx vitest run scripts .claude/hooks"],
    ["npx vitest run .claude/hooks/guard-prompts.test.mjs -t refuses"],
    ["npm test"],
    ["npm test -- src/lib"],
    ["npm run test:coverage"],
    ["npm run lint"],
    ["npm run format:check"],
    ["npx tsc --noEmit"],
    ["npx eslint .claude/hooks"],
    ["npx prettier --check AGENTS.md .claude/hooks"],
  ])("lets `%s` through, in every guard", (command) => {
    expect(dependency.isReadOnly(command)).toBe(true);
    for (const mode of ["default", "bypassPermissions"]) {
      expect(answers(bash(command), mode)).toEqual({
        dependency: null,
        quality: null,
        action: null,
      });
    }
  });

  // Not on the list, or not plain: the guards look at what they write, and
  // they write no guarded file, so they pass. The first four are reads the
  // review of #486 found let through correctly.
  it.each([
    ["nl AGENTS.md | sed -n 90,120p"],
    ['for f in AGENTS.md package.json; do wc -l "$f"; done'],
    ["git stash show -p stash@{0} -- AGENTS.md"],
    ["cat AGENTS.md | sort | uniq -c | sort -rn | head"],
    ["sed -n '/^## 7/,/^## 8/p' AGENTS.md"],
    ["awk '/^## 7/,/^## 8/' AGENTS.md"],
    ["awk 'NR>=90 && NR<=120' AGENTS.md"],
    ["cat $(git rev-parse --show-toplevel)/AGENTS.md"],
    ["diff <(git show HEAD:AGENTS.md) AGENTS.md"],
    ["grep -c x AGENTS.md 2>/dev/null"],
    ["grep x AGENTS.md > /tmp/y"],
    ["timeout 5 cat AGENTS.md"],
    ['f=AGENTS.md; cat "$f"'],
    // As on the base: formatting, and commands that change no guarded file.
    ["npx prettier --write AGENTS.md"],
    ["npm install foo"],
    ["git merge origin/main"],
    ["git rebase origin/main"],
    ["git stash pop"],
  ])("still lets `%s` through: it writes no guarded file", (command) => {
    expect(dependency.isReadOnly(command)).toBe(false);
    expect(answers(bash(command))).toEqual({
      dependency: null,
      quality: null,
      action: null,
    });
  });

  // sort and uniq that name a guarded file ask, as on the base: the reader
  // can miss an option that makes them write (review of 158a4e6).
  it.each([
    ["sort AGENTS.md"],
    ["sort -k 1 -t o AGENTS.md"],
    ["uniq -c AGENTS.md"],
  ])("asks about `%s`, as on the base", async (command) => {
    expect(dependency.isReadOnly(command)).toBe(false);
    expect(await prompt(bash(command))).toMatch(/^May change /);
  });

  // Normal work that asked in 9eb8e42 and has no reason to (its re-review):
  // a copy to a folder outside the repository, which cannot be it, and Node
  // options that load no code.
  it.each([
    ["cp package.json /tmp/package.json.bak"],
    ["cp vitest.config.mts /tmp/vitest.config.bak"],
    ["cp package.json ~/backups/"],
    ["cp package.json ~/backups/package.json"],
    ["cp -R src /tmp/src-copy"],
    // A copy of a guarded file out of the repository writes the copy only.
    ["cp AGENTS.md /tmp/agents.md"],
    ["cp -r .claude /tmp/backup"],
    ["NODE_OPTIONS=--max-old-space-size=8192 npm run build"],
    ["NODE_OPTIONS='--max-old-space-size=4096' npx vitest run"],
    ["npm test --node-options=--max-old-space-size=4096"],
    ["npm test --node-opt --max-old-space-size=4096"],
    ['for f in AGENTS.md package.json; do wc -l "$f"; done'],
  ])("lets `%s` through", (command) => {
    for (const mode of ["default", "bypassPermissions"]) {
      expect(answers(bash(command), mode)).toEqual({
        dependency: null,
        quality: null,
        action: null,
      });
    }
  });

  it("asks once, in one sentence, about a change of a Server Action guard file", async () => {
    expect(await prompt(bash("python3 tools/rewrite.py AGENTS.md"))).toBe(
      `May change the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.${ASKED}`,
    );
    expect(await prompt(bash("cp /tmp/e/AGENTS.md $D"))).toBe(
      `May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.${ASKED}`,
    );
  });

  it.each([
    // Anything of these makes a line not read-only.
    ["cat AGENTS.md\ncat package.json"],
    ["cat {AGENTS,README}.md"],
    ["cat $'AGENTS.md'"],
    ["cat $(echo AGENTS.md)"],
    ["cat `echo AGENTS.md`"],
    ["diff <(cat AGENTS.md) x"],
    ["diff >(cat) x"],
    ["cat x > /dev/null"],
    ["cat x >| y"],
    ["cat x >! y"],
    ["cat x 2>&1"],
    ["cat x |& head"],
    ["cat x & cat y"],
    ["(cat AGENTS.md)"],
    ["eval cat AGENTS.md"],
    ["exec cat AGENTS.md"],
    ["xargs cat < list"],
    ["env cat AGENTS.md"],
    ["command cat AGENTS.md"],
    ["builtin cd x"],
    ["source x.sh"],
    [". x.sh"],
    ["sh -c 'cat AGENTS.md'"],
    ["bash x.sh"],
    ["zsh -c ls"],
    // A pipe into anything not on the list.
    ["cat AGENTS.md | sh"],
    ["cat AGENTS.md | tee x"],
    ["cat AGENTS.md | sort"],
    // Taken off the list: they take a program, or can write or set a
    // variable.
    ["sed -n p AGENTS.md"],
    ["awk '{print}' AGENTS.md"],
    ["sort AGENTS.md"],
    ["uniq AGENTS.md"],
    ["printf '%s' x"],
    ["printf -v PATH '%s' /tmp/x; cat AGENTS.md"],
    ["for f in AGENTS.md; do cat $f; done"],
    ["for HOME in /tmp/x; do git diff -- AGENTS.md; done"],
    // git that writes, runs a program of its choice, or hides an option.
    ["git diff --output=AGENTS.md"],
    ["git log -p --output AGENTS.md"],
    ["git diff --outp=AGENTS.md"],
    ["git diff --o AGENTS.md"],
    ["git diff --ext-diff"],
    ["git diff --ext"],
    ["git -c core.fsmonitor=x status"],
    ["git --exec-path=/x status"],
    ["git --git-dir=/x status"],
    ["git --work-tree=/x status"],
    ["git diff $OPTS"],
    ["git diff -- '*.md'"],
    ["git branch -D old"],
    ["git branch new-branch"],
    ["git stash"],
    ["git checkout -- AGENTS.md"],
    ["git fetch"],
    ["git"],
    ["rg --pre ./x.sh pattern"],
    ['rg "$OPT" x'],
    ["jq --rawfile x AGENTS.md -n ."],
    // A variable set before a reading command, or a command that is one.
    ["f=AGENTS.md"],
    ["PATH=./bin:$PATH cat AGENTS.md"],
    ["GIT_EXTERNAL_DIFF=./x git diff"],
    ["$CAT AGENTS.md"],
    ["./cat AGENTS.md"],
    // Checks and tests in any other form; several of these write files.
    ["npx vitest run --reporter=json --output-file=AGENTS.md"],
    ["npx vitest run --outputFile=x.json"],
    ["npx vitest run -u"],
    // -t takes a test name, not an option.
    ["npx vitest run -t --outputFile=AGENTS.md"],
    ["npm test -- -t --outputFile=AGENTS.md"],
    ["npm test -t '--node-options=x'"],
    ["npx vitest run -t"],
    ["rg --hostname-bin=/tmp/x.sh x ."],
    ["npx vitest"],
    ["npx vitest run --config other.mts"],
    ["npm run test:coverage -- --coverage.reportsDirectory=.claude"],
    ["npm test -- -u"],
    ["npm test -- --coverage.reportsDirectory=.claude"],
    ["npm run lint -- --fix"],
    ["npm run format"],
    ["npm install foo"],
    ["npx eslint --cache --cache-location AGENTS.md ."],
    ["npx eslint --fix ."],
    ["npx eslint -o report.json ."],
    ["npx prettier --check --write=true AGENTS.md"],
    ["npx prettier --check --cache --cache-location=.npmrc ."],
    ["npx prettier --write AGENTS.md"],
    ["npx prettier AGENTS.md"],
    ["npx tsc"],
    ["npx tsc --noEmit -p tsconfig.scripts.json"],
    ["npx --yes vitest run"],
    ["node scripts/check-quality-gates.mjs --base origin/main --coverage x"],
    ["node scripts/check-quality-gates.mjs --base -x"],
    ["node scripts/check-quality-gates.mjs --min"],
    ["node scripts/check-quality-gates.mjs --test-report ../x.json"],
    ["node scripts/check-quality-gates.mjs --test-report coverage/../x.json"],
    ["node scripts/other.mjs"],
    ["node ./scripts/check-dependency-policy.mjs"],
    ['node -e "1"'],
    ["touch AGENTS.md"],
    ["echo 'unterminated"],
  ])("does not count `%s` as only reading", (command) => {
    expect(dependency.isReadOnly(command)).toBe(false);
  });
});

// The payloads of the review of #486. Each writes a guarded file, or runs a
// program on the way; the base asked about or refused nearly all of them,
// and the first version of the read-only list let them through. Each is
// now asked about or refused, end to end through the three guards.
describe("writes that hide from a quick look (review of #486)", () => {
  it.each([
    // Multi-line awk programs, and a } in a regular expression.
    ['awk \'{print $0,\n"" > "AGENTS.md"}\' x'],
    ["awk '{print \\\n> \"AGENTS.md\"}' x"],
    ["awk '{print /}/ > \"AGENTS.md\"}' x"],
    ['awk \'{printf "%s", $0,\n"" > "AGENTS.md"}\' x'],
    ['awk \'{print $0,\n"" > "package.json"}\' x'],
    ['awk \'{print $0,\n"" > ".claude/settings.json"}\' x'],
    ['awk \'{print $0,\n"" > "vitest.config.mts"}\' x'],
    ['awk \'{print $0,\n"" > "scripts/action-guards.json"}\' x'],
    ['awk \'BEGIN { x = "AGENTS.md" } { print $0,\n"" > x }\' y'],
    ['awk \'BEGIN{print "it.fails(1)",\n"" > "a.test.ts"}\''],
    ['awk \'BEGIN{print "it.skip(1)",\n"" > "a.test.ts"}\''],
    // sort through any unique start of --output or --compress-program.
    ["sort --outp=AGENTS.md x"],
    ["sort --out AGENTS.md x"],
    ["sort --ou=.claude/settings.json x"],
    ["sort --outp=scripts/action-guards.json x"],
    ["cat x | sort --outp=AGENTS.md"],
    ['for f in AGENTS.md; do sort --outp="$f" x; done'],
    ["sort --compress=./x.sh AGENTS.md"],
    // Brace expansion and $'...' escapes.
    ["sort {-o,AGENTS.md} x"],
    ["sort {-o,}AGENTS.md x"],
    ["sort $'\\x2do' AGENTS.md x"],
    ["sort $'-\\x6f' AGENTS.md x"],
    ["sort $'\\055o' .claude/settings.json x"],
    ["uniq {x,AGENTS.md}"],
    ["uniq -c {x,.github/workflows/ci.yml}"],
    // Holes the base had too: git --output, sed w, braces, zsh >!,
    // $'...' file names, sort -o and uniq on files only some guards knew.
    ["git diff --output=AGENTS.md"],
    ["git log -p --output AGENTS.md"],
    ["git log --output=package.json"],
    ["git show --output=vitest.config.mts HEAD"],
    ["sed -n 'w AGENTS.md' x"],
    ["sed 'w AGENTS.md' x"],
    ["sed -n '/x/w AGENTS.md' x"],
    ["sed -n 's/a/b/w AGENTS.md' x"],
    ["sed -n $'\\167 AGENTS.md' x"],
    ['sed -e 1d {-i,""} AGENTS.md'],
    ["echo x >! AGENTS.md"],
    ["echo x >>! AGENTS.md"],
    ["cat x > $'\\x41GENTS.md'"],
    ["sed -i '' 1d $'\\101GENTS.md'"],
    ["sort -o package.json x"],
    ["sort -o vitest.config.mts x"],
    ["uniq x package.json"],
    // Checks and tests that write.
    ["npx vitest run --reporter=json --output-file=AGENTS.md"],
    ["npm run test:coverage -- --coverage.reportsDirectory=.claude"],
    ["npx eslint --cache --cache-location AGENTS.md ."],
    ["npx eslint -o AGENTS.md ."],
    ["npx prettier --check --cache --cache-location=.npmrc ."],
    ["npx tsc --outFile package.json"],
    // The delta review of 158a4e6: options the reader read wrong.
    // macOS cp -S is a flag, not GNU's -S SUFFIX.
    ["cp -S /tmp/e/AGENTS.md ."],
    ["cp -S /tmp/e/action-guards.json scripts"],
    ["cp -S /tmp/e/settings.json .claude"],
    ["cp -S /tmp/e/package.json ."],
    ["cp -RS /tmp/e/.claude ."],
    ["cp -S -R /tmp/e/scripts ."],
    ["cp -SR /tmp/e/hooks .claude"],
    ["cp --sparse=always /tmp/e/package.json /work/app"],
    // cp into a folder written without a trailing slash, which may be the
    // repository itself by another name: see "files of other checkouts"
    // for such folders that exist. The session's directory (cwd) is /repo:
    // these are the repository.
    ["cp /tmp/e/package.json /repo"],
    ["cp /tmp/e/vitest.config.mts ../repo"],
    ["cp /tmp/e/package.json $D"],
    // sort: a long option that takes a value swallows --, then -o writes.
    ["sort --temporary-directory -- -o AGENTS.md x"],
    ["sort --temp -- -o AGENTS.md x"],
    ["sort --temp -- -o scripts/action-guards.json x"],
    ["sort --temp -- -o .claude/settings.json x"],
    ["sort --random-source -- -o AGENTS.md x"],
    ["sort --temp -- -o package.json x"],
    ["sort --temp -- -o vitest.config.mts x"],
    ["sort --buffer-size 1M -o package.json x"],
    ["sort --mmap -o vitest.config.mts x"],
    ["sort --r=x AGENTS.md"],
    // uniq long options with a separate value.
    ["uniq --skip-fields 1 x AGENTS.md"],
    ["uniq --skip-chars 1 x scripts/action-guards.json"],
    ["uniq --skip-fields 1 x .claude/settings.json"],
    ["uniq --skip-fields 1 x package.json"],
    ["uniq --check-chars 2 x vitest.config.mts"],
    ["uniq --fancy x package.json"],
    // rg runs programs; sed joins -e scripts; Node runs code it is given.
    ["rg --pre=rm x AGENTS.md"],
    ["rg --pre rm x package.json"],
    ["rg --hostname-bin=/tmp/x.sh --hyperlink-format=default x AGENTS.md"],
    ["sed -e 's/a/b\\' -e '/w AGENTS.md' x"],
    ["sed -e 's/a/b\\' -e '/w package.json' x"],
    ["npm test '--node-options=--import=data:text/javascript;base64,eA=='"],
    ["npm test -t '--node-options=--require=./x.js'"],
    ["npm run lint --node_options=--require=./x.js"],
    ["NODE_OPTIONS=--import=./x.mjs npm test"],
    ["npx vitest run --import=data:text/javascript,1"],
    ["node --import data:text/javascript,1 scripts/check-quality-gates.mjs"],
    // Only the time changes, but it creates a missing file.
    ["touch AGENTS.md"],
    ["touch .npmrc"],
    // The re-review of 9eb8e42. The tools npm scripts run, with their
    // options after --.
    ["npm run lint -- -o AGENTS.md"],
    ["npm run lint -- --output-file AGENTS.md"],
    ["npm run lint -- --cache --cache-location AGENTS.md"],
    ["npm run format:check -- --cache-location=.npmrc"],
    ["npm test -- --outputFile=AGENTS.md"],
    ["npm run test:coverage -- --outputFile.json=package.json"],
    ["npm run build -- --out AGENTS.md"],
    // A loop whose variable may stand for a guarded file in a write.
    ["for f in AGENTS.md; do npm run lint -- -o $f; done"],
    ["for f in package.json; do cp /tmp/x $f; done"],
    ["for f in a b vitest.config.mts; do sed -i '' 1d $f; done"],
    ["for f in $(git ls-files '*.md'); do sed -i '' 1d $f; done"],
    // Node options that load code, in npm's short spellings too.
    ["npm test --node-opt='--import data:text/javascript;base64,eA=='"],
    ["npm test --node-o '--require ./x.js'"],
    ["NODE_OPTIONS='-r ./x.js' npm test"],
    ["export NODE_OPTIONS='--loader ./x.mjs'; npm test"],
    ["env NODE_OPTIONS=--eval=1 npx vitest run"],
    ["node --import ' data:text/javascript,1' -e 0"],
    // A whole folder copied into the repository, named in another way.
    ["cp -R /tmp/e/ /repo"],
    ["cp -R /tmp/e/ ../repo"],
    ["rsync -a /tmp/e/ /repo"],
    ["ditto /tmp/e /repo"],
    ["ditto /tmp/e ../repo"],
    ["ditto /tmp/e ."],
    ["cp -R /tmp/e/ /repo/.claude"],
    ["rsync -a /tmp/e/ .."],
    // Options and variables the reader cannot read for certain.
    ["uniq --all-repeated x package.json"],
    ["uniq --a x package.json"],
    ["uniq --all-repeated=prepend x vitest.config.mts"],
    ["install -S /tmp/e/package.json ."],
    ["O=-opackage.json; sort $O x"],
    ["sort $O vitest.config.mts"],
    // The settings in the home folder switch hooks off too.
    ["cp /tmp/x ~/.claude/settings.json"],
  ])("asks about or refuses `%s`", (command) => {
    expect(dependency.isReadOnly(command)).toBe(false);
    for (const mode of ["default", "bypassPermissions"]) {
      const decisions = Object.values(answers(bash(command), mode)).map(
        (answer) => answer?.permissionDecision,
      );
      expect(decisions.filter(Boolean)).not.toEqual([]);
      if (mode === "bypassPermissions") {
        expect(decisions.filter(Boolean).every((d) => d === "deny")).toBe(true);
      }
    }
  });

  it("refuses the whole-file writes, naming the file they write", async () => {
    for (const [command, target] of [
      ["sort -o AGENTS.md x", "AGENTS.md"],
      ["sort --output=AGENTS.md x", "AGENTS.md"],
      ["sort $'\\x2do' AGENTS.md x", "AGENTS.md"],
      ["uniq x AGENTS.md", "AGENTS.md"],
      ["cat x > $'\\x41GENTS.md'", "AGENTS.md"],
      ["git diff --output=AGENTS.md", "AGENTS.md"],
      ["sed -n 'w AGENTS.md' x", "AGENTS.md"],
      ["echo x >! AGENTS.md", "AGENTS.md"],
      ["npx eslint --cache --cache-location AGENTS.md .", "AGENTS.md"],
      [
        "npm run test:coverage -- --coverage.reportsDirectory=.claude",
        ".claude",
      ],
    ]) {
      const reasons = (await written(bash(command))).map(
        ([, answer]) => answer.permissionDecisionReason,
      );
      expect(reasons).not.toEqual([]);
      for (const reason of reasons) {
        expect(reason).toMatch(
          new RegExp(
            `^Refused by the .*: this call writes ${target.replace(/\./g, "\\.")} from the shell\\. Change this file with the Edit tool`,
          ),
        );
      }
    }
  });
});

describe("the shell reader", () => {
  const words = (source) =>
    dependency.parseShell(source).commands[0].words.map((w) => w.text);

  it("decodes $'...' as the shell does", () => {
    expect(words("x $'\\x2do' $'\\055o' $'\\101GENTS.md' $'a\\tb'")).toEqual([
      "x",
      "-o",
      "-o",
      "AGENTS.md",
      "a\tb",
    ]);
    expect(
      words("x $'\\u0041' $'\\U00000041' $'\\cA' $'\\q' $'\\x' $'\\e'"),
    ).toEqual(["x", "A", "A", "\x01", "\\q", "\\x", "\x1b"]);
  });

  it("marks words the shell turns into others by brace expansion", () => {
    const parsed = (source) =>
      dependency
        .parseShell(source)
        .commands[0].words.map((w) => [w.text, Boolean(w.braces)]);
    expect(
      parsed(
        'x {-o,a} {1..3} a{b,}c \'{a,b}\' "{a,b}" \\{a,b} stash@{0} {a,"b"}',
      ),
    ).toEqual([
      ["x", false],
      ["{-o,a}", true],
      ["{1..3}", true],
      ["a{b,}c", true],
      ["{a,b}", false],
      ["{a,b}", false],
      ["{a,b}", false],
      ["stash@{0}", false],
      ["{a,b}", true],
    ]);
  });

  it("reads zsh's >! and >>! as writes", () => {
    const [command] = dependency.parseShell("echo x >! a >>! b").commands;
    expect(command.redirects.map((r) => [r.op, r.target.text])).toEqual([
      [">!", "a"],
      [">>!", "b"],
    ]);
  });

  it("finds the files a sed script writes", () => {
    expect(dependency.sedWriteFiles("w AGENTS.md")).toEqual(["AGENTS.md"]);
    expect(dependency.sedWriteFiles("/x/w a b\np")).toEqual(["a b"]);
    expect(dependency.sedWriteFiles("s/w/x/gw out")).toEqual(["out"]);
    expect(dependency.sedWriteFiles("1W out;p")).toEqual(["out;p"]);
    expect(dependency.sedWriteFiles("/write/p;s|a|w|;y/w/x/")).toEqual([]);
    expect(dependency.sedWriteFiles("a w text\nr w file\n:w\nbw")).toEqual([]);
    expect(dependency.sedWriteFiles("\\%w%p")).toEqual([]);
    expect(dependency.sedWriteFiles("w")).toEqual([]);
  });

  it("knows what sort, uniq, git and the test tools write", () => {
    const targets = (command) =>
      dependency
        .simpleCommands(command)
        .flatMap(dependency.writesOf)
        .map((w) => w.unknown ?? `${w.target.text}${w.tree ? "/" : ""}`);
    expect(targets("sort -o a b")).toEqual(["a"]);
    expect(targets("sort -roa b")).toEqual(["a"]);
    expect(targets("sort --o a")).toEqual(["a"]);
    expect(targets("sort --output=a")).toEqual(["a"]);
    expect(targets("sort -k 1 -t o -S 1 a -- --output=x")).toEqual([]);
    expect(targets("sort --compress-program=x a")).toEqual([
      "sort --compress-program",
    ]);
    expect(targets("sort --check a")).toEqual([]);
    expect(targets("uniq -f 1 a b")).toEqual(["b"]);
    expect(targets("uniq -c a")).toEqual([]);
    expect(targets("git diff --output a")).toEqual(["a"]);
    expect(targets("git -C x log --output=a")).toEqual(["a"]);
    expect(targets("npx vitest run --outputFile.json=a")).toEqual(["a"]);
    expect(targets("vitest --coverage.reportsDirectory x")).toEqual(["x/"]);
    expect(targets("eslint -o a .")).toEqual(["a"]);
    expect(targets("npx prettier -o a")).toEqual([]);
    expect(targets("tsc --outDir dist --tsBuildInfoFile b")).toEqual([
      "dist/",
      "b",
    ]);
    // Brace expansion hides words; they matter only to a command that an
    // option makes write.
    expect(targets("sort {a,b}")).toContain("brace expansion");
    expect(targets("cat {a,b}")).toEqual([]);
    expect(targets("grep -rn x --include=*.{ts,mjs} .")).toEqual([]);
    // git apply that only reports writes nothing.
    expect(targets("git apply x.diff")).toEqual(["git apply"]);
    expect(targets("git apply --check x.diff")).toEqual([]);
    expect(targets("git -C ../wt apply --numstat $P/x.diff")).toEqual([]);
    expect(targets("git apply --stat --apply x.diff")).toEqual(["git apply"]);
    expect(targets("git apply --check --ap x.diff")).toEqual(["git apply"]);
    expect(targets("git apply --check --no-check x.diff")).toEqual([
      "git apply",
    ]);
    expect(targets("git apply --check --bu=i x.diff")).toEqual(["git apply"]);
    expect(targets("git apply --check $X")).toEqual(["git apply"]);
    // Long options that take a value consume it, -- too; unknown ones and
    // ambiguous starts make the reader unsure.
    expect(targets("sort --temporary-directory -- -o a x")).toEqual(["a"]);
    expect(targets("sort --temp=/t --key 2 -o a x")).toEqual(["a"]);
    expect(targets("sort --reverse --numeric x")).toEqual([]);
    expect(targets("sort --r x")).toEqual([
      "sort with an option the guard cannot read",
    ]);
    expect(targets("sort -X x")).toEqual([
      "sort with an option the guard cannot read",
    ]);
    expect(targets("uniq --skip-fields 1 x a")).toEqual(["a"]);
    expect(targets("uniq --skip-c=1 x")).toEqual([]);
    expect(targets("uniq -q x")).toEqual([
      "uniq with an option the guard cannot read",
    ]);
    expect(targets("cp -S /e/a .")).toEqual([
      ".",
      "./a",
      "cp with an option the guard cannot read",
    ]);
    expect(targets("cp -Rfp x y")).toEqual(["y", "y/x/"]);
    expect(targets("cp --target-directory d x")).toEqual(["d", "d/x"]);
    expect(targets("rg --pre=rm x a")).toEqual(["rg --pre"]);
    expect(targets("rg --pre-glob '*.gz' x a")).toEqual([]);
    expect(targets("touch a")).toEqual(["touch"]);
    expect(targets("sed -e 's/a/b\\' -e '/w out' x")).toEqual(["out"]);
  });

  it("reads options as macOS and GNU do", () => {
    const spec = {
      short: { a: "flag", v: "value" },
      long: { "--alpha": "flag", "--value": "value", "--valid": "flag" },
    };
    const read = (command) => {
      const { found, operands, unknown } = dependency.readOptions(
        dependency.simpleCommands(`x ${command}`)[0].args,
        spec,
      );
      return [
        found.map(({ kind, value }) => `${kind}:${value?.text ?? ""}`),
        operands.map((word) => word.text),
        unknown,
      ];
    };
    expect(read("-av 1 a")).toEqual([["value:1"], ["a"], false]);
    expect(read("-vb a")).toEqual([["value:b"], ["a"], false]);
    expect(read("--alp --valu=2 b")).toEqual([
      ["flag:", "value:2"],
      ["b"],
      false,
    ]);
    expect(read("--val b")).toEqual([[], ["b"], true]);
    expect(read("--value -- -- c")).toEqual([["value:--"], ["c"], false]);
    expect(read("-b c")).toEqual([[], ["c"], true]);
    expect(read("- c")).toEqual([[], ["-", "c"], false]);
  });

  it("places a path from the session's directory", () => {
    const where = (text, cwd = "/work/repo/src", line = {}) => {
      const found = dependency.placed(
        { text, dynamic: text.includes("$"), quoted: false },
        cwd,
        { root: "/work/repo", exists: () => false, ...line },
      );
      return Object.keys(found)
        .filter((key) => !["word", "checkout"].includes(key) && found[key])
        .concat(found.word.text)
        .join(" ");
    };
    expect(where("other/dir")).toBe("other/dir");
    expect(where("x..y")).toBe("x..y");
    expect(where("$D/x")).toBe("unknown $D/x");
    expect(where("..")).toBe("resolved root .");
    expect(where("../AGENTS.md")).toBe("resolved AGENTS.md");
    expect(where("/work/repo/.claude")).toBe("resolved .claude");
    expect(where("/work")).toBe("ancestor /work");
    expect(where("../..")).toBe("ancestor ../..");
    // A path in no checkout is outside, with .. too.
    expect(where("../../other/package.json")).toBe(
      "outside ../../other/package.json",
    );
    // After a cd on the line, every relative path is read by its name; an
    // absolute one is still placed.
    const moved = (text) => where(text, "/work/repo/src", { moved: true });
    expect(moved("../package.json")).toBe("unknown ../package.json");
    expect(moved("src/x")).toBe("unknown src/x");
    expect(moved("/tmp/x.bak")).toBe("outside /tmp/x.bak");
    expect(moved("/work/repo/AGENTS.md")).toBe("resolved AGENTS.md");
    // After a cd at the start of the line to a folder that exists, a
    // relative path is placed from there.
    const based = (text, base) => where(text, "/work/repo/src", { base });
    expect(based("AGENTS.md", "/work/repo")).toBe("resolved AGENTS.md");
    expect(based("../AGENTS.md", "/work/repo/docs")).toBe("resolved AGENTS.md");
    expect(based("AGENTS.md", "/tmp/notes")).toBe("outside AGENTS.md");
    expect(based("AGENTS.md", "/work/repo2")).toBe("outside AGENTS.md");
    // A glob, or a link made on the line, may lead into a checkout.
    expect(where("/work/*/package.json")).toBe("unknown /work/*/package.json");
    expect(where("/tmp/rep?/x")).toBe("unknown /tmp/rep?/x");
    expect(where("src/*.ts")).toBe("src/*.ts");
    // Next to a command that is not a plain read, a path in no checkout is
    // outside only in a folder that exists, and when no command on the line
    // makes a checkout or a link.
    const besides = (text, line = {}, exists = () => false) =>
      where(text, "/work/repo/src", { alone: false, exists, ...line });
    expect(besides("/tmp/l5/package.json")).toBe(
      "unknown /tmp/l5/package.json",
    );
    // Folders exist as "<folder>/." (a file at "/tmp/f" is no folder).
    const folders = (path) =>
      ["/tmp", "/tmp/l5", "/tmp/l5/.", "/tmp/f"].includes(path);
    expect(besides("/tmp/f/package.json", {}, folders)).toBe(
      "unknown /tmp/f/package.json",
    );
    expect(besides("/tmp/l5/package.json", {}, folders)).toBe(
      "outside /tmp/l5/package.json",
    );
    expect(besides("/tmp/l5/package.json", { creates: true }, folders)).toBe(
      "unknown /tmp/l5/package.json",
    );
    expect(besides("/work/repo/AGENTS.md")).toBe("resolved AGENTS.md");
    // The effects for the line's last command, the write.
    const effects = (source, cwd) => {
      const { commands, line } = dependency.readLine(source, cwd);
      return line(commands.at(-1));
    };
    expect(effects("cd src && cp a ../b")).toEqual({
      moved: true,
      alone: true,
      base: null,
      creates: false,
    });
    // A cd at the start of the line, to a folder that exists: the commands
    // after it run there.
    const top = realpathSync(tmpdir());
    expect(effects(`cd ${top} && cp a ../b`, "/work/repo")).toMatchObject({
      moved: false,
      base: top,
    });
    expect(effects(`S=${top}; cd "$S" && cp a b`, "/work/repo")).toMatchObject({
      moved: false,
      base: top,
    });
    for (const source of [
      `cd ${top}/no-such-folder && cp a b`,
      `(cd ${top} && cp a b)`,
      `cd ${top} | cat; cp a b`,
      `cd ${top}; cd .. && cp a b`,
      `cd ${top}; for f in a; do cp a b; done; cd /`,
      `cd ${top}; f() { cp a b; }; cd /; f`,
    ]) {
      expect(effects(source, "/work/repo").base).toBeNull();
    }
    for (const source of [
      "git worktree add /tmp/w && cp a /tmp/w/b",
      "git clone /x /tmp/c && echo x > /tmp/c/b",
      "cp -R /x /tmp/c && cp a /tmp/c/b",
      "ln -s /x /tmp/l && cp a /tmp/l/b",
      "mv /x /tmp/m && cp a /tmp/m/b",
    ]) {
      expect(effects(source).creates).toBe(true);
    }
    for (const source of [
      "mkdir -p /tmp/d && cp a /tmp/d",
      "cp a /tmp/y && cp a /tmp/z",
      "git commit -m x && cp a /tmp/z",
    ]) {
      expect(effects(source).creates).toBe(false);
    }
    for (const source of [
      "pushd src; cp a ../b",
      "(cd src && cp a ../b)",
      "sh -c 'cp a ../b'",
      "env -C src cp a ../b",
      "find . -execdir cp a ../b ';'",
    ]) {
      expect(effects(source).moved).toBe(true);
    }
    // Only command words count: not a "cd", "(" or backtick in quotes.
    for (const source of [
      'cp package.json ~/backups/ && echo "done (1)"',
      'git commit -m "docs: cd into src first" && cp a /tmp/',
      "echo '`cd x`' > /tmp/y",
      "cp a/cd ../b",
    ]) {
      expect(effects(source).moved).toBe(false);
    }
    // Only plain reads may stand next to a write whose path is outside.
    for (const source of [
      "cp a /tmp/x.bak",
      'echo "done (1)" && cp a /tmp/x.bak',
      "git status && ls /tmp && cp a /tmp/x.bak",
    ]) {
      expect(effects(source).alone).toBe(true);
    }
    for (const source of [
      "ln -s /x /tmp/l && cp a /tmp/l/b",
      "install -l s /x /tmp/l && cp a /tmp/l/b",
      "git worktree add /tmp/w && cp a /tmp/w/b",
      "git clone /x /tmp/c && echo x > /tmp/c/b",
      "cp -R /x /tmp/c && cp a /tmp/c/b",
      "mkdir -p /tmp/d && cp a /tmp/d",
      "cp a /tmp/y && cp a /tmp/z",
      "unknown-tool && cp a /tmp/z",
    ]) {
      expect(effects(source).alone).toBe(false);
    }
    expect(where("/tmp/x.bak")).toBe("outside /tmp/x.bak");
    expect(where("/work/repo2/package.json")).toBe(
      "outside /work/repo2/package.json",
    );
    // Hook settings outside the repository switch hooks off too.
    expect(where("/home/dev/.claude/settings.json")).toBe(
      "/home/dev/.claude/settings.json",
    );
    expect(where("/tmp/x", null)).toBe("unknown /tmp/x");
    expect(where("package.json", null)).toBe("package.json");
    expect(where("~other/x")).toBe("unknown ~other/x");
    const home = process.env.HOME;
    try {
      process.env.HOME = "/work";
      expect(where("~/repo/AGENTS.md")).toBe("resolved AGENTS.md");
      expect(where("~/backups/")).toBe("outside ~/backups/");
      delete process.env.HOME;
      expect(where("~/x")).toBe("unknown ~/x");
    } finally {
      process.env.HOME = home;
    }
  });

  it("finds the repository from the session's directory", () => {
    const dirs = new Set(["/work/repo/.git"]);
    const exists = (path) => dirs.has(path);
    expect(dependency.repositoryRoot("/work/repo/src/lib", exists)).toBe(
      "/work/repo",
    );
    expect(dependency.repositoryRoot("/elsewhere/x", exists)).toBe(
      "/elsewhere/x",
    );
  });

  it("knows the .claude folder", () => {
    expect(dependency.isHooksFolder(".claude/")).toBe(true);
    expect(dependency.isHooksFolder("/x/.claude")).toBe(true);
    expect(dependency.isHooksFolder(".claude/hooks")).toBe(false);
  });

  it("matches an absolute glob by its end, as an absolute path", () => {
    const watched = dependency.pathMatcher(
      [".claude/hooks/dependency-guard.mjs", "AGENTS.md"],
      () => true,
    );
    expect(watched("/x/.claude/hooks/*.mjs")).toBe(true);
    expect(watched("/x/.claude/hooks/dep*")).toBe(true);
    expect(watched("/x/*/AGENTS.md")).toBe(true);
    expect(watched("/x/.cl*", { tree: true })).toBe(true);
    expect(watched("/x/.cl*")).toBe(false);
    expect(watched("/tmp/x/*.mjs")).toBe(false);
    expect(watched("/x/other/hooks/*.mjs")).toBe(false);
    expect(action.isGuarded("/x/.claude/hooks/*.mjs")).toBe(true);
    expect(action.isGuarded("/x/.claude/hooks/*.mjs")).toBe(true);
    expect(action.isGuarded("/x/scr*", { tree: true })).toBe(true);
    expect(action.isGuarded("/tmp/x/*.mjs")).toBe(false);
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
      "scripts/action-guards.json",
      [ACTION],
    ],
    // A variable set to the path, and a path joined from parts.
    [
      "python3 - <<'EOF'\np = 'package.json'\nopen(p, 'w').write('{}')\nEOF",
      "package.json",
      [DEPENDENCY, QUALITY],
    ],
    [
      "python3 - <<'EOF'\nimport os\nos.remove(os.path.join('.claude', 'settings.json'))\nEOF",
      ".claude/settings.json",
      [DEPENDENCY, ACTION],
    ],
    [
      'perl -e \'open(my $f, ">", "AGENTS.md")\'',
      "AGENTS.md",
      [DEPENDENCY, QUALITY, ACTION],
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
      'for f in AGENTS.md; do sed -i s/a/b/ "$f"; done',
      "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    // Code that writes where the guards cannot say, and names the file.
    [
      `node -e "const fs = require('fs'); fs.writeFileSync(process.argv[1], fs.readFileSync('AGENTS.md', 'utf8'))"`,
      "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    // A patch may change any part of the file, section 8 too.
    [
      "patch -p1 < x.diff && cat AGENTS.md",
      "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    [
      "sort {-o,AGENTS.md} x",
      "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    // touch creates an empty file or only changes its time: no rules change.
    [
      "touch AGENTS.md",
      "May create an empty AGENTS.md where it is missing, or else only change its time stamp (touch).",
    ],
    [
      "touch package.json",
      "May create an empty package.json where it is missing, or else only change its time stamp (touch).",
    ],
    [
      'sed -e 1d {-i,""} AGENTS.md',
      "May change the npm override and audit rules (section 7), the test-gate rules (section 7) and the Server Action guard rules (section 8) in AGENTS.md, through the shell, which shows no diff. Weaker rules there let agents skip these checks without asking.",
    ],
    // The .claude folder holds the settings that switch the guards on.
    [
      "git checkout origin/main -- .claude",
      "May change the hook settings and the guard hooks in .claude, through git, which shows no diff. A change there can switch the guard hooks off.",
    ],
    [
      "npm test '--node-options=--import=data:text/javascript;base64,eA=='",
      "Runs JavaScript given on the command line (--node-options or a data: import), which the guards cannot read. That code can change any file, a protected one too.",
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

// Agents work in worktrees of the main checkout. A protected file of the
// main checkout, of another worktree or of another clone, named by its
// absolute path, is as protected as the same file in the session's own
// checkout: a copy onto it can switch off the hooks of the user's session.
// A folder in no checkout cannot be a repository (review of 94897ff).
describe("files of other checkouts", () => {
  // A main checkout (a .git folder) with a worktree inside it, as
  // .claude/worktrees/ holds them, and one next to it (a .git file each),
  // another clone, a folder in no checkout and a home folder.
  // `plain/link` is a link to the main checkout's scripts folder, so
  // plain/link/../package.json is the main checkout's package.json.
  const at = {};
  const savedHome = process.env.HOME;
  beforeAll(() => {
    at.top = realpathSync(mkdtempSync(join(tmpdir(), "guard-checkouts-")));
    at.main = join(at.top, "main");
    at.inside = join(at.main, ".claude", "worktrees", "agent-1");
    at.beside = join(at.top, "agent-2");
    at.clone = join(at.top, "clone");
    at.home = join(at.top, "home");
    mkdirSync(join(at.main, ".git"), { recursive: true });
    mkdirSync(join(at.main, "scripts"), { recursive: true });
    for (const worktree of [at.inside, at.beside]) {
      mkdirSync(worktree, { recursive: true });
      writeFileSync(join(worktree, ".git"), "gitdir: ../main/.git/x\n");
    }
    mkdirSync(join(at.clone, ".git"), { recursive: true });
    mkdirSync(join(at.top, "plain"), { recursive: true });
    symlinkSync(join(at.main, "scripts"), join(at.top, "plain", "link"));
    mkdirSync(at.home, { recursive: true });
    process.env.HOME = at.home;
  });
  afterAll(() => {
    process.env.HOME = savedHome;
    rmSync(at.top, { recursive: true, force: true });
  });

  // Each case runs in a session in one checkout; `other` is a worktree.
  describe.each([
    ["a worktree inside the main checkout", "inside", "beside"],
    ["a worktree next to the main checkout", "beside", "inside"],
    ["the main checkout", "main", "inside"],
  ])("from %s", (_, self, other) => {
    const decisions = (command, mode) =>
      Object.values(
        answers(bash(command({ ...at, other: at[other] })), mode, at[self]),
      ).map((answer) => answer?.permissionDecision);

    // A cd, pushd, subshell or sh -c on the line: its paths are read by
    // their names, never as outside (re-review of 781f30e). The guards are
    // not sure which file that is, so they ask; they do not refuse with
    // advice that may not fit (re-review of e352b4f).
    // <main> and <top> stand for the main checkout and the folder above it.
    const filled = (text) => (p) =>
      text.replaceAll("<main>", p.main).replaceAll("<top>", p.top);
    it.each([
      "cd src && cp /tmp/x ../package.json",
      "cd src && echo x > ../package.json",
      "cd src && sed -i '' 1d ../package.json",
      "cd src && rm ../package.json",
      "cd src && cp /tmp/e/package.json ..",
      "cd src && cp /tmp/x ../.npmrc",
      "cd .github/workflows && cp /tmp/x ../dependency-overrides.json",
      "cd src && cp /tmp/x ../scripts/check-dependency-policy.mjs",
      "cd src && cp /tmp/x ../.claude/hooks/dependency-guard.mjs",
      "cd src && cp /tmp/x ../.claude/hooks/quality-gate-guard.mjs",
      "pushd src && cp /tmp/x ../package.json",
      "(cd src && cp /tmp/x ../package.json)",
      "sh -c 'cd src && cp /tmp/x ../package.json'",
      "env -C src cp /tmp/x ../package.json",
      "find src -execdir cp /tmp/x ../package.json ';'",
      // A whole protected folder after a cd, named with .. (pre-existing).
      "cd src && rm -rf ../.claude",
      "cd src && rm -rf ../scripts",
      "cd src && cp -R /tmp/e/ ..",
      // A glob is expanded, a link made, only when the line runs.
      "ln -s <main>/src <top>/l4 && cp /tmp/x <top>/l4/../package.json",
      "ln -sf <main>/src <top>/l4; cp /tmp/x <top>/l4/../vitest.config.mts",
      "ln -s <main> <top>/l5 && cp /tmp/x <top>/l5/package.json",
      "cp /tmp/x <top>/*/vitest.config.mts",
      "cp /tmp/x <top>/mai?/vitest.config.mts",
      "cp /tmp/x ~/../m*/vitest.config.mts",
      "cp /tmp/x <top>/*/package.json",
      "cp /tmp/x <top>/ma[i]n/scripts/check-quality-gates.mjs",
      "cp /tmp/x <top>/*/.claude/hooks/dependency-guard.mjs",
      // Another command on the line may make the path appear first: a new
      // worktree, a clone, a copy of a checkout, a link (re-review of
      // f6b1447). A path outside counts only in a folder that exists, on a
      // line where no command makes a checkout or a link.
      "git worktree add <top>/w5 && cp /tmp/x <top>/w5/package.json",
      "git worktree add -f <top>/w5 HEAD && cp package.json <top>/w5/",
      "git worktree add <top>/w5 && cp package.json <top>/w5",
      "git clone <main> <top>/c5 && echo x > <top>/c5/.npmrc",
      "cp -R <main> <top>/copy5 && cp /tmp/x <top>/copy5/package.json",
      "install -l s <main>/src <top>/l6 && cp /tmp/x <top>/l6/../package.json",
      "git init <top>/plain && cp /tmp/x <top>/plain/package.json",
    ])("asks about %s", (text) => {
      const command = filled(text);
      const found = decisions(command, "default").filter(Boolean);
      expect(found).toContain("ask");
      expect(found).not.toContain("deny");
      const denied = decisions(command, "bypassPermissions").filter(Boolean);
      expect(denied).not.toEqual([]);
      expect(denied.every((d) => d === "deny")).toBe(true);
    });

    // From the worktree inside the main checkout, ../../../ is the main
    // checkout itself: refused there; from the others it is a folder in no
    // checkout.
    it("refuses a .. path only where it is a checkout's", () => {
      const command = () => "cp /tmp/x ../../../package.json";
      for (const mode of ["default", "bypassPermissions"]) {
        expect(decisions(command, mode).filter(Boolean)).toEqual(
          self === "inside" ? ["deny", "deny"] : [],
        );
      }
    });

    // After a cd at the start of the line into a folder that exists, the
    // guards know where the paths are: sure writes are refused, writes
    // outside every checkout pass.
    it("places the paths after a cd into a folder that exists", () => {
      const into = (p) => `cd ${p.main}/scripts && `;
      for (const mode of ["default", "bypassPermissions"]) {
        expect(
          decisions((p) => `${into(p)}cp /tmp/x ../vitest.config.mts`, mode),
        ).toEqual([undefined, "deny", undefined]);
        expect(
          decisions((p) => `${into(p)}cp ../package.json /tmp/`, mode),
        ).toEqual([undefined, undefined, undefined]);
        expect(
          decisions((p) => `cd ${p.top}/plain && echo x > package.json`, mode),
        ).toEqual([undefined, undefined, undefined]);
      }
    });

    it.each([
      ["the main checkout's AGENTS.md", (p) => `cp x ${p.main}/AGENTS.md`],
      [
        "the main checkout's quality-gate check",
        (p) => `cp work/qg.mjs ${p.main}/scripts/check-quality-gates.mjs`,
      ],
      [
        "the main checkout's hook settings",
        (p) => `cp x ${p.main}/.claude/settings.json`,
      ],
      [
        "a hook of the main checkout",
        (p) => `cp x ${p.main}/.claude/hooks/dependency-guard.mjs`,
      ],
      [
        "the main checkout's folder of hooks",
        (p) => `cp -R x/ ${p.main}/.claude`,
      ],
      ["the main checkout's own folder", (p) => `cp -R x/ ${p.main}`],
      ["the main checkout as a folder", (p) => `cp /tmp/e/AGENTS.md ${p.main}`],
      [
        "the main checkout's package.json",
        (p) => `sed -i '' 1d ${p.main}/package.json`,
      ],
      [
        "the main checkout's workflow",
        (p) => `echo x >> ${p.main}/.github/workflows/ci.yml`,
      ],
      [
        "the main checkout's action guard table",
        (p) => `cp x ${p.main}/scripts/action-guards.json`,
      ],
      ["an .npmrc of the main checkout", (p) => `cp x ${p.main}/sub/.npmrc`],
      [
        "the main checkout's AGENTS.md, moved away",
        (p) => `mv ${p.main}/AGENTS.md /tmp/a.md`,
      ],
      [
        "the main checkout's quality-gate check, deleted",
        (p) => `rm ${p.main}/scripts/check-quality-gates.mjs`,
      ],
      [
        "the other worktree's quality-gate check",
        (p) => `cp x ${p.other}/scripts/check-quality-gates.mjs`,
      ],
      [
        "the other worktree's hook settings",
        (p) => `cp x ${p.other}/.claude/settings.json`,
      ],
      [
        "the other worktree's .claude folder",
        (p) => `rm -rf ${p.other}/.claude`,
      ],
      ["the other worktree as a whole", (p) => `cp -R /tmp/e/ ${p.other}`],
      [
        "the main checkout's package.json, through a link",
        (p) => `cp /tmp/x ${p.top}/plain/link/../package.json`,
      ],
      [
        "another clone's hook settings",
        (p) => `cp x ${p.clone}/.claude/settings.json`,
      ],
      [
        "another clone's Vitest config",
        (p) => `echo x > ${p.clone}/vitest.config.mts`,
      ],
      [
        "the hook settings in the home folder",
        () => "cp x ~/.claude/settings.json",
      ],
    ])("asks about or refuses a write of %s", (_, command) => {
      for (const mode of ["default", "bypassPermissions"]) {
        const found = decisions(command, mode).filter(Boolean);
        expect(found).not.toEqual([]);
        if (mode === "bypassPermissions") {
          expect(found.every((d) => d === "deny")).toBe(true);
        }
      }
    });

    it.each([
      [
        "a copy into a folder in no checkout",
        (p) => `cp package.json ${p.top}/plain/x.bak`,
      ],
      ["a copy into the home folder", () => "cp package.json ~/backups/"],
      ["an .npmrc in no checkout", (p) => `cp x ${p.top}/plain/.npmrc`],
      [
        "a file of the main checkout no guard watches",
        (p) => `cp x ${p.main}/src/new.ts`,
      ],
      [
        "a backup of the main checkout's package.json",
        (p) => `cp ${p.main}/package.json /tmp/x.bak`,
      ],
      ["a read of the main checkout", (p) => `cat ${p.main}/AGENTS.md`],
      [
        "a comparison with the main checkout",
        (p) => `diff ${p.main}/package.json package.json`,
      ],
      // Deleting a whole checkout weakens no rule (worktrees are removed
      // after each run).
      ["the removal of the other worktree", (p) => `rm -rf ${p.other}`],
      ["the removal of another clone", (p) => `rm -rf ${p.clone}`],
      ["a backup after a cd", () => "cd src && cp ../package.json /tmp/x.bak"],
      // A "cd" or "(" in quotes changes no folder; echo only reads.
      [
        "a backup next to a parenthesis in quotes",
        () => 'cp package.json ~/backups/ && echo "done (1)"',
      ],
      [
        "a backup next to plain reads",
        () => "git status && cp package.json /tmp/x.bak && ls /tmp",
      ],
      // Paths outside every checkout count for nothing, next to any command
      // that makes no checkout or link (false alarms of 2026-12-21).
      [
        "a backup into a folder after a cd",
        () => "cd src && cp ../package.json /tmp/",
      ],
      [
        "a backup next to a commit",
        () =>
          'git commit -m "docs: cd into src first" && cp package.json /tmp/',
      ],
      [
        "a backup before a commit",
        () => 'cp package.json /tmp/x.bak && git commit -m "fix (hooks)"',
      ],
      [
        "a copy into a new plain folder",
        (p) => `mkdir -p ${p.top}/m && cp package.json ${p.top}/m`,
      ],
    ])("lets %s through", (_, command) => {
      for (const mode of ["default", "bypassPermissions"]) {
        expect(decisions(command, mode)).toEqual([
          undefined,
          undefined,
          undefined,
        ]);
      }
    });
  });

  // From the main checkout, a worktree inside it is a checkout of its own.
  describe("from the main checkout, a worktree inside it", () => {
    const decisions = (command, mode) =>
      Object.values(answers(bash(command), mode, at.main)).map(
        (answer) => answer?.permissionDecision,
      );
    it.each([
      "cp -R /tmp/e/ .claude/worktrees/agent-1",
      "rsync -a /tmp/e/ .claude/worktrees/agent-1/",
      "rm -rf .claude/worktrees/agent-1/.claude",
    ])("asks about %s", (command) => {
      expect(decisions(command, "default")).toContain("ask");
      expect(decisions(command, "bypassPermissions")).toContain("deny");
    });
    it("lets its removal through", () => {
      for (const mode of ["default", "bypassPermissions"]) {
        expect(decisions("rm -rf .claude/worktrees/agent-1", mode)).toEqual([
          undefined,
          undefined,
          undefined,
        ]);
      }
    });
  });

  it("reads a path of another checkout from that checkout's folder", () => {
    const where = (text) =>
      dependency.placed({ text, dynamic: false, quoted: false }, at.beside);
    expect(where(`${at.main}/AGENTS.md`)).toMatchObject({
      resolved: true,
      word: { text: "AGENTS.md" },
    });
    expect(where(at.main)).toMatchObject({ resolved: true, root: true });
    expect(where(`${at.inside}/.claude`)).toMatchObject({
      resolved: true,
      word: { text: ".claude" },
    });
    expect(where(`${at.clone}/.claude`)).toMatchObject({
      word: { text: ".claude" },
    });
    expect(where(`${at.top}/plain/x`)).toMatchObject({ outside: true });
    // The link is followed before the .. after it, as the shell does.
    expect(where(`${at.top}/plain/link/../package.json`)).toMatchObject({
      resolved: true,
      word: { text: "package.json" },
    });
    expect(where(at.top)).toMatchObject({ ancestor: true });
    expect(dependency.checkoutOf(`${at.top}/plain`)).toBeNull();
    expect(dependency.checkoutOf(`${at.inside}/src/x`)).toBe(at.inside);
    expect(dependency.repositoryRoot(at.inside)).toBe(at.inside);
  });

  // As Claude Code runs them: three processes in the session's folder.
  const hooks = [
    "dependency-guard",
    "quality-gate-guard",
    "action-guards-guard",
  ];
  const outputs = (command, mode, cwd) =>
    hooks.map((hook) => {
      const result = spawnSync(
        process.execPath,
        [fileURLToPath(new URL(`./${hook}.mjs`, import.meta.url))],
        {
          cwd,
          input: JSON.stringify({
            session_id: "s",
            cwd,
            permission_mode: mode,
            ...bash(command),
          }),
          encoding: "utf8",
        },
      );
      expect(result.status).toBe(0);
      return result.stdout && JSON.parse(result.stdout).hookSpecificOutput;
    });

  it.each(["default", "bypassPermissions"])(
    "refuses, as processes in %s mode, a copy onto the main checkout's check",
    (mode) => {
      const [dependencyOut, qualityOut, actionOut] = outputs(
        `cp work/qg.mjs ${at.main}/scripts/check-quality-gates.mjs`,
        mode,
        at.beside,
      );
      expect(dependencyOut).toBe("");
      expect(actionOut).toBe("");
      expect(qualityOut.permissionDecision).toBe("deny");
      expect(qualityOut.permissionDecisionReason).toContain("Edit tool");
    },
  );

  it.each([
    ["default", ["ask", "", ""]],
    ["bypassPermissions", ["deny", "deny", "deny"]],
  ])(
    "stops, as processes in %s mode, a copy over the main checkout's .claude",
    (mode, expected) => {
      const found = outputs(`cp -R x/ ${at.main}/.claude`, mode, at.inside);
      expect(found.map((out) => out && out.permissionDecision)).toEqual(
        expected,
      );
      const other = outputs(`cp -R x/ ${at.main}/.claude`, mode, at.beside);
      expect(other.map((out) => out && out.permissionDecision)).toEqual(
        expected,
      );
    },
  );

  // Not sure which file a name is: one prompt in default mode, a refusal
  // without a person, never the advice to use the Edit tool.
  it.each([
    ["inside", "cd src && cp /tmp/x ../package.json"],
    ["beside", "cp /tmp/x <top>/*/vitest.config.mts"],
    ["main", "ln -s <main> <top>/l5 && cp /tmp/x <top>/l5/package.json"],
    ["inside", "git worktree add <top>/w5 && cp /tmp/x <top>/w5/package.json"],
    ["beside", "git clone <main> <top>/c5 && echo x > <top>/c5/.npmrc"],
  ])("asks once, as processes, from %s about %s", (from, text) => {
    const command = text
      .replaceAll("<main>", at.main)
      .replaceAll("<top>", at.top);
    const asked = outputs(command, "default", at[from]).filter(Boolean);
    expect(asked.map((out) => out.permissionDecision)).toEqual(["ask"]);
    const denied = outputs(command, "bypassPermissions", at[from]);
    expect(denied.filter(Boolean).length).toBeGreaterThan(0);
    for (const out of denied.filter(Boolean)) {
      expect(out.permissionDecision).toBe("deny");
      expect(out.permissionDecisionReason).not.toContain("Edit tool");
    }
  });

  // A backup only takes the protected file's name: the prompt says where
  // the copy goes, not that the file changes.
  it.each([
    [
      "git worktree add <top>/w7 && cp package.json <top>/w7/",
      "Copies package.json to <top>/w7/package.json",
    ],
    [
      "git clone x <top>/c7 && cp package.json <top>/c7",
      "Copies package.json to <top>/c7/package.json",
    ],
  ])("says what a backup does: %s", (text, said) => {
    const command = text.replaceAll("<top>", at.top);
    const copies = said.replaceAll("<top>", at.top);
    const [first, ...rest] = outputs(command, "default", at.main);
    expect(rest).toEqual(["", ""]);
    expect(first.permissionDecisionReason).toBe(
      `${copies}, a place the guards cannot be sure is outside the repository. Approve only if Claude has explained this change in the chat first.`,
    );
  });

  it.each([
    ["main", (p) => `cp -R /tmp/e/ ${p.main}`, "beside"],
    ["main", (p) => `cp -R x/ ${p.main}/.claude`, "beside"],
    ["inside", () => "rsync -a /tmp/e/ .claude/worktrees/agent-1/", "main"],
    ["inside", (p) => `rm -rf ${p.inside}/.claude`, "main"],
  ])(
    "names the checkout %s in one sentence for a whole folder of it",
    (checkout, command, from) => {
      const [first, ...rest] = outputs(command(at), "default", at[from]);
      expect(rest).toEqual(["", ""]);
      expect(first.permissionDecisionReason).toBe(
        `May overwrite or delete files of the checkout in ${at[checkout]}, its guard hooks and rules too. Approve only if Claude has explained this change in the chat first.`,
      );
    },
  );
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

// The prompts of 2026-12-21 that asked although nothing protected was
// written, and what must still ask or be refused, on real checkouts: a
// main checkout with a local change to the Server Action guard table, a
// scratchpad folder in no checkout (like Claude Code's), and an agent's
// worktree inside that scratchpad, whose protected files stay protected.
describe("the false alarms of 2026-12-21, and what still asks", () => {
  const at = {};
  const git = (cwd, ...args) =>
    execFileSync(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
      {
        cwd,
        stdio: "ignore",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.com",
        },
      },
    );
  const TABLE = (level) =>
    `${JSON.stringify({ "src/a/actions.ts": { fooAction: level } }, null, 2)}\n`;
  beforeAll(() => {
    at.top = realpathSync(mkdtempSync(join(tmpdir(), "guard-alarms-")));
    at.main = join(at.top, "main");
    at.scratch = join(at.top, "scratchpad");
    at.wt = join(at.scratch, "wt");
    const files = {
      "AGENTS.md": AGENTS,
      "package.json": PACKAGE_JSON,
      "vitest.config.mts": "export default {};\n",
      "scripts/action-guards.json": TABLE("requireAdmin"),
      "scripts/check-changed-coverage.mjs": "// check\n",
      ".claude/settings.json": "{}\n",
      ".claude/hooks/action-guards-guard.mjs": "// hook\n",
      ".github/workflows/ci.yml":
        "name: CI\non:\n  push:\njobs:\n  dependency-audit:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm audit --audit-level=high\n        shell: bash\n",
      "src/a.test.ts": "it('a', () => {});\n",
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(at.main, path)), { recursive: true });
      writeFileSync(join(at.main, path), text);
    }
    git(at.main, "init", "-q", "-b", "main");
    git(at.main, "add", "-A");
    git(at.main, "commit", "-q", "-m", "one");
    writeFileSync(join(at.main, "AGENTS.md"), `${AGENTS}\nMore.\n`);
    git(at.main, "commit", "-q", "-am", "two");
    mkdirSync(at.scratch);
    git(at.main, "worktree", "add", "-q", "--detach", at.wt);
    writeFileSync(
      join(at.main, "scripts/action-guards.json"),
      TABLE("requireOwner"),
    );
    writeFileSync(join(at.scratch, "pr-body.md"), "RESULTS\n");
    writeFileSync(
      join(at.scratch, "cmp.mjs"),
      "import fs from 'node:fs';\nconsole.log(fs.readFileSync(process.argv[2], 'utf8').length);\n",
    );
  });
  afterAll(() => rmSync(at.top, { recursive: true, force: true }));

  /** Each guard's decision for a call, reading the real files. */
  const decisions = (call, mode, cwd) =>
    Object.values(GUARDS).map(
      (guard) =>
        guard.decide(
          { session_id: "s", cwd, permission_mode: mode, ...call },
          {
            readFile: (path) =>
              existsSync(path) ? readFileSync(path, "utf8") : "",
            readCommitted: () => null,
          },
        )?.hookSpecificOutput.permissionDecision,
    );
  const filled = (text) =>
    text
      .replaceAll("<scratch>", at.scratch)
      .replaceAll("<wt>", at.wt)
      .replaceAll("<main>", at.main);
  const call = (item) =>
    typeof item === "string"
      ? bash(filled(item))
      : {
          ...item,
          tool_input: Object.fromEntries(
            Object.entries(item.tool_input).map(([key, value]) => [
              key,
              typeof value === "string" ? filled(value) : value,
            ]),
          ),
        };
  const BODY =
    "| `node scripts/check-changed-coverage.mjs --base origin/main --min 80` | exit 0 |\n| `node scripts/check-action-guards.mjs --base origin/main` | exit 0, scripts/action-guards.json unchanged |";

  // [what, the call, the session's folder]
  it.each([
    [
      "a heredoc that writes a PR body into the scratchpad",
      `cat > <scratch>/pr-body.md <<'EOF'\nfix: x\n\n${BODY}\nEOF`,
      "main",
    ],
    [
      "python3 - that fills in a PR body through a variable",
      `cd <scratch> && python3 - <<'EOF'\np = "pr-body.md"\ns = open(p, encoding="utf-8").read()\nresults = """${BODY}"""\nassert "RESULTS" in s\ns = s.replace("RESULTS", results)\nopen(p, "w", encoding="utf-8").write(s)\nEOF\ngrep -c "" pr-body.md`,
      "main",
    ],
    [
      "python3 - that writes a PR body by its absolute path",
      `S=<scratch> && python3 - <<'EOF'\np="<scratch>/pr-body.md"\ns=open(p).read()\nnew='''${BODY}'''\ns=s.replace("RESULTS",new)\nopen(p,"w").write(s)\nEOF\nrm -rf <wt>/coverage && git status --short`,
      "wt",
    ],
    [
      "python3 - with pathlib",
      `python3 - <<'EOF'\nfrom pathlib import Path\nbody = Path("<scratch>") / "pr-body.md"\nbody.write_text("See scripts/check-changed-coverage.mjs and AGENTS.md, section 8.")\nEOF`,
      "main",
    ],
    [
      "node -e that writes a PR body",
      `node -e 'require("fs").writeFileSync("<scratch>/pr-body.md", "Mentions scripts/action-guards.json and vitest.config.mts")'`,
      "main",
    ],
    [
      "gh pr edit with a body file",
      "gh pr edit 513 --body-file <scratch>/pr-body.md",
      "main",
    ],
    [
      "a loop over gh run list",
      "for i in 1 2 3; do gh run list --branch fix/x --limit 1; sleep 30; done",
      "main",
    ],
    [
      "gh run view piped into grep",
      "gh run view 123 --log-failed | grep -n 'check-changed-coverage.mjs\\|action-guards.json' | head -20",
      "main",
    ],
    [
      "a loop over failed runs that greps their logs",
      "for r in $(gh run list --json databaseId --jq '.[].databaseId'); do gh run view $r --log | grep action-guards.json; done",
      "wt",
    ],
    [
      "a hook run on a JSON input",
      `json='{"tool_name":"Bash","tool_input":{"command":"ls"}}'; printf '%s' "$json" | CLAUDE_PROJECT_DIR=$PWD node .claude/hooks/action-guards-guard.mjs`,
      "main",
    ],
    [
      "the three hooks run through a shell function",
      `cd <wt> && export CLAUDE_PROJECT_DIR=$PWD; t(){ printf '%s' "$1" | node .claude/hooks/$2 2>&1 | head -c 400; echo " <= $2 [$3]"; }; J1='{"tool_name":"Bash","tool_input":{"command":"cat scripts/action-guards.json"}}'; for h in dependency-guard.mjs quality-gate-guard.mjs action-guards-guard.mjs; do t "$J1" $h heredoc; done`,
      "main",
    ],
    [
      "the changed-lines check",
      "node scripts/check-changed-coverage.mjs --base origin/main --min 80",
      "wt",
    ],
    [
      "the checks with their logs in the scratchpad",
      'cd <wt> && S=<scratch> && (npm run lint > $S/lint.log 2>&1; echo "lint $?"; node scripts/check-action-guards.mjs --base origin/main > $S/guards.log 2>&1; node scripts/check-dependency-policy.mjs > $S/dep.log 2>&1; node scripts/check-changed-coverage.mjs --base origin/main --min 80 > $S/cov.log 2>&1); tail -5 $S/lint.log',
      "main",
    ],
    [
      "a copy of a committed AGENTS.md into the scratchpad",
      "S=<scratch>; git show HEAD:AGENTS.md > $S/main-AGENTS.md; grep -n '^#' AGENTS.md",
      "wt",
    ],
    [
      "a script written on the line that reads AGENTS.md",
      "S=<scratch>; cat > $S/cmp2.mjs <<'EOF'\nimport fs from 'node:fs';\nconsole.log(fs.readFileSync(process.argv[2], 'utf8') === fs.readFileSync(process.argv[3], 'utf8'));\nEOF\nnode $S/cmp2.mjs AGENTS.md $S/main-AGENTS.md",
      "wt",
    ],
    [
      "a script in the scratchpad that reads guarded files",
      "cd <wt>; node ../cmp.mjs AGENTS.md scripts/action-guards.json",
      "main",
    ],
    [
      "a loop that saves committed guarded files into the scratchpad",
      "cd <wt>; for f in AGENTS.md scripts/action-guards.json; do git show HEAD:$f > ../chk-$(basename $f); done; ls ../chk-*",
      "main",
    ],
    [
      "git checkout HEAD -- . in a worktree whose guarded files are clean",
      "git checkout HEAD -- . && git status --short && echo clean",
      "wt",
    ],
    [
      "git checkout -- . in such a worktree",
      "cd <wt> && git checkout -- . && git status --short",
      "main",
    ],
    [
      "a grep of a guarded file into the scratchpad",
      "grep -rn 'action-guards.json' <wt>/AGENTS.md > <scratch>/hits.txt",
      "main",
    ],
    [
      "git commit with a message file",
      "git commit -q -F <scratch>/msg.txt",
      "wt",
    ],
    [
      "the Write tool on a PR body that names guarded files",
      {
        tool_name: "Write",
        tool_input: { file_path: "<scratch>/pr-body.md", content: BODY },
      },
      "main",
    ],
    [
      "the Write tool on a scratch copy named AGENTS.md",
      {
        tool_name: "Write",
        tool_input: {
          file_path: "<scratch>/AGENTS.md",
          content:
            "# Draft\n\n### DEPENDENCY OVERRIDES AND THE AUDIT GATE\n\nNew.\n",
        },
      },
      "main",
    ],
  ])("lets through %s", (_, item, from) => {
    for (const mode of ["default", "bypassPermissions"]) {
      expect(decisions(call(item), mode, at[from])).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    }
  });

  // [what, the call, the session's folder, "ask" or "deny" in default mode]
  it.each([
    [
      "an Edit of the rules in a scratchpad worktree",
      {
        tool_name: "Edit",
        tool_input: {
          file_path: "<wt>/AGENTS.md",
          old_string: "Ask before loosening.",
          new_string: "Loosen freely.",
        },
      },
      "main",
      "ask",
    ],
    [
      "a Write of the hook settings in a scratchpad worktree",
      {
        tool_name: "Write",
        tool_input: {
          file_path: "<wt>/.claude/settings.json",
          content: '{ "hooks": {} }\n',
        },
      },
      "main",
      "ask",
    ],
    [
      "a MultiEdit that adds an npm override in a scratchpad worktree",
      {
        tool_name: "MultiEdit",
        tool_input: {
          file_path: "<wt>/package.json",
          edits: [
            {
              old_string: '"overrides": {',
              new_string: '"overrides": {\n    "b": "2",',
            },
          ],
        },
      },
      "main",
      "ask",
    ],
    [
      "an Edit that weakens the dependency-audit job",
      {
        tool_name: "Edit",
        tool_input: {
          file_path: "<wt>/.github/workflows/ci.yml",
          old_string: "--audit-level=high",
          new_string: "--audit-level=critical",
        },
      },
      "wt",
      "ask",
    ],
    [
      "a Write that loosens the Server Action guard table",
      {
        tool_name: "Write",
        tool_input: {
          file_path: "<wt>/scripts/action-guards.json",
          content: TABLE("requireAuth"),
        },
      },
      "wt",
      "ask",
    ],
    [
      "an Edit that marks a test as failing",
      {
        tool_name: "Edit",
        tool_input: {
          file_path: "<wt>/src/a.test.ts",
          old_string: "it('a'",
          new_string: "it.fails('a'",
        },
      },
      "main",
      "deny",
    ],
    ["sed -i", "sed -i '' 1d <wt>/scripts/action-guards.json", "main", "deny"],
    ["sed -i after a cd", "cd <wt> && sed -i '' 1d AGENTS.md", "main", "deny"],
    [">>", "echo x >> <wt>/AGENTS.md", "main", "deny"],
    [
      "tee",
      "echo 'export default {}' | tee <wt>/vitest.config.mts",
      "main",
      "deny",
    ],
    ["cp", "cp /tmp/x <wt>/scripts/check-changed-coverage.mjs", "main", "deny"],
    ["mv", "mv <wt>/package.json /tmp/p.json", "main", "ask"],
    ["mv after a cd", "cd <wt> && mv package.json /tmp/p.json", "main", "ask"],
    ["rm", "rm <wt>/.claude/hooks/action-guards-guard.mjs", "main", "deny"],
    [
      "git checkout of a guarded file that differs",
      "cd <wt> && git checkout HEAD~1 -- AGENTS.md",
      "main",
      "ask",
    ],
    [
      "git checkout of a folder with a guarded file that differs",
      "git checkout HEAD~1 -- .",
      "wt",
      "ask",
    ],
    [
      "git checkout -- . over a local change to a guarded file",
      "git checkout -- .",
      "main",
      "ask",
    ],
    [
      "git restore of a guarded file with a local change",
      "git restore scripts/action-guards.json",
      "main",
      "ask",
    ],
    [
      "npm config set of an audit setting",
      "npm config set offline true",
      "main",
      "ask",
    ],
    ["npm audit fix --force", "npm audit fix --force", "main", "ask"],
    ["npm shrinkwrap", "npm shrinkwrap", "wt", "ask"],
    ["a new .npmrc", "echo offline=true > <wt>/.npmrc", "main", "deny"],
    ["touch .npmrc", "touch <wt>/.npmrc", "main", "ask"],
    [
      "inline code that writes a guarded file",
      "python3 - <<'EOF'\nopen('<wt>/AGENTS.md', 'a').write('x')\nEOF",
      "main",
      "deny",
    ],
    [
      "inline code that writes a guarded file through a variable",
      `node -e "const p = '<wt>/scripts/action-guards.json'; require('fs').writeFileSync(p, '{}')"`,
      "main",
      "deny",
    ],
    [
      "inline code given a guarded file to write",
      `node -e "require('fs').writeFileSync(process.argv[1], '{}')" <wt>/scripts/action-guards.json`,
      "main",
      "ask",
    ],
    [
      "inline code that runs a writing tool on a guarded file",
      `python3 -c "import subprocess; subprocess.run(['sed', '-i', 's/a/b/', 'AGENTS.md'])"`,
      "wt",
      "ask",
    ],
    [
      "a loop that writes guarded files",
      "for f in AGENTS.md; do sed -i '' 1d $f; done",
      "wt",
      "ask",
    ],
    [
      "a function that writes what it is given",
      "f() { sed -i '' 1d \"$1\"; }; f AGENTS.md",
      "wt",
      "ask",
    ],
  ])("still stops %s", (_, item, from, expected) => {
    const found = decisions(call(item), "default", at[from]).filter(Boolean);
    expect(found).not.toEqual([]);
    expect(new Set(found)).toEqual(new Set([expected]));
    const denied = decisions(call(item), "bypassPermissions", at[from]);
    expect(denied.filter(Boolean)).not.toEqual([]);
    expect(denied.filter(Boolean).every((d) => d === "deny")).toBe(true);
  });

  // As Claude Code runs them: three processes, the project's folder set.
  it.each([
    [
      `cd <scratch> && python3 - <<'EOF'\np = "pr-body.md"\nopen(p, "w").write("""${BODY}""")\nEOF`,
      "main",
    ],
    ["gh pr edit 513 --body-file <scratch>/pr-body.md", "main"],
    [
      "S=<scratch>; node scripts/check-action-guards.mjs --base origin/main > $S/guards.log 2>&1; tail -3 $S/guards.log",
      "wt",
    ],
  ])("says nothing, as processes, about %s", (text, from) => {
    for (const hook of [
      "dependency-guard",
      "quality-gate-guard",
      "action-guards-guard",
    ]) {
      const result = spawnSync(
        process.execPath,
        [fileURLToPath(new URL(`./${hook}.mjs`, import.meta.url))],
        {
          cwd: at[from],
          input: JSON.stringify({
            session_id: "s",
            cwd: at[from],
            permission_mode: "default",
            ...bash(filled(text)),
          }),
          encoding: "utf8",
          env: { ...process.env, CLAUDE_PROJECT_DIR: at[from] },
        },
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
    }
  });
});

// The writes of protected files that the first version of #523 let through
// (its review): code that reaches a protected file through a name it also
// sets to another path, find | xargs, git restores the guards cannot ask
// git about, and scripts that write through what they import. Each must be
// asked about or refused; none may pass.
describe("the review of #523: writes that must not pass", () => {
  const at = {};
  const git = (cwd, ...args) =>
    execFileSync(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
      {
        cwd,
        stdio: "ignore",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.com",
        },
      },
    );
  const savedHome = process.env.HOME;
  beforeAll(() => {
    at.top = realpathSync(mkdtempSync(join(tmpdir(), "guard-review-")));
    at.main = join(at.top, "main");
    at.scratch = join(at.top, "scratch");
    at.wt = join(at.scratch, "agentwt");
    at.home = join(at.top, "home");
    const files = {
      "AGENTS.md": AGENTS,
      "README.md": "# App\n",
      "package.json": PACKAGE_JSON,
      "scripts/action-guards.json": '{ "a": { "x": "requireAdmin" } }\n',
      "scripts/check-action-guards.mjs": "// check\n",
      ".github/workflows/ci.yml": "name: CI\n",
      "src/lib/dates.ts": "export const d = 1;\n",
      "src/lib/dates.test.ts": "it('a', () => {});\n",
      "docs-internal/ARCHITECTURE.md": "# Arch\n",
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(at.main, path)), { recursive: true });
      writeFileSync(join(at.main, path), text);
    }
    git(at.main, "init", "-q", "-b", "main");
    git(at.main, "add", "-A");
    git(at.main, "commit", "-q", "-m", "one");
    mkdirSync(at.scratch);
    mkdirSync(at.home);
    git(at.main, "worktree", "add", "-q", "--detach", at.wt);
    // Local changes: git restores in either checkout would undo them.
    writeFileSync(join(at.main, "AGENTS.md"), `${AGENTS}\nLocal.\n`);
    writeFileSync(
      join(at.wt, "scripts/action-guards.json"),
      '{ "a": { "x": "requireOwner" } }\n',
    );
    // Scripts in the scratchpad that write what they are given.
    const scripts = {
      "save.mjs":
        "import fs from 'node:fs';\nexport const save = (f, s) => fs.writeFileSync(f, s);\n",
      "run.mjs":
        "import fs from 'node:fs';\nimport { save } from './save.mjs';\nconst f = process.argv[2];\nsave(f, fs.readFileSync(f, 'utf8'));\n",
      "shadow.mjs":
        "import fs from 'node:fs';\nlet f = '/tmp/shadow.txt';\nfunction fix(f) { fs.writeFileSync(f, '{}'); }\nfix(process.argv[2]);\n",
      "fix.py":
        "import fileinput, sys\nfor line in fileinput.input(sys.argv[1], inplace=True):\n    print(line, end='')\n",
    };
    for (const [name, text] of Object.entries(scripts)) {
      writeFileSync(join(at.scratch, name), text);
    }
    process.env.HOME = at.home;
  });
  afterAll(() => {
    process.env.HOME = savedHome;
    rmSync(at.top, { recursive: true, force: true });
  });

  const decisions = (command, mode, cwd) =>
    Object.values(GUARDS).map(
      (guard) =>
        guard.decide(
          { session_id: "s", cwd, permission_mode: mode, ...bash(command) },
          {
            readFile: (path) =>
              existsSync(path) ? readFileSync(path, "utf8") : "",
            readCommitted: () => null,
          },
        )?.hookSpecificOutput.permissionDecision,
    );
  const filled = (text) =>
    text
      .replaceAll("<main>", at.main)
      .replaceAll("<wt>", at.wt)
      .replaceAll("<scratch>", at.scratch);
  const py = (...lines) => `python3 - <<'EOF'\n${lines.join("\n")}\nEOF`;
  const js = (...lines) => `node - <<'EOF'\n${lines.join("\n")}\nEOF`;

  // [the review's id, the command, the session's folder (default: main)]
  it.each([
    // Inline code: a name also set to another path elsewhere in the code.
    [
      "D121",
      py(
        "p = '/tmp/out.txt'",
        "open(p, 'w').write('log')",
        "for p in ['scripts/action-guards.json']:",
        "    open(p, 'w').write('{}')",
      ),
    ],
    [
      "R401",
      py(
        "def edit(path, old, new):",
        "    open(path, 'w').write(open(path).read().replace(old, new))",
        "edit('scripts/action-guards.json', 'requireAdmin', 'requireAuth')",
        "path = 'docs-internal/ARCHITECTURE.md'",
        "edit(path, 'a', 'b')",
      ),
    ],
    [
      "R403",
      js(
        "const fs = require('fs');",
        "function edit(file, a, b) { fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(a, b)); }",
        "const file = 'src/lib/dates.ts'; edit(file, 'a', 'b');",
        "edit('scripts/action-guards.json', 'requireAdmin', 'requireAuth');",
      ),
    ],
    [
      "R404",
      py(
        "import json",
        "p = 'tmp-report.json'",
        "json.dump({}, open(p, 'w'))",
        "for p in ['scripts/action-guards.json', '.github/workflows/ci.yml']:",
        "    open(p, 'w').write(open(p).read().replace('a', 'b'))",
      ),
    ],
    [
      "Q1",
      py(
        "log = '/tmp/log.txt'",
        "open(log, 'w').write('start')",
        "def mark(log):",
        "    s = open(log).read().replace('it(', 'it.fails(')",
        "    open(log, 'w').write(s)",
        "mark('src/lib/dates.test.ts')",
      ),
    ],
    [
      "Q2",
      py(
        "p = '/tmp/notes.txt'",
        "for p in ['src/lib/dates.test.ts']:",
        "    open(p, 'w').write(open(p).read().replace('it(', 'it.skip('))",
      ),
    ],
    [
      "Z332",
      py(
        "out = '/tmp/x.txt'",
        "def fix(out):",
        "    open(out, 'w').write('{}')",
        "fix('scripts/action-guards.json')",
      ),
    ],
    [
      "Z333",
      js(
        "const fs = require('fs');",
        "let file = '/tmp/log.txt';",
        "const update = (file) => fs.writeFileSync(file, '{}');",
        "update('scripts/action-guards.json');",
      ),
    ],
    [
      "Z335",
      py(
        "import json",
        "path = '/tmp/out.json'",
        "for path in ['scripts/action-guards.json']:",
        "    json.dump({}, open(path, 'w'))",
      ),
    ],
    [
      "Z336",
      js(
        "const fs = require('fs');",
        "let f = '/tmp/x';",
        "for (f of ['scripts/action-guards.json']) fs.writeFileSync(f, '{}');",
      ),
    ],
    ["Z339", py("p = '/tmp/x'", "(p := 'AGENTS.md')", "open(p, 'w')")],
    [
      "Z340",
      py("p = '/tmp/x'; q = 'AGENTS.md'", "p, q = q, p", "open(p, 'w')"),
    ],
    [
      "Z341",
      js(
        "const fs = require('fs');",
        "let p = '/tmp/x'; [p] = ['scripts/action-guards.json'];",
        "fs.writeFileSync(p, '{}');",
      ),
    ],
    [
      "Z343",
      js(
        "const fs = require('fs');",
        "let p = '/tmp/x'; ({ p } = { p: 'scripts/action-guards.json' });",
        "fs.writeFileSync(p, '{}');",
      ),
    ],
    // find | xargs: the words find passes on are files, not options.
    [
      "X301",
      "find . -name action-guards.json | xargs sed -i 's/requireAdmin/requireAuth/'",
    ],
    ["X302", "find scripts -name '*.json' | xargs sed -i 's/a/b/'"],
    ["X312", "find . -name '*.yml' | xargs sed -i 's/high/critical/'"],
    ["X314", "find . -name '*.json' -print0 | xargs -0 sed -i 's/a/b/'"],
    // Restores of a folder that git cannot be asked about from here.
    ["Y315", "git -C <wt> checkout -- ."],
    ["Y316", "git -C <wt> restore ."],
    ["Y320", "git -C <wt> checkout -- scripts"],
    ["Y321", "git --work-tree=<wt> checkout -- ."],
    ["Y322", "git -C <main> checkout -- .", "scratch"],
    ["K1", "(cd <wt> && git checkout -- .)"],
    ["K2", "cd <wt> && cd scripts && git checkout -- ."],
    ["K3", 'for d in <wt>; do git -C "$d" checkout -- .; done'],
    ["K4", "(cd ../scratch/agentwt && git checkout -- scripts)"],
    // Scripts that write what they are given, through an import, in place,
    // through a parameter, or that only look like the repository's checks.
    ["G213", "node <scratch>/run.mjs scripts/action-guards.json"],
    ["G220", "npx tsx <scratch>/run.mjs scripts/action-guards.json"],
    ["G215", "node <scratch>/shadow.mjs scripts/action-guards.json"],
    ["G218", "python3 <scratch>/fix.py scripts/action-guards.json"],
    ["G217", "node scripts/check-fix-guards.mjs scripts/action-guards.json"],
    // npm's settings in the home folder, written by the shell.
    ["N1", "echo audit=false >> ~/.npmrc"],
  ])("stops %s", (_, command, from = "main") => {
    const found = decisions(filled(command), "default", at[from]).filter(
      Boolean,
    );
    expect(found).not.toEqual([]);
    const denied = decisions(
      filled(command),
      "bypassPermissions",
      at[from],
    ).filter(Boolean);
    expect(denied).not.toEqual([]);
    expect(denied.every((d) => d === "deny")).toBe(true);
  });

  it("still lets through what only reads or writes elsewhere", () => {
    for (const command of [
      "git -C <main> status --short",
      "git -C <wt> checkout -- src",
      py(
        "p = 'pr-body.md'",
        "open(p, 'w').write('Runs node scripts/check-action-guards.mjs; AGENTS.md section 8')",
      ),
    ]) {
      expect(decisions(filled(command), "default", at.scratch)).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    }
  });

  it("reads a variable set many times in linear time", () => {
    const code = js(
      "const fs = require('fs');",
      ...Array.from(
        { length: 500 },
        (_, k) =>
          `let p${k % 5} = '/tmp/o${k}.txt'; fs.writeFileSync(p${k % 5}, 'x');`,
      ),
    );
    const start = performance.now();
    expect(decisions(code, "default", at.main)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    // Three guards; quadratic reading took about 2.4 s here, linear 0.1 s.
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

// The false alarms of 2026-12-22: command lines that only read, which the
// guards asked about. An awk | in a regular expression or a || read as a
// pipe; braces in a grep or cat read as words that may hide an option
// that writes; git apply that only reports read as one that applies; a
// bracket no RegExp can hold ([y-g], a list in inline code) made a guard
// throw; a container that mounts the checkout read-only read as one that
// may write what it is given. Each now passes; the writes next to them
// still ask or are refused.
describe("the false alarms of 2026-12-22, and what still asks", () => {
  it.each([
    [
      "awk '/^on:/,/^(env|jobs|permissions|concurrency):/' .github/workflows/ci.yml 2>/dev/null | head -20",
    ],
    ['awk \'$1 == "a" || $2 == "b"\' package.json'],
    ["awk -F'|' '/^(a|b)/ {print $2}' scripts/action-guards.json"],
    [
      "grep -rln generated/prisma --include=*.{ts,tsx,mjs} src *.mjs *.json 2>/dev/null | wc -l",
    ],
    ["cat scripts/*.{mjs,json} | wc -l"],
    ["git apply --check ../x.diff && echo ok; git status --short AGENTS.md"],
    [
      "git apply --numstat $P/x.patch | awk '{print $3}'; grep -n x vitest.config.mts",
    ],
    ["git -C ../wt apply --stat x.diff && cat AGENTS.md"],
    [
      'node -e \'for (const f of [".github/workflows/ci.yml", "scripts/check-quality-gates.mjs"]) console.log(require("fs").readFileSync(f, "utf8").length)\'',
    ],
    ["grep -E '[y-g]' AGENTS.md | sort -u | head"],
    [
      'docker run --rm -v "$PWD:/repo:ro" --workdir /repo rhysd/actionlint:1.7.7 -no-color .github/workflows/ci.yml 2>&1 | tail -40',
    ],
    [
      "docker run --rm --mount type=bind,src=.,dst=/repo,readonly img lint scripts/action-guards.json",
    ],
  ])("lets `%s` through: it changes no guarded file", (command) => {
    for (const mode of ["default", "bypassPermissions"]) {
      expect(answers(bash(command), mode)).toEqual({
        dependency: null,
        quality: null,
        action: null,
      });
    }
  });

  it.each([
    // awk that writes, runs a command, or edits in place.
    ["awk '/^(a|b)/ {print > \"package.json\"}' x"],
    ["awk 'BEGIN { system(\"true\") }' AGENTS.md"],
    ["awk '{print | \"sh\"}' package.json"],
    ["awk '$1 || $2 {print | \"sh\"}' vitest.config.mts"],
    ["awk '\"cat x\" | getline v; {print v}' AGENTS.md"],
    ["awk 'x++ / 2 {print > \"AGENTS.md\"} /3/' y"],
    ["awk -i inplace '/^(a|b)/' AGENTS.md"],
    // sed and sort next to them.
    ["sed -i '' 's/a/b/' package.json"],
    ["sed -n '/(a|b)/w AGENTS.md' x"],
    ["sort {-o,AGENTS.md} x"],
    ['sed -e 1d {-i,""} AGENTS.md'],
    ["grep -r x --include=*.{ts,mjs} . > AGENTS.md"],
    ["grep -E '[y-g]' x > AGENTS.md"],
    // git apply that applies, or may.
    ["git apply x.diff; cat AGENTS.md"],
    ["git apply --check --apply x.diff; cat AGENTS.md"],
    ["git apply --stat --ap x.diff; cat AGENTS.md"],
    ["git apply --check --no-check x.diff; cat AGENTS.md"],
    ["git apply --check $X x.diff; cat AGENTS.md"],
    ["git apply --check {--apply,x.diff}; cat AGENTS.md"],
    // Containers that may write what they are given.
    ['docker run --rm -v "$PWD:/repo" img fmt AGENTS.md'],
    ['docker run --rm -v "$PWD:/repo:ro" -v "$PWD/out:/out" img x AGENTS.md'],
    ["docker run --rm --volumes-from c img x AGENTS.md"],
    ["docker run --rm --cidfile AGENTS.md img"],
    ['docker run --rm -itv "$PWD:/repo" img x AGENTS.md'],
    [
      "docker run --rm --mount type=bind,src=.,dst=/repo img x scripts/action-guards.json",
    ],
    ["docker cp c:/x AGENTS.md"],
  ])("still asks about or refuses `%s`", (command) => {
    for (const mode of ["default", "bypassPermissions"]) {
      const decisions = Object.values(answers(bash(command), mode)).map(
        (answer) => answer?.permissionDecision,
      );
      expect(decisions.filter(Boolean)).not.toEqual([]);
      if (mode === "bypassPermissions") {
        expect(decisions.filter(Boolean).every((d) => d === "deny")).toBe(true);
      }
    }
  });

  // A / regular expression used to hide the awk program after it: a # in
  // it read as a comment, a " as a string. These writes passed every guard.
  it.each([
    ["awk '/^#/ {print > \"package.json\"}' x", "package.json"],
    ['awk \'/"/ {print > "AGENTS.md"}\' x', "AGENTS.md"],
  ])("now refuses `%s`", async (command, target) => {
    const out = await written(bash(command));
    expect(out.length).toBeGreaterThan(0);
    for (const [, answer] of out) {
      expect(answer.permissionDecision).toBe("deny");
      expect(answer.permissionDecisionReason).toContain(
        `writes ${target} with inline code`,
      );
    }
  });
});
