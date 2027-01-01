// Claude Code PreToolUse hook (see .claude/settings.json): stops Claude from
// quietly changing how dependency findings are handled.
//
// Before an Edit, Write, MultiEdit or Bash call that would add or change an
// npm override, edit the override approvals, change the audit job (unless
// the change only makes it stricter: a stricter --audit-level, or steps added
// after its last step that only run a command), its trigger, the
// workflow-level env or add another top-level key (such as defaults) in
// ci.yml, create or write an .npmrc or an npm-shrinkwrap.json (the
// repository must not have either), change npm's audit settings, run
// `npm audit fix --force`, or change this guard, the policy check or the
// policy section of AGENTS.md, it asks the user in a short, plain prompt:
// what changes, and its risk. In a permission mode where no one would be
// asked (acceptEdits, bypassPermissions, dontAsk) it blocks the call and
// tells Claude to explain the change to the user instead.
//
// For Bash it reads the command the way the shell does:
// - a plain command line made only of a short list of reading commands (git
//   status, cat, grep, ..., and the repository's checks and tests in their
//   exact forms: isReadOnly()) passes, whatever files it names;
// - a command that writes a guarded file itself (a redirect, `sed -i`, a
//   sed `w`, `sort -o`, `cp`, `mv`, `rm`, `tee`, `patch`, `git diff
//   --output`, a linter's or test runner's output file, inline node,
//   python or perl code and the like) is refused in every mode: such a file
//   is changed with Edit, whose diff the user sees;
// - git commands that change a guarded file on the way (`git checkout --
//   <path>`, `git stash pop`, `git apply`, ...), the npm commands above, and
//   writes the guard cannot follow (to "$F", by a command it does not know)
//   ask, as above.
// Only the file a command actually writes counts (readLine()):
// - a guarded file that is only read, or only named in a commit message, a
//   PR body, a heredoc, a grep pattern or text that inline code writes into
//   another file, does not count;
// - a path outside every checkout (the scratchpad, /tmp, the home folder)
//   does not count, unless another command on the line may make it a
//   checkout's first; a guarded file in any checkout, a worktree in the
//   scratchpad too, does. The guard places paths after a `cd` at the start
//   of the line and with the variables the line sets to plain text;
// - inline code (node -e, python3 - <<EOF, perl -e, awk) counts for the
//   files it writes (judgeCode());
// - git checkout and git restore count for the guarded files that differ
//   from where git takes them (git diff), when git can say.
//
// The three guards (this one, quality-gate-guard.mjs and
// action-guards-guard.mjs) run side by side on every call. When more than
// one would ask, the first of them (GUARD_ORDER) asks once, with one text for
// all, and the others stay silent (speak()).
//
// This is a speed bump for agents, not the gate: a determined shell command
// can get past it. The gate is scripts/check-dependency-policy.mjs in CI.
//
// What counts as stricter comes from the policy check
// (scripts/check-dependency-policy.mjs, isSameOrStricter()), so the guard and
// CI agree. The guard loads it when it starts, not with a static import: if
// the check is broken (merge-conflict markers while rebasing), the guard
// still runs, and asks about every change to the audit job.
//
// decide() is the whole decision as a function of the hook input (tested in
// dependency-guard.test.mjs); main() reads stdin, agrees with the other
// guards who asks, and writes the answer.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

/** Where the policy check lives. */
export const POLICY = new URL(
  "../../scripts/check-dependency-policy.mjs",
  import.meta.url,
);
let policy = null;

/**
 * Loads the policy check from `url`; returns the error when it cannot be
 * loaded (then the guard asks about every change to the audit job), or null.
 */
export async function loadPolicy(url = POLICY) {
  try {
    policy = await import(url.href);
    return null;
  } catch (error) {
    policy = null;
    return error;
  }
}

await loadPolicy();

/** Permission modes in which the user is asked; in the others no one is. */
export const ASK_MODES = new Set(["default", "auto", "plan"]);
const POLICY_HEADING = "### DEPENDENCY OVERRIDES AND THE AUDIT GATE";
const RISKS =
  "An npm override forces a package version that its parent package was never released or tested with: it can break that package at runtime, it can silence an audit finding while the vulnerable code stays reachable, and it hides that a dependency is unmaintained. A weakened audit job lets new findings merge unnoticed.";
const CONTEXT =
  "If you have not explained it in the chat yet, do it now: what changes, which advisory it addresses, why no real fix is possible, and the risks (AGENTS.md, section 7).";

// --- What the user reads ------------------------------------------------------

// A finding is what a call would change that a person has to see:
// - decision: "ask", or "deny" for a call refused in every mode
// - why: what the call does, for Claude (and the tests): "this call <why>"
// - say: for the user, { verb, part, file, how } ("<verb> <part> in
//   <file><how>.") or { text } (a whole sentence)
// - risk: one sentence, matched to the file
// - context (ask): what Claude has to do once the user was asked
// - refusal (deny): what Claude should do instead

/** The last sentence of every prompt. */
export const EXPLAINED =
  "Approve only if Claude has explained this change in the chat first.";
/** Why a shell command that writes a guarded file itself is refused. */
export const USE_EDIT =
  "Change this file with the Edit tool, so the developer sees a short, readable diff.";
// How a shell command changes a file, at the end of "May change <part> in
// <file>". The same in every guard, so that their sentences merge.
export const VIA_GIT = ", through git, which shows no diff";
export const VIA_SHELL = ", through the shell, which shows no diff";
export const VIA_UNREADABLE = ", through a command the guard cannot read";
// Risks that more than one guard names in the same words, so that a combined
// prompt says them once.
export const RULES_RISK =
  "Weaker rules there let agents skip these checks without asking.";
export const SETTINGS_RISK = "A change there can switch the guard hooks off.";
export const GUARD_RISK = "A weaker guard stops asking before such changes.";

const OVERRIDE_RISK =
  "An override forces a package version that its parent package was never tested with, and it can hide a known vulnerability.";
const AUDIT_RISK =
  "A weaker audit lets packages with known vulnerabilities merge unnoticed.";
const APPROVALS_RISK = "An approval there lets an npm override pass CI.";
const CHECK_RISK =
  "A weaker check lets unapproved overrides or a weaker audit pass CI.";
const NPMRC_RISK =
  "Settings in an .npmrc can make the audit pass with vulnerable packages, so the repository must not have one.";
const SHRINKWRAP_RISK =
  "npm would then audit other versions than the ones the Docker image installs, so the repository must not have one.";
const NPM_SETTINGS_RISK =
  "npm settings such as offline, omit or registry can make the audit pass with vulnerable packages.";
const FORCE_RISK =
  "It installs breaking upgrades or downgrades without review (for exceljs it proposed going back to 1.7.0).";

/** "a", "a and b", "a, b and c". */
export const joinAnd = (items) =>
  items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** The sentence of one `say` (see the findings above). */
const sentence = (say) =>
  say.text ?? `${say.verb} ${say.part} in ${say.file}${say.how ?? ""}.`;

/**
 * The text of the permission prompt for findings of one call, from one guard
 * or several: what changes, one sentence per file (parts of the same file
 * joined), then each risk once, then EXPLAINED.
 */
export function promptText(findings) {
  const sentences = new Map();
  for (const { say } of findings) {
    const key = say.text ?? `${say.verb}\n${say.file}\n${say.how ?? ""}`;
    const parts = sentences.get(key)?.parts ?? [];
    if (say.part !== undefined && !parts.includes(say.part)) {
      parts.push(say.part);
    }
    sentences.set(key, { ...say, parts });
  }
  const risks = [
    ...new Set(findings.map((finding) => finding.risk).filter(Boolean)),
  ];
  return [
    ...[...sentences.values()].map((say) =>
      sentence({ ...say, part: joinAnd(say.parts) }),
    ),
    ...risks,
    EXPLAINED,
  ].join(" ");
}

/** The guards in the order .claude/settings.json runs them. */
export const GUARD_ORDER = ["dependency", "quality", "action"];

/**
 * The answer that asks once for the findings of several guards (each an ask).
 */
export function askAnswer(findings) {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: promptText(findings),
      additionalContext: [
        ...new Set(findings.map((finding) => finding.context)),
      ].join("\n"),
    },
  };
}

/**
 * What the guard `self` writes when its own finding asks a person:
 * `findings` holds every guard's finding for the call by name (GUARD_ORDER):
 * null when it lets the call through, undefined when this process could not
 * work it out. When an earlier guard asks too, nothing: that guard asks for
 * both. Otherwise one prompt for every guard that asks. While an earlier
 * guard's finding is unknown, its own answer (`own`): a second prompt is
 * better than none.
 */
export function speak(self, findings, own) {
  const earlier = GUARD_ORDER.slice(0, GUARD_ORDER.indexOf(self));
  if (earlier.some((name) => findings[name] === undefined)) return own;
  if (earlier.some((name) => findings[name]?.decision === "ask")) return null;
  const asking = GUARD_ORDER.map((name) => findings[name]).filter(
    (finding) => finding?.decision === "ask",
  );
  return asking.length > 1 ? askAnswer(asking) : own;
}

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

// --- What a call would change ---------------------------------------------

export const normalise = (path) => path.replaceAll("\\", "/");

/** A file's current content, or "" when it does not exist. */
export const readCurrent = (path) =>
  existsSync(path) ? readFileSync(path, "utf8") : "";

/**
 * A text with Windows line endings (CRLF) as Unix ones (LF). Claude Code's
 * Edit finds an `old_string` whatever the line endings of the file, so the
 * guard compares the texts this way too.
 */
export const lf = (text) => text.replaceAll("\r\n", "\n");

/** An edit the guard cannot repeat: its `old_string` is not in the file. */
export class EditMismatch extends Error {}

/**
 * The file content after the call, for the file-editing tools, with LF line
 * endings. An empty `old_string` creates a file that does not exist yet (and
 * changes nothing in one that does: Claude Code refuses that). Throws
 * EditMismatch when an `old_string` is not in the text: Claude Code may still
 * find it (it also matches curly quotes as straight ones), so the guard
 * cannot tell what the edit does.
 */
export function contentAfter(tool, input, before) {
  if (tool === "Write") return lf(input.content ?? "");
  const edits = tool === "MultiEdit" ? (input.edits ?? []) : [input];
  let text = lf(before);
  for (const edit of edits) {
    const from = lf(edit.old_string ?? "");
    const to = lf(edit.new_string ?? "");
    if (from === "") {
      if (text === "") text = to;
      continue;
    }
    if (!text.includes(from)) {
      throw new EditMismatch(
        "the text to replace is not in the file as the guard reads it",
      );
    }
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

/**
 * The lines of a YAML block: `key:` at `indent` spaces up to the next key at
 * that level or above. Comments do not end it, wherever they start: YAML
 * ignores them, so a line after a comment at column 0 still belongs to the
 * block (as in blocksOf() of the policy check).
 */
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
    (line) =>
      line.trim() !== "" &&
      !line.trimStart().startsWith("#") &&
      line.search(/\S/) <= indent,
  );
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join("\n");
}

// The workflow-level keys of ci.yml that cannot change how the audit runs,
// written plainly; `on:` and `env:` are compared on their own. Any other
// top-level line (`defaults:`, or a key in another YAML spelling such as
// `"defaults":`, `defaults :` or `? defaults`) counts: the policy check
// refuses it.
const PLAIN_TOP_LEVEL =
  /^(name|run-name|on|permissions|env|concurrency|jobs):(\s|$)/;

/**
 * The other top-level lines of a YAML text (see PLAIN_TOP_LEVEL), each with
 * the lines below it that are not blank or comments, joined by newlines.
 */
export function otherTopLevel(text) {
  const blocks = [];
  let block = null;
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (line.startsWith(" ")) {
      block?.push(line);
    } else if (PLAIN_TOP_LEVEL.test(line)) {
      block = null;
    } else {
      block = [line];
      blocks.push(block);
    }
  }
  return blocks.map((lines) => lines.join("\n"));
}

/** The text under `heading` in a Markdown file, up to the next heading of level 1 to 3, or null. */
export function markdownSection(text, heading) {
  const start = text.indexOf(heading);
  if (start === -1) return null;
  const next = text.slice(start + heading.length).search(/\n#{1,3} /);
  return next === -1
    ? text.slice(start)
    : text.slice(start, start + heading.length + next);
}

// The npm settings that change what `npm audit` checks, for
// `npm config set` into the user's ~/.npmrc (it reaches the audits run on
// this machine). The repository must not have an .npmrc at all, so any
// write to one there counts, whatever it sets.
export const NPMRC_AUDIT_KEYS = [
  "audit",
  "audit-level",
  "omit",
  "include",
  "production",
  "only",
  "registry",
  // npm audit then never asks the registry and finds nothing.
  "offline",
  // npm audit then checks fresh versions instead of the locked ones.
  "package-lock",
  // These point npm at another settings file.
  "userconfig",
  "globalconfig",
];

/** Whether an npm setting name changes what the audit checks. */
export function isAuditSetting(name) {
  const key = name
    .trim()
    .replace(/\[\]$/, "")
    .replace(/^(["'])(.*)\1$/, "$2")
    .replace(/\[\]$/, "")
    .toLowerCase()
    .replaceAll("_", "-");
  return NPMRC_AUDIT_KEYS.includes(key) || key.endsWith(":registry");
}

/** Whether a file name is .npmrc, in any letter case (macOS opens `.NPMRC` as `.npmrc`). */
const isNpmrcName = (name) => name.toLowerCase() === ".npmrc";

/** Whether a file name is npm-shrinkwrap.json, in any letter case. */
const isShrinkwrapName = (name) => name.toLowerCase() === "npm-shrinkwrap.json";

const NPMRC_CHANGE =
  "creates or writes an .npmrc: the repository must not have one, and npm settings in an .npmrc (offline, package-lock, omit, registry and many more) can make the audit pass with vulnerable packages in the lockfile";

/** The dependency policy (a subsection of section 7) of AGENTS.md, or null. */
export const policySection = (text) => markdownSection(text, POLICY_HEADING);

const SHRINKWRAP_CHANGE =
  "creates or writes an npm-shrinkwrap.json: the repository must not have one, because npm reads it instead of package-lock.json, so the audit would check its versions while the Docker image installs the vulnerable ones locked in package-lock.json";

/**
 * Whether the audit job (yamlBlock(), or null) is the same after the call,
 * or only stricter: a stricter --audit-level, or steps added after its last
 * step that only run a command. Any other change counts, a comment too.
 * Without the policy check (loadPolicy()) only the same job is.
 */
export function auditJobKept(before, after) {
  if (before === after) return true;
  if (policy === null || before === null || after === null) return false;
  return policy.isSameOrStricter(
    before.split("\n"),
    after.split("\n"),
    policy.JOB_STRICTER.stricter,
  );
}

/**
 * What a file change needs approval for (a finding, see above), or null.
 * `shown`: the path as the user reads it (relative to the session's
 * directory).
 */
export function fileChange(path, before, after, shown = path) {
  const name = basename(path);
  if (path.includes("/node_modules/")) return null;
  // Any write, even one that leaves the text as it is: an empty Write
  // creates the file.
  if (isNpmrcName(name)) {
    return ask(
      NPMRC_CHANGE,
      { text: `Creates or changes ${shown}, an npm settings file.` },
      NPMRC_RISK,
    );
  }
  if (isShrinkwrapName(name)) {
    return ask(
      SHRINKWRAP_CHANGE,
      { text: `Creates or changes ${shown}, a second npm lockfile.` },
      SHRINKWRAP_RISK,
    );
  }
  if (before === after) return null;

  if (path.endsWith("/.github/dependency-overrides.json")) {
    return ask(
      "changes the approvals of npm overrides (.github/dependency-overrides.json)",
      changes("the approvals of npm overrides", shown),
      APPROVALS_RISK,
    );
  }
  if (path.endsWith("/scripts/check-dependency-policy.mjs")) {
    return ask(
      `changes the dependency policy enforcement (${name})`,
      changes("the dependency policy check", shown),
      CHECK_RISK,
    );
  }
  if (path.endsWith("/.claude/hooks/dependency-guard.mjs")) {
    return ask(
      `changes the dependency policy enforcement (${name})`,
      changes("the dependency guard", shown),
      GUARD_RISK,
    );
  }
  if (/\/\.claude\/settings(\.local)?\.json$/.test(path)) {
    return ask(
      `changes .claude/${name}, which can turn the dependency guard off`,
      changes("the hook settings", shown),
      SETTINGS_RISK,
    );
  }
  if (path.endsWith("/.github/workflows/ci.yml")) {
    // The trigger, the workflow-level env and defaults (they reach every
    // job) and the audit job itself, which may only get stricter.
    const parts = (text) => [
      yamlBlock(text, "on", 0),
      yamlBlock(text, "env", 0),
      otherTopLevel(text),
    ];
    const job = (text) => yamlBlock(text, "dependency-audit", 2);
    const changed = [
      ...(isDeepStrictEqual(parts(before), parts(after))
        ? []
        : ["the workflow's trigger or top-level settings"]),
      ...(auditJobKept(job(before), job(after))
        ? []
        : ["the dependency-audit job"]),
    ];
    return changed.length === 0
      ? null
      : ask(
          "changes the CI trigger, the workflow-level env, defaults or another top-level key, or the dependency-audit job in .github/workflows/ci.yml",
          changes(joinAnd(changed), shown),
          AUDIT_RISK,
        );
  }
  if (name === "AGENTS.md") {
    return policySection(before) !== policySection(after)
      ? ask(
          "changes the dependency policy section of AGENTS.md",
          changes(ABOUT["AGENTS.md"][0], shown),
          RULES_RISK,
        )
      : null;
  }
  if (name === "package.json") {
    let old;
    let next;
    try {
      old = overridesOf(before || "{}");
      next = overridesOf(after);
    } catch {
      return ask(
        "edits package.json into something that is not valid JSON, so the guard cannot tell whether overrides change",
        {
          text: `Makes ${shown} invalid JSON, so the guard cannot check its npm overrides.`,
        },
        OVERRIDE_RISK,
      );
    }
    const changed = Object.keys(next).filter(
      (key) => !isDeepStrictEqual(old[key], next[key]),
    );
    return changed.length > 0
      ? ask(
          `adds or changes ${changed.length === 1 ? "an override" : "overrides"} in package.json (${changed.join(", ")})`,
          changes(`the npm overrides (${changed.join(", ")})`, shown),
          OVERRIDE_RISK,
        )
      : null;
  }
  return null;
}

// --- Reading shell commands -------------------------------------------------

/** A command line the shell could not run either (an unterminated quote, ...). */
export class ShellSyntaxError extends Error {}

// zsh, which runs the Bash tool here, also writes with >! and >>!.
const OUTPUT_REDIRECTS = new Set([
  ">",
  ">>",
  ">|",
  ">!",
  ">>!",
  "&>",
  "&>>",
  "<>",
  ">&",
]);
const REDIRECTS = [
  "&>>",
  "&>",
  "<<<",
  "<<-",
  "<<",
  "<>",
  "<&",
  "<",
  ">>!",
  ">>",
  ">|",
  ">!",
  ">&",
  ">",
];

/**
 * Splits a command line into simple commands, the way bash does. Returns
 * { commands, end }: each command is { words, redirects, input, pipeline }:
 * - words: { text, dynamic, quoted }: the text without quotes; `dynamic` when
 *   it expands at run time ($VAR, $(...), `...`)
 * - redirects: { op, target } (a word)
 * - input: the bodies of heredocs and here-strings, which are data
 * - pipeline: commands joined by `|` share the number
 * - depth: how many subshells it runs in: ( ... ), $(...), `...`, <(...)
 * The commands inside $(...), `...`, <(...) and inside heredocs with an
 * unquoted delimiter come as commands of their own. `stop` (")" or "`") ends a
 * nested command at that character; `end` is its index.
 */
export function parseShell(source, start = 0, stop = null, ids = { next: 0 }) {
  const commands = [];
  let pipeline = ids.next++;
  let command;
  let word = null;
  let redirect = null;
  let groups = 0;
  const pending = [];
  const newCommand = () => {
    command = { words: [], redirects: [], input: [], pipeline };
  };
  newCommand();
  // The word's unquoted text, with each quoted or substituted part as "Q":
  // where the shell would expand braces ({a,b}, {1..3}).
  let shape = "";
  const append = (
    text,
    { dynamic = false, quoted = false, literal = quoted } = {},
  ) => {
    word ??= { text: "", dynamic: false, quoted: false };
    word.text += text;
    word.dynamic ||= dynamic;
    word.quoted ||= quoted;
    shape += literal ? "Q" : text;
  };
  const endWord = () => {
    if (word === null) return;
    // The shell turns {-o,x} into two words: what the guards read is not
    // what runs.
    if (/\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(shape)) {
      word.dynamic = true;
      word.braces = true;
    }
    shape = "";
    if (redirect === "<<" || redirect === "<<-") {
      pending.push({ command, delimiter: word.text, quoted: word.quoted });
      command.heredoc = true;
    } else if (redirect === "<<<") {
      command.input.push(word.text);
    } else if (redirect !== null) {
      command.redirects.push({ op: redirect, target: word });
    } else {
      command.words.push(word);
    }
    redirect = null;
    word = null;
  };
  const endCommand = (samePipeline = false) => {
    endWord();
    if (redirect !== null) {
      throw new ShellSyntaxError(`"${redirect}" without a target`);
    }
    if (
      command.words.length > 0 ||
      command.redirects.length > 0 ||
      command.input.length > 0 ||
      command.heredoc
    ) {
      command.depth = groups;
      commands.push(command);
    }
    if (!samePipeline) pipeline = ids.next++;
    newCommand();
  };
  // Reads $(...) or `...` from `i` (after the opening), adds its commands and
  // returns the index after it.
  const substitution = (i, close) => {
    const inner = parseShell(source, i, close, ids);
    for (const nested of inner.commands) nested.depth += groups + 1;
    commands.push(...inner.commands);
    append(source.slice(i - (close === ")" ? 2 : 1), inner.end + 1), {
      dynamic: true,
      literal: true,
    });
    return inner.end + 1;
  };
  // Reads the heredoc bodies that start after the newline at `i`.
  const heredocBodies = (i) => {
    let at = i + 1;
    for (const { command: owner, delimiter, quoted } of pending.splice(0)) {
      const lines = [];
      for (;;) {
        if (at >= source.length) {
          throw new ShellSyntaxError(`heredoc "${delimiter}" is not closed`);
        }
        const end = source.indexOf("\n", at);
        const line = source.slice(at, end === -1 ? source.length : end);
        at = end === -1 ? source.length : end + 1;
        if (line.replace(/^\t+/, "") === delimiter) break;
        lines.push(line);
      }
      const body = lines.join("\n");
      owner.input.push(body);
      if (!quoted) commands.push(...expansionsIn(body, ids));
    }
    return at;
  };

  const at = (pattern) => {
    pattern.lastIndex = i;
    return pattern.exec(source)?.[0];
  };
  let i = start;
  while (i < source.length) {
    const char = source[i];
    if (char === stop && stop === "`") {
      endCommand();
      return { commands, end: i };
    }
    if (char === "\\") {
      if (source[i + 1] !== "\n") {
        append(source[i + 1] ?? "", { literal: true });
      }
      i += 2;
    } else if (char === "'") {
      const end = source.indexOf("'", i + 1);
      if (end === -1) throw new ShellSyntaxError("unterminated ' quote");
      append(source.slice(i + 1, end), { quoted: true });
      i = end + 1;
    } else if (source.startsWith("$'", i)) {
      // ANSI-C quoting: $'\x2do' is "-o", $'\101GENTS.md' is "AGENTS.md".
      let j = i + 2;
      let text = "";
      while (j < source.length && source[j] !== "'") {
        if (source[j] === "\\" && j + 1 < source.length) {
          const [decoded, length] = ansiEscape(source, j + 1);
          text += decoded;
          j += 1 + length;
        } else {
          text += source[j];
          j++;
        }
      }
      if (j >= source.length)
        throw new ShellSyntaxError("unterminated $' quote");
      append(text, { quoted: true });
      i = j + 1;
    } else if (char === '"') {
      append("", { quoted: true });
      let j = i + 1;
      while (j < source.length && source[j] !== '"') {
        if (source[j] === "\\" && '"\\$`\n'.includes(source[j + 1])) {
          if (source[j + 1] !== "\n") {
            append(source[j + 1], { literal: true });
          }
          j += 2;
        } else if (source.startsWith("$(", j)) {
          j = substitution(j + 2, ")");
        } else if (source[j] === "`") {
          j = substitution(j + 1, "`");
        } else {
          append(source[j], { dynamic: source[j] === "$", literal: true });
          j++;
        }
      }
      if (j >= source.length)
        throw new ShellSyntaxError('unterminated " quote');
      i = j + 1;
    } else if (source.startsWith("$(", i)) {
      i = substitution(i + 2, ")");
    } else if (char === "`") {
      i = substitution(i + 1, "`");
    } else if (at(/[<>]\(/y)) {
      i = substitution(i + 2, ")");
    } else if (char === "$") {
      append("$", { dynamic: true });
      i++;
    } else if (char === "#" && word === null) {
      const end = source.indexOf("\n", i);
      i = end === -1 ? source.length : end;
    } else if (char === " " || char === "\t") {
      endWord();
      i++;
    } else if (char === "\n") {
      endCommand();
      i = pending.length > 0 ? heredocBodies(i) : i + 1;
    } else if (char === "(") {
      endCommand();
      groups++;
      i++;
    } else if (char === ")") {
      if (groups === 0 && stop === ")") {
        endCommand();
        if (pending.length > 0) {
          throw new ShellSyntaxError("heredoc is not closed");
        }
        return { commands, end: i };
      }
      if (groups === 0) throw new ShellSyntaxError('unmatched ")"');
      endCommand();
      groups--;
      i++;
    } else if (at(/&&|\|\||;;&?|;&|;|&(?!>)/y)) {
      const separator = at(/&&|\|\||;;&?|;&|;|&(?!>)/y);
      endCommand();
      i += separator.length;
    } else if (at(/\|&?/y)) {
      const pipe = at(/\|&?/y);
      endCommand(true);
      i += pipe.length;
    } else {
      const op = REDIRECTS.find((candidate) => source.startsWith(candidate, i));
      if (op) {
        // A file descriptor number right before it belongs to the operator.
        if (word !== null && /^\d+$/.test(word.text) && !word.quoted) {
          word = null;
          shape = "";
        } else {
          endWord();
        }
        if (redirect !== null) {
          throw new ShellSyntaxError(`"${redirect}" without a target`);
        }
        redirect = op;
        i += op.length;
      } else {
        append(char);
        i++;
      }
    }
  }
  if (stop !== null) throw new ShellSyntaxError(`missing "${stop}"`);
  endCommand();
  if (pending.length > 0) throw new ShellSyntaxError("heredoc is not closed");
  return { commands, end: source.length };
}

const ANSI_ESCAPES = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
};

/**
 * The escape of $'...' that starts at `at` (after the backslash), as bash
 * and zsh read it: [its text, how many characters it takes].
 */
export function ansiEscape(source, at) {
  const char = source[at];
  if (char in ANSI_ESCAPES) return [ANSI_ESCAPES[char], 1];
  const code = (pattern, base, skip) => {
    const digits = pattern.exec(source.slice(at + skip))?.[0] ?? "";
    return digits === ""
      ? null
      : [String.fromCodePoint(parseInt(digits, base)), skip + digits.length];
  };
  if (/[0-7]/.test(char)) return code(/^[0-7]{1,3}/, 8, 0);
  if (char === "x") return code(/^[0-9a-fA-F]{1,2}/, 16, 1) ?? ["\\x", 1];
  if (char === "u") return code(/^[0-9a-fA-F]{1,4}/, 16, 1) ?? ["\\u", 1];
  if (char === "U") return code(/^[0-9a-fA-F]{1,8}/, 16, 1) ?? ["\\U", 1];
  if (char === "c" && at + 1 < source.length) {
    return [String.fromCharCode(source.charCodeAt(at + 1) & 0x1f), 2];
  }
  return [`\\${char}`, 1];
}

/** The commands in the $(...) and `...` of a text that the shell expands (an unquoted heredoc). */
function expansionsIn(text, ids) {
  const found = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
    } else if (text.startsWith("$(", i) || text[i] === "`") {
      const close = text[i] === "`" ? "`" : ")";
      const inner = parseShell(text, i + (close === ")" ? 2 : 1), close, ids);
      for (const nested of inner.commands) nested.depth += 1;
      found.push(...inner.commands);
      i = inner.end;
    }
  }
  return found;
}

const word = (text) => ({ text, dynamic: false, quoted: false });

/**
 * Options and operands of a command's arguments, getopt style. `values`:
 * the options that take a value, as "-x" or "--long".
 */
export function getopt(args, values = []) {
  const options = [];
  const operands = [];
  let afterDashes = false;
  for (let i = 0; i < args.length; i++) {
    const { text } = args[i];
    // What xargs or find -exec passes on (fed) is a file, not an option.
    if (afterDashes || args[i].fed || !text.startsWith("-") || text === "-") {
      operands.push(args[i]);
    } else if (text === "--") {
      afterDashes = true;
      operands.dashes = operands.length;
    } else if (text.startsWith("--")) {
      const [name, value] = text.split(/=(.*)/s, 2);
      options.push({
        name,
        value: value ?? (values.includes(name) ? args[++i]?.text : undefined),
      });
    } else {
      for (let j = 1; j < text.length; j++) {
        const name = `-${text[j]}`;
        if (values.includes(name)) {
          const value = text.slice(j + 1);
          options.push({ name, value: value === "" ? args[++i]?.text : value });
          break;
        }
        options.push({ name });
      }
    }
  }
  return {
    options,
    operands,
    has: (...names) => options.some((option) => names.includes(option.name)),
    values: (...names) =>
      options
        .filter((option) => names.includes(option.name))
        .map((option) => option.value)
        .filter((value) => value !== undefined),
  };
}

const RESERVED = new Set([
  "!",
  "{",
  "}",
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "do",
  "done",
  "while",
  "until",
  "time",
  "coproc",
]);
// Commands that run the command in their arguments, with the options of
// theirs that take a value.
const WRAPPERS = {
  sudo: ["-u", "-g", "-C", "-h", "-p", "-U", "-r", "-t", "-D"],
  doas: ["-u", "-C"],
  env: ["-u", "-C", "-S", "--unset", "--chdir", "--split-string"],
  command: [],
  builtin: [],
  exec: ["-a"],
  nohup: [],
  nice: ["-n", "--adjustment"],
  ionice: ["-c", "-n", "-p"],
  stdbuf: ["-i", "-o", "-e"],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  caffeinate: ["-t", "-w"],
  chronic: [],
  unbuffer: [],
};
const SHELLS = /^(?:ba|z|k|da|fi)?sh$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** The paths and name patterns of a find command: what it hands to -exec. */
function findPaths(args) {
  const first = args.findIndex((arg) => /^[-(!]/.test(arg.text));
  const paths = first === -1 ? args : args.slice(0, first);
  const patterns = args.filter((_, i) =>
    /^-(i?name|i?path|i?wholename|i?regex)$/.test(args[i - 1]?.text ?? ""),
  );
  return [...paths, ...patterns];
}

/**
 * The simple commands a command line runs, with wrappers (sudo, env, xargs,
 * find -exec, `sh -c`, eval, a shell reading a heredoc) unwrapped: each is
 * { name, args, assignments, redirects, input, from, pipeline }. `from`: the
 * words of the commands before it in its pipeline (what xargs passes on) or
 * of the find whose -exec it is: its arguments may come from there.
 */
export function simpleCommands(source) {
  const { commands } = parseShell(source);
  const result = [];
  commands.forEach((command, index) => {
    const before = commands
      .slice(0, index)
      .filter((other) => other.pipeline === command.pipeline)
      .flatMap((other) => [...other.words, ...other.input.map(word)]);
    result.push(
      ...unwrap(command.words, { ...command, assignments: [], from: before }),
    );
  });
  return result;
}

function unwrap(words, context) {
  const assignments = [...context.assignments];
  // env -C dir, sudo -D dir: the command runs in another folder.
  let chdir = context.chdir === true;
  let i = 0;
  for (;;) {
    while (
      i < words.length &&
      (RESERVED.has(words[i].text) || ASSIGNMENT.test(words[i].text))
    ) {
      if (ASSIGNMENT.test(words[i].text)) assignments.push(words[i].text);
      i++;
    }
    const name = words[i]?.text;
    if (name === undefined || !(name in WRAPPERS)) break;
    i++;
    if (name === "timeout") {
      const { operands } = getopt(words.slice(i), WRAPPERS.timeout);
      const duration = operands[0];
      i = duration ? words.indexOf(duration, i) + 1 : words.length;
      continue;
    }
    while (i < words.length && words[i].text.startsWith("-")) {
      const option = words[i].text.split("=")[0];
      if (
        (name === "env" && /^(-C|--chdir)/.test(option)) ||
        (name === "sudo" && /^(-D|--chdir)/.test(option))
      ) {
        chdir = true;
      }
      i +=
        WRAPPERS[name].includes(option) && !words[i].text.includes("=") ? 2 : 1;
    }
  }
  const name = words[i]?.text;
  const args = words.slice(i + 1);
  const self = { ...context, name, args, assignments, ...(chdir && { chdir }) };
  if (name === undefined) {
    return context.redirects.length > 0 ||
      context.input.length > 0 ||
      assignments.length > 0
      ? [self]
      : [];
  }
  const nested = (text) =>
    simpleCommands(text).map((inner) => ({
      ...inner,
      assignments: [...assignments, ...inner.assignments],
    }));
  if (SHELLS.test(basename(name))) {
    const { values, operands } = getopt(args, ["-c", "-o", "-O"]);
    const script = values("-c");
    if (script.length > 0) return [self, ...script.flatMap(nested)];
    if (operands.length === 0) return [self, ...context.input.flatMap(nested)];
    return [self];
  }
  if (name === "eval") {
    return [self, ...nested(args.map((arg) => arg.text).join(" "))];
  }
  if (name === "xargs") {
    const { operands } = getopt(args, [
      "-I",
      "-n",
      "-P",
      "-L",
      "-d",
      "-E",
      "-s",
      "-a",
      "--delimiter",
      "--arg-file",
      "--max-args",
      "--max-procs",
      "--max-lines",
      "--replace",
      "--eof",
    ]);
    const start = operands[0] ? args.indexOf(operands[0]) : args.length;
    return [
      self,
      ...unwrap(args.slice(start), {
        ...context,
        assignments,
        fed: true,
        from: [...context.from, ...context.input.map(word)],
      }),
    ];
  }
  if (name === "find") {
    const found = [self];
    let at = 0;
    while (at < args.length) {
      if (/^-(exec|execdir|ok|okdir)$/.test(args[at].text)) {
        const end = args.findIndex(
          (arg, k) => k > at && (arg.text === ";" || arg.text === "+"),
        );
        const stopAt = end === -1 ? args.length : end;
        found.push(
          ...unwrap(args.slice(at + 1, stopAt), {
            ...context,
            redirects: [],
            input: [],
            assignments,
            fed: true,
            from: findPaths(args.slice(0, at)),
          }),
        );
        at = stopAt + 1;
      } else {
        at++;
      }
    }
    return found;
  }
  return [self];
}

// --- What a shell command writes ------------------------------------------

/** Whether an option list asks for recursion (cp -r, rm -rf, rsync -a, ...). */
const recursive = (opts) =>
  opts.has("-r", "-R", "-a", "--recursive", "--archive");

/** A path joined to a directory, as the word cp/mv/ln would write to. */
const joinedWord = (directory, source) => ({
  text: `${directory.text.replace(/\/+$/, "")}/${basename(source.text.replace(/\/+$/, ""))}`,
  dynamic: directory.dynamic || source.dynamic,
  quoted: false,
});

/**
 * Writes of cp, mv, ln, install and rsync: the destination; into a directory,
 * each source's name there (with `ifDirectory` when the destination may be
 * a file instead); a source ending in `/` or `/.` (its contents), the
 * destination's whole tree (for ditto every source: it copies contents);
 * for mv, the sources too.
 */
function copyWrites(args, values, { move = false, contents = false } = {}) {
  const opts = getopt(args, ["-t", "--target-directory", ...values]);
  const directory = opts.values("-t", "--target-directory").at(-1);
  let sources = opts.operands;
  let destination;
  if (directory !== undefined) {
    destination = word(directory);
  } else {
    destination = sources.at(-1);
    sources = sources.slice(0, -1);
  }
  if (!destination) return [];
  const intoDirectory =
    directory !== undefined ||
    sources.length > 1 ||
    /(^|\/)(\.{1,2}|~)?\/?$/.test(destination.text);
  const tree = move || recursive(opts);
  const writes = [{ target: destination, data: [] }];
  for (const source of sources) {
    if (move) writes.push({ target: source, tree: true, data: [] });
    if (contents || /(^|\/)\.?$/.test(source.text)) {
      writes.push({ target: destination, tree: tree || contents, data: [] });
    } else {
      writes.push({
        target: joinedWord(destination, source),
        source,
        tree,
        data: [],
        ...(intoDirectory ? {} : { ifDirectory: destination }),
      });
    }
  }
  return writes;
}

// The options of perl and ruby that take a value (not those whose value is
// optional and attached, like -0 or -l).
const PERL_VALUES = ["-e", "-E", "-I", "-M", "-m"];
// The options of the copy commands that take a value.
const COPY_VALUES = {
  // -S is a flag in macOS cp (GNU's suffix is --suffix there too).
  cp: ["--suffix"],
  // -S is "safe copy", a flag, in macOS install (see writesOf()).
  install: ["-m", "--mode", "-o", "--owner", "-g", "--group", "--suffix"],
  ln: ["-S", "--suffix"],
  rsync: [
    "-e",
    "--rsh",
    "--exclude",
    "--include",
    "--filter",
    "-f",
    "--files-from",
    "--rsync-path",
    "-T",
    "--temp-dir",
    "--log-file",
  ],
  ditto: [],
  mv: ["-S", "--suffix"],
};
// The options that take a value, of the commands that write their operands.
const OPERAND_VALUES = {
  rm: [],
  unlink: [],
  ed: ["-p", "--prompt"],
  ex: ["-c", "-S", "-u"],
  shred: ["-n", "--iterations", "-s", "--size", "--random-source"],
  truncate: ["-s", "--size", "-r", "--reference"],
};

/**
 * The files a sed script writes with its w and W commands and the w flag of
 * s, as named in it (each runs to the end of its line).
 */
export function sedWriteFiles(script) {
  const files = [];
  let i = 0;
  // Skips a regular expression or replacement up to its delimiter `d`.
  const skipTo = (d) => {
    while (i < script.length && script[i] !== d && script[i] !== "\n") {
      if (script[i] === "\\") i++;
      i++;
    }
    i++;
  };
  const restOfLine = () => {
    const end = script.indexOf("\n", i);
    const file = script.slice(i, end === -1 ? script.length : end).trim();
    i = end === -1 ? script.length : end;
    if (file !== "") files.push(file);
  };
  while (i < script.length) {
    const char = script[i];
    i++;
    if (char === "/") {
      skipTo("/");
    } else if (char === "\\") {
      skipTo(script[i++]);
    } else if (char === "s" || char === "y") {
      const d = script[i++];
      skipTo(d);
      skipTo(d);
      if (char === "s") {
        while (/[gpiImMe0-9]/.test(script[i] ?? "")) i++;
        if (script[i] === "w") {
          i++;
          restOfLine();
        }
      }
    } else if (char === "w" || char === "W") {
      restOfLine();
    } else if (/[aicrR:btT]/.test(char)) {
      // Text, a file to read or a label: up to the end of the line.
      const end = script.indexOf("\n", i);
      i = end === -1 ? script.length : end;
    }
  }
  return files;
}

/**
 * In-place edits of sed, perl, ruby and awk: the files, and the script as
 * data; and the files a sed script writes itself (`w file`).
 */
function inPlaceWrites(name, args) {
  if (name === "sed" || name === "gsed") {
    const opts = getopt(args, [
      "-e",
      "-f",
      "-l",
      "--expression",
      "--file",
      "--line-length",
    ]);
    if (!opts.has("-i", "--in-place")) {
      if (opts.has("-f", "--file")) return [];
      // sed joins its -e scripts with a newline: s/a/b\ and /w x is one.
      const scripts = opts.values("-e", "--expression");
      return sedWriteFiles(
        scripts.length > 0
          ? scripts.join("\n")
          : (opts.operands[0]?.text ?? ""),
      ).map((file) => ({ target: word(file), data: [] }));
    }
    const operands = opts.operands.filter((arg) => arg.text !== "");
    const scripts = opts.values("-e", "--expression", "-f", "--file");
    const files = scripts.length > 0 ? operands : operands.slice(1);
    const data =
      scripts.length > 0
        ? scripts
        : operands.slice(0, 1).map((arg) => arg.text);
    return files.map((target) => ({ target, data }));
  }
  if (name === "perl" || name === "ruby") {
    const opts = getopt(args, PERL_VALUES);
    if (!opts.has("-i")) return [];
    const code = opts.values("-e", "-E");
    const files = code.length > 0 ? opts.operands : opts.operands.slice(1);
    return files.map((target) => ({ target, data: code }));
  }
  if (/^[gmn]?awk$/.test(name)) {
    const opts = getopt(args, [
      "-f",
      "-v",
      "-F",
      "-i",
      "-l",
      "-E",
      "--include",
      "--file",
      "--load",
    ]);
    if (!opts.values("-i", "--include").includes("inplace")) return [];
    const program = opts.values("-f", "--file");
    const files = program.length > 0 ? opts.operands : opts.operands.slice(1);
    const data =
      program.length > 0
        ? []
        : opts.operands.slice(0, 1).map((arg) => arg.text);
    return files.map((target) => ({ target, data }));
  }
  return [];
}

/** Inline code an interpreter runs: -e, -c, -p, a heredoc on stdin. */
function inlineCode(command) {
  const { name, args, input } = command;
  const base = basename(name);
  const fromStdin = (operands) =>
    operands.length === 0 || operands[0].text === "-" ? input : [];
  if (/^(node|nodejs|bun|tsx|ts-node)$/.test(base)) {
    const opts = getopt(args, [
      "-e",
      "--eval",
      "-p",
      "--print",
      "-r",
      "--require",
      "--import",
      "--input-type",
    ]);
    const code = opts.values("-e", "--eval", "-p", "--print");
    return code.length > 0 ? code : fromStdin(opts.operands);
  }
  if (base === "deno") {
    return args[0]?.text === "eval" && args[1] ? [args[1].text] : [];
  }
  if (/^(python|pypy)[\d.]*$/.test(base)) {
    const opts = getopt(args, ["-c", "-m", "-W", "-X"]);
    const code = opts.values("-c");
    return code.length > 0
      ? code
      : opts.has("-m")
        ? []
        : fromStdin(opts.operands);
  }
  if (base === "perl" || base === "ruby") {
    const opts = getopt(args, PERL_VALUES);
    const code = opts.values("-e", "-E");
    return code.length > 0 ? code : fromStdin(opts.operands);
  }
  if (base === "php") return getopt(args, ["-r"]).values("-r");
  if (/^[gmn]?awk$/.test(base)) {
    const opts = getopt(args, [
      "-f",
      "-v",
      "-F",
      "-i",
      "-l",
      "-E",
      "--include",
      "--file",
      "--load",
    ]);
    return opts.values("-f", "--file").length > 0
      ? []
      : opts.operands.slice(0, 1).map((arg) => arg.text);
  }
  return [];
}

/** git's subcommand and its arguments, without git's own options. */
function gitCommand(args) {
  let i = 0;
  while (i < args.length && args[i].text.startsWith("-")) {
    i += ["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(
      args[i].text,
    )
      ? 2
      : 1;
  }
  return { sub: args[i]?.text, rest: args.slice(i + 1) };
}

/**
 * Whether `git apply` with these arguments (after the subcommand) only
 * reports on a patch (--check, --stat, --numstat, --summary) and changes no
 * file: not with --apply (also shortened: --ap), a --no- option that may
 * turn the report off, --build-fake-ancestor (--bu), which writes a file,
 * or a word that is only a variable, which may hold one of them.
 */
export function gitApplyOnlyReports(args) {
  return (
    args.some((arg) => /^--(check|stat|numstat|summary)$/.test(arg.text)) &&
    args.every(
      (arg) =>
        !arg.braces &&
        !/^--(ap|bu|no-)/.test(arg.text) &&
        (!arg.dynamic || arg.text.includes("/")),
    )
  );
}

/**
 * Where git runs, from its own options before the subcommand: { dir, other }.
 * `dir` is the folder of its -C options (a word, joined as git joins them;
 * null without -C); `other` that it has an option that changes where its
 * paths point or how it reads them (--work-tree, --git-dir, -c, ...), so
 * the guard cannot ask git what a restore writes.
 */
function gitPlace(args) {
  let dir = null;
  let other = false;
  for (let i = 0; i < args.length && args[i].text.startsWith("-"); i++) {
    const { text } = args[i];
    if (text === "-C" && args[i + 1] !== undefined) {
      const next = args[++i];
      dir =
        dir === null || next.text.startsWith("/")
          ? next
          : {
              ...next,
              text: `${dir.text.replace(/\/+$/, "")}/${next.text}`,
              dynamic: dir.dynamic || next.dynamic,
            };
    } else if (!/^(--no-pager|-P|--no-optional-locks)$/.test(text)) {
      other = true;
      if (["-c", "--git-dir", "--work-tree", "--namespace"].includes(text)) {
        i++;
      }
    }
  }
  return { dir, other };
}

/**
 * The options and operands of a command whose options the guard knows
 * exactly (`spec`): `short` maps a letter to its kind, `long` a name to
 * its kind; a kind is "flag", "value" (takes a value) or a name the caller
 * looks for (also with a value). A long option may be any unique start of
 * its name, as GNU and macOS accept; its value is the rest after `=` or the
 * next word (also `--`). Returns { found: [{ kind, value }], operands,
 * unknown }: `unknown` when an option is not in the spec, so the caller
 * cannot trust what it read.
 */
export function readOptions(args, spec) {
  const found = [];
  const operands = [];
  let unknown = false;
  for (let i = 0; i < args.length; i++) {
    const text = args[i].text;
    const value = (rest) =>
      rest !== undefined && rest !== ""
        ? { ...args[i], text: rest }
        : args[++i];
    // What xargs or find -exec passes on is a file, not an option.
    if (args[i].fed) {
      operands.push(args[i]);
      continue;
    }
    // A variable or a brace expansion may hide an option (O=-oFILE; sort $O).
    if (args[i].dynamic) {
      unknown = true;
      operands.push(args[i]);
      continue;
    }
    if (text === "--") {
      operands.push(...args.slice(i + 1));
      if (args.slice(i + 1).some((arg) => arg.dynamic)) unknown = true;
      break;
    }
    if (text.startsWith("--")) {
      const [name, rest] = text.split(/=(.*)/s, 2);
      const names = Object.keys(spec.long);
      const match = names.includes(name)
        ? [name]
        : names.filter((option) => option.startsWith(name));
      if (match.length !== 1) {
        unknown = true;
        continue;
      }
      const kind = spec.long[match[0]];
      found.push({ kind, value: kind === "flag" ? undefined : value(rest) });
    } else if (/^-./.test(text)) {
      for (let j = 1; j < text.length; j++) {
        const kind = spec.short[text[j]];
        if (kind === undefined) {
          unknown = true;
          break;
        }
        if (kind !== "flag") {
          // The rest of the word, or the next one.
          found.push({ kind, value: value(text.slice(j + 1)) });
          break;
        }
      }
    } else {
      operands.push(args[i]);
    }
  }
  return { found, operands, unknown };
}

const SORT_OPTIONS = {
  short: Object.fromEntries([
    ..."bcCdfghiMmnRrsuVz".split("").map((letter) => [letter, "flag"]),
    ["k", "value"],
    ["t", "value"],
    ["T", "value"],
    ["S", "value"],
    ["o", "output"],
  ]),
  long: {
    "--output": "output",
    "--compress-program": "program",
    ...Object.fromEntries(
      [
        "--temporary-directory",
        "--random-source",
        "--buffer-size",
        "--batch-size",
        "--field-separator",
        "--key",
        "--parallel",
        "--files0-from",
        "--sort",
      ].map((name) => [name, "value"]),
    ),
    ...Object.fromEntries(
      [
        "--reverse",
        "--numeric-sort",
        "--unique",
        "--check",
        "--stable",
        "--merge",
        "--ignore-case",
        "--dictionary-order",
        "--general-numeric-sort",
        "--human-numeric-sort",
        "--month-sort",
        "--random-sort",
        "--version-sort",
        "--ignore-leading-blanks",
        "--ignore-nonprinting",
        "--zero-terminated",
        "--debug",
        "--help",
        "--version",
      ].map((name) => [name, "flag"]),
    ),
  },
};
const UNIQ_OPTIONS = {
  short: {
    ...Object.fromEntries("cdDuiz".split("").map((letter) => [letter, "flag"])),
    f: "value",
    s: "value",
    w: "value",
  },
  long: {
    "--skip-fields": "value",
    "--skip-chars": "value",
    "--check-chars": "value",
    ...Object.fromEntries(
      [
        // Their argument is optional, and only given with =.
        "--all-repeated",
        "--group",
        "--count",
        "--repeated",
        "--unique",
        "--ignore-case",
        "--zero-terminated",
        "--help",
        "--version",
      ].map((name) => [name, "flag"]),
    ),
  },
};
// cp's options on macOS and in GNU coreutils; -S is a flag on macOS and
// takes a suffix in GNU, so it counts as one the guard cannot read.
const CP_OPTIONS = {
  short: {
    ...Object.fromEntries(
      "aRrfipnvHLPcXxlsNuxdT".split("").map((letter) => [letter, "flag"]),
    ),
    t: "value",
  },
  long: {
    "--target-directory": "value",
    "--suffix": "value",
    ...Object.fromEntries(
      [
        "--recursive",
        "--archive",
        "--force",
        "--interactive",
        "--no-clobber",
        "--verbose",
        "--dereference",
        "--no-dereference",
        "--link",
        "--symbolic-link",
        "--one-file-system",
        "--parents",
        "--remove-destination",
        "--strip-trailing-slashes",
        "--attributes-only",
        "--copy-contents",
        "--no-target-directory",
      ].map((name) => [name, "flag"]),
    ),
  },
};

/**
 * What sort writes: the file of -o (also in a cluster, -ro x) or of any
 * unique start of --output (--out, --outp=x); a --compress-program runs a
 * program, and an option the guard does not know may hide either.
 */
function sortWrites(args, data) {
  const { found, unknown } = readOptions(args, SORT_OPTIONS);
  return [
    ...found
      .filter(({ kind, value }) => kind === "output" && value !== undefined)
      .map(({ value }) => ({ target: value, data })),
    ...(found.some(({ kind }) => kind === "program")
      ? [{ unknown: "sort --compress-program" }]
      : []),
    ...(unknown
      ? [{ unknown: "sort with an option the guard cannot read" }]
      : []),
  ];
}

// Test runners, linters, formatters and the package managers that run
// them, and their options that write a file or a folder.
const TOOLS = new Set([
  "npx",
  "npm",
  "pnpm",
  "yarn",
  "vitest",
  "eslint",
  "prettier",
  "tsc",
]);
const TOOL_OUTPUT =
  /^--(output-?file|outputFile(?:\.\w+)?|cache-location|cache-file|coverage\.reports-?[dD]irectory|outDir|outFile|tsBuildInfoFile|declarationDir)(?:=(.*))?$/s;

// The npm scripts whose tool the guard knows: what follows `--` goes to
// vitest (test, test:coverage), eslint (lint) or prettier (format:check).
const NPM_TOOL_SCRIPTS = new Set([
  "test",
  "test:coverage",
  "lint",
  "format:check",
]);

/**
 * What a test runner, linter or formatter writes through its options, also
 * when npm runs it as a script; the arguments of any other npm script are
 * unknown.
 */
function toolWrites(base, args) {
  const writes = [];
  const texts = args.map((arg) => arg.text);
  const script =
    base !== "npm"
      ? undefined
      : /^(test|t)$/.test(texts[0] ?? "")
        ? "test"
        : /^(run|run-script)$/.test(texts[0] ?? "")
          ? texts[1]
          : undefined;
  if (
    script !== undefined &&
    !NPM_TOOL_SCRIPTS.has(script) &&
    texts.indexOf("--") !== -1 &&
    texts.indexOf("--") < texts.length - 1
  ) {
    writes.push({ unknown: `npm run ${script} with arguments for its tool` });
  }
  const eslint =
    base === "eslint" ||
    script === "lint" ||
    args.some((arg) => arg.text === "eslint");
  args.forEach((arg, k) => {
    const output = TOOL_OUTPUT.exec(arg.text);
    const target =
      output?.[2] !== undefined
        ? { ...arg, text: output[2] }
        : output || (eslint && arg.text === "-o")
          ? args[k + 1]
          : undefined;
    if (target) {
      writes.push({
        target,
        tree: /Dir|irectory/.test(output?.[1] ?? ""),
        data: [],
      });
    }
  });
  return writes;
}

/** The language of an interpreter's inline code, for codeWrites(). */
export function codeLanguage(base) {
  if (/^(python|pypy)[\d.]*$/.test(base)) return "py";
  if (base === "perl" || base === "ruby" || base === "php") return base;
  if (/^[gmn]?awk$/.test(base)) return "awk";
  return "js";
}

/**
 * What `git diff` shows of the files `git checkout` or `git restore` would
 * write, as its arguments before `--`: [] when they come from the index
 * (git checkout -- <path>, git restore <path>), [<commit>] from a commit,
 * ["--cached", <commit>] for git restore --staged, which writes only the
 * index. Null when it merges (--ours, --merge, -p) or the commit is not
 * plain text; git's own options are read by gitPlace().
 */
function checkoutDiff(sub, opts, operands) {
  if (
    opts.has(
      "-p",
      "--patch",
      "--ours",
      "--theirs",
      "-m",
      "--merge",
      "--conflict",
      "-b",
      "-B",
      "--orphan",
    )
  ) {
    return null;
  }
  const plain = (text) =>
    text !== undefined && text !== "" && !/^-|[$`]/.test(text);
  if (sub === "checkout") {
    const commit =
      operands.dashes === undefined
        ? operands.length > 1
          ? operands[0]
          : undefined
        : operands.dashes === 1
          ? operands[0]
          : undefined;
    if (operands.dashes > 1) return null;
    if (commit === undefined) return [];
    return !commit.dynamic && plain(commit.text) ? [commit.text] : null;
  }
  const source = opts.values("-s", "--source").at(-1);
  if (source !== undefined && !plain(source)) return null;
  if (opts.has("-S", "--staged") && !opts.has("-W", "--worktree")) {
    return ["--cached", source ?? "HEAD"];
  }
  return source === undefined ? [] : [source];
}

/**
 * What one simple command writes. Returns a list of:
 * - { target, data, tree }: it writes the file (or, with `tree`, anything
 *   below the directory) named by the word `target`; `data` is text that may
 *   end up in it
 * - { unknown }: it changes files the command line does not name (git apply,
 *   patch, ...)
 * - { code, lang }: it runs inline code (in that language, codeLanguage()),
 *   which may write files
 * `git` marks what git writes on the way (checkout, restore, stash, ...);
 * `gitDiff`, for checkout and restore, what `git diff` shows of the files it
 * writes (checkoutDiff()).
 */
export function writesOf(command) {
  const { name, redirects, input } = command;
  // xargs and find -exec put their input where `{}` is, or at the end: as
  // files, never as options (find's -name is no sed option).
  const from = command.from.map((arg) => ({ ...arg, fed: true }));
  const args = !command.fed
    ? command.args
    : command.args.some((arg) => arg.text === "{}")
      ? command.args.flatMap((arg) => (arg.text === "{}" ? from : [arg]))
      : [...command.args, ...from];
  const pipedData = [...from.map((arg) => arg.text), ...input];
  const ownData = [...args.map((arg) => arg.text), ...input];
  const writes = redirects
    .filter(
      ({ op, target }) =>
        OUTPUT_REDIRECTS.has(op) && !/^(\d+|-)$/.test(target.text),
    )
    .map(({ target }) => ({ target, data: [...ownData, ...pipedData] }));
  if (name === undefined) return writes;
  const base = basename(name);
  writes.push(
    ...inlineCode({ ...command, args }).map((code) => ({
      code,
      lang: codeLanguage(base),
      // What the code is given to work on (process.argv, sys.argv).
      given: args.filter(
        (arg) => arg.text !== code && !arg.text.startsWith("-"),
      ),
    })),
  );
  const operands = (values = []) => getopt(args, values).operands;
  // {-o,x} becomes words the guards do not see. A command that no option
  // makes write (grep --include=*.{ts,tsx}, cat x.{ts,mjs}) writes nothing,
  // whatever they are.
  if (args.some((arg) => arg.braces) && !readsWhatever(base)) {
    writes.push({ unknown: "brace expansion" });
  }
  if (TOOLS.has(base)) writes.push(...toolWrites(base, args));

  switch (base) {
    case "sort":
      writes.push(...sortWrites(args, pipedData));
      break;
    case "uniq": {
      // The second operand is the file it writes.
      const read = readOptions(args, UNIQ_OPTIONS);
      if (read.operands[1]) {
        writes.push({ target: read.operands[1], data: pipedData });
      }
      if (read.unknown) {
        writes.push({ unknown: "uniq with an option the guard cannot read" });
      }
      break;
    }
    case "touch":
      // It creates a missing file (an .npmrc), or only changes its time.
      writes.push({ unknown: "touch", touch: true });
      break;
    case "rg":
      // --pre runs a program on every file it searches, --hostname-bin
      // another one.
      if (args.some((arg) => /^--(pre|hostname-bin)(=|$)/.test(arg.text))) {
        writes.push({ unknown: "rg --pre" });
      }
      break;
    case "tee":
    case "sponge":
      writes.push(...operands().map((target) => ({ target, data: pipedData })));
      break;
    case "cp":
    case "install":
    case "ln":
    case "rsync":
    case "ditto":
    case "mv":
      writes.push(
        ...copyWrites(args, COPY_VALUES[base], {
          move: base === "mv",
          contents: base === "ditto",
        }),
      );
      if (
        (base === "cp" && readOptions(args, CP_OPTIONS).unknown) ||
        // -S: "safe copy" on macOS, a suffix with a value in GNU.
        (base === "install" && args.some((arg) => /^-[^-]*S/.test(arg.text)))
      ) {
        writes.push({
          unknown: `${base} with an option the guard cannot read`,
        });
      }
      break;
    case "rm":
    case "unlink":
    case "shred":
    case "truncate":
    case "ed":
    case "ex": {
      const opts = getopt(args, OPERAND_VALUES[base]);
      writes.push(
        ...opts.operands.map((target) => ({
          target,
          tree: base === "rm" && recursive(opts),
          remove: base === "rm" || base === "unlink",
          data: input,
        })),
      );
      break;
    }
    case "dd":
      writes.push(
        ...args
          .filter((arg) => arg.text.startsWith("of="))
          .map((arg) => ({
            target: { ...arg, text: arg.text.slice(3) },
            data: pipedData,
          })),
      );
      break;
    case "yq": {
      const opts = getopt(args, [
        "--from-file",
        "-o",
        "--output-format",
        "-p",
        "--input-format",
        "--front-matter",
      ]);
      if (!opts.has("-i", "--inplace")) break;
      let files = opts.operands;
      if (/^(e|eval|ea|eval-all)$/.test(files[0]?.text ?? ""))
        files = files.slice(1);
      const expression = opts.has("--from-file") ? [] : files.slice(0, 1);
      files = files.slice(expression.length);
      writes.push(
        ...files.map((target) => ({
          target,
          data: expression.map((e) => e.text),
        })),
      );
      break;
    }
    case "find":
      if (args.some((arg) => arg.text === "-delete")) {
        writes.push({ unknown: "find -delete" });
      }
      break;
    case "patch": {
      writes.push({ unknown: "patch" });
      writes.push(
        ...operands([
          "-p",
          "-i",
          "--input",
          "-o",
          "--output",
          "-d",
          "--directory",
          "-B",
          "-z",
          "-F",
        ])
          .slice(0, 1)
          .map((target) => ({ target, data: pipedData })),
      );
      break;
    }
    case "git": {
      const { sub, rest } = gitCommand(args);
      // git diff, log and show write their output there.
      rest.forEach((arg, k) => {
        const output = /^--output(?:=(.*))?$/s.exec(arg.text);
        const target =
          output?.[1] !== undefined
            ? { ...arg, text: output[1] }
            : output && rest[k + 1];
        if (target) writes.push({ target, data: [] });
      });
      if (sub === "checkout" || sub === "restore") {
        const opts = getopt(rest, [
          "-b",
          "-B",
          "--orphan",
          "-s",
          "--source",
          "--conflict",
          "--pathspec-from-file",
        ]);
        const { operands } = opts;
        // The paths: after `--`, or after the commit of `git checkout main x`.
        let paths = operands;
        if (operands.dashes !== undefined) {
          paths = operands.slice(operands.dashes);
        } else if (sub === "checkout" && operands.length > 1) {
          paths = operands.slice(1);
        }
        const here = gitPlace(args);
        const gitDiff = here.other ? null : checkoutDiff(sub, opts, operands);
        // A folder counts, also when local changes are discarded (git
        // checkout -- .), for the guarded files that git diff says it
        // writes; asked about when git cannot be asked. With -C, the paths
        // are in that folder.
        writes.push(
          ...paths.map((path) => ({
            target:
              here.dir === null || path.text.startsWith("/")
                ? path
                : {
                    ...path,
                    text: `${here.dir.text.replace(/\/+$/, "")}/${path.text}`,
                    dynamic: here.dir.dynamic || path.dynamic,
                  },
            tree: true,
            data: [],
            git: true,
            ...(gitDiff && { gitDiff }),
          })),
        );
      } else if (sub === "rm") {
        const opts = getopt(rest, ["--pathspec-from-file"]);
        writes.push(
          ...opts.operands.map((target) => ({
            target,
            tree: opts.has("-r"),
            data: [],
            git: true,
          })),
        );
      } else if (sub === "mv") {
        writes.push(
          ...copyWrites(rest, [], { move: true }).map((write) => ({
            ...write,
            git: true,
          })),
        );
      } else if (
        (sub === "apply" && !gitApplyOnlyReports(rest)) ||
        ["am", "cherry-pick"].includes(sub) ||
        (sub === "stash" && ["pop", "apply"].includes(rest[0]?.text))
      ) {
        writes.push({ unknown: `git ${sub}`, git: true });
      }
      break;
    }
    default:
      writes.push(...inPlaceWrites(base, args));
  }
  return writes;
}

// --- Command lines that only read ---------------------------------------------

// A deliberately small and boring list of commands that only read the files
// they name and write nothing but their output, and the checks and tests of
// this repository in their exact forms. A command line passes only when it
// is plain (PLAIN) and made of these alone; anything else is judged by what
// it writes, as before.

// What makes a line too involved to call read-only: a newline, braces
// ({a,b} expansion), parentheses ($(...), <(...), subshells, zsh glob
// qualifiers), backticks, $'...' escapes, any > (also >|, >! and >&), |&,
// and a lone & (a job in the background).
const NOT_PLAIN = /[\n{}()`>]|\$'|\|&|(?<!&)&(?!&)/;

/** Whether no word is a variable or a glob, which could hide an option. */
const literalWords = (args) =>
  args.every((arg) => !arg.dynamic && !/[*?[\]]/.test(arg.text));

/** Arguments of npm test or vitest run: paths, test names and -t <name>. */
const testArguments = (texts) => {
  for (let i = 0; i < texts.length; i++) {
    if (
      texts[i] === "-t" &&
      i + 1 < texts.length &&
      !texts[i + 1].startsWith("-")
    ) {
      i++;
    } else if (texts[i] !== "--" && texts[i].startsWith("-")) {
      return false;
    }
  }
  return true;
};

// git subcommands that only read the files.
const GIT_READ_ONLY = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "merge-base",
  "ls-files",
  "ls-tree",
  "blame",
  "shortlog",
  "describe",
  "rev-list",
]);
const GIT_LISTS_BRANCHES = new Set([
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "-l",
  "--list",
  "--show-current",
]);

// --output and --ext-diff, also shortened (--outp, --ext), with or without =.
const GIT_WRITES = /^--(o(u(t(p(u(t)?)?)?)?)?|ex(t(-(d(i(f(f)?)?)?)?)?)?)(=|$)/;

/**
 * git with -C, --no-pager or --no-optional-locks only, and a subcommand that
 * only reads; no --output or --ext-diff (GIT_WRITES).
 */
function gitReadsOnly(args) {
  if (!literalWords(args)) return false;
  let i = 0;
  while (args[i]?.text.startsWith("-")) {
    if (args[i].text === "-C") {
      i += 2;
    } else if (/^(--no-pager|-P|--no-optional-locks)$/.test(args[i].text)) {
      i++;
    } else {
      // -c, --exec-path, --git-dir, --work-tree and the like.
      return false;
    }
  }
  const sub = args[i]?.text;
  const rest = args.slice(i + 1).map((arg) => arg.text);
  if (rest.some((text) => GIT_WRITES.test(text))) return false;
  if (sub === "stash") return rest[0] === "list" || rest[0] === "show";
  if (sub === "branch") {
    return (
      rest.every((text) => GIT_LISTS_BRANCHES.has(text)) ||
      (rest.some((text) => text === "-l" || text === "--list") &&
        rest.every(
          (text) => GIT_LISTS_BRANCHES.has(text) || !text.startsWith("-"),
        ))
    );
  }
  return GIT_READ_ONLY.has(sub);
}

/**
 * node scripts/check-*.mjs, with only --base <ref>, --min <n> and
 * --test-report <a file below coverage/>.
 */
function checkReadsOnly(args) {
  const texts = args.map((arg) => arg.text);
  if (
    !literalWords(args) ||
    !/^scripts\/check-[a-z-]+\.mjs$/.test(texts[0] ?? "")
  ) {
    return false;
  }
  for (let i = 1; i < texts.length; i += 2) {
    const [option, value = ""] = [texts[i], texts[i + 1]];
    const ok =
      (option === "--base" &&
        /^[\w.~^@/-]+$/.test(value) &&
        !value.startsWith("-")) ||
      (option === "--min" && /^\d+$/.test(value)) ||
      (option === "--test-report" &&
        /^coverage\/[\w.-]+(\/[\w.-]+)*$/.test(value) &&
        !value.includes(".."));
    if (!ok) return false;
  }
  return true;
}

/**
 * npm test (paths, test names, -t <name>), and npm run test:coverage, lint
 * and format:check without arguments.
 */
function npmReadsOnly(args) {
  const texts = args.map((arg) => arg.text);
  if (!literalWords(args)) return false;
  if (texts[0] === "test") return testArguments(texts.slice(1));
  return (
    texts[0] === "run" &&
    ["test:coverage", "lint", "format:check"].includes(texts[1]) &&
    texts.length === 2
  );
}

/**
 * npx vitest run (paths, test names, -t <name>), npx tsc --noEmit, npx
 * eslint with paths only, npx prettier --check with paths only.
 */
function npxReadsOnly(args) {
  const [tool, ...rest] = args.map((arg) => arg.text);
  if (!literalWords(args)) return false;
  const paths = (texts) => texts.every((text) => !text.startsWith("-"));
  switch (tool) {
    case "vitest":
      return rest[0] === "run" && testArguments(rest.slice(1));
    case "tsc":
      return rest.length === 1 && rest[0] === "--noEmit";
    case "eslint":
      return paths(rest);
    case "prettier":
      return rest[0] === "--check" && paths(rest.slice(1));
    default:
      return false;
  }
}

const anything = () => true;
const READ_ONLY = {
  cat: anything,
  head: anything,
  tail: anything,
  wc: anything,
  ls: anything,
  grep: anything,
  egrep: anything,
  fgrep: anything,
  cut: anything,
  nl: anything,
  tr: anything,
  diff: anything,
  cmp: anything,
  echo: anything,
  cd: anything,
  pwd: anything,
  test: anything,
  "[": anything,
  true: anything,
  false: anything,
  basename: anything,
  dirname: anything,
  realpath: anything,
  // --pre runs a command on every file, --hostname-bin another one.
  rg: (args) =>
    literalWords(args) &&
    !args.some((arg) => /^--(pre|hostname-bin)/.test(arg.text)),
  jq: (args) =>
    literalWords(args) &&
    !args.some((arg) => /^--(raw|slurp)file/.test(arg.text)),
  git: gitReadsOnly,
  node: checkReadsOnly,
  npm: npmReadsOnly,
  npx: npxReadsOnly,
};

/** Whether no option of a command makes it write a file (READ_ONLY's `anything`). */
const readsWhatever = (name) =>
  Object.hasOwn(READ_ONLY, name) && READ_ONLY[name] === anything;

/**
 * Whether a command line only reads: it is plain (no NOT_PLAIN), and every
 * command on it is one of READ_ONLY, named as it is, with arguments that
 * keep it so, without a variable set before it. Such a line changes no
 * file, so no guard asks about it. Commands that run others (eval, exec,
 * xargs, env, command, builtin, source, ., sh, bash, zsh) are not on the
 * list, so a pipe into one of them is not read-only either.
 */
export function isReadOnly(source) {
  if (NOT_PLAIN.test(source)) return false;
  let commands;
  try {
    ({ commands } = parseShell(source));
  } catch {
    return false;
  }
  return commands.every((command) => {
    const [name, ...args] = command.words;
    // NOT_PLAIN already left out every redirect that writes (any >).
    return (
      name !== undefined &&
      !name.dynamic &&
      Object.hasOwn(READ_ONLY, name.text) &&
      READ_ONLY[name.text](args)
    );
  });
}

// --- Which files the dependency guard watches -------------------------------

const GUARDED_NAMES =
  /package\.json|dependency-overrides\.json|\.[nN][pP][mM][rR][cC]|[nN][pP][mM]-[sS][hH][rR][iI][nN][kK][wW][rR][aA][pP]\.[jJ][sS][oO][nN]|workflows\/ci\.ya?ml|check-dependency-policy\.mjs|dependency-guard\.mjs|\.claude\/settings(\.local)?\.json|AGENTS\.md/;
// The guarded files, relative to the repository. A file anywhere with one of
// these distinctive names counts (after a `cd`, a bare name is all the
// command shows); settings files only below a .claude directory or bare.
const GUARDED_FILES = [
  "package.json",
  ".npmrc",
  "npm-shrinkwrap.json",
  ".github/dependency-overrides.json",
  ".github/workflows/ci.yml",
  ".github/workflows/ci.yaml",
  "scripts/check-dependency-policy.mjs",
  ".claude/hooks/dependency-guard.mjs",
  ".claude/settings.json",
  ".claude/settings.local.json",
  "AGENTS.md",
];

/** A shell glob (*, ?, [...], {a,b}) as a RegExp source for one path. */
function globSource(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === "*") {
      const double = glob[i + 1] === "*";
      source += double ? ".*" : "[^/]*";
      if (double) i++;
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "[") {
      const set = bracketSet(glob, i);
      if (set === null) {
        source += "\\[";
      } else {
        source += set.source;
        i = set.end;
      }
    } else if (char === "{") {
      const end = glob.indexOf("}", i);
      if (end === -1) {
        source += "\\{";
      } else {
        source += `(?:${glob
          .slice(i + 1, end)
          .split(",")
          .map(globSource)
          .join("|")})`;
        i = end;
      }
    } else {
      source += /[.+^$()|\\]/.test(char) ? `\\${char}` : char;
    }
  }
  return source;
}

/**
 * The glob's bracket expression that starts at `start` ([abc], [!a-z]) as
 * { source, end } (a RegExp class, the index of its ]), or null when there
 * is none, or it is one no RegExp can hold ([z-a], [y-g] in a line of code):
 * the shell matches no file with it either, so the [ stands for itself.
 */
function bracketSet(glob, start) {
  const end = glob.indexOf("]", start + 2);
  if (end === -1) return null;
  const source = `[${glob
    .slice(start + 1, end)
    .replace(/^!/, "^")
    .replace(/\\/g, "\\\\")}]`;
  try {
    new RegExp(source);
  } catch {
    return null;
  }
  return { source, end };
}

/**
 * Whether a written path (a shell word) is one of `files` (repository
 * paths), or with `tree` a directory above one of them. `distinct` decides
 * which file names count anywhere, whatever the directory.
 */
export function pathMatcher(files, distinct) {
  const ancestors = new Set(
    files.flatMap((file) =>
      file
        .split("/")
        .slice(0, -1)
        .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
    ),
  );
  return (text, { tree = false } = {}) => {
    // ./x and ../x by name: ../.claude may be the repository's after a cd.
    const path = normalise(text)
      .replace(/^(?:\.\.?(?:\/+|$))+/, "")
      .replace(/\/\.(?=\/|$)/g, "")
      .replace(/\/+$/, "");
    if (/[*?[{]/.test(path)) {
      const pattern = new RegExp(`(?:^|/)${globSource(path)}$`);
      // An absolute glob (/x/.claude/hooks/*.mjs) names a file when its end
      // is a whole guarded path, as an absolute path does.
      const ends = /^[/~]/.test(path)
        ? path
            .split("/")
            .map((_, i, parts) => parts.slice(i).join("/"))
            .filter((end) => end !== "")
            .map((end) => new RegExp(`^${globSource(end)}$`))
        : [];
      return (
        files.some(
          (file) =>
            file
              .split("/")
              .some((_, i, parts) => pattern.test(parts.slice(i).join("/"))) ||
            ends.some((end) => end.test(file)),
        ) ||
        (tree &&
          [...ancestors].some(
            (dir) => pattern.test(dir) || ends.some((end) => end.test(dir)),
          ))
      );
    }
    if (
      tree &&
      (path === "" ||
        path === "." ||
        [...ancestors].some(
          (dir) =>
            path === dir || (/^[/~]/.test(path) && path.endsWith(`/${dir}`)),
        ))
    ) {
      return true;
    }
    // A bare or relative name may be relative to another directory (after
    // `cd`); an absolute path must end in the file's path.
    return files.some((file) => {
      if (path === file || path.endsWith(`/${file}`)) return true;
      return (
        !/^[/~]/.test(path) &&
        distinct(basename(file)) &&
        basename(path) === basename(file)
      );
    });
  };
}

const distinct = (name) => !name.startsWith("settings");
const isGuardedPath = pathMatcher(GUARDED_FILES, distinct);
const isBareSettings = (text) =>
  /^(?:\.\/)?settings(\.local)?\.json$/.test(normalise(text));
const isGuardedWord = (target, options) =>
  isGuardedPath(target.text, options) ||
  isBareSettings(target.text) ||
  isNpmrcName(basename(normalise(target.text))) ||
  isShrinkwrapName(basename(normalise(target.text)));

// What each guarded file holds for this guard, and the risk of changing it,
// as the user reads them.
const ABOUT = {
  "package.json": ["the npm overrides", OVERRIDE_RISK],
  ".npmrc": ["npm's settings", NPMRC_RISK],
  "npm-shrinkwrap.json": ["a second npm lockfile", SHRINKWRAP_RISK],
  ".github/dependency-overrides.json": [
    "the approvals of npm overrides",
    APPROVALS_RISK,
  ],
  ".github/workflows/ci.yml": ["the dependency-audit job", AUDIT_RISK],
  ".github/workflows/ci.yaml": ["the dependency-audit job", AUDIT_RISK],
  "scripts/check-dependency-policy.mjs": [
    "the dependency policy check",
    CHECK_RISK,
  ],
  ".claude/hooks/dependency-guard.mjs": ["the dependency guard", GUARD_RISK],
  ".claude/settings.json": ["the hook settings", SETTINGS_RISK],
  ".claude/settings.local.json": ["the hook settings", SETTINGS_RISK],
  "AGENTS.md": ["the npm override and audit rules (section 7)", RULES_RISK],
};

/**
 * Which guarded file a shell word names, for the user: the one file of
 * `files` it names, or (a folder, a glob, a name of several) null.
 */
export function namedFile(text, files, distinctName) {
  const named = files.filter((file) => pathMatcher([file], distinctName)(text));
  return named.length === 1 ? named[0] : null;
}

/** Whether a word names the .claude folder, which holds the hook settings. */
export const isHooksFolder = (text) =>
  /(^|\/)\.claude$/.test(normalise(text).replace(/\/+$/, ""));
/** What the .claude folder holds, and the risk of changing it. */
export const HOOKS_FOLDER = [
  "the hook settings and the guard hooks",
  SETTINGS_RISK,
];

/**
 * The repository the session works in: the nearest folder from `cwd` up
 * that holds a .git (a folder, or a file in a worktree); `cwd` without one.
 */
export function repositoryRoot(cwd, exists = existsSync) {
  return checkoutOf(cwd, exists) ?? cwd;
}

/**
 * The git checkout a path is in: the nearest folder from it up that holds a
 * .git (a folder, or a file in a worktree), or null.
 */
export function checkoutOf(path, exists = existsSync, repository = null) {
  for (let dir = path; ; dir = dirname(dir)) {
    if (dir === repository || exists(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/**
 * Where the absolute path `path` really is: the longest part of it that
 * exists with its links followed (realpath(3), which follows a link before
 * a .. after it, as the shell does), then the rest.
 */
export function realPlace(
  path,
  exists = existsSync,
  real = realpathSync.native,
) {
  const parts = path.split("/");
  for (let n = parts.length; n > 0; n--) {
    const head = parts.slice(0, n).join("/") || "/";
    if (exists(head)) {
      try {
        return resolve(real(head), ...parts.slice(n));
      } catch {
        break;
      }
    }
  }
  return resolve(path);
}

// --- A whole command line -------------------------------------------------

// The commands that set variables of the shell itself.
const SETTERS = /^(export|declare|typeset|local|readonly)$/;

/** Whether a command only sets variables (S=/x, export S=/x). */
const setsOnly = (command) =>
  command.redirects.length === 0 &&
  (command.name === undefined
    ? command.assignments.length > 0
    : SETTERS.test(command.name) &&
      command.args.every(
        (arg) => ASSIGNMENT.test(arg.text) || arg.text.startsWith("-"),
      ));

// $NAME and ${NAME}, as the shell expands them.
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

/**
 * The line's commands with the variables it sets to plain text expanded in
 * their words (`S=/tmp/x; ... > "$S/out.log"` writes /tmp/x/out.log), and
 * what it knows of the others: { commands, values, loops }.
 * - values: each variable the line sets, by name: its text, or null when it
 *   may hold anything else (a command's output, a glob, read, a for loop,
 *   a variable the line does not set)
 * - loops: each for loop's variable, with the words of its list
 * Variables of the environment stay as they are. A variable set in a
 * subshell counts for the rest of the line too.
 */
export function expandLine(commands) {
  const values = new Map();
  const loops = new Map();
  const expandText = (text) =>
    text.replace(
      VARIABLE,
      (whole, braced, bare) => values.get(braced ?? bare) ?? whole,
    );
  const expand = (w) => {
    if (!w.dynamic) return w;
    const text = expandText(w.text);
    return text === w.text ? w : { ...w, text, dynamic: /[$`]/.test(text) };
  };
  const set = (text) => {
    const value = expandText(text.replace(ASSIGNMENT, ""));
    values.set(
      text.slice(0, text.indexOf("=")),
      /[$`*?[]/.test(value) ? null : value,
    );
  };
  const expanded = commands.map((command) => {
    const result = {
      ...command,
      args: command.args.map(expand),
      redirects: command.redirects.map((redirect) => ({
        ...redirect,
        target: expand(redirect.target),
      })),
      from: (command.from ?? []).map(expand),
    };
    if (command.name === undefined) {
      for (const text of command.assignments) set(text);
    } else if (SETTERS.test(command.name)) {
      for (const arg of command.args) {
        if (ASSIGNMENT.test(arg.text)) set(arg.text);
      }
    } else if (command.name === "for" && command.args[0]) {
      loops.set(command.args[0].text, result.args.slice(2));
      values.set(command.args[0].text, null);
    } else if (/^(read|mapfile|readarray|getopts)$/.test(command.name)) {
      for (const arg of command.args) {
        if (/^[A-Za-z_]\w*$/.test(arg.text)) values.set(arg.text, null);
      }
    }
    return result;
  });
  return { commands: expanded, values, loops };
}

/** The names of the shell functions a command line defines: f() { ...; }, function f { ...; }. */
export function functionNames(source) {
  const names = new Set();
  for (const match of source.matchAll(
    /(?:^|[\s;&|(){}])(?:function\s+([A-Za-z_][\w.:-]*)|([A-Za-z_][\w.:-]*)\s*\(\s*\))/g,
  )) {
    names.add(match[1] ?? match[2]);
  }
  return names;
}

/**
 * A command line as the guards read it: { commands, line, values, loops,
 * functions }: its simple commands with the variables it sets expanded
 * (expandLine()), lineEffects() for them seen from the session's folder
 * `cwd`, and the shell functions it defines (outside heredocs, which are
 * data). `options` go to lineEffects(). Throws ShellSyntaxError.
 */
export function readLine(source, cwd, options = {}) {
  const parsed = simpleCommands(source);
  const { commands, values, loops } = expandLine(parsed);
  const functions = functionNames(
    parsed
      .flatMap((command) => command.input)
      .reduce((text, body) => text.replace(body, ""), source),
  );
  return {
    commands,
    values,
    loops,
    functions,
    line: lineEffects(commands, { cwd, functions, ...options }),
  };
}

/**
 * The guarded file that a write to a word that expands at run time may
 * stand for (`matches(word)` for a word, `names` for text that expands),
 * or null. Only what the line itself may put there counts (`read`:
 * readLine()): a for loop's list (a guarded word in it), and a command's
 * output, a function's argument, a for loop over what expands, or a
 * variable the line sets from one of them (then the guarded file the line
 * names, mentionedFile()). A variable of the environment alone ($OUT/x)
 * does not: the name the line writes is all there is.
 */
export function dynamicFile(target, read, matches, names) {
  const text = target.text;
  const used = [...text.matchAll(VARIABLE)].map(
    (match) => match[1] ?? match[2],
  );
  for (const name of used) {
    const hit = read.loops.get(name)?.find((w) => !w.dynamic && matches(w));
    if (hit) return hit.text;
    // Set for one command (F=AGENTS.md sh -c '... "$F"'), or to text that
    // expands.
    for (const set of read.commands.flatMap((c) => c.assignments)) {
      if (!set.startsWith(`${name}=`)) continue;
      const value = set.slice(name.length + 1);
      if (
        matches({ text: value, dynamic: /[$`]/.test(value), quoted: false })
      ) {
        return value;
      }
      if (names.test(value)) return value.match(names)[0];
    }
  }
  const expands =
    /\$\(|`|\$\{?[0-9@*#]/.test(text) ||
    used.some(
      (name) =>
        read.values.get(name) === null &&
        !(read.loops.get(name)?.every((w) => !w.dynamic) ?? false),
    );
  return expands ? mentionedFile(read.commands, matches, names) : null;
}

/** Whether a command changes the folder of the commands after it. */
const changesFolder = (command) => {
  const name = command.name === undefined ? "" : basename(command.name);
  return (
    /^(cd|pushd|popd|chdir)$/.test(name) ||
    SHELLS.test(name) ||
    command.chdir === true ||
    (name === "find" &&
      command.args.some((arg) => /^-(execdir|okdir)$/.test(arg.text)))
  );
};

/**
 * Whether a command may make a checkout, or a link, where a folder in no
 * checkout is now: git clone, worktree, init and submodule, gh repo clone,
 * ln, mv, a recursive copy, an archive it unpacks.
 */
export function createsCheckout(command) {
  const name = command.name === undefined ? "" : basename(command.name);
  const texts = command.args.map((arg) => arg.text);
  if (name === "git") {
    return ["clone", "worktree", "init", "submodule"].includes(
      gitCommand(command.args).sub,
    );
  }
  if (name === "gh") {
    return texts[0] === "repo" && ["clone", "fork"].includes(texts[1]);
  }
  if (name === "cp" || name === "rsync") {
    return recursive(getopt(command.args));
  }
  if (name === "install") return texts.some((text) => /^-[^-]*l/.test(text));
  return [
    "ln",
    "link",
    "mv",
    "ditto",
    "tar",
    "bsdtar",
    "gtar",
    "unzip",
    "7z",
    "mount",
  ].includes(name);
}

/**
 * The folder a `cd` at the start of the line moves to, for the commands
 * after it: { at, dir } (its index, its real path), or null. Only a plain
 * `cd <folder>` after nothing but variables set (`S=/x; cd "$S/wt" && ...`),
 * in no subshell or pipe, to a folder that exists, so that the cd cannot
 * fail and leave the rest in the session's folder.
 */
function leadingCd(commands, cwd, exists, real) {
  let at = 0;
  while (at < commands.length && setsOnly(commands[at])) at++;
  const cd = commands[at];
  if (
    typeof cwd !== "string" ||
    cd?.name !== "cd" ||
    (cd.depth ?? 0) !== 0 ||
    cd.args.length !== 1 ||
    cd.args[0].dynamic ||
    commands.some((other, k) => k !== at && other.pipeline === cd.pipeline)
  ) {
    return null;
  }
  const text = normalise(cd.args[0].text);
  const home = process.env.HOME;
  const path = /^~(\/|$)/.test(text) ? home && `${home}${text.slice(1)}` : text;
  if (!path || path === "-" || /^~|[*?[{]/.test(path)) return null;
  const dir = path.startsWith("/") ? path : `${cwd}/${path}`;
  // "dir/." exists only for a folder.
  if (!exists(`${dir}/.`)) return null;
  try {
    return { at, dir: real(dir) };
  } catch {
    return null;
  }
}

/**
 * What the line (simpleCommands() `commands`) does around one of its
 * commands that changes where that command's paths point when it runs, as
 * a function of the command: { moved, alone, base, creates }.
 * - `base`: the folder a `cd` at the start of the line moved to
 *   (leadingCd()), for a command after it; its relative paths are read
 *   from there. `cwd` is the session's folder (without it, no base).
 * - `moved`: another command before it may have changed folder (cd, pushd,
 *   popd, a shell such as sh -c, env -C, sudo -D, find -execdir), or one
 *   anywhere when the line has a loop or a function, which may run it
 *   later: relative paths are not relative to a known folder. Only command
 *   words count, not a "cd" or "(" inside quotes.
 * - `alone`: every other command on the line is a plain read of
 *   isReadOnly().
 * - `creates`: a command on the line may make a checkout or a link
 *   (createsCheckout()), so a path in no checkout may be in one when the
 *   write runs.
 * `functions`: the names of the shell functions the line defines.
 */
export function lineEffects(
  commands,
  {
    cwd,
    functions = new Set(),
    exists = existsSync,
    real = realpathSync.native,
  } = {},
) {
  const lead = leadingCd(commands, cwd, exists, real);
  const changes = commands
    .map((command, k) => (k !== lead?.at && changesFolder(command) ? k : -1))
    .filter((k) => k !== -1);
  const later =
    functions.size > 0 ||
    commands.some((command) =>
      /^(for|while|until|select)$/.test(command.name ?? ""),
    );
  const creates = commands.some(createsCheckout);
  return (command) => {
    const k = commands.indexOf(command);
    const moved =
      command.chdir === true ||
      changes.some((j) => j < k || later) ||
      // Not one of the line's commands: as if after every folder change.
      (k === -1 && changes.length > 0);
    return {
      moved,
      alone: commands.every((other) => other === command || plainRead(other)),
      base: lead !== null && k > lead.at && !moved ? lead.dir : null,
      creates,
    };
  };
}

const SETTINGS_ANYWHERE = /(^|\/)\.claude\/settings(\.local)?\.json$/;

/**
 * Where a path word points, seen from the session's folder `cwd`, for a
 * command with the lineEffects() `moved` and `alone`:
 * - { word }: read by its name, for certain: a relative path in the
 *   repository as written, or a hook settings file outside any checkout
 *   (~/.claude/settings.json switches hooks off too);
 * - { word, unsure }: read by its name, but it may be another file: a
 *   relative path to Claude Code's settings in no checkout;
 * - { word, unknown }: read by its name, and the guard cannot say where it
 *   is when the line runs: a variable, ~user, a relative path on a line that
 *   moved folder, a glob or a path in no checkout next to a command that is
 *   not a plain read (both only with .. or absolute), any such path without
 *   a cwd;
 * - { word, resolved, root, checkout }: in the repository by another name
 *   (an absolute path, ..), or in another git checkout (the main checkout,
 *   another worktree, also one inside the repository, another clone: its
 *   protected files are protected too); `word` is then the path in that
 *   checkout ("." for its root folder, `root`), `checkout` its folder;
 * - { word, ancestor }: a folder above the repository, in no checkout,
 *   which holds it;
 * - { word, outside }: anything else: a path in no checkout (absolute, with
 *   .., or below the folder of a cd at the start of the line), with no glob,
 *   where no other command on the line may make it a checkout's file first:
 *   every other command only reads, or its folder exists already and none
 *   makes a checkout or a link (lineEffects() `creates`).
 * Links are followed (realPlace()). `root` is the repository's folder
 * (default: from cwd), `base` the folder of a cd at the start of the line,
 * `exists` and `real` the file system's.
 */
export function placed(
  target,
  cwd,
  {
    root,
    moved = false,
    alone = true,
    base = null,
    creates = false,
    exists = existsSync,
    real = realpathSync.native,
  } = {},
) {
  const text = normalise(target.text);
  const unknown = { word: target, unknown: true };
  if (target.dynamic || text.includes("$")) return unknown;
  const home = process.env.HOME;
  let path = /^~(\/|$)/.test(text)
    ? home && `${home}${text.slice(1)}`
    : /^~/.test(text)
      ? undefined
      : text;
  if (!path) return unknown;
  // After a cd at the start of the line: below the folder it moved to.
  if (base !== null && !moved && !path.startsWith("/")) {
    path = `${base}/${path}`;
  }
  const absolute = path.startsWith("/");
  const plain = !absolute && !/(^|\/)\.\.(\/|$)/.test(path);
  if (!absolute && moved) return unknown;
  if (typeof cwd !== "string") return plain ? { word: target } : unknown;
  // The shell expands a glob when the line runs: no folder of it exists.
  if (!plain && /[*?[]/.test(path)) return unknown;
  const literal = absolute ? path : `${cwd}/${path}`;
  const where = realPlace(literal, exists, real);
  const repository = realPlace(
    root ?? repositoryRoot(cwd, exists),
    exists,
    real,
  );
  const checkout = checkoutOf(where, exists, repository);
  if (checkout !== null && !(plain && checkout === repository)) {
    const inside = relative(checkout, where);
    return {
      word: { ...target, text: inside || "." },
      resolved: true,
      root: inside === "",
      checkout,
    };
  }
  if (plain) return { word: target };
  const above = relative(where, repository);
  if (!above.startsWith("..") && !isAbsolute(above))
    return { word: target, ancestor: true };
  // Claude Code's settings switch hooks off wherever they are.
  if (SETTINGS_ANYWHERE.test(path)) {
    return /^[/~]/.test(text)
      ? { word: target }
      : { word: target, unsure: true };
  }
  // npm reads ~/.npmrc for every audit on this machine.
  if (home && where === realPlace(`${home}/.npmrc`, exists, real)) {
    return { word: target };
  }
  // Another command on the line may make the path appear first: a link, a
  // worktree, a clone, a copy of a checkout, a new folder ("dir/." exists
  // only for a folder).
  if (!alone && (creates || !exists(`${dirname(literal)}/.`))) return unknown;
  return { word: target, outside: true };
}

/**
 * Whether a word that expands at run time ($S/x.log, ../out-$(date).txt)
 * names a file in a folder in no checkout: the part before the first
 * expansion names that folder (placed() outside), and nothing after it
 * climbs out of it with "..".
 */
function inFolderOutside(target, cwd, line) {
  const text = normalise(target.text);
  const at = text.search(/[$`]/);
  if (at === -1 || /(^|\/)\.\.(\/|$)/.test(text.slice(at))) return false;
  const prefix = text.slice(0, at);
  const slash = prefix.lastIndexOf("/");
  const folder = slash === -1 ? "." : prefix.slice(0, slash) || "/";
  return placed(word(folder), cwd, line).outside === true;
}

/** The output of git in the checkout `dir`, never one above it; null when it fails. */
export function runGit(dir, args) {
  try {
    return execFileSync(
      "git",
      [
        "--no-pager",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.quotePath=false",
        ...args,
      ],
      {
        cwd: dir,
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          ...process.env,
          GIT_CEILING_DIRECTORIES: dirname(dir),
          GIT_OPTIONAL_LOCKS: "0",
        },
      },
    );
  } catch {
    return null;
  }
}

/**
 * The files `git checkout` or `git restore` would write at a target placed
 * by placed(), as paths in its checkout: those `git diff --name-only`
 * (write.gitDiff) lists there. Null when git cannot say: no gitDiff, no
 * session folder, a checkout without a real .git, or git fails.
 */
export function gitChanged(write, target, cwd, run = runGit) {
  if (!write.gitDiff || typeof cwd !== "string") return null;
  let checkout;
  let path;
  if (target.resolved) {
    checkout = target.checkout;
    path = target.word.text;
  } else {
    const here = realPlace(normalise(cwd));
    checkout = checkoutOf(here);
    if (checkout === null) return null;
    path = relative(checkout, resolve(here, normalise(target.word.text)));
  }
  if (path.startsWith("..") || isAbsolute(path)) return null;
  const out = run(checkout, [
    "diff",
    "--name-only",
    "--no-renames",
    ...write.gitDiff,
    "--",
    path || ".",
  ]);
  return out === null ? null : out.split("\n").filter(Boolean);
}

/**
 * What a write with a target (writesOf()) means for a guard whose files
 * `isGuarded(word, { tree })` matches, seen from `cwd` on a line with the
 * lineEffects() `line`: null (none of them), { refuse } (it writes one for
 * certain: the word), { ask, file, git, checkout, backup } (it may: the
 * file to show, the checkout's folder for a whole folder of one, the source
 * and target of a backup), or { dynamic } (a target the guard cannot read).
 * It refuses only what it is sure of. git checkout and restore ask only
 * when a guarded file there differs from where git takes it (gitChanged()).
 */
export function judgeWrite(write, cwd, isGuarded, line = { alone: false }) {
  const target = placed(write.target, cwd, line);
  if (target.outside) return null;
  // Deleting a whole checkout (a worktree that is done) weakens no rule.
  if (write.remove && target.resolved && target.root) return null;
  // A copy of a relative file to an absolute place: a backup, whose name
  // only may be a protected file's.
  const backup =
    write.source !== undefined &&
    !/^[/~]/.test(write.source.text) &&
    /^[/~]/.test(write.target.text)
      ? { source: write.source.text, target: write.target.text }
      : undefined;
  if (write.ifDirectory) {
    const folder = placed(write.ifDirectory, cwd, line);
    if (folder.outside) return null;
    // cp x dir: dir/x is a guarded file only in the repository itself or a
    // guarded folder; a folder the guard cannot place may be one.
    if (!folder.root && !isGuarded(folder.word, { tree: true })) {
      return (folder.unknown || folder.ancestor) &&
        isGuarded(target.word, { tree: write.tree })
        ? {
            ask: true,
            file: basename(normalise(target.word.text).replace(/\/+$/, "")),
            backup,
          }
        : null;
    }
  }
  // A folder above the repository holds it.
  if (target.ancestor) {
    return write.tree ? { ask: true, file: write.target.text } : null;
  }
  if (!isGuarded(target.word, { tree: write.tree })) {
    if (!write.target.dynamic) return null;
    if (inFolderOutside(write.target, cwd, line)) return null;
    // A folder git restores that the guard cannot read may hold any file.
    return write.git && write.tree
      ? { ask: true, git: true, file: write.target.text }
      : { dynamic: true };
  }
  if (write.git) {
    // What git would write there: only files that differ from where they
    // come from (git diff), when git can say.
    const changed =
      target.unknown || target.unsure ? null : gitChanged(write, target, cwd);
    if (changed === null) {
      return { ask: true, git: true, file: write.target.text };
    }
    const hit = changed.find((path) => isGuarded(word(path)));
    return hit === undefined ? null : { ask: true, git: true, file: hit };
  }
  // Read by its name only: it may be another file.
  if (target.unknown || target.unsure) {
    return { ask: true, file: write.target.text, backup };
  }
  // A whole folder written into the repository by another name (/abs/repo,
  // ../repo) asks; ".claude" or "." as written is refused below.
  if (target.resolved && write.tree) {
    return { ask: true, file: target.word.text, checkout: target.checkout };
  }
  return { refuse: write.target.text };
}

/**
 * The finding that asks about `touch` on a guarded file `text` (a word): it
 * creates an empty file where none is, else only changes the file's time.
 */
export const touchAsk = (why, text) =>
  ask(
    why,
    {
      text: `May create an empty ${namedFile(text, GUARDED_FILES, distinct) ?? text} where it is missing, or else only change its time stamp (touch).`,
    },
    "",
  );

/**
 * The finding that asks about a backup (judgeWrite()'s `backup`): a copy of
 * a file to a place the guards cannot be sure is outside the repository. It
 * does not say that the file copied changes.
 */
export const backupAsk = (why, { source, target }) =>
  ask(
    why,
    {
      text: `Copies ${source} to ${target}, a place the guards cannot be sure is outside the repository.`,
    },
    "",
  );

/**
 * The finding that asks about a write over a whole folder of a checkout
 * named by another name (judgeWrite()'s `checkout`): one sentence that names
 * the checkout's folder.
 */
export const checkoutAsk = (why, checkout) =>
  ask(
    why,
    {
      text: `May overwrite or delete files of the checkout in ${checkout}, its guard hooks and rules too.`,
    },
    "",
  );

/** Whether one simple command (simpleCommands()) is a plain read of isReadOnly(). */
const plainRead = (command) =>
  command.name !== undefined &&
  command.assignments.length === 0 &&
  command.redirects.every(
    ({ op, target }) =>
      !OUTPUT_REDIRECTS.has(op) || /^(\d+|-|\/dev\/null)$/.test(target.text),
  ) &&
  Object.hasOwn(READ_ONLY, command.name) &&
  READ_ONLY[command.name](command.args);

/** "this folder" for ".", else the word as written. */
export const shownWord = (text) =>
  /^(\.\/?)?$/.test(text) ? "this folder" : text;

/**
 * A finding that asks about a shell command that may change the guarded file
 * named by the word `text` (`how`: VIA_GIT, VIA_SHELL or VIA_UNREADABLE).
 */
function shellAsk(why, text, how) {
  const name = basename(normalise(text).replace(/\/+$/, ""));
  const file = isNpmrcName(name)
    ? ".npmrc"
    : isShrinkwrapName(name)
      ? "npm-shrinkwrap.json"
      : isBareSettings(text)
        ? ".claude/settings.json"
        : namedFile(text, GUARDED_FILES, distinct);
  const [part, risk] =
    ABOUT[file] ??
    (isHooksFolder(text)
      ? HOOKS_FOLDER
      : ["the dependency policy files", AUDIT_RISK]);
  // /tmp/e/AGENTS.md on a line that may put it into the repository stands
  // for AGENTS.md.
  const shown = ABOUT[file] && /^[/~]/.test(text) ? file : shownWord(text);
  return ask(why, { verb: "May change", part, file: shown, how }, risk);
}

/**
 * A finding that refuses a shell command that writes the guarded file `what`
 * itself (`how`: "from the shell" or "with inline code").
 */
export const refuse = (what, how = "from the shell") => ({
  decision: "deny",
  why: `writes ${what} ${how}`,
  refusal: USE_EDIT,
});

// Code that writes or removes files: node's fs, python's open() and os,
// perl's and awk's open and print >.
const CODE_WRITES =
  /writeFile|appendFile|copyFile|\bcpSync\b|\brename|\bunlink|\brmSync\b|\brm\s*\(|\btruncate|createWriteStream|\.write\(|\bopen\s*\([^)]*['"][wa+>]|write_text|write_bytes|shutil\.|os\.(remove|replace|rename)|print[^;]*>/;

/** Whether inline code (node -e, python -c, ...) writes or removes files. */
export const writesFiles = (code) => CODE_WRITES.test(code);

// Printing: process.stdout.write(), sys.stderr.write() and the like.
const PRINTS = /\b(?:stdout|stderr)\.write\(/g;

// --- What inline code writes ------------------------------------------------

// The guard reads inline code (node -e, python3 - <<EOF, perl -e, awk) for
// the calls that write files and the paths they write: a file named as a
// plain string there, or through a variable set to one, is judged like a
// shell write of it (refused in the repository, let through outside every
// checkout). A path it cannot work out, or code that runs other commands,
// asks when the code names a guarded file as a path. Text with spaces, such
// as a pull request body the code writes into a file, names no path.

/**
 * Code with its string literals and comments out of the way: { masked,
 * literals }. In `masked`, each literal is "\u0001<n>\u0001" (n: its index
 * in `literals`, whose `text` is as written between the quotes, `prefix`
 * the letters before them, as in f"..."), each comment blank.
 */
export function scanCode(code, lang) {
  const literals = [];
  let masked = "";
  const hashComments = lang !== "js";
  const slashComments = lang === "js" || lang === "php";
  let i = 0;
  while (i < code.length) {
    const comment =
      (hashComments && code[i] === "#" && code[i - 1] !== "$") ||
      (slashComments && code.startsWith("//", i))
        ? "\n"
        : slashComments && code.startsWith("/*", i)
          ? "*/"
          : null;
    if (comment !== null) {
      const end = code.indexOf(comment, i + 1);
      const stop = end === -1 ? code.length : end + (comment === "*/" ? 2 : 0);
      masked += " ".repeat(stop - i);
      i = stop;
      continue;
    }
    const quote =
      lang === "py" && /^("""|''')/.test(code.slice(i, i + 3))
        ? code.slice(i, i + 3)
        : code[i] === '"' ||
            code[i] === "'" ||
            (code[i] === "`" && lang === "js")
          ? code[i]
          : null;
    // An awk regular expression (/^(a|b)/), where a value may start: not
    // after a name, a number, ) or ], which make / a division. Its |, #
    // and " are not code: no pipe, comment or string.
    const regex =
      quote === null &&
      lang === "awk" &&
      code[i] === "/" &&
      !/(?:[\w$)\].\u0001]|\+\+|--)\s*$/.test(masked)
        ? awkRegexEnd(code, i)
        : -1;
    if (regex !== -1) {
      masked += " ".repeat(regex - i);
      i = regex;
      continue;
    }
    if (quote === null) {
      masked += code[i];
      i++;
      continue;
    }
    let j = i + quote.length;
    while (j < code.length && !code.startsWith(quote, j)) {
      j += code[j] === "\\" ? 2 : 1;
    }
    const prefix = /[A-Za-z]{0,2}$/.exec(masked)[0];
    masked += `\u0001${literals.length}\u0001`;
    literals.push({ text: code.slice(i + quote.length, j), prefix, quote });
    i = j + quote.length;
  }
  return { masked, literals };
}

/**
 * The index after the awk regular expression that starts with the / at
 * `start`, or -1 when none ends on that line (then the / is read as code).
 */
function awkRegexEnd(code, start) {
  let j = start + 1;
  while (j < code.length && code[j] !== "/" && code[j] !== "\n") {
    j += code[j] === "\\" ? 2 : 1;
  }
  return code[j] === "/" ? j + 1 : -1;
}

/** The arguments of the call whose "(" is at `open` in masked code. */
function callArgs(masked, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  let i = open;
  for (; i < masked.length; i++) {
    if ("([{".includes(masked[i])) {
      depth++;
    } else if (")]}".includes(masked[i])) {
      depth--;
      if (depth === 0) break;
    } else if (masked[i] === "," && depth === 1) {
      args.push(masked.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = masked.slice(start, i).trim();
  if (last !== "" || args.length > 0) args.push(last);
  return args;
}

/**
 * The arguments of a Perl call with or without parentheses, from `at`
 * (after its name): up to the closing parenthesis, or to the end of the
 * statement (";", a newline, `or`, `||`).
 */
function perlArgs(masked, at) {
  const rest = masked.slice(at);
  const open = rest.search(/\S/);
  if (rest[open] === "(") return callArgs(masked, at + open);
  const end = rest.search(/;|\n|\s(?:or|and)\s|\|\|/);
  return callArgs(`(${rest.slice(0, end === -1 ? rest.length : end)})`, 0);
}

/** The expression a method is called on, before the "." at `dot`. */
function receiver(masked, dot) {
  let i = dot;
  let depth = 0;
  while (i > 0) {
    const char = masked[i - 1];
    if (")]".includes(char)) {
      depth++;
    } else if ("([".includes(char)) {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && !/[\w.$\u0001]/.test(char)) {
      break;
    }
    i--;
  }
  return masked.slice(i, dot).trim();
}

/** Parts of an expression split at `separator` outside parentheses. */
function splitTop(expression, separator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expression.length; i++) {
    if ("([{".includes(expression[i])) depth++;
    else if (")]}".includes(expression[i])) depth--;
    else if (depth === 0 && expression.startsWith(separator, i)) {
      parts.push(expression.slice(start, i).trim());
      start = i + separator.length;
    }
  }
  parts.push(expression.slice(start).trim());
  return parts;
}

/** The index of the bracket that closes the one at `open`, or -1. */
function closing(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ("([{".includes(text[i])) depth++;
    else if (")]}".includes(text[i]) && --depth === 0) return i;
  }
  return -1;
}

/** Whether a whole expression is one pair of parentheses around the rest. */
const wrapped = (expression) =>
  expression.startsWith("(") &&
  closing(expression, 0) === expression.length - 1;

// How each language joins strings.
const CONCAT = {
  py: [" + ", " / "],
  perl: [" . "],
  php: [" . "],
  js: [" + "],
  ruby: [" + "],
  awk: [],
};

// Calls that make a path ("Path", "join"), whose arguments are its parts.
const PATH_CALLS =
  /^(?:[\w$]+\.)*(?:Path|PurePath|PosixPath|String|str|join|resolve|abspath|expanduser|normpath|realpath)$/;

/**
 * The texts an expression of masked code (`scan`: scanCode()) may stand
 * for: [{ text, dynamic }], or null when the guard cannot say. A string
 * literal, a variable the code sets to one, a path made of such parts
 * (Path(a) / b, os.path.join(a, b), a + b) and the current folder count.
 * `dynamic`: the text holds a part that expands (`${x}`, f"{x}", "$x"),
 * written as "$" so that placed() reads it by its name only.
 */
function resolveExpression(expression, scan, lang, depth = 0) {
  let text = expression.trim().replace(/^await\s+/, "");
  while (wrapped(text)) text = text.slice(1, -1).trim();
  if (depth > 4 || text === "") return null;
  const literal = /^[A-Za-z]{0,2}\u0001(\d+)\u0001$/.exec(text);
  if (literal) {
    const found = scan.literals[Number(literal[1])];
    const template =
      found.quote === "`"
        ? /\$\{[^}]*\}/g
        : /f/i.test(found.prefix)
          ? /\{[^}]*\}/g
          : lang === "perl" || lang === "php"
            ? found.quote === '"'
              ? /[$@][\w{}]+/g
              : null
            : null;
    const value = template ? found.text.replace(template, "$") : found.text;
    return [{ text: value, dynamic: value !== found.text, shown: found.text }];
  }
  if (
    /^(?:process\.cwd\(\)|os\.getcwd\(\)|__dirname|Path\.cwd\(\))$/.test(text)
  ) {
    return [{ text: ".", dynamic: false }];
  }
  if (/^\$?[A-Za-z_][\w$]*$/.test(text)) {
    return resolveName(text, scan, lang, depth);
  }
  const call = /^([\w.$]+)\s*\(/.exec(text);
  if (
    call &&
    PATH_CALLS.test(call[1]) &&
    closing(text, call[0].length - 1) === text.length - 1
  ) {
    return joined(callArgs(text, call[0].length - 1), scan, lang, depth, "/");
  }
  for (const separator of CONCAT[lang] ?? CONCAT.js) {
    const parts = splitTop(text, separator);
    if (parts.length > 1) {
      return joined(parts, scan, lang, depth, separator === " / " ? "/" : "");
    }
  }
  return null;
}

/** The parts of a path or a string joined (by "/" as a path, or as they are), or null. */
function joined(parts, scan, lang, depth, by) {
  let text = "";
  let shown = "";
  let dynamic = false;
  for (const part of parts) {
    const values = resolveExpression(part, scan, lang, depth + 1);
    if (values === null || values.length !== 1) return null;
    const [value] = values;
    dynamic ||= value.dynamic;
    const join = (sofar, next) =>
      by === "/" && next.startsWith("/")
        ? next
        : by === "/" && sofar !== ""
          ? `${sofar.replace(/\/+$/, "")}/${next}`
          : `${sofar}${next}`;
    text = join(text, value.text);
    shown = join(shown, value.shown ?? value.text);
  }
  return [{ text, dynamic, shown }];
}

/**
 * The texts a variable may hold: every value the code sets it to with `=`,
 * or null. These need not be all: a parameter, a loop or a destructuring
 * may bind the same name, so a write through a name also counts what the
 * code names as a path (judgeCode(), `viaName`). Read once per name; more
 * than MAX_VALUES values count as unknown.
 */
function resolveName(name, scan, lang, depth) {
  scan.viaName = true;
  scan.names ??= new Map();
  if (scan.names.has(name)) return scan.names.get(name);
  // While it is read, a name that leads back to itself is unknown.
  scan.names.set(name, null);
  const values = readName(name, scan, lang, depth);
  const result = values === null || values.length > MAX_VALUES ? null : values;
  scan.names.set(name, result);
  return result;
}

// More values than this for one name count as unknown.
const MAX_VALUES = 20;

/** resolveName() without the memo. */
function readName(name, scan, lang, depth) {
  const escaped = name.replace(/\$/g, "\\$");
  // p += "x" and the like: the guard does not add up.
  if (new RegExp(`(?:^|[^\\w.$])${escaped}\\s*[-+*/.|&]=`).test(scan.masked)) {
    return null;
  }
  const sets = [
    ...scan.masked.matchAll(
      new RegExp(
        `(?:^|[^\\w.$])(?:(?:const|let|var|my|our|local)\\s+)?${escaped}\\s*(?::[^=\\n]+)?=(?![=>~])\\s*([^\\n;]+)`,
        "g",
      ),
    ),
  ];
  if (sets.length === 0) return null;
  const values = new Map();
  for (const set of sets) {
    const found = resolveExpression(set[1], scan, lang, depth + 1);
    if (found === null) return null;
    for (const value of found) values.set(value.text, value);
    if (values.size > MAX_VALUES) return null;
  }
  return [...values.values()];
}

// The calls that write a file, by language: [pattern, which arguments name
// it ("receiver" for the object a method is called on)]. "mode" calls
// write only when their mode argument (python's second, or mode=) says so.
const WRITE_CALLS = {
  js: [
    [
      /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|truncateSync|truncate|unlinkSync|unlink|rmSync|rm|rmdirSync|rmdir|writeTextFileSync|writeTextFile|outputFileSync|outputFile|writeJsonSync|writeJson|removeSync|remove)\s*\(/g,
      [0],
    ],
    [
      /\b(?:copyFileSync|copyFile|cpSync|cp|copySync|copy|symlinkSync|symlink|linkSync|link)\s*\(/g,
      [1],
    ],
    [/\b(?:renameSync|rename|moveSync|move)\s*\(/g, [0, 1]],
    [/\b(?:openSync|open)\s*\(/g, "mode"],
  ],
  py: [
    [/\bopen\s*\(/g, "mode"],
    [/\bshutil\.(?:copy|copy2|copyfile|copytree|copymode|copystat)\s*\(/g, [1]],
    [/\bshutil\.move\s*\(/g, [0, 1]],
    [/\bshutil\.rmtree\s*\(/g, [0]],
    [/\bos\.(?:remove|unlink|rmdir|removedirs|truncate)\s*\(/g, [0]],
    [/\bos\.(?:rename|replace|renames)\s*\(/g, [0, 1]],
    [/\bos\.(?:symlink|link)\s*\(/g, [1]],
    [
      /\.(?:write_text|write_bytes|touch|unlink|rmdir|symlink_to|hardlink_to)\s*\(/g,
      "receiver",
    ],
    // Path.rename(x) and Path.replace(x), not str.replace(a, b).
    [/\.(?:rename|replace)\s*\(/g, "pathMove"],
  ],
  perl: [
    [/\bopen\b/g, "perlOpen"],
    [/\bunlink\b/g, "all"],
    [/\brename\b/g, "perlAll"],
    [/\b(?:copy|move)\s*\(/g, [1]],
  ],
  ruby: [
    [/\bFile\.(?:write|binwrite|delete|unlink)\s*\(/g, [0]],
    [/\bFile\.open\s*\(/g, "mode"],
    [/\bFile\.rename\s*\(/g, [0, 1]],
    [/\bFileUtils\.(?:cp|cp_r|install|ln|ln_s|copy)\s*\(/g, [1]],
    [/\bFileUtils\.mv\s*\(/g, [0, 1]],
    [/\bFileUtils\.(?:rm|rm_f|rm_r|rm_rf|touch|remove)\s*\(/g, [0]],
  ],
  php: [
    [/\b(?:file_put_contents|unlink|touch)\s*\(/g, [0]],
    [/\bfopen\s*\(/g, "mode"],
    [/\brename\s*\(/g, [0, 1]],
    [/\bcopy\s*\(/g, [1]],
  ],
  awk: [],
};

// Code that runs other commands, which the guard does not read.
const RUNS_COMMANDS = {
  // exec() alone is often a RegExp's; child_process, imported by name, counts below.
  js: /\b(?:execSync|execFileSync|spawnSync|execFile)\s*\(|\bchild_process\b|Bun\.spawn|Deno\.(?:run|Command)/,
  py: /\bsubprocess\.|\bos\.(?:system|popen|exec\w*|spawn\w*)\s*\(|\bpty\.spawn|\bcommands\.get/,
  perl: /`|\bqx\b|\bsystem\b|\bexec\b/,
  ruby: /`|%x|\bsystem\b|\bexec\b|\bspawn\b|Open3/,
  php: /`|\b(?:shell_exec|exec|system|passthru|popen|proc_open)\s*\(/,
  // A pipe (print | "cmd", "cmd" | getline, |&), not || (or).
  awk: /\bsystem\s*\(|(?<!\|)\|(?!\|)/,
};

// A mode that writes: python's "w", "a", "x" and "+", node's flags, PHP's.
const WRITE_MODE = /[wax+]/;

/**
 * What inline code writes: null when it writes no file, else { targets,
 * unresolved, viaName, commands }: the paths it writes ([{ text, dynamic }],
 * resolveExpression(), each once), whether it writes somewhere the guard
 * cannot work out, whether a path it writes came through a name (which
 * may hold more than the guard saw), and whether it runs other commands.
 */
export function codeWrites(code, lang = "js") {
  const scan = scanCode(code, lang);
  const { masked, literals } = scan;
  const targets = [];
  let unresolved = false;
  let viaName = false;
  let sites = 0;
  const add = (expression) => {
    sites++;
    scan.viaName = false;
    const found =
      expression === undefined
        ? null
        : resolveExpression(expression, scan, lang);
    viaName ||= scan.viaName;
    if (found === null) unresolved = true;
    else targets.push(...found);
  };
  const literalOf = (expression) => {
    const match = /^[A-Za-z]{0,2}\u0001(\d+)\u0001$/.exec(expression ?? "");
    return match ? literals[Number(match[1])].text : null;
  };
  for (const [pattern, which] of WRITE_CALLS[lang] ?? WRITE_CALLS.js) {
    for (const match of masked.matchAll(pattern)) {
      const open = match.index + match[0].length - 1;
      if (which === "receiver") {
        add(receiver(masked, match.index));
        continue;
      }
      if (which === "perlOpen" || which === "perlAll" || which === "all") {
        const args = perlArgs(masked, match.index + match[0].length);
        if (which === "all") {
          for (const arg of args) add(arg);
        } else if (which === "perlAll") {
          add(args[0]);
          add(args[1]);
        } else {
          // open(F, ">x"), open(my $f, ">", $x); "<x" and "x" read.
          const mode = literalOf(args[1]);
          if (mode === null) {
            add(args[2] ?? undefined);
          } else if (args.length > 2) {
            if (/[>+]/.test(mode)) add(args[2]);
          } else if (/^\s*(\+?>|>>|\+<)/.test(mode)) {
            const path = mode.replace(/^\s*(\+?>>?|\+<)\s*/, "");
            const text = path.replace(/[$@][\w{}]+/g, "$");
            sites++;
            targets.push({ text, dynamic: text !== path, shown: path });
          }
        }
        continue;
      }
      const args = callArgs(masked, open);
      if (which === "mode") {
        const modeArg =
          args
            .find((arg) => /^(?:mode|flags)\s*[=:]/.test(arg))
            ?.replace(/^(?:mode|flags)\s*[=:]\s*/, "") ?? args[1];
        if (modeArg === undefined) continue;
        const mode = literalOf(modeArg);
        if (mode === null || WRITE_MODE.test(mode)) add(args[0]);
      } else if (which === "pathMove") {
        if (args.length === 1) {
          add(receiver(masked, match.index));
          add(args[0]);
        }
      } else {
        for (const k of which) add(args[k]);
      }
    }
  }
  if (lang === "awk") {
    for (const match of masked.matchAll(
      /\bprintf?\b[^;\n}]*?(>>?)\s*([^;\n}]+)/g,
    )) {
      add(match[2].trim());
    }
  }
  // A write the guard does not know (a call it has no pattern for).
  if (sites === 0 && writesFiles(masked.replace(PRINTS, ""))) unresolved = true;
  const commands =
    (RUNS_COMMANDS[lang] ?? RUNS_COMMANDS.js).test(masked) ||
    literals.some(({ text }) => /^(node:)?child_process$/.test(text));
  if (sites === 0 && !unresolved && !commands) return null;
  return {
    targets: [...new Map(targets.map((t) => [t.text, t])).values()],
    unresolved,
    viaName,
    commands,
  };
}

/**
 * What inline code (a writesOf() { code, lang, given }) means for a guard
 * whose files `isGuarded(word)` matches and whose file names `names`
 * matches, seen from `cwd` on a line with the lineEffects() `line`: null
 * when it writes no file, else codeWrites() with { refuse } for a guarded
 * file it surely writes, or { ask } for one it may write: a path it writes
 * that the guard reads by its name only, or, when it writes where the guard
 * cannot say, through a name, or runs other commands, a guarded file it is
 * given (`given`, words) or names as a path (a string without spaces; with
 * other commands, any string). `paths`: the other paths it names then, not
 * outside every checkout.
 */
export function judgeCode(
  { code, lang = "js", given = [] },
  cwd,
  isGuarded,
  names,
  line = { alone: false },
) {
  const found = codeWrites(code, lang);
  if (found === null) return null;
  // A write through a name may write what the code names elsewhere: the
  // name may also be a parameter, a loop variable or destructured.
  let unsure = found.unresolved || found.commands || found.viaName;
  for (const target of found.targets) {
    const judged = judgeWrite(
      {
        target: { text: target.text, dynamic: target.dynamic, quoted: true },
        data: [],
      },
      cwd,
      isGuarded,
      line,
    );
    if (judged?.refuse) return { ...found, refuse: judged.refuse };
    if (judged?.ask) {
      return {
        ...found,
        ask: target.dynamic ? target.shown : (judged.file ?? target.text),
      };
    }
    if (judged?.dynamic) unsure = true;
  }
  if (!unsure) return { ...found, paths: [] };
  for (const w of given) {
    const where = placed(w, cwd, line);
    if (!where.outside && isGuarded(where.word)) {
      return { ...found, ask: w.text, paths: [] };
    }
  }
  // The paths the code names (strings without spaces, not outside every
  // checkout): one may be what it writes.
  const paths = [];
  for (const { text } of scanCode(code, lang).literals) {
    if (/\s/.test(text.trim())) {
      if (found.commands && names.test(text)) {
        return { ...found, ask: text.match(names)[0], paths };
      }
      continue;
    }
    const path = text.trim().replace(/^(?:\+?[<>]{1,2}|\|)\s*/, "");
    if (path === "") continue;
    const where = placed(word(path), cwd, line);
    if (where.outside) continue;
    if (isGuarded(where.word)) return { ...found, ask: path, paths };
    paths.push(path);
  }
  return { ...found, paths };
}

/**
 * The first word of simple commands (simpleCommands()) that names a guarded
 * file, or null: `matches(word)` for a word, `names` (a RegExp) for a word
 * that expands at run time.
 */
export function mentionedFile(commands, matches, names) {
  for (const command of commands) {
    const words = [
      ...(command.name === undefined ? [] : [word(command.name)]),
      ...command.args,
      ...command.redirects.map((redirect) => redirect.target),
      // The value of a variable may sit in a longer word (O=-opackage.json).
      ...command.assignments.map((text) => ({
        ...word(text.replace(ASSIGNMENT, "")),
        dynamic: true,
      })),
    ];
    for (const candidate of words) {
      if (matches(candidate)) {
        // {x,AGENTS.md} stands for AGENTS.md among others.
        return candidate.braces
          ? (candidate.text.match(names)?.[0] ?? candidate.text)
          : candidate.text;
      }
      if (candidate.dynamic && names.test(candidate.text)) {
        return candidate.text.match(names)[0];
      }
    }
  }
  return null;
}

const guardedMention = (commands) =>
  mentionedFile(commands, isGuardedWord, GUARDED_NAMES);

/** Whether npm would run with `--force` (-f, --force, NPM_CONFIG_FORCE). */
function npmForce(command, assignments) {
  return (
    command.args.some((arg) =>
      /^(-f|--force(=(true|1|yes))?)$/.test(arg.text),
    ) ||
    assignments.some((text) => /^npm_config_force=(true|1|yes)?$/i.test(text))
  );
}

// npm's options that take a value, before its subcommand.
const NPM_VALUES = [
  "--prefix",
  "-C",
  "--location",
  "-L",
  "--userconfig",
  "--globalconfig",
  "--workspace",
  "-w",
  "--registry",
  "--cache",
];
const OVERRIDE_KEY = /\b(overrides|resolutions)\b/;

/** What an npm, yarn or pnpm command needs approval for (a finding), or null. */
function packageManagerChange(command, exported) {
  const why = whyPackageManager(command, exported);
  if (why === null) return null;
  const [text, risk] = [
    ["sets yarn", "Sets yarn resolutions or pnpm overrides.", OVERRIDE_RISK],
    [
      "sets npm",
      "Changes the npm overrides in package.json, through npm.",
      OVERRIDE_RISK,
    ],
    [
      "changes npm's",
      "Changes npm's audit settings, through npm config.",
      NPM_SETTINGS_RISK,
    ],
    [
      "creates or writes an .npmrc",
      "Writes an .npmrc in the repository, through npm config.",
      NPMRC_RISK,
    ],
    [
      "creates or writes an npm-shrinkwrap",
      "Creates npm-shrinkwrap.json, a second npm lockfile, through npm shrinkwrap.",
      SHRINKWRAP_RISK,
    ],
    ["runs", "Runs npm audit fix --force.", FORCE_RISK],
  ]
    .find(([start]) => why.startsWith(start))
    .slice(1);
  return ask(why, { text }, risk);
}

/** Why an npm, yarn or pnpm command needs approval, or null. */
function whyPackageManager(command, exported) {
  const base = command.name === undefined ? "" : basename(command.name);
  const texts = command.args.map((arg) => arg.text);
  if (base === "yarn" || base === "pnpm") {
    return texts.some((text) => OVERRIDE_KEY.test(text))
      ? "sets yarn resolutions or pnpm overrides"
      : null;
  }
  if (base !== "npm") return null;
  const [sub, action, ...rest] = getopt(command.args, NPM_VALUES).operands.map(
    (arg) => arg.text,
  );
  if (
    sub === "pkg" &&
    (action === "set" || action === "delete") &&
    rest.some((text) => OVERRIDE_KEY.test(text))
  ) {
    return "sets npm overrides with `npm pkg`";
  }
  // npm set <key> ..., npm config set|delete <key> ...
  const keys = (
    sub === "set"
      ? [action, ...rest]
      : (sub === "config" || sub === "c") &&
          (action === "set" || action === "delete")
        ? rest
        : []
  )
    .filter((text) => text !== undefined)
    .map((text) => text.split("=")[0]);
  if (keys.some((key) => OVERRIDE_KEY.test(key))) {
    return "sets npm overrides with `npm pkg`";
  }
  if (keys.some(isAuditSetting)) {
    return "changes npm's audit configuration";
  }
  // npm set and npm config set|delete|edit|fix write the user's ~/.npmrc, or
  // the repository's .npmrc with --location=project, or the file given with
  // --userconfig or --globalconfig, whatever setting they change.
  const writesConfig =
    sub === "set" ||
    ((sub === "config" || sub === "c") &&
      ["set", "delete", "edit", "fix"].includes(action));
  if (writesConfig) {
    const opts = getopt(command.args, NPM_VALUES);
    const fromEnv = (name) =>
      [...command.assignments, ...exported]
        .filter((text) => text.toLowerCase().startsWith(`npm_config_${name}=`))
        .map((text) => text.slice(text.indexOf("=") + 1));
    const locations = [
      ...opts.values("--location", "-L"),
      ...fromEnv("location"),
    ];
    const files = [
      ...opts.values("--userconfig", "--globalconfig"),
      ...fromEnv("userconfig"),
      ...fromEnv("globalconfig"),
    ];
    if (
      locations.includes("project") ||
      files.some((file) => isGuardedWord(word(file)))
    ) {
      return `${NPMRC_CHANGE} (through \`npm config\`)`;
    }
  }
  // npm shrinkwrap turns package-lock.json into an npm-shrinkwrap.json.
  if (sub === "shrinkwrap") {
    return `${SHRINKWRAP_CHANGE} (through \`npm shrinkwrap\`)`;
  }
  if (
    sub === "audit" &&
    action === "fix" &&
    npmForce(command, [...command.assignments, ...exported])
  ) {
    return "runs `npm audit fix --force`, which installs breaking upgrades or downgrades (for exceljs it proposed going back to 1.7.0)";
  }
  return null;
}

const shell = (what) =>
  `may change ${what} from the shell, where the guard cannot see what changes`;

/**
 * What a shell command needs approval for (a finding), or null: a command
 * line that only reads passes; one that writes a guarded file itself is
 * refused (a deny finding); one that may change a guarded file in a way the
 * guard cannot show asks.
 */
export function commandChange(command, cwd) {
  let read;
  try {
    read = readLine(command, cwd);
  } catch (error) {
    if (!(error instanceof ShellSyntaxError)) throw error;
    const file = command.match(GUARDED_NAMES)?.[0];
    return file
      ? shellAsk(
          `${shell(file)}, and the guard could not read the command (${error.message})`,
          file,
          VIA_UNREADABLE,
        )
      : null;
  }
  if (isReadOnly(command)) return null;
  const { commands, line } = read;
  // Variables set anywhere on the line (export NPM_CONFIG_FORCE=true; ...).
  const exported = commands.flatMap((c) => [
    ...c.assignments,
    ...(["export", "declare", "typeset"].includes(c.name ?? "")
      ? c.args.map((arg) => arg.text)
      : []),
  ]);

  const asks = commands
    .map((c) => packageManagerChange(c, exported))
    .filter(Boolean);
  if (commands.some((c) => runsHiddenCode(c, exported))) asks.push(HIDDEN_CODE);
  for (const c of commands) {
    for (const write of writesOf(c)) {
      if (write.code !== undefined) {
        const judged = judgeCode(
          write,
          cwd,
          isGuardedWord,
          GUARDED_NAMES,
          line(c),
        );
        if (judged?.refuse) return refuse(judged.refuse, "with inline code");
        if (judged?.ask) {
          asks.push(shellAsk(shell(judged.ask), judged.ask, VIA_SHELL));
        }
      } else if (write.unknown !== undefined) {
        const file = guardedMention(commands);
        if (file) {
          asks.push(
            write.touch
              ? touchAsk(shell(file), file)
              : shellAsk(shell(file), file, via(write)),
          );
        }
      } else {
        const judged = judgeWrite(write, cwd, isGuardedWord, line(c));
        if (judged?.refuse) return refuse(judged.refuse);
        if (judged?.checkout) {
          asks.push(checkoutAsk(shell(write.target.text), judged.checkout));
        } else if (judged?.backup) {
          asks.push(backupAsk(shell(write.target.text), judged.backup));
        } else if (judged?.ask) {
          asks.push(
            shellAsk(
              shell(write.target.text),
              judged.file,
              judged.git ? VIA_GIT : VIA_SHELL,
            ),
          );
        } else if (judged?.dynamic) {
          // $f of `for f in AGENTS.md`, $(...), $1: what the line may put there.
          const file = dynamicFile(
            write.target,
            read,
            isGuardedWord,
            GUARDED_NAMES,
          );
          if (file) asks.push(shellAsk(shell(file), file, VIA_SHELL));
        }
      }
    }
  }
  return asks[0] ?? null;
}

// Commands that start Node, and what hands them code the guard cannot read:
// npm's --node-options (in any spelling, also as NODE_OPTIONS) and a data:
// URL for --import or --loader.
const NODE_RUNNERS = /^(node|nodejs|npm|npx|pnpm|yarn|tsx|bun)$/;
// npm's --node-options in any unique start (--node-o, --node_opt=...).
const NODE_OPTIONS_FLAG = /^--node[-_]o[\w-]*(?:=(.*))?$/is;
const NODE_OPTIONS_VARIABLE =
  /^(?:NODE_OPTIONS|npm_config_node_options)=(.*)$/is;
// What makes Node load code: --import, --require (-r), --loader,
// --experimental-loader, --eval (-e), --print (-p), a data: URL.
// --max-old-space-size and the like load nothing.
const LOADS_CODE =
  /(?:^|[\s=])(?:--(?:import|require|loader|experimental-loader|eval|print)\b|-[rep](?:\s|$|=)|data:)/i;

/** Whether a command starts Node with code the guard cannot read. */
function runsHiddenCode(command, exported) {
  if (
    command.name === undefined ||
    !NODE_RUNNERS.test(basename(command.name))
  ) {
    return false;
  }
  const values = [
    ...command.args.flatMap((arg, k) => {
      const flag = NODE_OPTIONS_FLAG.exec(arg.text);
      if (flag === null)
        return /(?:^|[\s=])data:/i.test(arg.text) ? [arg.text] : [];
      return [flag[1] ?? command.args[k + 1]?.text ?? ""];
    }),
    ...[...command.assignments, ...exported].flatMap(
      (text) => NODE_OPTIONS_VARIABLE.exec(text)?.[1] ?? [],
    ),
  ];
  return values.some((value) => LOADS_CODE.test(value));
}

/** The finding that asks about such code, whatever files the line names. */
const HIDDEN_CODE = ask(
  "runs JavaScript from --node-options or a data: import, which the guard cannot read",
  {
    text: "Runs JavaScript given on the command line (--node-options or a data: import), which the guards cannot read.",
  },
  "That code can change any file, a protected one too.",
);

/** How a write changes its file: through git, or the shell. */
const via = (write) => (write.git ? VIA_GIT : VIA_SHELL);

// --- Decision -------------------------------------------------------------

/**
 * The hook's answer to a finding: refuse what is refused in every mode; ask
 * in the modes where someone is asked, with the plain text; deny otherwise,
 * telling Claude why.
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
      `Refused by the dependency policy guard (.claude/hooks/dependency-guard.mjs): this call ${finding.why}. ${finding.refusal}`,
    );
  }
  if (mode === undefined || ASK_MODES.has(mode)) return askAnswer([finding]);
  return deny(
    `Blocked by the dependency policy guard (.claude/hooks/dependency-guard.mjs): this call ${finding.why}. In the "${mode}" permission mode no one would be asked to approve it. Do not try another way (another tool or a shell edit). Stop and tell the user in the chat what exactly you want to change, which advisory or problem it addresses, why no real fix (upgrade, replace or remove the package) is possible, and the risks: ${RISKS} The user can make the change themselves, or switch to the default permission mode so they are asked.`,
  );
}

/** A path as the user reads it: relative to the session's directory. */
export const shownPath = (path, cwd) => {
  const base =
    typeof cwd === "string" ? normalise(cwd).replace(/\/+$/, "") : "";
  return base && path.startsWith(`${base}/`)
    ? path.slice(base.length + 1)
    : path;
};

/**
 * Whether the Edit or Write tool changes a file outside every checkout (a
 * scratch file in /tmp, a note in the home folder): an absolute path, with
 * its links followed, in neither the session's repository (the folder of
 * `cwd`, repositoryRoot()) nor any folder with a .git up the tree. An .npmrc
 * and Claude Code's settings count anywhere.
 */
export function outsideCheckouts(
  path,
  cwd,
  exists = existsSync,
  real = realpathSync.native,
) {
  const file = normalise(path);
  if (typeof cwd !== "string" || !file.startsWith("/")) return false;
  if (SETTINGS_ANYWHERE.test(file) || isNpmrcName(basename(file))) {
    return false;
  }
  const where = realPlace(file, exists, real);
  const repository = realPlace(
    repositoryRoot(normalise(cwd), exists),
    exists,
    real,
  );
  const inside = relative(repository, where);
  if (!inside.startsWith("..") && !isAbsolute(inside)) return false;
  return checkoutOf(where, exists) === null;
}

/**
 * The guard's finding for a parsed PreToolUse input ({ tool_name,
 * tool_input, permission_mode, cwd, ... }), or null to let the call through.
 * `readFile` gives a file's current content ("" when it does not exist), for
 * the diff of Edit and MultiEdit. A file outside every checkout counts for
 * nothing (outsideCheckouts()). An input that is not an object throws; any
 * other error asks when the call names a guarded file.
 */
export function findingOf(input, { readFile = readCurrent } = {}) {
  const tool = input.tool_name;
  const args = input.tool_input ?? {};
  try {
    if (tool === "Bash") {
      return commandChange(String(args.command ?? ""), input.cwd);
    }
    if (tool === "Edit" || tool === "Write" || tool === "MultiEdit") {
      const path = normalise(String(args.file_path ?? ""));
      if (outsideCheckouts(path, input.cwd)) return null;
      const before = lf(readFile(path));
      return fileChange(
        path,
        before,
        contentAfter(tool, args, before),
        shownPath(path, input.cwd),
      );
    }
    return null;
  } catch (error) {
    // Never let a bug wave a guarded change through.
    const target = normalise(String(args.file_path ?? args.command ?? ""));
    const file = target.match(GUARDED_NAMES)?.[0];
    return file
      ? ask(
          `touches a guarded file, and the guard could not check it (${error.message})`,
          {
            text: `May change ${file}, and the dependency guard could not check how (${error.message}).`,
          },
          AUDIT_RISK,
        )
      : null;
  }
}

/** The hook's answer to a parsed PreToolUse input, or null (findingOf()). */
export function decide(input, options) {
  const finding = findingOf(input, options);
  return finding ? respond(input.permission_mode, finding) : null;
}

// --- CLI ------------------------------------------------------------------

/** Whether someone is asked in a permission mode. */
export const asksPerson = (mode) => mode === undefined || ASK_MODES.has(mode);

/**
 * The findings of the other guards for the same input, by name (see
 * speak()): `others` gives each guard's module (a URL, whose findingOf() is
 * called) or a function that returns its finding. Undefined for a guard that
 * fails.
 */
export async function findingsOf(others, input, options) {
  const found = {};
  for (const [name, source] of Object.entries(others)) {
    try {
      found[name] =
        typeof source === "function"
          ? await source(input, options)
          : (await import(source.href)).findingOf(input, options);
    } catch {
      found[name] = undefined;
    }
  }
  return found;
}

/** The other two guards, which run next to this one. */
export const OTHERS = {
  quality: new URL("./quality-gate-guard.mjs", import.meta.url),
  action: new URL("./action-guards-guard.mjs", import.meta.url),
};

/**
 * Reads the hook input from stdin and writes the answer to stdout. Input that
 * is not JSON is let through without an answer; an input that is not an
 * object throws (rejects), so the hook exits with an error and the call is
 * blocked. When it asks, it first works out with the other guards (`others`)
 * which of them asks (speak()).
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
  const finding = findingOf(input, { readFile });
  if (finding === null) return;
  let answer = respond(input.permission_mode, finding);
  if (finding.decision === "ask" && asksPerson(input.permission_mode)) {
    const findings = await findingsOf(others, input, { readFile });
    answer = speak("dependency", { ...findings, dependency: finding }, answer);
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

/** Runs main(); a failure (a null input) exits with an error, which blocks the call. */
export function run(start = main) {
  return start().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

if (isEntryPoint()) run();
