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
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { LEVELS as CHECK_LEVELS } from "../../scripts/check-action-guards.mjs";
import {
  checkSteps,
  commandChange,
  contentAfter,
  decide,
  EditMismatch,
  entriesOf,
  findingOf,
  guardSection,
  isGuarded,
  LEVELS,
  lf,
  load,
  main,
  readCommitted,
  readCurrent,
  respond,
  SECTION_HEADING,
  SHARED,
  tableChanges,
} from "./action-guards-guard.mjs";
// The guard's shell reader, shared with the dependency guard.
import {
  getopt,
  parseShell,
  promptText,
  ShellSyntaxError,
  simpleCommands,
} from "./dependency-guard.mjs";

const HOOK = fileURLToPath(
  new URL("./action-guards-guard.mjs", import.meta.url),
);

// --- Fixtures: a small repository, held in memory -------------------------

const ROOT = "/repo";
const TABLE_PATH = "scripts/action-guards.json";
const APPROVAL = {
  from: "requireAdmin",
  reason: "Schulbegleiter must load this to fill in their own entries.",
  approvedBy: "@code-owner",
  approvedOn: "2026-12-18",
};
const TABLE = `${JSON.stringify(
  {
    "src/features/children/actions.ts": {
      deleteChildAction: "requireAdmin",
      listChildrenAction: { guard: "requireAuth", approval: APPROVAL },
      reportChildSickAction: "requireAuth",
    },
    "src/features/users/actions.ts": {
      promoteUserToOwnerAction: "requireOwner",
    },
  },
  null,
  2,
)}\n`;
const CI = `name: CI

on:
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: npm test

  lint-and-format:
    name: Lint, Format, and Build
    runs-on: ubuntu-latest

    steps:
      - name: Checkout repository
        uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - name: Run Linter
        run: npm run lint

      # Compares the table with the base.
      - name: Check that every Server Action starts with the sign-in or role check listed for it
        env:
          BASE: \${{ github.base_ref }}
        run: node scripts/check-action-guards.mjs --base "$BASE"

      - name: Build Application
        run: npm run build
`;
const AGENTS = `# Rules

## 6. AI OPERATIONAL RULES

Write tests.

${SECTION_HEADING}

A weaker entry needs a person's approval.

### Enforcement

The hook asks.

## 9. LATER

Something else.
`;
const FILES = {
  [`${ROOT}/${TABLE_PATH}`]: TABLE,
  [`${ROOT}/win/${TABLE_PATH}`]: TABLE.replaceAll("\n", "\r\n"),
  [`${ROOT}/.github/workflows/ci.yml`]: CI,
  [`${ROOT}/AGENTS.md`]: AGENTS,
  [`${ROOT}/.claude/settings.json`]: "{}\n",
  [`${ROOT}/.claude/hooks/action-guards-guard.mjs`]: "// guard\n",
  [`${ROOT}/scripts/check-action-guards.mjs`]: "// check\n",
  [`${ROOT}/src/lib/a.ts`]: "export const a = 1;\n",
};
const readFile = (path) => FILES[path] ?? "";

/**
 * The hook's answer to a call in a permission mode (default: "default").
 * `committed` is the table at HEAD (default: none, as in a new repository).
 */
const hook = (call, mode = "default", read = readFile, committed = null) =>
  decide(
    { session_id: "s", cwd: ROOT, permission_mode: mode, ...call },
    { readFile: read, readCommitted: () => committed },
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

/** An Edit of the table that replaces one line. */
const tableEdit = (from, to) => edit(TABLE_PATH, from, to);
/** A Write of the table with `patch` applied to the children's actions. */
const tableWrite = (patch) => {
  const table = JSON.parse(TABLE);
  Object.assign(table["src/features/children/actions.ts"], patch);
  return write(TABLE_PATH, JSON.stringify(table, null, 2));
};

/**
 * Asserts the call is asked about (default mode) and the reason names it;
 * `read` reads the files (default: the fixtures above).
 */
function expectAsked(call, what, read = readFile, committed = null) {
  const answer = hook(call, "default", read, committed)?.hookSpecificOutput;
  expect(answer).toMatchObject({
    hookEventName: "PreToolUse",
    permissionDecision: "ask",
  });
  expect(answer.additionalContext).toContain(`this call ${what}`);
  expect(answer.permissionDecisionReason).toMatch(
    /^[A-Z].*\. Approve only if Claude has explained this change in the chat first\.$/,
  );
  // ... and denied where no one would be asked.
  const denied = hook(
    call,
    "bypassPermissions",
    read,
    committed,
  )?.hookSpecificOutput;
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
    expect(hook(call, mode)?.hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `Refused by the Server Action guard hook (.claude/hooks/action-guards-guard.mjs): this call writes ${target} ${how}. Change this file with the Edit tool, so the developer sees a short, readable diff.`,
    });
  }
}

const expectAllowed = (call, read = readFile, committed = null) => {
  expect(hook(call, "default", read, committed)).toBeNull();
  expect(hook(call, "bypassPermissions", read, committed)).toBeNull();
};

// --- The decision ----------------------------------------------------------

describe("permission modes", () => {
  const call = tableEdit(
    '"deleteChildAction": "requireAdmin"',
    '"deleteChildAction": "requireAuth"',
  );

  it.each([["default"], ["plan"], ["auto"], [undefined]])(
    "asks the user in %s mode, in plain words with the risk",
    (mode) => {
      const answer = hook(call, mode);
      expect(Object.keys(answer)).toEqual(["hookSpecificOutput"]);
      expect(answer.hookSpecificOutput).toEqual({
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason:
          "Changes the guard of the Server Action `deleteChildAction` (requireAdmin to requireAuth) in scripts/action-guards.json. More people could then call the action, and it may read or change other people's data, including data about children. Approve only if Claude has explained this change in the chat first.",
        additionalContext:
          'The guard asked because this call loosens "deleteChildAction" under "src/features/children/actions.ts" from requireAdmin to requireAuth in scripts/action-guards.json. If you have not explained it in the chat yet, do it now: which action gets weaker, who can call it then, why, and the risks (AGENTS.md, section 8). Record only an approval the user gave, with their GitHub login.',
      });
    },
  );

  it.each([["acceptEdits"], ["bypassPermissions"], ["dontAsk"], ["unknown"]])(
    "refuses in %s mode, where no one would be asked",
    (mode) => {
      const answer = hook(call, mode).hookSpecificOutput;
      expect(Object.keys(answer)).toEqual([
        "hookEventName",
        "permissionDecision",
        "permissionDecisionReason",
      ]);
      expect(answer.permissionDecision).toBe("deny");
      expect(answer.permissionDecisionReason).toMatch(
        /^Blocked by the Server Action guard hook \(\.claude\/hooks\/action-guards-guard\.mjs\): this call loosens "deleteChildAction"/,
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

  it("says one finding as the dependency guard's promptText() does", () => {
    for (const each of [
      call,
      bash("git checkout -- scripts/action-guards.json"),
      bash("git stash pop && cat AGENTS.md"),
      bash("touch AGENTS.md"),
    ]) {
      const finding = findingOf(
        { ...each, cwd: ROOT, permission_mode: "default" },
        { readFile, readCommitted: () => null },
      );
      expect(
        respond("default", finding).hookSpecificOutput.permissionDecisionReason,
      ).toBe(promptText([finding]));
    }
  });

  it("names every action that gets weaker, and an approval record with its own risk", () => {
    expect(
      expectAsked(
        tableWrite({
          deleteChildAction: "requireAuth",
          listChildrenAction: { public: "the landing page needs it" },
        }),
        'loosens "deleteChildAction" under "src/features/children/actions.ts" from requireAdmin to requireAuth, loosens "listChildrenAction"',
      ),
    ).toMatch(
      /^Changes the guard of the Server Action `deleteChildAction` \(requireAdmin to requireAuth\) and the guard of the Server Action `listChildrenAction` \(requireAuth to public\) in scripts\/action-guards\.json\. More people/,
    );
  });
});

describe("the table", () => {
  it("ranks the entries as the check does", () => {
    expect(LEVELS).toEqual(CHECK_LEVELS);
  });

  it.each([
    ["requireAdmin", "requireAuth"],
    ["requireAuth", "public"],
  ])("asks before an entry is loosened from %s to %s", (from, to) => {
    const action =
      from === "requireAdmin" ? "deleteChildAction" : "reportChildSickAction";
    const value =
      to === "public" ? { public: "Sign-up, before there is an account." } : to;
    expectAsked(
      tableWrite({ [action]: value }),
      `loosens "${action}" under "src/features/children/actions.ts" from ${from} to ${to} in scripts/action-guards.json`,
    );
  });

  it("asks before requireOwner gets requireAdmin", () => {
    expectAsked(
      tableEdit(
        '"promoteUserToOwnerAction": "requireOwner"',
        '"promoteUserToOwnerAction": "requireAdmin"',
      ),
      'loosens "promoteUserToOwnerAction" under "src/features/users/actions.ts" from requireOwner to requireAdmin',
    );
  });

  it("asks before an approval record is added, and names both changes", () => {
    expectAsked(
      tableWrite({
        deleteChildAction: { guard: "requireAuth", approval: APPROVAL },
      }),
      'loosens "deleteChildAction" under "src/features/children/actions.ts" from requireAdmin to requireAuth, adds the approval record of "deleteChildAction" under "src/features/children/actions.ts" in scripts/action-guards.json',
    );
  });

  it("asks before an approval record is changed, even without a loosening", () => {
    expectAsked(
      tableEdit('"approvedBy": "@code-owner"', '"approvedBy": "@someone-else"'),
      'changes the approval record of "listChildrenAction" under "src/features/children/actions.ts" in scripts/action-guards.json',
    );
  });

  it("asks before an approval record is added to an entry that stays", () => {
    expectAsked(
      tableWrite({
        reportChildSickAction: { guard: "requireAuth", approval: APPROVAL },
      }),
      'adds the approval record of "reportChildSickAction"',
    );
  });

  it("asks before a new public action is added", () => {
    expectAsked(
      tableWrite({ signUpAction: { public: "Sign-up form." } }),
      'adds "signUpAction" under "src/features/children/actions.ts" as public',
    );
  });

  it("asks before an entry gets a value the guard cannot rank", () => {
    expectAsked(
      tableEdit('"requireOwner"', '"requireHauptadmin"'),
      'makes "promoteUserToOwnerAction" under "src/features/users/actions.ts" "requireHauptadmin", which the guard cannot rank',
    );
  });

  it("asks before an entry the guard cannot rank changes", () => {
    const read = (path) =>
      path.endsWith(TABLE_PATH)
        ? TABLE.replace('"requireOwner"', '"requireOwnr"')
        : readFile(path);
    expectAsked(
      tableEdit('"requireOwnr"', '"requireAuth"'),
      'changes "promoteUserToOwnerAction" under "src/features/users/actions.ts" from "requireOwnr", which the guard cannot rank',
      read,
    );
  });

  it("asks when the table would not be JSON, or not a table", () => {
    expectAsked(
      tableEdit('"deleteChildAction": "requireAdmin",', '"deleteChildAction"'),
      "edits scripts/action-guards.json into something the guard cannot read",
    );
    expectAsked(
      write(TABLE_PATH, "[]"),
      "edits scripts/action-guards.json into something the guard cannot read (the table is not an object)",
    );
    expectAsked(
      write(TABLE_PATH, '{ "src/a.ts": "requireAdmin" }'),
      'edits scripts/action-guards.json into something the guard cannot read ("src/a.ts" is not an object)',
    );
  });

  it("asks when MultiEdit loosens in a later edit", () => {
    expectAsked(
      multiEdit(TABLE_PATH, [
        {
          old_string: '"reportChildSickAction": "requireAuth"',
          new_string: '"reportChildSickAction": "requireAdmin"',
        },
        {
          old_string: '"deleteChildAction": "requireAdmin"',
          new_string: '"deleteChildAction": "requireAuth"',
        },
      ]),
      'loosens "deleteChildAction"',
    );
  });

  it("asks when replace_all loosens", () => {
    expectAsked(
      edit(TABLE_PATH, '"requireAdmin"', '"requireAuth"', {
        replace_all: true,
      }),
      'loosens "deleteChildAction"',
    );
  });

  it("asks when a new table brings a public action", () => {
    expectAsked(
      write(
        "new/scripts/action-guards.json",
        '{ "src/a.ts": { "a": { "public": "Sign-up." } } }',
      ),
      'adds "a" under "src/a.ts" as public',
    );
  });

  it("asks in a file with Windows line endings", () => {
    expectAsked(
      edit(
        `win/${TABLE_PATH}`,
        '"deleteChildAction": "requireAdmin",\r\n',
        '"deleteChildAction": "requireAuth",\r\n',
      ),
      'loosens "deleteChildAction"',
    );
  });

  it("asks when the text to replace is not in the table as the guard reads it", () => {
    expectAsked(
      tableEdit('"deleteChildAction": “requireAdmin”', '"x"'),
      "touches a guarded file, and the guard could not check it (the text to replace is not in the file as the guard reads it)",
    );
  });

  it("lets a stricter entry through", () => {
    expectAllowed(
      tableEdit(
        '"reportChildSickAction": "requireAuth"',
        '"reportChildSickAction": "requireAdmin"',
      ),
    );
    expectAllowed(
      tableEdit(
        '"deleteChildAction": "requireAdmin"',
        '"deleteChildAction": "requireOwner"',
      ),
    );
  });

  it("lets an approval record go with its loosening", () => {
    expectAllowed(tableWrite({ listChildrenAction: "requireAdmin" }));
  });

  it("lets a new action with a guard through, whatever the guard", () => {
    for (const guard of ["requireAuth", "requireAdmin", "requireOwner"]) {
      expectAllowed(tableWrite({ newAction: guard }));
    }
  });

  it("lets an entry be removed, and the table be reordered", () => {
    expectAllowed(tableEdit('    "deleteChildAction": "requireAdmin",\n', ""));
    const table = JSON.parse(TABLE);
    const reordered = Object.fromEntries(Object.entries(table).reverse());
    expectAllowed(write(TABLE_PATH, JSON.stringify(reordered)));
  });

  it("lets edits that change nothing through", () => {
    expectAllowed(write(TABLE_PATH, TABLE));
    expectAllowed(tableEdit("requireAdmin", "requireAdmin"));
  });

  it("reads the entries by module and action", () => {
    expect([...entriesOf(TABLE).entries()].slice(0, 2)).toEqual([
      [
        '"deleteChildAction" under "src/features/children/actions.ts"',
        {
          value: "requireAdmin",
          level: "requireAdmin",
          approval: undefined,
          action: "deleteChildAction",
        },
      ],
      [
        '"listChildrenAction" under "src/features/children/actions.ts"',
        {
          value: { guard: "requireAuth", approval: APPROVAL },
          level: "requireAuth",
          approval: APPROVAL,
          action: "listChildrenAction",
        },
      ],
    ]);
    expect(
      [
        "public",
        { guard: "public" },
        { guard: "requireAuth", public: "x" },
        { public: 1 },
        null,
        1,
      ].map(
        (value) =>
          entriesOf(JSON.stringify({ m: { a: value } })).get('"a" under "m"')
            .level,
      ),
    ).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("compares a new table with an empty one", () => {
    expect(tableChanges("{}", TABLE)).toEqual([
      'adds the approval record of "listChildrenAction" under "src/features/children/actions.ts"',
    ]);
  });
});

describe("possible renames in the table", () => {
  const CHILDREN = "src/features/children/actions.ts";
  /** An Edit that replaces deleteChildAction's line by `line`. */
  const replaceDelete = (line) =>
    tableEdit('"deleteChildAction": "requireAdmin",', line);

  it("asks before an admin action is replaced by a new requireAuth action, and refuses in bypass mode", () => {
    expectAsked(
      replaceDelete('"removeChildAction": "requireAuth",'),
      `adds "removeChildAction" under "${CHILDREN}" as requireAuth while "deleteChildAction" under "${CHILDREN}" (requireAdmin) is gone, possibly the same action renamed in scripts/action-guards.json`,
    );
  });

  it("asks when the new action comes with its record", () => {
    expectAsked(
      tableWrite({
        deleteChildAction: undefined,
        removeChildAction: {
          guard: "requireAuth",
          approval: { ...APPROVAL, renamedFrom: "deleteChildAction" },
        },
      }),
      `adds "removeChildAction" under "${CHILDREN}" as requireAuth while "deleteChildAction" under "${CHILDREN}" (requireAdmin) is gone, possibly the same action renamed, adds the approval record of "removeChildAction"`,
    );
  });

  it("asks before an admin action is replaced by a new public action", () => {
    expectAsked(
      tableWrite({
        deleteChildAction: undefined,
        signUpAction: { public: "Sign-up form." },
      }),
      `adds "signUpAction" under "${CHILDREN}" as public while "deleteChildAction" under "${CHILDREN}" (requireAdmin) is gone, possibly the same action renamed`,
    );
  });

  it("compares with the strictest entry gone", () => {
    expectAsked(
      write(
        TABLE_PATH,
        JSON.stringify({
          [CHILDREN]: { newAction: "requireAdmin" },
        }),
      ),
      `adds "newAction" under "${CHILDREN}" as requireAdmin while "promoteUserToOwnerAction" under "src/features/users/actions.ts" (requireOwner) is gone, possibly the same action renamed`,
    );
  });

  it("asks when the action went in an earlier edit since the last commit", () => {
    const withoutDelete = TABLE.replace(
      '    "deleteChildAction": "requireAdmin",\n',
      "",
    );
    const read = (path) =>
      path.endsWith(TABLE_PATH) ? withoutDelete : readFile(path);
    const call = tableEdit(
      '"reportChildSickAction": "requireAuth"',
      '"removeChildAction": "requireAuth",\n    "reportChildSickAction": "requireAuth"',
    );
    expectAsked(
      call,
      `adds "removeChildAction" under "${CHILDREN}" as requireAuth while "deleteChildAction" under "${CHILDREN}" (requireAdmin) is gone, possibly the same action renamed`,
      read,
      TABLE,
    );
    // Without the committed table, the guard cannot see that.
    expectAllowed(call, read, null);
    // Nor with one it cannot read.
    expectAllowed(call, read, "not json");
  });

  it("lets a new action at the level of the entry gone, or stricter, through", () => {
    expectAllowed(replaceDelete('"removeChildAction": "requireAdmin",'));
    expectAllowed(replaceDelete('"removeChildAction": "requireOwner",'));
    expectAllowed(
      tableEdit(
        '"reportChildSickAction": "requireAuth"',
        '"reportSickAction": "requireAuth"',
      ),
    );
  });

  it("reads the committed table with git, or nothing", () => {
    const table = fileURLToPath(
      new URL("../../scripts/action-guards.json", import.meta.url),
    );
    expect(readCommitted(table)).toContain('"deleteChildAction"');
    expect(readCommitted("/nowhere/scripts/action-guards.json")).toBeNull();
  });
});

describe("the enforcement", () => {
  it("asks before the guard, the check or the settings change", () => {
    expectAsked(
      edit(".claude/hooks/action-guards-guard.mjs", "// guard", "// off"),
      "changes the enforcement of the Server Action guard table (action-guards-guard.mjs)",
    );
    expectAsked(
      write("scripts/check-action-guards.mjs", "// gone\n"),
      "changes the enforcement of the Server Action guard table (check-action-guards.mjs)",
    );
    expectAsked(
      write(".claude/settings.json", '{ "hooks": {} }\n'),
      "changes .claude/settings.json, which can turn the Server Action guard hook off",
    );
    expectAsked(
      write(".claude/settings.local.json", "{}\n"),
      "changes .claude/settings.local.json",
    );
  });

  it("normalises Windows paths", () => {
    expectAsked(
      {
        tool_name: "Write",
        tool_input: {
          file_path: "C:\\repo\\scripts\\check-action-guards.mjs",
          content: "x",
        },
      },
      "changes the enforcement",
    );
  });

  describe("ci.yml", () => {
    const ciEdit = (from, to) => edit(".github/workflows/ci.yml", from, to);

    it.each([
      [
        "the step's command",
        'node scripts/check-action-guards.mjs --base "$BASE"',
        "node scripts/check-action-guards.mjs",
      ],
      ["the step's env", "BASE: ${{ github.base_ref }}", "BASE: HEAD"],
      ["the checkout's history", "fetch-depth: 0", "fetch-depth: 1"],
      [
        "the job's settings",
        "    runs-on: ubuntu-latest\n\n    steps:",
        "    runs-on: ubuntu-latest\n    continue-on-error: true\n\n    steps:",
      ],
      [
        "a step that disappears",
        "      - name: Check that every Server Action starts with the sign-in or role check listed for it\n",
        "      - name: Removed\n        if: false\n",
      ],
    ])("asks before %s changes", (_case, from, to) => {
      expectAsked(
        ciEdit(from, to),
        "changes how CI runs check-action-guards.mjs (the step, its job's settings or its checkout) in .github/workflows/ci.yml",
      );
    });

    it("asks before the step leaves ci.yml", () => {
      expectAsked(
        write(
          ".github/workflows/ci.yml",
          CI.replaceAll("check-action-guards", "check-other"),
        ),
        "changes how CI runs check-action-guards.mjs",
      );
    });

    it("lets the job's other steps, other jobs and comments change", () => {
      expectAllowed(
        ciEdit("run: npm run lint", "run: npm run lint -- --max-warnings 0"),
      );
      expectAllowed(ciEdit("run: npm test", "run: npm run test:coverage"));
      expectAllowed(
        ciEdit("# Compares the table with the base.", "# Compares it."),
      );
    });

    it("reads the job that runs the check without its other steps", () => {
      expect(checkSteps(CI)).toBe(
        [
          "  lint-and-format:",
          "    name: Lint, Format, and Build",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - name: Checkout repository",
          "        uses: actions/checkout@v7",
          "        with:",
          "          fetch-depth: 0",
          "      - name: Check that every Server Action starts with the sign-in or role check listed for it",
          "        env:",
          "          BASE: ${{ github.base_ref }}",
          '        run: node scripts/check-action-guards.mjs --base "$BASE"',
        ].join("\n"),
      );
      expect(checkSteps("on: push\n")).toBeNull();
    });
  });

  it("asks before section 8 of AGENTS.md changes, subsections included", () => {
    expectAsked(
      edit("AGENTS.md", "The hook asks.", "The hook may ask."),
      "changes section 8 of AGENTS.md (Server Action guards and loosening approvals)",
    );
    expectAsked(
      edit("AGENTS.md", `${SECTION_HEADING}\n`, ""),
      "changes section 8 of AGENTS.md",
    );
  });

  it("lets the other sections of AGENTS.md change", () => {
    expectAllowed(edit("AGENTS.md", "Write tests.", "Write good tests."));
    expectAllowed(edit("AGENTS.md", "Something else.", "Other things."));
    expect(guardSection("# Nothing\n")).toBeNull();
    expect(guardSection(AGENTS)).toBe(
      `${SECTION_HEADING}\n\nA weaker entry needs a person's approval.\n\n### Enforcement\n\nThe hook asks.\n`,
    );
  });

  it("lets other files and tools through", () => {
    expectAllowed(edit("src/lib/a.ts", "1", "2"));
    expectAllowed(write("scripts/action-guards.test.mjs", "x"));
    expectAllowed({
      tool_name: "Read",
      tool_input: { file_path: `${ROOT}/${TABLE_PATH}` },
    });
    expectAllowed({ tool_name: "Edit", tool_input: {} });
  });

  it("asks when it cannot read a guarded file, and lets other errors through", () => {
    const broken = () => {
      throw new Error("EACCES");
    };
    expectAsked(
      edit(TABLE_PATH, "a", "b"),
      "touches a guarded file, and the guard could not check it (EACCES)",
      broken,
    );
    expect(hook(edit("src/lib/a.ts", "1", "2"), "default", broken)).toBeNull();
  });
});

describe("Bash", () => {
  describe("ordinary work that only names a guarded file", () => {
    it.each([
      ["git commit -m 'feat: record approvals in scripts/action-guards.json'"],
      [
        "git commit -m \"$(cat <<'EOF'\nfeat: approvals next to scripts/action-guards.json\nEOF\n)\"",
      ],
      [
        "gh pr create --title x --body \"$(cat <<'EOF'\nChanges AGENTS.md and .claude/settings.json\nEOF\n)\"",
      ],
      ["cat scripts/action-guards.json | jq '.'"],
      ["sed -n '1,40p' AGENTS.md"],
      ["grep -n requireAuth scripts/action-guards.json > /tmp/out.txt"],
      ["git diff origin/main -- scripts/action-guards.json AGENTS.md"],
      [
        "git add scripts/action-guards.json .claude/settings.json && git commit -m x",
      ],
      ["git show origin/main:scripts/action-guards.json > /tmp/base.json"],
      [
        "node scripts/check-action-guards.mjs --base origin/main 2>&1 | tail -5",
      ],
      ["node .claude/hooks/action-guards-guard.mjs <<< '{}'"],
      [
        "npx vitest run scripts/check-action-guards.test.mjs .claude/hooks/action-guards-guard.test.mjs",
      ],
      ["npx prettier --write AGENTS.md scripts/action-guards.json"],
      ["npm run format && npm run lint"],
      ["git checkout refactor/action-guards"],
      ["git stash push -u -m wip-tag"],
      ["mkdir -p .claude/hooks && ls .claude/hooks"],
      ["cat > /tmp/notes.md <<EOF\nscripts/action-guards.json changed\nEOF"],
      ["cp -c -R ../other/node_modules ./node_modules"],
      ["rm -rf /tmp/scratch coverage"],
      [
        "python3 -c \"import json; print(json.load(open('scripts/action-guards.json')))\"",
      ],
      ["awk '{print $1}' AGENTS.md"],
      ["sh -c 'cat AGENTS.md'"],
      ['git apply "$PATCH" # scripts/action-guards.json'],
      [
        "cat > \"$S/pr.md\" <<'EOF'\nChanges scripts/action-guards.json and AGENTS.md\nEOF",
      ],
      ["echo 'unterminated"],
      [""],
      // The false alarms of 2026-12-22.
      ["git apply --check x.diff && cat scripts/action-guards.json"],
      ["grep -E '[y-g]' scripts/action-guards.json"],
      [
        'node -e \'for (const f of ["scripts/action-guards.json", "x-a"]) console.log(f)\'',
      ],
      [
        'docker run --rm -v "$PWD:/repo:ro" -w /repo rhysd/actionlint:1.7.7 .github/workflows/ci.yml',
      ],
      [
        "docker container run --rm --mount=type=bind,source=.,target=/r,ro img x AGENTS.md",
      ],
      ["docker run --rm -v/x:/y:z,ro img x AGENTS.md"],
    ])("lets %j through", (command) => {
      expectAllowed(bash(command));
    });

    it("lets a call without a command through", () => {
      expectAllowed({ tool_name: "Bash", tool_input: {} });
      expect(commandChange("")).toBeNull();
      expect(commandChange("rm AGENTS.md")).toMatchObject({
        decision: "deny",
        why: "writes AGENTS.md from the shell",
      });
    });
  });

  describe("writes to guarded files, however they are spelled", () => {
    // A command that writes a guarded file itself is refused: the change
    // belongs in an Edit, whose diff the user sees.
    it.each([
      ["echo '{}' > scripts/action-guards.json", "scripts/action-guards.json"],
      ["printf x >> AGENTS.md", "AGENTS.md"],
      ["cat > .claude/settings.json <<'EOF'\n{}\nEOF", ".claude/settings.json"],
      [
        "sed -i '' 's/requireAdmin/requireAuth/' scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      [
        "sed -i.bak s/a/b/ scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      [
        "jq '.x = 1' scripts/action-guards.json | sponge scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      [
        "cat /tmp/t.json | tee scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      [
        "cp /tmp/t.json scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      [
        "mv /tmp/t.json /repo/scripts/action-guards.json",
        "/repo/scripts/action-guards.json",
      ],
      ["rm scripts/check-action-guards.mjs", "scripts/check-action-guards.mjs"],
      ["rm -rf .claude", ".claude"],
      ["rsync -a /tmp/old/ scripts", "scripts"],
      [
        "dd if=/tmp/t.json of=scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      ["eval 'echo x > AGENTS.md'", "AGENTS.md"],
      ["sudo -u root tee AGENTS.md < /tmp/a", "AGENTS.md"],
      [
        "ls scripts/action-guards.json | xargs sed -i s/a/b/",
        "scripts/action-guards.json",
      ],
      [
        "find scripts -name action-guards.json -exec sed -i s/a/b/ {} +",
        "action-guards.json",
      ],
      ["awk -i inplace '{print}' AGENTS.md", "AGENTS.md"],
      ["yq -i '.jobs' .github/workflows/ci.yml", ".github/workflows/ci.yml"],
      ["cp /tmp/x scripts/action-guards.*", "scripts/action-guards.*"],
      [
        "patch scripts/action-guards.json < /tmp/x.diff",
        "scripts/action-guards.json",
      ],
      ["git show HEAD:AGENTS.md > AGENTS.md", "AGENTS.md"],
    ])("refuses %j", (command, target) => {
      expectRefused(bash(command), target);
    });

    // After a folder change on the line (cd, a shell) the name may be another
    // file: the guard asks, and refuses only what it is sure of.
    it.each([
      ["cd .claude && echo '{}' > settings.json", "settings.json"],
      [
        "cd scripts && perl -pi -e 's/a/b/' action-guards.json",
        "action-guards.json",
      ],
      [
        "bash -c 'echo x > scripts/action-guards.json'",
        "scripts/action-guards.json",
      ],
    ])("asks about %j", (command, target) => {
      expectAsked(bash(command), `may change ${target} from the shell`);
    });

    it.each([
      [
        "node -e \"require('fs').writeFileSync('scripts/action-guards.json', '{}')\"",
      ],
      [
        "python3 - <<'EOF'\nopen('scripts/action-guards.json', 'w').write('{}')\nEOF",
      ],
    ])("refuses inline code that writes a guarded file: %j", (command) => {
      expectRefused(
        bash(command),
        "scripts/action-guards.json",
        "with inline code",
      );
    });

    // A variable the line sets to plain text is that text.
    it.each([
      ['F=scripts/action-guards.json; echo x > "$F"'],
      ['F=scripts/action-guards.json; cp /tmp/x "$F"'],
      ['export F=scripts/action-guards.json; sed -i s/a/b/ "${F}"'],
    ])("refuses %j", (command) => {
      expectRefused(bash(command), "scripts/action-guards.json");
    });

    it("refuses an awk program that prints into a guarded file", () => {
      expectRefused(
        bash("awk '{print > \"AGENTS.md\"}' /tmp/a"),
        "AGENTS.md",
        "with inline code",
      );
    });

    // What git changes on the way, commands it does not know to only read,
    // and writes it cannot follow ask.
    it.each([
      [
        "git checkout origin/main -- scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      ["git checkout origin/main -- .", "."],
      ["git -C /repo restore --source=HEAD~3 scripts", "/repo/scripts"],
      [
        "git rm .claude/hooks/action-guards-guard.mjs",
        ".claude/hooks/action-guards-guard.mjs",
      ],
      ["git stash pop && git diff scripts/action-guards.json", "git stash"],
      [
        "python3 tools/rewrite.py scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      [
        "python3 -m tools.rewrite scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      ["npx tsx tools/rewrite.ts AGENTS.md", "AGENTS.md"],
      [
        "npx tsx -e \"require('fs').writeFileSync('AGENTS.md', '')\"",
        "AGENTS.md",
      ],
      [
        "bash tools/rewrite.sh scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
      ["find . -name '*.json' -delete", "."],
      // A value that expands at run time and only shows the file's name.
      ['F="${D}action-guards.json"; cp /tmp/x "$F"', "action-guards.json"],
      ['F="${D}AGENTS.md" sh -c \'cp /tmp/x "$F"\'', "AGENTS.md"],
      // A loop's variable, a function's argument.
      [
        'for f in a.json scripts/action-guards.json; do cp /tmp/x "$f"; done',
        "scripts/action-guards.json",
      ],
      [
        'w() { cp /tmp/x "$1"; }; w scripts/action-guards.json',
        "scripts/action-guards.json",
      ],
      [
        "patch -p1 <<'EOF'\n--- a/scripts/action-guards.json\nEOF",
        "action-guards.json",
      ],
      ["touch AGENTS.md", "AGENTS.md"],
      // git apply that applies, and containers that may write.
      [
        "git apply --stat --apply x.diff && cat scripts/action-guards.json",
        "git apply",
      ],
      [
        'docker run --rm -v "$PWD:/repo" img x scripts/action-guards.json',
        "scripts/action-guards.json",
      ],
      [
        'docker run --rm -v "$PWD:/r:ro" -v "$PWD/o:/o" img x AGENTS.md',
        "AGENTS.md",
      ],
      ["docker run --rm --volumes-from c img x AGENTS.md", "AGENTS.md"],
      ["docker run --rm --cidfile AGENTS.md img", "AGENTS.md"],
      ['docker run --rm -itv "$PWD:/r" img x AGENTS.md', "AGENTS.md"],
      [
        'docker run --rm -v "$PWD:/r:ro" -v /var/run/docker.sock:/var/run/docker.sock:ro img x AGENTS.md',
        "AGENTS.md",
      ],
      [
        "docker cp c:/x scripts/action-guards.json",
        "scripts/action-guards.json",
      ],
    ])("asks before %j", (command, target) => {
      expectAsked(
        bash(command),
        `may change ${target} from the shell, where the guard cannot see what changes`,
      );
    });

    it.each([
      [
        "git checkout origin/main -- scripts/action-guards.json",
        "May change the Server Action guards in scripts/action-guards.json, through git, which shows no diff. More people could then call the action, and it may read or change other people's data, including data about children.",
      ],
      [
        "git stash pop && git diff scripts/action-guards.json",
        "May change the Server Action guards in scripts/action-guards.json, through git, which shows no diff. More people could then call the action, and it may read or change other people's data, including data about children.",
      ],
      [
        'F="${D}action-guards.json"; cp /tmp/x "$F"',
        "May change the Server Action guards in action-guards.json, through the shell, which shows no diff. More people could then call the action, and it may read or change other people's data, including data about children.",
      ],
      [
        "git checkout origin/main -- .",
        "May change the Server Action guard files in this folder, through git, which shows no diff. A weaker Server Action guard lets more people call an action, which may reach data about children.",
      ],
      [
        "git checkout -- .github/workflows/ci.yml",
        "May change how CI runs the Server Action guard check in .github/workflows/ci.yml, through git, which shows no diff. Without that check, a weaker guard can merge unnoticed.",
      ],
      [
        "touch .claude/settings.json",
        "May create an empty .claude/settings.json where it is missing, or else only change its time stamp (touch).",
      ],
      [
        "git rm scripts/check-action-guards.mjs",
        "May change the Server Action guard check in scripts/check-action-guards.mjs, through git, which shows no diff. A weaker check lets a weaker guard merge unnoticed.",
      ],
      [
        "git rm .claude/hooks/action-guards-guard.mjs",
        "May change the Server Action guard hook in .claude/hooks/action-guards-guard.mjs, through git, which shows no diff. A weaker guard stops asking before such changes.",
      ],
    ])("says in plain words what %j may change", (command, text) => {
      expect(
        hook(bash(command))?.hookSpecificOutput.permissionDecisionReason,
      ).toBe(
        `${text} Approve only if Claude has explained this change in the chat first.`,
      );
    });

    it("asks when it cannot read a command that names a guarded file", () => {
      expectAsked(
        bash("echo 'x > scripts/action-guards.json"),
        "may change action-guards.json from the shell, where the guard cannot see what changes, and the guard could not read the command (unterminated ' quote)",
      );
    });
  });

  // A script given a guarded file passes when its code shows that it writes
  // none of what it is given; one the guard cannot read asks, as before.
  describe("scripts given a guarded file", () => {
    let top;
    const at = (cwd, command) =>
      decide(
        { session_id: "s", cwd, permission_mode: "default", ...bash(command) },
        { readFile, readCommitted: () => null },
      )?.hookSpecificOutput.permissionDecision;
    afterEach(() => top && rmSync(top, { recursive: true, force: true }));

    it("reads the code of the script", () => {
      top = mkdtempSync(join(tmpdir(), "scripts-"));
      writeFileSync(
        join(top, "reads.mjs"),
        "import fs from 'node:fs';\nconsole.log(fs.readFileSync(process.argv[2], 'utf8'));\n",
      );
      writeFileSync(
        join(top, "writes.mjs"),
        "import fs from 'node:fs';\nfs.writeFileSync(process.argv[2], '{}');\n",
      );
      writeFileSync(join(top, "big.py"), `# ${"x".repeat(300 * 1024)}\n`);
      const table = "scripts/action-guards.json";
      expect(at(ROOT, `node ${top}/reads.mjs ${table}`)).toBeUndefined();
      expect(at(ROOT, `cd ${top} && node reads.mjs /repo/${table}`)).toBe(
        undefined,
      );
      expect(at(ROOT, `node ${top}/writes.mjs ${table}`)).toBe("ask");
      expect(at(ROOT, `python3 ${top}/big.py ${table}`)).toBe("ask");
      expect(at(ROOT, `node ${top}/missing.mjs ${table}`)).toBe("ask");
      // After a cd the guard cannot follow, the script may be another.
      expect(at(ROOT, `cd x; cd ${top}; node reads.mjs ${table}`)).toBe("ask");
      expect(at(undefined, `node reads.mjs ${table}`)).toBe("ask");
      // Written by a heredoc on the same line.
      expect(
        at(
          ROOT,
          `cat > ${top}/new.mjs <<'EOF'\nconsole.log(process.argv[2]);\nEOF\nnode ${top}/new.mjs ${table}`,
        ),
      ).toBeUndefined();
      // The repository's own checks and hooks only read: those that exist
      // in a checkout, not a name alone (review of #523).
      const repo = join(top, "repo");
      mkdirSync(join(repo, ".git"), { recursive: true });
      mkdirSync(join(repo, "scripts"));
      mkdirSync(join(repo, ".claude", "hooks"), { recursive: true });
      writeFileSync(join(repo, "scripts", "check-x.mjs"), "save(x);\n");
      writeFileSync(
        join(repo, ".claude", "hooks", "x-guard.mjs"),
        "fs.writeFileSync(x);\n",
      );
      expect(at(repo, `node scripts/check-x.mjs ${table}`)).toBeUndefined();
      expect(
        at(repo, `node .claude/hooks/x-guard.mjs ${table}`),
      ).toBeUndefined();
      expect(at(repo, `node scripts/check-y.mjs ${table}`)).toBe("ask");
      expect(at(ROOT, `node scripts/check-action-guards.mjs ${table}`)).toBe(
        "ask",
      );
      // Code that may write through a call the reader does not know.
      for (const [name, code] of [
        [
          "helper.mjs",
          "import { save } from './save.mjs';\nsave(process.argv[2]);\n",
        ],
        ["dump.py", "import json, sys\njson.dump({}, open_for(sys.argv[1]))\n"],
        ["inplace.py", "import fileinput\nfileinput.input(inplace=True)\n"],
        [
          "shadow.mjs",
          "let f = '/tmp/x';\nfunction fix(f) { fs.writeFileSync(f, '{}'); }\n",
        ],
      ]) {
        writeFileSync(join(top, name), code);
        const run = name.endsWith(".py") ? "python3" : "node";
        expect(at(ROOT, `${run} ${top}/${name} ${table}`)).toBe("ask");
      }
      // A python module next to the script is local code too.
      writeFileSync(join(top, "helpers.py"), "def go(p): pass\n");
      writeFileSync(
        join(top, "uses.py"),
        "import sys, helpers\nhelpers.go(sys.argv[1])\n",
      );
      expect(at(ROOT, `python3 ${top}/uses.py ${table}`)).toBe("ask");
      writeFileSync(
        join(top, "reads.py"),
        "import sys\nprint(open(sys.argv[1]).read())\n",
      );
      expect(at(ROOT, `python3 ${top}/reads.py ${table}`)).toBeUndefined();
    });

    it("reads inline code that npx or deno runs", () => {
      expectAsked(
        bash(
          `npx tsx -e "require('fs').writeFileSync(process.argv[1], '')" AGENTS.md`,
        ),
        "may change AGENTS.md from the shell",
      );
      expectRefused(
        bash(`deno eval "Deno.writeTextFileSync('AGENTS.md', '')"`),
        "AGENTS.md",
        "with inline code",
      );
      expectAllowed(
        bash(
          `npx tsx -e "require('fs').writeFileSync('/tmp/x.md', 'AGENTS.md')"`,
        ),
      );
      expectAsked(
        bash(
          "npx tsx - AGENTS.md <<'EOF'\nrequire('fs').writeFileSync(process.argv[2], x)\nEOF",
        ),
        "may change AGENTS.md from the shell",
      );
    });
  });
});

describe("isGuarded", () => {
  it("matches the files by path, and distinct names anywhere", () => {
    expect(isGuarded("scripts/action-guards.json")).toBe(true);
    expect(isGuarded("./scripts//action-guards.json/")).toBe(true);
    expect(isGuarded("/elsewhere/scripts/action-guards.json")).toBe(true);
    expect(isGuarded("other/action-guards.json")).toBe(true);
    expect(isGuarded("/elsewhere/action-guards.json")).toBe(false);
    expect(isGuarded("settings.json")).toBe(true);
    expect(isGuarded("docs/settings.json")).toBe(false);
    expect(isGuarded("scripts/check-action-guards.test.mjs")).toBe(false);
  });

  it("matches the directories above them only for whole trees", () => {
    expect(isGuarded("scripts")).toBe(false);
    expect(isGuarded("scripts", { tree: true })).toBe(true);
    expect(isGuarded(".", { tree: true })).toBe(true);
    expect(isGuarded("/repo/.claude/hooks/", { tree: true })).toBe(true);
    expect(isGuarded("src", { tree: true })).toBe(false);
  });

  it("matches globs that could name a file", () => {
    expect(isGuarded("scripts/*.json")).toBe(true);
    expect(isGuarded("scripts/{a,action-guards}.json")).toBe(true);
    expect(isGuarded("scripts/[ab]ction-guards.json")).toBe(true);
    expect(isGuarded("scripts/[x.json")).toBe(false);
    expect(isGuarded("scripts/{x.json")).toBe(false);
    expect(isGuarded("src/*.ts")).toBe(false);
    expect(isGuarded("s*", { tree: true })).toBe(true);
    expect(isGuarded("**/AGENTS.md")).toBe(true);
    expect(isGuarded("**/action-guards.json")).toBe(true);
    expect(isGuarded("/x/**/src/*.ts")).toBe(false);
    expect(isGuarded("scri?ts/action-guards.json")).toBe(true);
  });

  // A bracket no RegExp can hold used to throw, and the guard then asked
  // about any line that named a guarded file (2026-12-22).
  it("reads a bracket no RegExp can hold as text", () => {
    expect(isGuarded("[y-g]")).toBe(false);
    expect(isGuarded("scripts/[y-g]ction-guards.json")).toBe(false);
    expect(
      isGuarded(
        'for (const f of [".github/workflows/ci.yml", "scripts/check-quality-gates.mjs"]) x',
      ),
    ).toBe(false);
    expect(isGuarded("scripts/[a-b]ction-guards.json")).toBe(true);
  });
});

// The shell reader comes from dependency-guard.mjs, loaded when the guard
// starts, so that a merge conflict in that file does not crash the guard.
describe("without the shell reader", () => {
  let dir;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "action-guards-guard-"));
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

  const broken = () => ({ guard: pathToFileURL(join(dir, "broken.mjs")) });

  it("loads it, and reports when it cannot", async () => {
    // A SyntaxError in Node; Vitest's loader reports its own parse error.
    expect(await load(broken())).toBeInstanceOf(Error);
    expect(await load()).toBeNull();
    const missing = await load({
      guard: pathToFileURL(join(dir, "missing.mjs")),
    });
    expect(missing.message).toContain("missing.mjs");
  });

  it.each([
    ["git status"],
    ["ls"],
    ["rm -r scripts"],
    ["echo x > scripts/action-guards.json"],
    ["echo 'unterminated"],
  ])(
    "asks about every shell command, as it cannot read them: %j",
    async (command) => {
      await load(broken());
      expectAsked(
        bash(command),
        "runs a shell command, and the guard could not load its shell reader from .claude/hooks/dependency-guard.mjs (",
      );
      expect(
        hook(bash(command))?.hookSpecificOutput.additionalContext,
      ).toContain(
        "so it cannot tell what the command changes. Fix that file (merge-conflict markers, a syntax error) with Edit or Write, which the guard still checks",
      );
      expect(
        hook(bash(command))?.hookSpecificOutput.permissionDecisionReason,
      ).toMatch(
        /^May change the Server Action guard files: the guard could not load its shell reader \(\.claude\/hooks\/dependency-guard\.mjs: .*\), so it cannot tell what this command changes\. A weaker Server Action guard/,
      );
    },
  );

  it("still checks edits in full", async () => {
    await load(broken());
    expectAsked(
      tableEdit(
        '"deleteChildAction": "requireAdmin"',
        '"deleteChildAction": "requireAuth"',
      ),
      'loosens "deleteChildAction" under "src/features/children/actions.ts" from requireAdmin to requireAuth',
    );
    expectAllowed(
      tableEdit(
        '"deleteChildAction": "requireAdmin"',
        '"deleteChildAction": "requireOwner"',
      ),
    );
    expectAllowed(edit("src/lib/a.ts", "1", "2"));
    expectAllowed(
      edit(".claude/hooks/dependency-guard.mjs", "<<<<<<< HEAD\n", ""),
    );
  });

  it("as a process: conflict markers in dependency-guard.mjs ask about shell commands only", () => {
    const repo = join(dir, "repo");
    mkdirSync(join(repo, ".claude/hooks"), { recursive: true });
    const hookCopy = join(repo, ".claude/hooks/action-guards-guard.mjs");
    copyFileSync(HOOK, hookCopy);
    writeFileSync(
      join(repo, ".claude/hooks/dependency-guard.mjs"),
      `<<<<<<< HEAD\n${readFileSync(fileURLToPath(SHARED.guard), "utf8")}=======\n>>>>>>> theirs\n`,
    );
    const node = (call) =>
      spawnSync(process.execPath, [hookCopy], {
        input: JSON.stringify({ ...call, permission_mode: "default" }),
        encoding: "utf8",
      });
    const shell = node(bash("git status"));
    expect(shell.status).toBe(0);
    expect(JSON.parse(shell.stdout).hookSpecificOutput.permissionDecision).toBe(
      "ask",
    );
    const fix = node({
      tool_name: "Edit",
      tool_input: {
        file_path: join(repo, ".claude/hooks/dependency-guard.mjs"),
        old_string: "<<<<<<< HEAD\n",
        new_string: "",
      },
    });
    expect(fix.status).toBe(0);
    expect(fix.stdout).toBe("");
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

  it("takes heredoc bodies and here-strings as input, and runs the substitutions of an unquoted one", () => {
    const { commands } = parseShell(
      "cat <<'EOF' > out\nrm -rf /\nEOF\ntr a b <<< 'x y'\ncat <<-END\n\tz $(rm a) `rm b`\n\tEND\necho done",
    );
    expect(commands.map((c) => c.words[0].text)).toEqual([
      "cat",
      "tr",
      "cat",
      "rm",
      "rm",
      "echo",
    ]);
    expect(commands[0].input).toEqual(["rm -rf /"]);
    expect(commands[1].input).toEqual(["x y"]);
  });

  it("reads the commands inside substitutions, subshells and backticks, and skips comments", () => {
    expect(
      texts("echo `date` <(ls) (cd x && make) # rm -rf /\nls a#b"),
    ).toEqual([
      ["date"],
      ["ls"],
      ["echo", "`date`", "<(ls)"],
      ["cd", "x"],
      ["make"],
      ["ls", "a#b"],
    ]);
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

describe("getopt and simpleCommands", () => {
  const w = (...texts) => texts.map((text) => ({ text }));

  it("reads clusters, values and operands", () => {
    const opts = getopt(
      w("-abc", "-ofile", "--long=v", "--sep", "x", "--", "-y"),
      ["-o", "--sep"],
    );
    expect(opts.options).toEqual([
      { name: "-a" },
      { name: "-b" },
      { name: "-c" },
      { name: "-o", value: "file" },
      { name: "--long", value: "v" },
      { name: "--sep", value: "x" },
    ]);
    expect(opts.operands.map((o) => o.text)).toEqual(["-y"]);
    expect(opts.has("-b")).toBe(true);
    expect(opts.values("-o", "--sep")).toEqual(["file", "x"]);
  });

  it("unwraps wrappers, sh -c, eval, xargs and find -exec", () => {
    const names = (source) => simpleCommands(source).map((c) => c.name);
    expect(names("sudo -u root env A=1 nice -n 5 timeout 10 rm x")).toEqual([
      "rm",
    ]);
    expect(names("timeout -s KILL 5s ls; FOO=1")).toEqual(["ls", undefined]);
    expect(names("sh -c 'rm x; ls'")).toEqual(["sh", "rm", "ls"]);
    expect(names("bash <<'EOF'\nrm x\nEOF")).toEqual(["bash", "rm"]);
    expect(names("eval rm x")).toEqual(["eval", "rm"]);
    expect(names("ls | xargs -n 1 rm")).toEqual(["ls", "xargs", "rm"]);
    expect(names("find . -name x -exec rm {} \\; -ok mv {} y +")).toEqual([
      "find",
      "rm",
      "mv",
    ]);
  });
});

describe("contentAfter", () => {
  it("applies edits, creates a file with an empty old_string and refuses a missing one", () => {
    expect(contentAfter("Write", { content: "a\r\nb" }, "x")).toBe("a\nb");
    expect(contentAfter("Write", {}, "x")).toBe("");
    expect(
      contentAfter("Edit", { old_string: "", new_string: "new" }, ""),
    ).toBe("new");
    expect(
      contentAfter("Edit", { old_string: "", new_string: "new" }, "old"),
    ).toBe("old");
    expect(
      contentAfter(
        "MultiEdit",
        { edits: [{ old_string: "a", new_string: "b" }] },
        "aa",
      ),
    ).toBe("ba");
    expect(contentAfter("MultiEdit", {}, "aa")).toBe("aa");
    expect(() =>
      contentAfter("Edit", { old_string: "z", new_string: "" }, "a"),
    ).toThrow(EditMismatch);
    expect(lf("a\r\nb")).toBe("a\nb");
  });
});

describe("main", () => {
  it("writes the answer to a call that needs one, and nothing otherwise", async () => {
    const out = [];
    const run = (input) =>
      main({
        readStdin: () => input,
        write: (text) => out.push(text),
        readFile,
        others: {},
      });
    await run(
      JSON.stringify({
        permission_mode: "default",
        ...bash("touch AGENTS.md"),
      }),
    );
    await run(JSON.stringify(bash("ls")));
    await run("not json");
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]).hookSpecificOutput.permissionDecision).toBe(
      "ask",
    );
  });

  it("rejects input that is not an object, so the call is blocked", async () => {
    await expect(
      main({ readStdin: () => "null", write: () => {} }),
    ).rejects.toThrow();
  });

  // One prompt for the guards that ask about the same call (speak()).
  it("stays silent when an earlier guard asks, and asks alone without the shell reader", async () => {
    const out = [];
    const call = JSON.stringify({
      permission_mode: "default",
      ...bash("git checkout -- AGENTS.md"),
    });
    await main({
      readStdin: () => call,
      write: (text) => out.push(text),
      readFile,
      others: {
        dependency: () => ({ decision: "ask" }),
        quality: () => null,
      },
    });
    expect(out).toEqual([]);
    await load({ guard: new URL("./no-such-reader.mjs", import.meta.url) });
    try {
      await main({
        readStdin: () => call,
        write: (text) => out.push(text),
        readFile,
        others: {
          dependency: () => ({ decision: "ask" }),
          quality: () => null,
        },
      });
    } finally {
      await load();
    }
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]).hookSpecificOutput.permissionDecision).toBe(
      "ask",
    );
  });

  it("runs as a hook: reads stdin and answers on stdout", () => {
    const run = (input) =>
      spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify(input),
        encoding: "utf8",
      });
    const asked = run({
      permission_mode: "bypassPermissions",
      ...bash("echo x > scripts/action-guards.json"),
    });
    expect(asked.status).toBe(0);
    expect(JSON.parse(asked.stdout).hookSpecificOutput.permissionDecision).toBe(
      "deny",
    );
    const allowed = run(bash("ls"));
    expect(allowed.status).toBe(0);
    expect(allowed.stdout).toBe("");
  });

  it("reads the current file, or nothing when it does not exist", () => {
    expect(readCurrent(HOOK)).toContain("PreToolUse");
    expect(readCurrent(`${HOOK}.missing`)).toBe("");
  });
});

// The files the guard reads in this repository, so that they cannot drift
// apart: the section it guards, the CI step, its registration and its owner.
describe("this repository", () => {
  const read = (path) =>
    readFileSync(
      fileURLToPath(new URL(`../../${path}`, import.meta.url)),
      "utf8",
    );

  it("has section 8 in AGENTS.md", () => {
    expect(guardSection(read("AGENTS.md"))).toContain(
      "scripts/check-action-guards.mjs --base",
    );
  });

  it("runs the check in CI against the base, with the history it needs", () => {
    const steps = checkSteps(read(".github/workflows/ci.yml"));
    expect(steps).toContain("fetch-depth: 0");
    expect(steps).toContain(
      "BASE: ${{ github.event_name == 'pull_request' && format('origin/{0}', github.base_ref) || github.event.before }}",
    );
    expect(steps).toContain(
      'run: node scripts/check-action-guards.mjs --base "$BASE"',
    );
  });

  it("registers the hook for every tool that writes files, and blocks when it cannot run", () => {
    const settings = JSON.parse(read(".claude/settings.json"));
    expect(settings.hooks.PreToolUse).toContainEqual({
      matcher: "Edit|Write|MultiEdit|Bash",
      hooks: expect.arrayContaining([
        {
          type: "command",
          command:
            'node "$CLAUDE_PROJECT_DIR/.claude/hooks/action-guards-guard.mjs"',
          timeout: 10,
          onFailure: "block",
        },
      ]),
    });
  });

  it("names the code owner for the hook", () => {
    expect(read(".github/CODEOWNERS")).toMatch(
      /^\/\.claude\/hooks\/action-guards-guard\.mjs @\S+$/m,
    );
  });
});
