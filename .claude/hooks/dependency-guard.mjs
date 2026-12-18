// Claude Code PreToolUse hook (see .claude/settings.json): stops Claude from
// quietly changing how dependency findings are handled.
//
// Before an Edit, Write, MultiEdit or Bash call that would add or change an
// npm override, edit the override approvals, weaken the audit job or its
// trigger in ci.yml, change npm's audit settings, run `npm audit fix --force`,
// or change this guard, the policy check or the policy section of AGENTS.md,
// it asks the user and shows them the risks. In a permission mode where no one
// would be asked (acceptEdits, bypassPermissions, dontAsk) it blocks the call
// and tells Claude to explain the change to the user instead.
//
// This is a speed bump for agents, not the gate: a determined shell command
// can get past it. The gate is scripts/check-dependency-policy.mjs in CI.
//
// decide() is the whole decision as a function of the hook input (tested in
// dependency-guard.test.mjs); main() reads stdin and writes the answer.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const ASK_MODES = new Set(["default", "auto", "plan"]);
const POLICY_HEADING = "## 7. DEPENDENCY OVERRIDES AND THE AUDIT GATE";
const RISKS =
  "An npm override forces a package version that its parent package was never released or tested with: it can break that package at runtime, it can silence an audit finding while the vulnerable code stays reachable, and it hides that a dependency is unmaintained. A weakened audit job lets new findings merge unnoticed.";

// --- What a call would change ---------------------------------------------

const normalise = (path) => path.replaceAll("\\", "/");

/** A file's current content, or "" when it does not exist. */
export const readCurrent = (path) =>
  existsSync(path) ? readFileSync(path, "utf8") : "";

/** The file content after the call, for the file-editing tools. */
export function contentAfter(tool, input, before) {
  if (tool === "Write") return input.content ?? "";
  const edits = tool === "MultiEdit" ? (input.edits ?? []) : [input];
  let text = before;
  for (const edit of edits) {
    const from = edit.old_string ?? "";
    const to = edit.new_string ?? "";
    if (from === "") continue;
    text = edit.replace_all
      ? text.split(from).join(to)
      : text.replace(from, () => to);
  }
  return text;
}

/** npm overrides, yarn resolutions and pnpm overrides, flattened by name. */
export function overridesOf(text) {
  const pkg = JSON.parse(text);
  return {
    ...Object.fromEntries(
      Object.entries(pkg.overrides ?? {}).map(([k, v]) => [
        `overrides.${k}`,
        v,
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(pkg.resolutions ?? {}).map(([k, v]) => [
        `resolutions.${k}`,
        v,
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(pkg.pnpm?.overrides ?? {}).map(([k, v]) => [
        `pnpm.overrides.${k}`,
        v,
      ]),
    ),
  };
}

/** The lines of a YAML block: `key:` at `indent` spaces up to the next key at that level or above. */
export function yamlBlock(text, key, indent) {
  const lines = text.split("\n");
  const start = lines.findIndex(
    (line) =>
      line === `${" ".repeat(indent)}${key}:` ||
      line.startsWith(`${" ".repeat(indent)}${key}: `),
  );
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(
    (line) => line.trim() !== "" && line.search(/\S/) <= indent,
  );
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join("\n");
}

/** The policy section of AGENTS.md, or null. */
export function policySection(text) {
  const start = text.indexOf(POLICY_HEADING);
  if (start === -1) return null;
  const next = text.slice(start + POLICY_HEADING.length).search(/\n#{1,2} /);
  return next === -1
    ? text.slice(start)
    : text.slice(start, start + POLICY_HEADING.length + next);
}

/** Why a file change needs approval, or null. */
export function fileChange(path, before, after) {
  if (before === after) return null;
  const name = basename(path);
  if (path.includes("/node_modules/")) return null;

  if (path.endsWith("/.github/dependency-overrides.json")) {
    return "changes the approvals of npm overrides (.github/dependency-overrides.json)";
  }
  if (
    path.endsWith("/scripts/check-dependency-policy.mjs") ||
    path.endsWith("/.claude/hooks/dependency-guard.mjs")
  ) {
    return `changes the dependency policy enforcement (${name})`;
  }
  if (/\/\.claude\/settings(\.local)?\.json$/.test(path)) {
    return `changes .claude/${name}, which can turn the dependency guard off`;
  }
  if (path.endsWith("/.github/workflows/ci.yml")) {
    const trigger = (text) => yamlBlock(text, "on", 0);
    const auditJob = (text) => yamlBlock(text, "dependency-audit", 2);
    return trigger(before) !== trigger(after) ||
      auditJob(before) !== auditJob(after)
      ? "changes the CI trigger or the dependency-audit job in .github/workflows/ci.yml"
      : null;
  }
  if (name === ".npmrc") {
    const auditLines = (text) =>
      text
        .split("\n")
        .filter((line) => /^\s*audit/.test(line))
        .join("\n");
    return auditLines(before) !== auditLines(after)
      ? "changes npm's audit settings in .npmrc"
      : null;
  }
  if (name === "AGENTS.md") {
    return policySection(before) !== policySection(after)
      ? "changes the dependency policy section of AGENTS.md"
      : null;
  }
  if (name === "package.json") {
    let old;
    let next;
    try {
      old = overridesOf(before || "{}");
      next = overridesOf(after);
    } catch {
      return "edits package.json into something that is not valid JSON, so the guard cannot tell whether overrides change";
    }
    const changed = Object.keys(next).filter(
      (key) => !isDeepStrictEqual(old[key], next[key]),
    );
    return changed.length > 0
      ? `adds or changes ${changed.length === 1 ? "an override" : "overrides"} in package.json (${changed.join(", ")})`
      : null;
  }
  return null;
}

const GUARDED_NAMES =
  /package\.json|dependency-overrides\.json|\.npmrc|workflows\/ci\.ya?ml|check-dependency-policy\.mjs|dependency-guard\.mjs|\.claude\/settings(\.local)?\.json|AGENTS\.md/;
// Shell constructs that write files: in-place editors, moves and copies,
// redirects into a guarded file, git commands that rewrite the work tree, and
// scripts that open files for writing.
const SHELL_WRITES = new RegExp(
  [
    /\bsed\s+(-[a-zA-Z]*i|--in-place)/,
    /\bperl\s+-[a-zA-Z]*i/,
    /\bawk\s+-i\b/,
    /\b(tee|mv|cp|rm|truncate|ed|patch)\s/,
    new RegExp(`>{1,2}\\s*["']?[^\\s;&|]*(${GUARDED_NAMES.source})`),
    /\bgit\s+(checkout|restore|apply|am|cherry-pick|stash\s+(pop|apply))\b/,
    /writeFile|\.write\(|open\([^)]*['"][wa+]/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
);

/** Why a shell command needs approval, or null. */
export function commandChange(command) {
  if (
    /\bnpm\s+(pkg\s+(set|delete)|set)\b[^\n;&|]*\b(overrides|resolutions)\b/.test(
      command,
    )
  ) {
    return "sets npm overrides with `npm pkg`";
  }
  if (/\bnpm\s+audit\s+fix\b[^\n;&|]*--force\b/.test(command)) {
    return "runs `npm audit fix --force`, which installs breaking upgrades or downgrades (for exceljs it proposed going back to 1.7.0)";
  }
  if (
    /\bnpm\s+config\s+(set|delete)\s+audit|\bnpm\s+set\s+audit/.test(command)
  ) {
    return "changes npm's audit configuration";
  }
  if (/\b(yarn|pnpm)\b[^\n]*\b(resolutions|overrides)\b/.test(command)) {
    return "sets yarn resolutions or pnpm overrides";
  }
  const file = command.match(GUARDED_NAMES)?.[0];
  return file && SHELL_WRITES.test(command)
    ? `may change ${file} from the shell, where the guard cannot see what changes`
    : null;
}

// --- Decision -------------------------------------------------------------

/** The hook's answer: ask in the modes where someone is asked, deny otherwise. */
export function respond(mode, what) {
  const output =
    mode === undefined || ASK_MODES.has(mode)
      ? {
          permissionDecision: "ask",
          permissionDecisionReason: `Dependency policy: this call ${what}. ${RISKS} Approve only if Claude has explained in the chat what changes, which advisory it addresses and why no real fix (upgrade, replace or remove the package) is possible. See AGENTS.md, section 7.`,
          additionalContext:
            "This call touched the dependency policy and needed the user's approval. If you have not explained it in the chat yet, do it now: what changes, which advisory it addresses, why no real fix is possible, and the risks (AGENTS.md, section 7).",
        }
      : {
          permissionDecision: "deny",
          permissionDecisionReason: `Blocked by the dependency policy guard (.claude/hooks/dependency-guard.mjs): this call ${what}. In the "${mode}" permission mode no one would be asked to approve it. Do not try another way (another tool or a shell edit). Stop and tell the user in the chat what exactly you want to change, which advisory or problem it addresses, why no real fix (upgrade, replace or remove the package) is possible, and the risks: ${RISKS} The user can make the change themselves, or switch to the default permission mode so they are asked.`,
        };
  return { hookSpecificOutput: { hookEventName: "PreToolUse", ...output } };
}

/**
 * The hook's answer to a parsed PreToolUse input ({ tool_name, tool_input,
 * permission_mode, cwd, ... }), or null to let the call through. `readFile`
 * gives a file's current content ("" when it does not exist), for the diff of
 * Edit and MultiEdit. An input that is not an object throws; any other error
 * asks or denies when the call names a guarded file.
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
      const before = readFile(path);
      what = fileChange(path, before, contentAfter(tool, args, before));
    }
    return what ? respond(mode, what) : null;
  } catch (error) {
    // Never let a bug wave a guarded change through.
    const target = String(args.file_path ?? args.command ?? "");
    return GUARDED_NAMES.test(normalise(target))
      ? respond(
          mode,
          `touches a guarded file, and the guard could not check it (${error.message})`,
        )
      : null;
  }
}

// --- CLI ------------------------------------------------------------------

/**
 * Reads the hook input from stdin and writes the answer to stdout. Input that
 * is not JSON is let through without an answer; an input that is not an
 * object throws, so the hook exits with an error and the call is blocked.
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
