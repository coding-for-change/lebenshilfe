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
// policy section of AGENTS.md, it asks the user and shows them the risks. In a permission mode where no one would be
// asked (acceptEdits, bypassPermissions, dontAsk) it blocks the call and
// tells Claude to explain the change to the user instead.
//
// For Bash it reads the command the way the shell does, and looks at what
// each command writes: the target of a redirect, `sed -i`, `cp`, `mv`, `rm`,
// `tee` and the like, `git checkout -- <path>`, inline scripts of node,
// python and perl. A guarded file that is only read, or only named in a
// commit message, a PR body or a heredoc, does not count.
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
// dependency-guard.test.mjs); main() reads stdin and writes the answer.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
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

/** Why a file change needs approval, or null. */
export function fileChange(path, before, after) {
  const name = basename(path);
  if (path.includes("/node_modules/")) return null;
  // Any write, even one that leaves the text as it is: an empty Write
  // creates the file.
  if (isNpmrcName(name)) return NPMRC_CHANGE;
  if (isShrinkwrapName(name)) return SHRINKWRAP_CHANGE;
  if (before === after) return null;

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
    // The trigger, the workflow-level env and defaults (they reach every
    // job) and the audit job itself, which may only get stricter.
    const parts = (text) => [
      yamlBlock(text, "on", 0),
      yamlBlock(text, "env", 0),
      otherTopLevel(text),
    ];
    const job = (text) => yamlBlock(text, "dependency-audit", 2);
    return isDeepStrictEqual(parts(before), parts(after)) &&
      auditJobKept(job(before), job(after))
      ? null
      : "changes the CI trigger, the workflow-level env, defaults or another top-level key, or the dependency-audit job in .github/workflows/ci.yml";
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

// --- Reading shell commands -------------------------------------------------

/** A command line the shell could not run either (an unterminated quote, ...). */
export class ShellSyntaxError extends Error {}

const OUTPUT_REDIRECTS = new Set([">", ">>", ">|", "&>", "&>>", "<>", ">&"]);
const REDIRECTS = [
  "&>>",
  "&>",
  "<<<",
  "<<-",
  "<<",
  "<>",
  "<&",
  "<",
  ">>",
  ">|",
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
  const append = (text, { dynamic = false, quoted = false } = {}) => {
    word ??= { text: "", dynamic: false, quoted: false };
    word.text += text;
    word.dynamic ||= dynamic;
    word.quoted ||= quoted;
  };
  const endWord = () => {
    if (word === null) return;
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
      commands.push(command);
    }
    if (!samePipeline) pipeline = ids.next++;
    newCommand();
  };
  // Reads $(...) or `...` from `i` (after the opening), adds its commands and
  // returns the index after it.
  const substitution = (i, close) => {
    const inner = parseShell(source, i, close, ids);
    commands.push(...inner.commands);
    append(source.slice(i - (close === ")" ? 2 : 1), inner.end + 1), {
      dynamic: true,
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
      if (source[i + 1] !== "\n") append(source[i + 1] ?? "");
      i += 2;
    } else if (char === "'") {
      const end = source.indexOf("'", i + 1);
      if (end === -1) throw new ShellSyntaxError("unterminated ' quote");
      append(source.slice(i + 1, end), { quoted: true });
      i = end + 1;
    } else if (source.startsWith("$'", i)) {
      let j = i + 2;
      let text = "";
      while (j < source.length && source[j] !== "'") {
        text += source[j] === "\\" ? source[++j] : source[j];
        j++;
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
          if (source[j + 1] !== "\n") append(source[j + 1]);
          j += 2;
        } else if (source.startsWith("$(", j)) {
          j = substitution(j + 2, ")");
        } else if (source[j] === "`") {
          j = substitution(j + 1, "`");
        } else {
          append(source[j], { dynamic: source[j] === "$" });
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
      groups--;
      endCommand();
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

/** The commands in the $(...) and `...` of a text that the shell expands (an unquoted heredoc). */
function expansionsIn(text, ids) {
  const found = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
    } else if (text.startsWith("$(", i) || text[i] === "`") {
      const close = text[i] === "`" ? "`" : ")";
      const inner = parseShell(text, i + (close === ")" ? 2 : 1), close, ids);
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
    if (afterDashes || !text.startsWith("-") || text === "-") {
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
      i +=
        WRAPPERS[name].includes(option) && !words[i].text.includes("=") ? 2 : 1;
    }
  }
  const name = words[i]?.text;
  const args = words.slice(i + 1);
  const self = { ...context, name, args, assignments };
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
 * destination's whole tree; for mv, the sources too.
 */
function copyWrites(args, values, { move = false } = {}) {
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
    if (/(^|\/)\.?$/.test(source.text)) {
      writes.push({ target: destination, tree, data: [] });
    } else {
      writes.push({
        target: joinedWord(destination, source),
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
  cp: ["-S", "--suffix"],
  install: ["-m", "--mode", "-o", "--owner", "-g", "--group", "-S", "--suffix"],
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

/** In-place edits of sed, perl, ruby and awk: the files, and the script as data. */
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
    if (!opts.has("-i", "--in-place")) return [];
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
 * What one simple command writes. Returns a list of:
 * - { target, data, tree }: it writes the file (or, with `tree`, anything
 *   below the directory) named by the word `target`; `data` is text that may
 *   end up in it
 * - { unknown }: it changes files the command line does not name (git apply,
 *   patch, ...)
 * - { code }: it runs inline code, which may write files
 */
export function writesOf(command) {
  const { name, redirects, input, from } = command;
  // xargs and find -exec put their input where `{}` is, or at the end.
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
  writes.push(...inlineCode({ ...command, args }).map((code) => ({ code })));
  const base = basename(name);
  const operands = (values = []) => getopt(args, values).operands;

  switch (base) {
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
        ...copyWrites(args, COPY_VALUES[base], { move: base === "mv" }),
      );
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
        // A directory counts when its files come from another commit (`git
        // checkout main -- .`, `git restore --source=HEAD~3 .`), not when
        // local changes are discarded (`git checkout -- .`).
        let paths = operands;
        let fromCommit = false;
        if (operands.dashes !== undefined) {
          paths = operands.slice(operands.dashes);
          fromCommit = operands.dashes > 0;
        } else if (sub === "checkout" && operands.length > 1) {
          paths = operands.slice(1);
          fromCommit = true;
        }
        if (sub === "restore") fromCommit = opts.has("-s", "--source");
        writes.push(
          ...paths.map((target) => ({ target, tree: fromCommit, data: [] })),
        );
      } else if (sub === "rm") {
        const opts = getopt(rest, ["--pathspec-from-file"]);
        writes.push(
          ...opts.operands.map((target) => ({
            target,
            tree: opts.has("-r"),
            data: [],
          })),
        );
      } else if (sub === "mv") {
        writes.push(...copyWrites(rest, [], { move: true }));
      } else if (
        ["apply", "am", "cherry-pick"].includes(sub) ||
        (sub === "stash" && ["pop", "apply"].includes(rest[0]?.text))
      ) {
        writes.push({ unknown: `git ${sub}` });
      }
      break;
    }
    default:
      writes.push(...inPlaceWrites(base, args));
  }
  return writes;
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
      const end = glob.indexOf("]", i + 2);
      if (end === -1) {
        source += "\\[";
      } else {
        source += `[${glob
          .slice(i + 1, end)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\")}]`;
        i = end;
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
    const path = normalise(text)
      .replace(/^(\.\/)+/, "")
      .replace(/\/\.(?=\/|$)/g, "")
      .replace(/\/+$/, "");
    if (/[*?[{]/.test(path)) {
      const pattern = new RegExp(`(?:^|/)${globSource(path)}$`);
      return (
        files.some((file) =>
          file
            .split("/")
            .some((_, i, parts) => pattern.test(parts.slice(i).join("/"))),
        ) ||
        (tree && [...ancestors].some((dir) => pattern.test(dir)))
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

const isGuardedPath = pathMatcher(
  GUARDED_FILES,
  (name) => !name.startsWith("settings"),
);
const isBareSettings = (text) =>
  /^(?:\.\/)?settings(\.local)?\.json$/.test(normalise(text));
const isGuardedWord = (target, options) =>
  isGuardedPath(target.text, options) ||
  isBareSettings(target.text) ||
  isNpmrcName(basename(normalise(target.text))) ||
  isShrinkwrapName(basename(normalise(target.text)));

// Code that writes or removes files: node's fs, python's open() and os,
// perl's and awk's open and print >.
const CODE_WRITES =
  /writeFile|appendFile|copyFile|\bcpSync\b|\brename|\bunlink|\brmSync\b|\brm\s*\(|\btruncate|createWriteStream|\.write\(|\bopen\s*\([^)]*['"][wa+>]|write_text|write_bytes|shutil\.|os\.(remove|replace|rename)|print[^;]*>/;

/** Whether inline code (node -e, python -c, ...) writes or removes files. */
export const writesFiles = (code) => CODE_WRITES.test(code);

/** The guarded file a code string writes, as named in it, or null. */
function codeTarget(code) {
  return writesFiles(code) ? (code.match(GUARDED_NAMES)?.[0] ?? null) : null;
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
      ...command.assignments.map((text) => word(text.replace(ASSIGNMENT, ""))),
    ];
    for (const candidate of words) {
      if (matches(candidate)) return candidate.text;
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

/** Why an npm, yarn or pnpm command needs approval, or null. */
function packageManagerChange(command, exported) {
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

/** Why a shell command needs approval, or null. */
export function commandChange(command) {
  let commands;
  try {
    commands = simpleCommands(command);
  } catch (error) {
    if (!(error instanceof ShellSyntaxError)) throw error;
    const file = command.match(GUARDED_NAMES)?.[0];
    return file
      ? `${shell(file)}, and the guard could not read the command (${error.message})`
      : null;
  }
  // Variables set anywhere on the line (export NPM_CONFIG_FORCE=true; ...).
  const exported = commands.flatMap((c) => [
    ...c.assignments,
    ...(["export", "declare", "typeset"].includes(c.name ?? "")
      ? c.args.map((arg) => arg.text)
      : []),
  ]);

  for (const c of commands) {
    const what = packageManagerChange(c, exported);
    if (what) return what;
  }

  for (const c of commands) {
    for (const write of writesOf(c)) {
      if (write.code !== undefined) {
        const file = codeTarget(write.code);
        if (file) return shell(file);
      } else if (write.unknown !== undefined) {
        const file = guardedMention(commands);
        if (file) return shell(file);
      } else if (
        write.ifDirectory &&
        !isGuardedWord(write.ifDirectory, { tree: true })
      ) {
        // cp x dir/: only a guarded directory makes dir/x a guarded file.
        continue;
      } else if (isGuardedWord(write.target, { tree: write.tree })) {
        return shell(write.target.text);
      } else if (write.target.dynamic) {
        const file = guardedMention(commands);
        if (file) return shell(file);
      }
    }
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
      const before = lf(readFile(path));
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
