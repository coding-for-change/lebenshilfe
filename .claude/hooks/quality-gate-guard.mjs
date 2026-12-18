// Claude Code PreToolUse hook (see .claude/settings.json): stops Claude from
// quietly weakening the test gates.
//
// Before an Edit, Write, MultiEdit or Bash call that would change the coverage
// settings in vitest.config.mts (raising a threshold is fine), the coverage
// scope, the changed-lines or quality-gate check, their exceptions, the "test"
// or "all-required" job in ci.yml (adding a job to its needs is fine), the
// test:coverage script, the test-gate rules in AGENTS.md or this guard, or
// that would add coverage ignore hints to code or skip, focus or postpone
// tests, it asks the user and shows them the risks. In a permission mode where
// no one would be asked (acceptEdits, bypassPermissions, dontAsk) it blocks
// the call and tells Claude to explain the change to the user instead.
//
// This is a speed bump for agents, not the gate: a determined shell command
// can get past it. The gate is scripts/check-quality-gates.mjs in CI, whose
// parsing this guard shares. The sibling dependency-guard.mjs covers
// dependency overrides, the audit job, .npmrc and .claude/settings.json.
//
// decide() is the whole decision as a function of the hook input (tested in
// quality-gate-guard.test.mjs); main() reads stdin and writes the answer.
import { readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AGGREGATOR_JOB,
  blankLiterals,
  coverageSection,
  hasIgnoreHint,
  hasSkip,
  isCodeFile,
  isTestFile,
  jobNeeds,
  objectEntries,
  TESTS_JOB,
  testScriptOf,
  thresholdsOf,
  workflowJobs,
} from "../../scripts/check-quality-gates.mjs";
import {
  ASK_MODES,
  contentAfter,
  markdownSection,
  normalise,
  readCurrent,
  shellWrites,
} from "./dependency-guard.mjs";

const SECTION_HEADING = "### TEST COVERAGE AND THE TEST GATES";
const RISKS =
  "The coverage floor, the changed-lines gate and the test steps in CI are what keep untested code out of production. A lowered threshold, a smaller coverage scope, an ignore hint or a skipped test lets them pass without tests, and a regression then stays hidden until users hit it.";

// --- What a call would change ---------------------------------------------

/** Whether `path` (absolute or relative, with "/") is the file `file` of the repository. */
const isFile = (path, file) => path === file || path.endsWith(`/${file}`);

/** The coverage section without its thresholds object, to compare the rest. */
function withoutThresholds(section) {
  if (section === null) return null;
  const thresholds = objectEntries(section).get("thresholds");
  return thresholds ? section.replace(thresholds, "{}") : section;
}

/** Why a change to a Vitest config needs approval, or null. */
export function coverageChange(name, before, after) {
  const was = coverageSection(before);
  const now = coverageSection(after);
  if (was === now) return null;
  const old = thresholdsOf(before) ?? {};
  const next = thresholdsOf(after) ?? {};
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

/** Why a change to ci.yml needs approval, or null. */
export function workflowChange(before, after) {
  const old = workflowJobs(before);
  const next = workflowJobs(after);
  const text = (jobs, id) => jobs.get(id)?.join("\n") ?? null;
  if (text(old, TESTS_JOB) !== text(next, TESTS_JOB)) {
    return `changes the "${TESTS_JOB}" job in .github/workflows/ci.yml`;
  }
  // Adding a job to the needs of the aggregator is what CI asks for.
  const withoutNeeds = (lines) =>
    lines
      ?.filter(
        (line) =>
          !/^ {4}needs:/.test(line) && !/^ {6,}- *[\w-]+\s*$/.test(line),
      )
      .join("\n") ?? null;
  const was = old.get(AGGREGATOR_JOB);
  const now = next.get(AGGREGATOR_JOB);
  const needsKept = (was ? jobNeeds(was) : []).every((id) =>
    (now ? jobNeeds(now) : []).includes(id),
  );
  return withoutNeeds(was) === withoutNeeds(now) && needsKept
    ? null
    : `changes the "${AGGREGATOR_JOB}" job in .github/workflows/ci.yml`;
}

const linesMatching = (text, test, keepComments) =>
  blankLiterals(text, { keepComments }).split("\n").filter(test).length;

/** Why a change to code or tests needs approval, or null. */
export function contentChange(path, before, after) {
  const name = basename(path);
  if (
    isTestFile(path) &&
    linesMatching(after, hasSkip, false) > linesMatching(before, hasSkip, false)
  ) {
    return `skips, focuses or postpones tests in ${name} (.skip, .only, .todo, .fails, skipIf/runIf, xit/xdescribe, fit or ctx.skip())`;
  }
  if (
    isCodeFile(path) &&
    !isTestFile(path) &&
    linesMatching(after, hasIgnoreHint, true) >
      linesMatching(before, hasIgnoreHint, true)
  ) {
    return `adds a coverage ignore hint to ${name}, which hides code from the coverage instead of testing it`;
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

  if (/(?:^|\/)vitest\.config\.[cm]?[jt]s$/.test(path)) {
    return (
      coverageChange(name, before, after) ??
      contentChange(relativePath, before, after)
    );
  }
  if (isFile(path, "scripts/coverage-scope.mjs")) {
    return "changes which files count for coverage (scripts/coverage-scope.mjs)";
  }
  if (
    isFile(path, "scripts/check-changed-coverage.mjs") ||
    isFile(path, "scripts/check-quality-gates.mjs") ||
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
    return testScriptOf(before || "{}") !== testScriptOf(after)
      ? "changes the test:coverage script in package.json, which CI runs for the tests and the coverage"
      : null;
  }
  if (name === "AGENTS.md") {
    return markdownSection(before, SECTION_HEADING) !==
      markdownSection(after, SECTION_HEADING)
      ? "changes the test-gate rules in AGENTS.md (section 7)"
      : null;
  }
  return contentChange(relativePath, before, after);
}

const GUARDED_NAMES =
  /vitest\.config\.[cm]?[jt]s|coverage-scope\.mjs|check-changed-coverage\.mjs|check-quality-gates\.mjs|quality-gate-exceptions\.json|quality-gate-guard\.mjs/;
const SHELL_WRITES = shellWrites(GUARDED_NAMES);
const CODE_WRITES = shellWrites(/\.[cm]?[jt]sx?\b/);
const SKIP_COMMAND =
  /\b(?:it|test|describe|suite|bench)\s*\.\s*(?:skip|only|todo|fails|skipIf|runIf)\b|\b[xf](?:it|test|describe)\s*\(/;

/** Why a shell command needs approval, or null. */
export function commandChange(command) {
  const file = command.match(GUARDED_NAMES)?.[0];
  if (file && SHELL_WRITES.test(command)) {
    return `may change ${file} from the shell, where the guard cannot see what changes`;
  }
  if (
    (hasIgnoreHint(command) || SKIP_COMMAND.test(command)) &&
    CODE_WRITES.test(command)
  ) {
    return "may add a coverage ignore hint or skip tests from the shell, where the guard cannot see what changes";
  }
  return null;
}

// --- Decision -------------------------------------------------------------

/** The hook's answer: ask in the modes where someone is asked, deny otherwise. */
export function respond(mode, what) {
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
  /vitest\.config|coverage-scope|check-changed-coverage|check-quality-gates|quality-gate-|workflows\/ci\.ya?ml|package\.json|AGENTS\.md|\.[cm]?[jt]sx?$/;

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
        contentAfter(tool, args, before),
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

// --- CLI ------------------------------------------------------------------

/**
 * Reads the hook input from stdin and writes the answer to stdout. Input that
 * is not JSON is let through without an answer; an input that is not an
 * object throws, so the hook fails and the call is blocked.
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
  const answer = decide(input, { readFile });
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
