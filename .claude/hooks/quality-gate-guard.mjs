// Claude Code PreToolUse hook (see .claude/settings.json): stops Claude from
// quietly weakening the test gates.
//
// Before an Edit, Write, MultiEdit or Bash call that would change the coverage
// settings in vitest.config.mts (raising a threshold is fine) or which test
// files it runs (include, exclude, projects), create or change another Vitest
// config, change the coverage scope, the changed-lines or quality-gate check,
// the test-modes reporter, the e2e summary reporter (which decides whether
// the browser tests count as passed),
// their exceptions, the "test", "all-required" or "e2e" job in ci.yml (what
// only makes them stricter is fine: a higher --min, steps added after the last
// one that only run a command, a job added to the needs), the test:coverage
// script, the test-gate rules in AGENTS.md or this guard, or that would add
// coverage ignore hints to code or skip or focus tests, or give the browser
// tests more retries or time (playwright.config.ts beyond its limits, a
// test:e2e script other than `playwright test`, `retries:`, `timeout:`,
// `.setTimeout(`, `.slow(`, `.fixme(` or `.fail(` in code below e2e/), it
// asks the user in a short, plain prompt: what changes, and its risk.
// In a permission mode where no one would be asked (acceptEdits,
// bypassPermissions, dontAsk) it blocks the call and tells Claude to explain
// the change to the user instead.
// For Bash it reads commands like the dependency guard: a command line that
// only reads passes, a command that writes one of these files itself (or
// AGENTS.md, package.json or ci.yml, which hold test gates too) is refused in
// every mode, so that the change comes as an Edit with a diff the user sees,
// and what git changes on the way or the guard cannot follow asks. Only the
// file a command actually writes counts (readLine() of dependency-guard.mjs):
// not a name in text, and not a path outside every checkout.
// A call that would add `.fails` or `.todo` to a test file (also as
// it["fails"] or { fails: true }) it refuses in every permission mode, and
// says why: the repository never uses them, a
// bug's test comes in the pull request that fixes it, and CI refuses them
// with no exception, so there is nothing anyone could approve.
//
// This is a speed bump for agents, not the gate: a determined shell command
// can get past it. The gate is scripts/check-quality-gates.mjs in CI, whose
// parsing this guard shares, as it shares the shell reader of the sibling
// dependency-guard.mjs (dependency overrides, the audit job, .npmrc and
// .claude/settings.json).
//
// It loads both files when it starts, not with a static import: if one of
// them is broken (merge-conflict markers while rebasing), a crashing hook
// would block every call, the edit that fixes it included. Instead the guard
// then still asks or denies for calls that name a guarded file or skip
// tests, and lets the others through with a warning (fallback()).
//
// decide() is the whole decision as a function of the hook input (tested in
// quality-gate-guard.test.mjs); main() reads stdin, agrees with the other
// guards who asks (speak() of dependency-guard.mjs), and writes the answer.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

/** Permission modes in which the user is asked; the same as the dependency guard's. */
export const ASK_MODES = new Set(["default", "auto", "plan"]);
const SECTION_HEADING = "### TEST COVERAGE AND THE TEST GATES";
const VITEST_CONFIG = "vitest.config.mts";
const RISKS =
  "The coverage floor, the changed-lines gate and the test steps in CI are what keep untested code out of production. A lowered threshold, a smaller coverage scope, an ignore hint, a skipped test or a test file that no longer runs lets them pass without tests, and a regression then stays hidden until users hit it.";
const CONTEXT =
  "If you have not explained it in the chat yet, do it now: what changes, why, why tests cannot do instead, and the risks (AGENTS.md, section 7). A weakened gate also needs an entry in .github/quality-gate-exceptions.json, or CI fails.";

// What the user reads (see the findings in dependency-guard.mjs). The
// sentences that dependency-guard.mjs shares are repeated here, so that this
// guard can still say them while that file cannot be loaded; a test keeps
// them the same.
const EXPLAINED =
  "Approve only if Claude has explained this change in the chat first.";
const RULES_RISK =
  "Weaker rules there let agents skip these checks without asking.";
const GUARD_RISK = "A weaker guard stops asking before such changes.";
const THRESHOLD_RISK =
  "Less of the code then needs tests, so bugs can reach production unnoticed.";
const SCOPE_RISK = "Code left out of the coverage can stay untested unnoticed.";
const SELECTION_RISK =
  "Tests that do not run cannot catch the bugs they were written for.";
const CONFIG_RISK =
  "Vitest may load it instead of vitest.config.mts, without its coverage floor or test selection.";
const CHECK_RISK = "A weaker check lets untested code pass CI.";
const EXCEPTIONS_RISK = "An exception lets a weaker test gate pass CI.";
const JOBS_RISK = "CI could then pass without running or enforcing the tests.";
const SCRIPT_RISK =
  "CI runs this script for the tests and the coverage, so a change can skip them.";
const E2E_SCRIPT_RISK =
  "A flag such as --retries would hide flaky browser tests.";
const E2E_RISK = "A flaky or slow browser test should be fixed, not hidden.";
const HINT_RISK = "It hides code from the coverage instead of testing it.";
const GATES_RISK =
  "Weaker test gates let untested code reach production unnoticed.";

/** A finding that asks; `say` and `risk` for the user, `why` for Claude. */
const ask = (why, say, risk) => ({
  decision: "ask",
  why,
  say,
  risk,
  context: `The guard asked because this call ${why}. ${CONTEXT}`,
});
/** "Changes <part> in <file>." */
const changes = (part, file) => ({ verb: "Changes", part, file });
/** The prompt for one finding (promptText() of dependency-guard.mjs for one). */
const plainText = ({ say, risk }) =>
  [
    say.text ?? `${say.verb} ${say.part} in ${say.file}${say.how ?? ""}.`,
    risk,
    EXPLAINED,
  ]
    .filter(Boolean)
    .join(" ");
// Why `.fails` and `.todo` are refused; the same rule as FAILS_OR_TODO_RULE
// in scripts/check-quality-gates.mjs, here too so the guard can say it
// without its shared code.
const FAILS_OR_TODO =
  "`.fails` and `.todo` (it.fails, test.todo, describe.todo, ...) are never allowed in this repository: a bug's test comes in the same pull request as its fix, as an ordinary test that passes. CI refuses them, and no exception can allow them (AGENTS.md, section 7), so no one can approve this call either.";

// --- The shared code --------------------------------------------------------

/** Where the shared code lives. */
export const SHARED = {
  gates: new URL("../../scripts/check-quality-gates.mjs", import.meta.url),
  guard: new URL("./dependency-guard.mjs", import.meta.url),
};
let gates;
let guard;
let loadError = null;

/**
 * Loads the shared code from `urls`; returns the error when it cannot be
 * loaded (then decide() is unavailable and main() uses fallback()).
 */
export async function load(urls = SHARED) {
  try {
    [gates, guard] = await Promise.all([
      import(urls.gates.href),
      import(urls.guard.href),
    ]);
    loadError = null;
  } catch (error) {
    gates = undefined;
    guard = undefined;
    loadError = error;
  }
  return loadError;
}

await load();

const normalise = (path) => path.replaceAll("\\", "/");

/** A file's current content, or "" when it does not exist. */
export const readCurrent = (path) =>
  existsSync(path) ? readFileSync(path, "utf8") : "";

// --- What a call would change ---------------------------------------------

/** Whether `path` (absolute or relative, with "/") is the file `file` of the repository. */
const isFile = (path, file) => path === file || path.endsWith(`/${file}`);
/** Vitest configs; any but vitest.config.mts can shadow or replace it. */
const VITEST_CONFIGS =
  /(?:^|\/)vitest\.(?:config|workspace|projects)\.(?:[cm]?[jt]s|jsonc?)$/;

/** The coverage section without its thresholds object, to compare the rest. */
function withoutThresholds(section) {
  if (section === null) return null;
  const thresholds = gates.objectEntries(section).get("thresholds");
  return thresholds ? section.replace(thresholds, "{}") : section;
}

/** The thresholds a change lowers, as "metric old to new". */
function loweredThresholds(before, after) {
  const old = gates.thresholdsOf(before) ?? {};
  const next = gates.thresholdsOf(after) ?? {};
  return Object.entries(old)
    .filter(([metric, value]) => !((next[metric] ?? -Infinity) >= value))
    .map(
      ([metric, value]) => `${metric} ${value} to ${next[metric] ?? "none"}`,
    );
}

/** Why a change to a Vitest config needs approval, or null. */
export function coverageChange(name, before, after) {
  const was = gates.coverageSection(before);
  const now = gates.coverageSection(after);
  if (was === now) return null;
  const lowered = loweredThresholds(before, after);
  if (lowered.length > 0) {
    return `lowers coverage thresholds in ${name} (${lowered.join(", ")})`;
  }
  return withoutThresholds(was) === withoutThresholds(now)
    ? null
    : `changes the coverage section of ${name}`;
}

/** Why a change to which test files a Vitest config runs needs approval, or null. */
export function selectionChange(name, before, after) {
  const was = gates.testSelection(before);
  const now = gates.testSelection(after);
  return JSON.stringify(was) === JSON.stringify(now)
    ? null
    : `changes which test files ${name} runs (include, exclude or projects), which can take tests out of the run`;
}

/**
 * Why a change to ci.yml needs approval, or null. A change that only makes
 * the test, the e2e or the all-required job stricter than it is
 * (gates.STRICTER, and a job added to the needs of all-required) needs none;
 * any other change to them does, a comment or a blank line too. A new
 * browser-test spec file is no change to ci.yml at all.
 */
export function workflowChange(before, after) {
  const id = changedJob(before, after);
  return id === null
    ? null
    : `changes the "${id}" job in .github/workflows/ci.yml`;
}

/** The first of the test, e2e and all-required jobs that a change of ci.yml weakens, or null. */
function changedJob(before, after) {
  const old = gates.workflowJobs(before);
  const next = gates.workflowJobs(after);
  const kept = (id, lines = (jobs) => jobs.get(id) ?? null) =>
    gates.isSameOrStricter(
      lines(old),
      lines(next),
      gates.STRICTER[id].stricter,
    );
  if (!kept(gates.TESTS_JOB)) return gates.TESTS_JOB;
  // Undefined while the shared code predates the freeze of the e2e job.
  if (gates.E2E_JOB !== undefined && !kept(gates.E2E_JOB)) {
    return gates.E2E_JOB;
  }
  // Adding a job to the needs of the aggregator is what CI asks for.
  const withoutNeeds = (jobs) =>
    jobs
      .get(gates.AGGREGATOR_JOB)
      ?.filter(
        (line) =>
          !/^ {4}needs:/.test(line) && !/^ {6,}- *[\w-]+\s*$/.test(line),
      ) ?? null;
  const was = old.get(gates.AGGREGATOR_JOB);
  const now = next.get(gates.AGGREGATOR_JOB);
  const needsKept = (was ? gates.jobNeeds(was) : []).every((id) =>
    (now ? gates.jobNeeds(now) : []).includes(id),
  );
  return kept(gates.AGGREGATOR_JOB, withoutNeeds) && needsKept
    ? null
    : gates.AGGREGATOR_JOB;
}

// keepKeys: `it["fails"]` counts like `it.fails`.
const linesMatching = (text, test, keepComments) =>
  gates
    .blankLiterals(text, { keepComments, keepKeys: true })
    .split("\n")
    .filter(test).length;

/**
 * A finding refused in every permission mode (respond()): `.fails` and
 * `.todo`, which no one can approve.
 */
const refused = (what) => ({
  decision: "deny",
  why: what,
  refusal: `${FAILS_OR_TODO} Do not try another way (another tool, a shell edit, another name for it). Write the test so that it passes, in the pull request that fixes the bug; if there is no fix yet, leave the test out and tell the user about the bug in the chat.`,
});

/**
 * What a change to code or tests needs approval for (a finding), or null;
 * refused() for one that adds `.fails` or `.todo` to a test file.
 */
function contentFinding(path, before, after) {
  const name = basename(path);
  if (
    gates.isTestFile(path) &&
    linesMatching(after, gates.hasFailsOrTodo, false) >
      linesMatching(before, gates.hasFailsOrTodo, false)
  ) {
    return refused(`marks a test in ${name} as .fails or .todo`);
  }
  if (
    gates.isTestFile(path) &&
    linesMatching(after, gates.hasSkip, false) >
      linesMatching(before, gates.hasSkip, false)
  ) {
    return ask(
      `skips or focuses tests in ${name} (.skip, .only, skipIf/runIf, xit/xdescribe, fit or ctx.skip())`,
      { text: `Skips or focuses tests in ${path}.` },
      SELECTION_RISK,
    );
  }
  if (
    gates.isCodeFile(path) &&
    !gates.isTestFile(path) &&
    linesMatching(after, gates.hasIgnoreHint, true) >
      linesMatching(before, gates.hasIgnoreHint, true)
  ) {
    return ask(
      `adds a coverage ignore hint to ${name}, which hides code from the coverage instead of testing it`,
      { text: `Adds a coverage ignore hint to ${path}.` },
      HINT_RISK,
    );
  }
  // Undefined while the shared code predates the browser-test settings rule.
  if (
    gates.isE2eCode?.(path) &&
    linesMatching(after, gates.hasE2eLoosening, false) >
      linesMatching(before, gates.hasE2eLoosening, false)
  ) {
    return ask(
      `gives a browser test in ${name} more retries or time, or marks it slow, fixme or expected to fail; a flaky or slow test must be fixed, not hidden`,
      {
        text: `Gives a browser test in ${path} more retries or time, or marks it slow, fixme or expected to fail.`,
      },
      E2E_RISK,
    );
  }
  return null;
}

/**
 * Why a change to code or tests needs approval, or null; { refused } for one
 * that adds `.fails` or `.todo` to a test file.
 */
export function contentChange(path, before, after) {
  const finding = contentFinding(path, before, after);
  if (finding === null) return null;
  return finding.decision === "deny" ? { refused: finding.why } : finding.why;
}

/**
 * What a file change needs approval for (a finding), or null. `relativePath`
 * is `path` relative to the session's directory, for telling test files
 * apart, and as the user reads it.
 */
export function fileChange(path, before, after, relativePath = path) {
  if (before === after) return null;
  if (path.includes("/node_modules/")) return null;
  const name = basename(path);
  const shown = relativePath;

  if (VITEST_CONFIGS.test(path)) {
    if (name !== VITEST_CONFIG) {
      return ask(
        `creates or changes ${name}, another Vitest config: Vitest loads vitest.config.ts before ${VITEST_CONFIG}, and a workspace or projects file replaces its projects, so the coverage floor and the test selection could be ignored`,
        { text: `Creates or changes ${shown}, a second Vitest config.` },
        CONFIG_RISK,
      );
    }
    const coverage = coverageChange(name, before, after);
    if (coverage !== null) {
      const lowered = loweredThresholds(before, after);
      return lowered.length > 0
        ? ask(
            coverage,
            {
              verb: "Lowers",
              part: `the coverage thresholds (${lowered.join(", ")})`,
              file: shown,
            },
            THRESHOLD_RISK,
          )
        : ask(coverage, changes("the coverage settings", shown), SCOPE_RISK);
    }
    const selection = selectionChange(name, before, after);
    return selection === null
      ? contentFinding(relativePath, before, after)
      : ask(selection, changes("which test files run", shown), SELECTION_RISK);
  }
  if (isFile(path, "scripts/coverage-scope.mjs")) {
    return ask(
      "changes which files count for coverage (scripts/coverage-scope.mjs)",
      changes("which files count for coverage", shown),
      SCOPE_RISK,
    );
  }
  const check = CHECKS.find(([file]) => isFile(path, file));
  if (check !== undefined) {
    return ask(
      `changes the enforcement of the test gates (${name})`,
      changes(check[1], shown),
      check[2],
    );
  }
  if (isFile(path, ".github/quality-gate-exceptions.json")) {
    return ask(
      "changes the exceptions to the test gates (.github/quality-gate-exceptions.json)",
      changes("the exceptions to the test gates", shown),
      EXCEPTIONS_RISK,
    );
  }
  if (isFile(path, ".github/workflows/ci.yml")) {
    const job = changedJob(before, after);
    return job === null
      ? null
      : ask(
          `changes the "${job}" job in .github/workflows/ci.yml`,
          changes(`the "${job}" job`, shown),
          JOBS_RISK,
        );
  }
  if (name === "package.json") {
    if (gates.testScriptOf(before || "{}") !== gates.testScriptOf(after)) {
      return ask(
        "changes the test:coverage script in package.json, which CI runs for the tests and the coverage",
        changes("the test:coverage script", shown),
        SCRIPT_RISK,
      );
    }
    // Setting it to `playwright test` is fine; anything else asks.
    const e2eScript = gates.e2eScriptOf?.(after);
    return gates.e2eScriptOf !== undefined &&
      e2eScript !== gates.e2eScriptOf(before || "{}") &&
      e2eScript !== gates.E2E_SCRIPT_COMMAND
      ? ask(
          "changes the test:e2e script in package.json, which CI runs for the browser tests; a flag such as --retries would override their limits",
          changes("the test:e2e script", shown),
          E2E_SCRIPT_RISK,
        )
      : null;
  }
  // A new file asks for any break of the settings, an edit for a new one.
  if (
    isFile(path, "playwright.config.ts") &&
    gates.e2eConfigViolations !== undefined &&
    gates.e2eConfigViolations(after).length >
      (before === "" ? 0 : gates.e2eConfigViolations(before).length)
  ) {
    return ask(
      "gives the browser tests more retries or time, or drops the flaky rule, in playwright.config.ts (see E2E_SETTINGS in scripts/check-quality-gates.mjs)",
      {
        text: `Gives the browser tests more retries or time, or drops the flaky rule, in ${shown}.`,
      },
      E2E_RISK,
    );
  }
  if (name === "AGENTS.md") {
    return guard.markdownSection(before, SECTION_HEADING) !==
      guard.markdownSection(after, SECTION_HEADING)
      ? ask(
          "changes the test-gate rules in AGENTS.md (section 7)",
          changes(ABOUT["AGENTS.md"][0], shown),
          RULES_RISK,
        )
      : null;
  }
  return contentFinding(relativePath, before, after);
}

// The scripts and the guard that enforce the test gates, with what they are
// for the user and the risk of changing them.
const CHECKS = [
  [
    "scripts/check-changed-coverage.mjs",
    "the changed-lines coverage check",
    CHECK_RISK,
  ],
  ["scripts/check-quality-gates.mjs", "the test-gate check", CHECK_RISK],
  // What it reports decides whether tests marked `fails`, skipped, focused
  // or to do fail the build.
  [
    "scripts/test-modes-reporter.mjs",
    "the report of skipped and focused tests",
    CHECK_RISK,
  ],
  // It decides whether the browser tests count as passed.
  [
    "scripts/e2e-summary-reporter.mjs",
    "the report that decides whether the browser tests passed",
    CHECK_RISK,
  ],
  // Its comparison of a frozen job decides what the test gates accept as
  // stricter; the dependency guard asks about it too.
  [
    "scripts/check-dependency-policy.mjs",
    "the job comparison the test gates use",
    CHECK_RISK,
  ],
  [".claude/hooks/quality-gate-guard.mjs", "the test-gate guard", GUARD_RISK],
];

// The files this guard watches in shell commands, relative to the
// repository, with what they hold for the test gates and the risk of
// changing them, as the user reads them; any Vitest config counts too.
const ABOUT = {
  [VITEST_CONFIG]: [
    "the coverage thresholds and the test selection",
    THRESHOLD_RISK,
  ],
  "scripts/coverage-scope.mjs": ["which files count for coverage", SCOPE_RISK],
  ...Object.fromEntries(
    CHECKS.map(([file, part, risk]) => [file, [part, risk]]),
  ),
  ".github/quality-gate-exceptions.json": [
    "the exceptions to the test gates",
    EXCEPTIONS_RISK,
  ],
  "playwright.config.ts": [
    "the retries and time limits of the browser tests",
    E2E_RISK,
  ],
  // They hold test gates too: the test-gate rules, the test:coverage script,
  // the test jobs.
  "AGENTS.md": ["the test-gate rules (section 7)", RULES_RISK],
  "package.json": ["the test scripts", SCRIPT_RISK],
  ".github/workflows/ci.yml": ["the test jobs", JOBS_RISK],
  ".github/workflows/ci.yaml": ["the test jobs", JOBS_RISK],
};
const GUARDED_FILES = Object.keys(ABOUT);
const GUARDED_NAMES =
  /vitest\.(?:config|workspace|projects)\.\w+|coverage-scope\.mjs|check-changed-coverage\.mjs|check-quality-gates\.mjs|test-modes-reporter\.mjs|e2e-summary-reporter\.mjs|check-dependency-policy\.mjs|quality-gate-exceptions\.json|quality-gate-guard\.mjs|playwright\.config\.ts|AGENTS\.md|package\.json|workflows\/ci\.ya?ml/;
const CODE_FILE = /\.[cm]?[jt]sx?$/;
const SKIP_COMMAND =
  /\b(?:it|test|describe|suite|bench)\s*(?:\.\s*|\[\s*["'`])(?:skip|only|todo|fails|skipIf|runIf)\b|\b[xf](?:it|test|describe)\s*\(/;
// `.fails` or `.todo` on a test, also chained (`it.concurrent.fails`) or in
// brackets (`it["fails"]`), and Vitest's options form ({ fails: true }).
const FAILS_OR_TODO_COMMAND =
  /\b(?:it|test|describe|suite|bench)(?:\s*\.\s*\w+)*?\s*(?:\.\s*|\[\s*["'`])(?:fails|todo)\b|\b(?:fails|todo)\s*:\s*true\b/;

let isGuardedPath;
/** Whether a shell word names a guarded file (with `tree`, a directory above one). */
function isGuardedWord(target, options) {
  isGuardedPath ??= guard.pathMatcher(GUARDED_FILES, () => true);
  return (
    isGuardedPath(target.text, options) ||
    VITEST_CONFIGS.test(normalise(target.text))
  );
}

/** Whether text would skip tests or hide code from the coverage. */
const skipsOrHides = (text) =>
  gates.hasIgnoreHint(text) || SKIP_COMMAND.test(text);

const SKIPS_FROM_SHELL =
  "may add a coverage ignore hint or skip tests from the shell, where the guard cannot see what changes";
const FAILS_OR_TODO_FROM_SHELL = refused(
  "writes a test file with .fails or .todo from the shell",
);
const shell = (what) =>
  `may change ${what} from the shell, where the guard cannot see what changes`;

/** A finding that asks about a shell command that may skip tests or hide code. */
const skipsFromShell = (why, how) =>
  ask(
    why,
    {
      text: `May add a coverage ignore hint or skip tests${how}.`,
    },
    SELECTION_RISK,
  );

/**
 * A finding that asks about a shell command that may change the guarded file
 * named by the word `text` (`how`: how it changes it, see dependency-guard.mjs).
 */
function shellAsk(why, text, how) {
  const path = normalise(text);
  const file = guard.namedFile(text, GUARDED_FILES, () => true);
  const [part, risk] =
    VITEST_CONFIGS.test(path) && basename(path) !== VITEST_CONFIG
      ? ["a second Vitest config", CONFIG_RISK]
      : (ABOUT[file] ??
        (guard.isHooksFolder(text)
          ? guard.HOOKS_FOLDER
          : ["the test-gate files", GATES_RISK]));
  // An absolute path stands for the guarded file it names (/tmp/e/AGENTS.md).
  const shown =
    ABOUT[file] && /^[/~]/.test(path) ? file : guard.shownWord(text);
  return ask(why, { verb: "May change", part, file: shown, how }, risk);
}

/**
 * What a shell command needs approval for (a finding), or null: a command
 * line that only reads passes; one that writes a guarded file itself, or a
 * test file with `.fails` or `.todo`, is refused; one that may change a
 * guarded file in a way the guard cannot show, or skip tests, asks.
 */
export function commandChange(command, cwd) {
  let read;
  try {
    read = guard.readLine(command, cwd);
  } catch (error) {
    if (!(error instanceof guard.ShellSyntaxError)) throw error;
    const unreadable = `, and the guard could not read the command (${error.message})`;
    const file = command.match(GUARDED_NAMES)?.[0];
    if (file) {
      return shellAsk(
        `${shell(file)}${unreadable}`,
        file,
        guard.VIA_UNREADABLE,
      );
    }
    return skipsOrHides(command) && /\.[cm]?[jt]sx?\b/.test(command)
      ? skipsFromShell(`${SKIPS_FROM_SHELL}${unreadable}`, guard.VIA_UNREADABLE)
      : null;
  }
  if (guard.isReadOnly(command)) return null;
  // The commands with the line's variables expanded, and where each runs.
  const { commands, line } = read;
  const mention = () =>
    guard.mentionedFile(commands, isGuardedWord, GUARDED_NAMES);
  const asks = [];
  for (const c of commands) {
    for (const write of guard.writesOf(c)) {
      if (write.code !== undefined) {
        const found = guard.judgeCode(
          write,
          cwd,
          isGuardedWord,
          GUARDED_NAMES,
          line(c),
        );
        if (found === null) continue;
        if (found.refuse) return guard.refuse(found.refuse, "with inline code");
        if (found.ask) {
          asks.push(shellAsk(shell(found.ask), found.ask, guard.VIA_SHELL));
        } else if (
          // Code that writes only files that are not code (a PR body) adds
          // no test markers anywhere; through a name, it may write a code
          // file it names.
          (found.unresolved ||
            found.commands ||
            found.targets.some((target) => CODE_FILE.test(target.text)) ||
            (found.viaName &&
              found.paths.some((path) => CODE_FILE.test(path)))) &&
          /\.[cm]?[jt]sx?\b/.test(write.code)
        ) {
          if (FAILS_OR_TODO_COMMAND.test(write.code)) {
            return FAILS_OR_TODO_FROM_SHELL;
          }
          if (skipsOrHides(write.code)) {
            asks.push(skipsFromShell(SKIPS_FROM_SHELL, guard.VIA_SHELL));
          }
        }
      } else if (write.unknown !== undefined) {
        const file = mention();
        if (file) {
          asks.push(
            write.touch
              ? guard.touchAsk(shell(file), file)
              : shellAsk(
                  shell(file),
                  file,
                  write.git ? guard.VIA_GIT : guard.VIA_SHELL,
                ),
          );
        }
      } else {
        // Where the target is and whether it is guarded, as the dependency
        // guard judges it (the folder seen from cwd included).
        const judged = guard.judgeWrite(write, cwd, isGuardedWord, line(c));
        if (judged?.refuse) return guard.refuse(judged.refuse);
        if (judged?.checkout) {
          asks.push(
            guard.checkoutAsk(shell(write.target.text), judged.checkout),
          );
        } else if (judged?.backup) {
          asks.push(guard.backupAsk(shell(write.target.text), judged.backup));
        } else if (judged?.ask) {
          asks.push(
            shellAsk(
              shell(write.target.text),
              judged.file,
              judged.git ? guard.VIA_GIT : guard.VIA_SHELL,
            ),
          );
        } else if (
          CODE_FILE.test(write.target.text) &&
          write.data.some((data) => FAILS_OR_TODO_COMMAND.test(data))
        ) {
          return FAILS_OR_TODO_FROM_SHELL;
        } else if (
          CODE_FILE.test(write.target.text) &&
          write.data.some(skipsOrHides)
        ) {
          asks.push(skipsFromShell(SKIPS_FROM_SHELL, guard.VIA_SHELL));
        } else if (judged?.dynamic) {
          // $f of `for f in vitest.config.mts`, $(...), $1: what the line
          // may put there.
          const file = guard.dynamicFile(
            write.target,
            read,
            isGuardedWord,
            GUARDED_NAMES,
          );
          if (file) asks.push(shellAsk(shell(file), file, guard.VIA_SHELL));
        }
      }
    }
  }
  return asks[0] ?? null;
}

// --- Decision -------------------------------------------------------------

/**
 * The hook's answer to a finding: refuse in every mode what is refused
 * (`.fails` and `.todo`, a shell write of a guarded file); ask in the modes
 * where someone is asked, with the plain text; deny otherwise, telling
 * Claude why.
 */
export function respond(mode, finding) {
  const deny = (reason) => ({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });
  if (finding.decision === "deny") {
    return deny(
      `Refused by the quality gate guard (.claude/hooks/quality-gate-guard.mjs): this call ${finding.why}. ${finding.refusal}`,
    );
  }
  if (mode === undefined || ASK_MODES.has(mode)) {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: plainText(finding),
        additionalContext: finding.context,
      },
    };
  }
  return deny(
    `Blocked by the quality gate guard (.claude/hooks/quality-gate-guard.mjs): this call ${finding.why}. In the "${mode}" permission mode no one would be asked to approve it. Do not try another way (another tool or a shell edit). Stop and tell the user in the chat what exactly you want to change, why it is needed, why adding or fixing tests is not possible, and the risks: ${RISKS} The user can make the change themselves, or switch to the default permission mode so they are asked.`,
  );
}

// Files whose edits the guard reads; an internal error on one of them asks.
const CHECKED =
  /vitest\.(?:config|workspace|projects)|coverage-scope|check-changed-coverage|check-quality-gates|check-dependency-policy|quality-gate-|workflows\/ci\.ya?ml|package\.json|AGENTS\.md|\.[cm]?[jt]sx?$/;

/**
 * The guard's finding for a parsed PreToolUse input ({ tool_name,
 * tool_input, permission_mode, cwd, ... }), or null to let the call through.
 * `readFile` gives a file's current content ("" when it does not exist). An
 * input that is not an object throws; any other error asks when the call
 * concerns a file the guard checks. Without the shared code, the finding of
 * fallback().
 */
export function findingOf(input, { readFile = readCurrent } = {}) {
  if (loadError) return fallbackFinding(input, loadError);
  const tool = input.tool_name;
  const args = input.tool_input ?? {};
  try {
    if (tool === "Bash") {
      return commandChange(String(args.command ?? ""), input.cwd);
    }
    if (tool === "Edit" || tool === "Write" || tool === "MultiEdit") {
      const path = normalise(String(args.file_path ?? ""));
      // A scratch file outside every checkout counts for nothing.
      if (guard.outsideCheckouts(path, input.cwd)) return null;
      const before = readFile(path);
      return fileChange(
        path,
        before,
        guard.contentAfter(tool, args, before),
        guard.shownPath(path, input.cwd),
      );
    }
    return null;
  } catch (error) {
    // Never let a bug wave a guarded change through.
    const target = normalise(String(args.file_path ?? args.command ?? ""));
    return CHECKED.test(target)
      ? ask(
          `touches a file the quality gate guard checks, and the guard could not check it (${error.message})`,
          {
            text: `May change ${basename(target)}, and the test-gate guard could not check how (${error.message}).`,
          },
          GATES_RISK,
        )
      : null;
  }
}

/**
 * The hook's answer to a parsed PreToolUse input, or null (findingOf());
 * needs the shared code (see fallback()).
 */
export function decide(input, options) {
  const finding = findingOf(input, options);
  return finding ? respond(input.permission_mode, finding) : null;
}

// --- Without the shared code ------------------------------------------------

// What the fallback looks for: the names of the files this guard and the
// dependency guard watch, and words that skip tests or hide code from the
// coverage. Coarse on purpose: it only has to hold until the files are fixed.
const FALLBACK_FILES =
  /vitest\.(?:config|workspace|projects)\.|coverage-scope\.mjs|check-changed-coverage\.mjs|check-quality-gates\.mjs|test-modes-reporter\.mjs|e2e-summary-reporter\.mjs|check-dependency-policy\.mjs|quality-gate-exceptions\.json|dependency-overrides\.json|quality-gate-guard\.mjs|dependency-guard\.mjs|workflows\/ci\.ya?ml|package\.json|\.npmrc|AGENTS\.md|\.claude\/settings/;
const FALLBACK_SKIPS =
  /\b(?:it|test|describe|suite|bench)\s*\.\s*(?:skip|only|todo|fails|skipIf|runIf)\b|\b[xf](?:it|test|describe)\s*\(|\bskip\s*\(|\b(?:v8|c8|istanbul)\s+ignore\b|\bnode:coverage\s+(?:ignore|disable)\b/i;

/** Why the guard falls back: the shared code could not be loaded. */
const unloaded = (error) =>
  `the quality gate guard could not load its shared code (${String(error.message).split("\n")[0]})`;

/**
 * The finding while the shared code cannot be loaded (`error`): a call that
 * names a guarded file or would skip tests or hide code from the coverage
 * asks (`.fails` and `.todo` in code are refused); any other is null.
 */
function fallbackFinding(input, error) {
  const tool = input.tool_name;
  const args = input.tool_input ?? {};
  const why = unloaded(error);
  const unsure = `The test-gate guard could not load its shared code (${String(error.message).split("\n")[0]}), so it cannot check this call.`;
  let text;
  if (tool === "Bash") {
    text = String(args.command ?? "");
  } else if (tool === "Edit" || tool === "Write" || tool === "MultiEdit") {
    const path = normalise(String(args.file_path ?? ""));
    if (FALLBACK_FILES.test(path)) {
      return ask(
        `edits ${basename(path)}, a file the guards watch, and ${why}, so it cannot check the change`,
        {
          text: `Changes ${basename(path)}, a file the guards watch. ${unsure}`,
        },
        GATES_RISK,
      );
    }
    text = [
      args.content,
      args.new_string,
      ...(Array.isArray(args.edits)
        ? args.edits.map((edit) => edit?.new_string)
        : []),
    ]
      .filter((part) => typeof part === "string")
      .join("\n");
    // What an edit writes into code, so `.fails` or `.todo` in it can only
    // be added (a test file or a helper it imports).
    if (CODE_FILE.test(path) && FAILS_OR_TODO_COMMAND.test(text)) {
      return refused(
        `writes .fails or .todo into ${basename(path)} (${why}, so it cannot tell whether they are new)`,
      );
    }
  } else {
    return null;
  }
  return FALLBACK_FILES.test(text) || FALLBACK_SKIPS.test(text)
    ? ask(
        `may touch the test gates, and ${why}, so it cannot check the call`,
        { text: `May touch the test gates. ${unsure}` },
        GATES_RISK,
      )
    : null;
}

/**
 * The answer while the shared code cannot be loaded (`error`): ask or deny a
 * call that names a guarded file or would skip tests or hide code from the
 * coverage; let any other call through, with a warning for the user.
 */
export function fallback(input, error) {
  const finding = fallbackFinding(input, error);
  if (finding !== null) return respond(input.permission_mode, finding);
  const tool = input.tool_name;
  if (
    tool !== "Bash" &&
    tool !== "Edit" &&
    tool !== "Write" &&
    tool !== "MultiEdit"
  ) {
    return null;
  }
  return {
    systemMessage: `Warning: ${unloaded(error)}. Until it is fixed, it only asks about calls that name a guarded file or skip tests. Look for merge-conflict markers or syntax errors in scripts/check-quality-gates.mjs, scripts/check-dependency-policy.mjs (which it imports) and .claude/hooks/dependency-guard.mjs.`,
  };
}

// --- CLI ------------------------------------------------------------------

/** The other two guards, which run next to this one (see speak()). */
export const OTHERS = {
  dependency: new URL("./dependency-guard.mjs", import.meta.url),
  action: new URL("./action-guards-guard.mjs", import.meta.url),
};

/**
 * Reads the hook input from stdin and writes the answer to stdout. Input that
 * is not JSON is let through without an answer; an input that is not an
 * object throws (rejects), so the hook fails and the call is blocked. When
 * it asks, it first works out with the other guards (`others`) which of them
 * asks (speak() of dependency-guard.mjs). Without the shared code it answers
 * alone, with fallback().
 */
export async function main({
  readStdin = () => readFileSync(0, "utf8"),
  write = (text) => process.stdout.write(text),
  readFile = readCurrent,
  others = OTHERS,
} = {}) {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    return;
  }
  if (loadError) {
    const answer = fallback(input, loadError);
    if (answer) write(JSON.stringify(answer));
    return;
  }
  const finding = findingOf(input, { readFile });
  if (finding === null) return;
  let answer = respond(input.permission_mode, finding);
  if (finding.decision === "ask" && guard.asksPerson(input.permission_mode)) {
    const findings = await guard.findingsOf(others, input, { readFile });
    answer = guard.speak("quality", { ...findings, quality: finding }, answer);
  }
  if (answer) write(JSON.stringify(answer));
}

/** Whether this file is the script node was started with (not imported). */
function isEntryPoint() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
