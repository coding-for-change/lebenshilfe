// Claude Code PreToolUse hook (see .claude/settings.json): stops Claude from
// quietly weakening the test gates.
//
// Before an Edit, Write, MultiEdit or Bash call that would change the coverage
// settings in vitest.config.mts (raising a threshold is fine) or which test
// files it runs (include, exclude, projects), create or change another Vitest
// config, change the coverage scope, the changed-lines or quality-gate check,
// the test-modes reporter,
// their exceptions, the "test", "all-required" or "e2e" job in ci.yml (what
// only makes them stricter is fine: a higher --min, steps added after the last
// one that only run a command, a job added to the needs), the test:coverage
// script, the test-gate rules in AGENTS.md or this guard, or that would add
// coverage ignore hints to code or skip or focus tests, or give the browser
// tests more retries or time (playwright.config.ts beyond its limits, a
// test:e2e script other than `playwright test`, `retries:`, `timeout:`,
// `.setTimeout(`, `.slow(`, `.fixme(` or `.fail(` in code below e2e/), it
// asks the user and shows them the risks.
// In a permission mode where no one would be asked (acceptEdits,
// bypassPermissions, dontAsk) it blocks the call and tells Claude to explain
// the change to the user instead.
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
// quality-gate-guard.test.mjs); main() reads stdin and writes the answer.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

/** Permission modes in which the user is asked; the same as the dependency guard's. */
export const ASK_MODES = new Set(["default", "auto", "plan"]);
const SECTION_HEADING = "### TEST COVERAGE AND THE TEST GATES";
const VITEST_CONFIG = "vitest.config.mts";
const RISKS =
  "The coverage floor, the changed-lines gate and the test steps in CI are what keep untested code out of production. A lowered threshold, a smaller coverage scope, an ignore hint, a skipped test or a test file that no longer runs lets them pass without tests, and a regression then stays hidden until users hit it.";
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

/** Why a change to a Vitest config needs approval, or null. */
export function coverageChange(name, before, after) {
  const was = gates.coverageSection(before);
  const now = gates.coverageSection(after);
  if (was === now) return null;
  const old = gates.thresholdsOf(before) ?? {};
  const next = gates.thresholdsOf(after) ?? {};
  const lowered = Object.entries(old)
    .filter(([metric, value]) => !((next[metric] ?? -Infinity) >= value))
    .map(
      ([metric, value]) => `${metric} ${value} to ${next[metric] ?? "none"}`,
    );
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
  const old = gates.workflowJobs(before);
  const next = gates.workflowJobs(after);
  const kept = (id, lines = (jobs) => jobs.get(id) ?? null) =>
    gates.isSameOrStricter(
      lines(old),
      lines(next),
      gates.STRICTER[id].stricter,
    );
  if (!kept(gates.TESTS_JOB)) {
    return `changes the "${gates.TESTS_JOB}" job in .github/workflows/ci.yml`;
  }
  // Undefined while the shared code predates the freeze of the e2e job.
  if (gates.E2E_JOB !== undefined && !kept(gates.E2E_JOB)) {
    return `changes the "${gates.E2E_JOB}" job in .github/workflows/ci.yml`;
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
    : `changes the "${gates.AGGREGATOR_JOB}" job in .github/workflows/ci.yml`;
}

// keepKeys: `it["fails"]` counts like `it.fails`.
const linesMatching = (text, test, keepComments) =>
  gates
    .blankLiterals(text, { keepComments, keepKeys: true })
    .split("\n")
    .filter(test).length;

/** A change that is refused in every permission mode (respond()). */
const refused = (what) => ({ refused: what });

/**
 * Why a change to code or tests needs approval, or null; refused() for one
 * that adds `.fails` or `.todo` to a test file.
 */
export function contentChange(path, before, after) {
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
    return `skips or focuses tests in ${name} (.skip, .only, skipIf/runIf, xit/xdescribe, fit or ctx.skip())`;
  }
  if (
    gates.isCodeFile(path) &&
    !gates.isTestFile(path) &&
    linesMatching(after, gates.hasIgnoreHint, true) >
      linesMatching(before, gates.hasIgnoreHint, true)
  ) {
    return `adds a coverage ignore hint to ${name}, which hides code from the coverage instead of testing it`;
  }
  // Undefined while the shared code predates the browser-test settings rule.
  if (
    gates.isE2eCode?.(path) &&
    linesMatching(after, gates.hasE2eLoosening, false) >
      linesMatching(before, gates.hasE2eLoosening, false)
  ) {
    return `gives a browser test in ${name} more retries or time, or marks it slow, fixme or expected to fail; a flaky or slow test must be fixed, not hidden`;
  }
  return null;
}

/**
 * Why a file change needs approval, or null. `relativePath` is `path`
 * relative to the session's directory, for telling test files apart.
 */
export function fileChange(path, before, after, relativePath = path) {
  if (before === after) return null;
  if (path.includes("/node_modules/")) return null;
  const name = basename(path);

  if (VITEST_CONFIGS.test(path)) {
    if (name !== VITEST_CONFIG) {
      return `creates or changes ${name}, another Vitest config: Vitest loads vitest.config.ts before ${VITEST_CONFIG}, and a workspace or projects file replaces its projects, so the coverage floor and the test selection could be ignored`;
    }
    return (
      coverageChange(name, before, after) ??
      selectionChange(name, before, after) ??
      contentChange(relativePath, before, after)
    );
  }
  if (isFile(path, "scripts/coverage-scope.mjs")) {
    return "changes which files count for coverage (scripts/coverage-scope.mjs)";
  }
  if (
    isFile(path, "scripts/check-changed-coverage.mjs") ||
    isFile(path, "scripts/check-quality-gates.mjs") ||
    // What it reports decides whether tests marked `fails`, skipped,
    // focused or to do fail the build.
    isFile(path, "scripts/test-modes-reporter.mjs") ||
    // Its comparison of a frozen job decides what the test gates accept as
    // stricter; the dependency guard asks about it too.
    isFile(path, "scripts/check-dependency-policy.mjs") ||
    isFile(path, ".claude/hooks/quality-gate-guard.mjs")
  ) {
    return `changes the enforcement of the test gates (${name})`;
  }
  if (isFile(path, ".github/quality-gate-exceptions.json")) {
    return "changes the exceptions to the test gates (.github/quality-gate-exceptions.json)";
  }
  if (isFile(path, ".github/workflows/ci.yml")) {
    return workflowChange(before, after);
  }
  if (name === "package.json") {
    if (gates.testScriptOf(before || "{}") !== gates.testScriptOf(after)) {
      return "changes the test:coverage script in package.json, which CI runs for the tests and the coverage";
    }
    // Setting it to `playwright test` is fine; anything else asks.
    const e2eScript = gates.e2eScriptOf?.(after);
    return gates.e2eScriptOf !== undefined &&
      e2eScript !== gates.e2eScriptOf(before || "{}") &&
      e2eScript !== gates.E2E_SCRIPT_COMMAND
      ? "changes the test:e2e script in package.json, which CI runs for the browser tests; a flag such as --retries would override their limits"
      : null;
  }
  // A new file asks for any break of the settings, an edit for a new one.
  if (
    isFile(path, "playwright.config.ts") &&
    gates.e2eConfigViolations !== undefined &&
    gates.e2eConfigViolations(after).length >
      (before === "" ? 0 : gates.e2eConfigViolations(before).length)
  ) {
    return "gives the browser tests more retries or time, or drops the flaky rule, in playwright.config.ts (see E2E_SETTINGS in scripts/check-quality-gates.mjs)";
  }
  if (name === "AGENTS.md") {
    return guard.markdownSection(before, SECTION_HEADING) !==
      guard.markdownSection(after, SECTION_HEADING)
      ? "changes the test-gate rules in AGENTS.md (section 7)"
      : null;
  }
  return contentChange(relativePath, before, after);
}

// The files this guard watches, relative to the repository; any Vitest
// config counts too.
const GUARDED_FILES = [
  VITEST_CONFIG,
  "scripts/coverage-scope.mjs",
  "scripts/check-changed-coverage.mjs",
  "scripts/check-quality-gates.mjs",
  "scripts/test-modes-reporter.mjs",
  "scripts/check-dependency-policy.mjs",
  ".github/quality-gate-exceptions.json",
  ".claude/hooks/quality-gate-guard.mjs",
  "playwright.config.ts",
];
const GUARDED_NAMES =
  /vitest\.(?:config|workspace|projects)\.\w+|coverage-scope\.mjs|check-changed-coverage\.mjs|check-quality-gates\.mjs|test-modes-reporter\.mjs|check-dependency-policy\.mjs|quality-gate-exceptions\.json|quality-gate-guard\.mjs|playwright\.config\.ts/;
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

/** Why a shell command needs approval, or null. */
export function commandChange(command) {
  let commands;
  try {
    commands = guard.simpleCommands(command);
  } catch (error) {
    if (!(error instanceof guard.ShellSyntaxError)) throw error;
    const file = command.match(GUARDED_NAMES)?.[0];
    if (file) {
      return `${shell(file)}, and the guard could not read the command (${error.message})`;
    }
    return skipsOrHides(command) && /\.[cm]?[jt]sx?\b/.test(command)
      ? `${SKIPS_FROM_SHELL}, and the guard could not read the command (${error.message})`
      : null;
  }
  const mention = () =>
    guard.mentionedFile(commands, isGuardedWord, GUARDED_NAMES);
  for (const c of commands) {
    for (const write of guard.writesOf(c)) {
      if (write.code !== undefined) {
        if (!guard.writesFiles(write.code)) continue;
        const file = write.code.match(GUARDED_NAMES)?.[0];
        if (file) return shell(file);
        if (/\.[cm]?[jt]sx?\b/.test(write.code)) {
          if (FAILS_OR_TODO_COMMAND.test(write.code)) {
            return FAILS_OR_TODO_FROM_SHELL;
          }
          if (skipsOrHides(write.code)) return SKIPS_FROM_SHELL;
        }
      } else if (write.unknown !== undefined) {
        const file = mention();
        if (file) return shell(file);
      } else if (
        write.ifDirectory &&
        !isGuardedWord(write.ifDirectory, { tree: true })
      ) {
        continue;
      } else if (isGuardedWord(write.target, { tree: write.tree })) {
        return shell(write.target.text);
      } else if (
        CODE_FILE.test(write.target.text) &&
        write.data.some((data) => FAILS_OR_TODO_COMMAND.test(data))
      ) {
        return FAILS_OR_TODO_FROM_SHELL;
      } else if (
        CODE_FILE.test(write.target.text) &&
        write.data.some(skipsOrHides)
      ) {
        return SKIPS_FROM_SHELL;
      } else if (write.target.dynamic) {
        const file = mention();
        if (file) return shell(file);
      }
    }
  }
  return null;
}

// --- Decision -------------------------------------------------------------

/**
 * The hook's answer: ask in the modes where someone is asked, deny
 * otherwise; deny in every mode what is refused() (`.fails` and `.todo`).
 */
export function respond(mode, what) {
  if (typeof what === "object" && what !== null && "refused" in what) {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Refused by the quality gate guard (.claude/hooks/quality-gate-guard.mjs): this call ${what.refused}. ${FAILS_OR_TODO} Do not try another way (another tool, a shell edit, another name for it). Write the test so that it passes, in the pull request that fixes the bug; if there is no fix yet, leave the test out and tell the user about the bug in the chat.`,
      },
    };
  }
  const output =
    mode === undefined || ASK_MODES.has(mode)
      ? {
          permissionDecision: "ask",
          permissionDecisionReason: `Quality gates: this call ${what}. ${RISKS} Approve only if Claude has explained in the chat what changes, why it is needed and why adding or fixing tests is not possible. See AGENTS.md, section 7.`,
          additionalContext:
            "This call touched the test gates and needed the user's approval. If you have not explained it in the chat yet, do it now: what changes, why, why tests cannot do instead, and the risks (AGENTS.md, section 7). A weakened gate also needs an entry in .github/quality-gate-exceptions.json, or CI fails.",
        }
      : {
          permissionDecision: "deny",
          permissionDecisionReason: `Blocked by the quality gate guard (.claude/hooks/quality-gate-guard.mjs): this call ${what}. In the "${mode}" permission mode no one would be asked to approve it. Do not try another way (another tool or a shell edit). Stop and tell the user in the chat what exactly you want to change, why it is needed, why adding or fixing tests is not possible, and the risks: ${RISKS} The user can make the change themselves, or switch to the default permission mode so they are asked.`,
        };
  return { hookSpecificOutput: { hookEventName: "PreToolUse", ...output } };
}

// Files whose edits the guard reads; an internal error on one of them asks.
const CHECKED =
  /vitest\.(?:config|workspace|projects)|coverage-scope|check-changed-coverage|check-quality-gates|check-dependency-policy|quality-gate-|workflows\/ci\.ya?ml|package\.json|AGENTS\.md|\.[cm]?[jt]sx?$/;

/**
 * The hook's answer to a parsed PreToolUse input ({ tool_name, tool_input,
 * permission_mode, cwd, ... }), or null to let the call through. `readFile`
 * gives a file's current content ("" when it does not exist). An input that
 * is not an object throws; any other error asks or denies when the call
 * concerns a file the guard checks.
 */
export function decide(input, { readFile = readCurrent } = {}) {
  const tool = input.tool_name;
  const args = input.tool_input ?? {};
  const mode = input.permission_mode;
  try {
    let what = null;
    if (tool === "Bash") {
      what = commandChange(String(args.command ?? ""));
    } else if (tool === "Edit" || tool === "Write" || tool === "MultiEdit") {
      const path = normalise(String(args.file_path ?? ""));
      const cwd =
        typeof input.cwd === "string"
          ? normalise(input.cwd).replace(/\/+$/, "")
          : "";
      const relativePath =
        cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;
      const before = readFile(path);
      what = fileChange(
        path,
        before,
        guard.contentAfter(tool, args, before),
        relativePath,
      );
    }
    return what ? respond(mode, what) : null;
  } catch (error) {
    // Never let a bug wave a guarded change through.
    const target = normalise(String(args.file_path ?? args.command ?? ""));
    return CHECKED.test(target)
      ? respond(
          mode,
          `touches a file the quality gate guard checks, and the guard could not check it (${error.message})`,
        )
      : null;
  }
}

// --- Without the shared code ------------------------------------------------

// What the fallback looks for: the names of the files this guard and the
// dependency guard watch, and words that skip tests or hide code from the
// coverage. Coarse on purpose: it only has to hold until the files are fixed.
const FALLBACK_FILES =
  /vitest\.(?:config|workspace|projects)\.|coverage-scope\.mjs|check-changed-coverage\.mjs|check-quality-gates\.mjs|test-modes-reporter\.mjs|check-dependency-policy\.mjs|quality-gate-exceptions\.json|dependency-overrides\.json|quality-gate-guard\.mjs|dependency-guard\.mjs|workflows\/ci\.ya?ml|package\.json|\.npmrc|AGENTS\.md|\.claude\/settings/;
const FALLBACK_SKIPS =
  /\b(?:it|test|describe|suite|bench)\s*\.\s*(?:skip|only|todo|fails|skipIf|runIf)\b|\b[xf](?:it|test|describe)\s*\(|\bskip\s*\(|\b(?:v8|c8|istanbul)\s+ignore\b|\bnode:coverage\s+(?:ignore|disable)\b/i;

/**
 * The answer while the shared code cannot be loaded (`error`): ask or deny a
 * call that names a guarded file or would skip tests or hide code from the
 * coverage; let any other call through, with a warning for the user.
 */
export function fallback(input, error) {
  const tool = input.tool_name;
  const args = input.tool_input ?? {};
  const why = `the quality gate guard could not load its shared code (${String(error.message).split("\n")[0]})`;
  let text;
  if (tool === "Bash") {
    text = String(args.command ?? "");
  } else if (tool === "Edit" || tool === "Write" || tool === "MultiEdit") {
    const path = normalise(String(args.file_path ?? ""));
    if (FALLBACK_FILES.test(path)) {
      return respond(
        input.permission_mode,
        `edits ${basename(path)}, a file the guards watch, and ${why}, so it cannot check the change`,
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
      return respond(
        input.permission_mode,
        refused(
          `writes .fails or .todo into ${basename(path)} (${why}, so it cannot tell whether they are new)`,
        ),
      );
    }
  } else {
    return null;
  }
  if (FALLBACK_FILES.test(text) || FALLBACK_SKIPS.test(text)) {
    return respond(
      input.permission_mode,
      `may touch the test gates, and ${why}, so it cannot check the call`,
    );
  }
  return {
    systemMessage: `Warning: ${why}. Until it is fixed, it only asks about calls that name a guarded file or skip tests. Look for merge-conflict markers or syntax errors in scripts/check-quality-gates.mjs, scripts/check-dependency-policy.mjs (which it imports) and .claude/hooks/dependency-guard.mjs.`,
  };
}

// --- CLI ------------------------------------------------------------------

/**
 * Reads the hook input from stdin and writes the answer to stdout. Input that
 * is not JSON is let through without an answer; an input that is not an
 * object throws, so the hook fails and the call is blocked. Without the
 * shared code it answers with fallback().
 */
export function main({
  readStdin = () => readFileSync(0, "utf8"),
  write = (text) => process.stdout.write(text),
  readFile = readCurrent,
} = {}) {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    return;
  }
  const answer = loadError
    ? fallback(input, loadError)
    : decide(input, { readFile });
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

if (isEntryPoint()) main();
