// Claude Code PreToolUse hook (see .claude/settings.json): stops Claude from
// quietly letting more people call a Server Action.
//
// Before an Edit, Write or MultiEdit call that would make an entry of
// scripts/action-guards.json weaker (requireOwner -> requireAdmin ->
// requireAuth -> public), add a new public action, or add or change an
// approval record, it asks the user and shows them the risks. So does a new
// action that is weaker than the strictest entry removed since the last
// commit (it may be that action renamed). A stricter entry, any other new
// action with a guard, a removed entry and a reordering go through. It also asks before a change to this guard, the check
// (scripts/check-action-guards.mjs), .claude/settings.json (which turns it
// off), the CI step that runs the check, or section 8 of AGENTS.md. In a
// permission mode where no one would be asked (acceptEdits,
// bypassPermissions, dontAsk) it blocks the call and tells Claude to explain
// the change to the user instead.
//
// For Bash it reads the command the way the shell does and asks when a
// command may write one of those files (a redirect, `sed -i`, `cp`, `mv`,
// `rm`, `tee`, `git checkout -- <path>`, inline code of node, python and
// perl, any command it does not know to only read them): there it cannot
// see what changes. A file that is only read, or only named in a commit
// message, a PR body or a heredoc, does not count.
//
// This is a speed bump for agents, not the gate: a determined shell command
// can get past it. The gate is scripts/check-action-guards.mjs in CI, which
// compares the table with the base branch.
//
// The shell reader (parseShell, getopt, the wrappers) is the one of
// .claude/hooks/dependency-guard.mjs (#383); once both are on main, they can
// share it.
//
// decide() is the whole decision as a function of the hook input (tested in
// action-guards-guard.test.mjs); main() reads stdin and writes the answer.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const ASK_MODES = new Set(["default", "auto", "plan"]);
export const SECTION_HEADING =
  "## 8. SERVER ACTION GUARDS AND LOOSENING APPROVALS";
const RISKS =
  "A weaker entry in scripts/action-guards.json lets more people call a Server Action: requireAuth lets every signed-in Schulbegleiter in, public anyone on the internet, and the action may read or change other people's data, including data about children. An approval record says a person decided that.";

// --- What a call would change ---------------------------------------------

const normalise = (path) => path.replaceAll("\\", "/");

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

// The entries of the table from the weakest to the strictest, as LEVELS in
// scripts/check-action-guards.mjs (a test keeps the two the same). An entry
// the guard cannot rank counts as a change it cannot judge.
export const LEVELS = ["public", "requireAuth", "requireAdmin", "requireOwner"];

/** A table entry's level, or undefined when it is none the guard knows. */
function levelOf(value) {
  if (typeof value === "string") {
    return LEVELS.includes(value) && value !== "public" ? value : undefined;
  }
  if (value === null || typeof value !== "object") return undefined;
  if (value.public !== undefined && value.guard !== undefined) return undefined;
  if (typeof value.public === "string") return "public";
  return LEVELS.includes(value.guard) && value.guard !== "public"
    ? value.guard
    : undefined;
}

/**
 * The entries of the table's text by "module action", as { value, level,
 * approval }. Throws when it is not JSON or not an object of objects.
 */
export function entriesOf(text) {
  const table = JSON.parse(text);
  const isObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  if (!isObject(table)) throw new Error("the table is not an object");
  const entries = new Map();
  for (const [file, actions] of Object.entries(table)) {
    if (!isObject(actions)) throw new Error(`"${file}" is not an object`);
    for (const [action, value] of Object.entries(actions)) {
      entries.set(`"${action}" under "${file}"`, {
        value,
        level: levelOf(value),
        approval: isObject(value) ? value.approval : undefined,
      });
    }
  }
  return entries;
}

/**
 * What an edit of the table does that needs a person: each entry that gets
 * weaker, each new public action, each approval record that is added or
 * changed, each entry the guard cannot rank, and each new action that is
 * weaker than the strictest entry gone from the table, in this edit or since
 * the last commit (`committed`, the table at HEAD, or null): it may be that
 * action under a new name. A stricter entry, any other new action with a
 * guard, a removed entry or record and a new order need none.
 */
export function tableChanges(before, after, committed = null) {
  const old = entriesOf(before);
  const now = entriesOf(after);
  let earlier = new Map();
  try {
    if (committed !== null) earlier = entriesOf(committed);
  } catch {
    // A committed table the guard cannot read only removes nothing.
  }
  const gone = [...old, ...earlier].filter(
    ([name, entry]) => !now.has(name) && entry.level !== undefined,
  );
  const strictest = gone
    .map(([, entry]) => entry.level)
    .reduce(
      (a, b) =>
        a === undefined || LEVELS.indexOf(a) < LEVELS.indexOf(b) ? b : a,
      undefined,
    );
  const goneNames = [
    ...new Set(
      gone
        .filter(([, entry]) => entry.level === strictest)
        .map(([name]) => name),
    ),
  ].join(", ");
  const changes = [];
  for (const [name, entry] of now) {
    const previous = old.get(name);
    if (isDeepStrictEqual(previous?.value, entry.value)) continue;
    if (entry.level === undefined) {
      changes.push(
        `makes ${name} ${JSON.stringify(entry.value)}, which the guard cannot rank`,
      );
      continue;
    }
    if (
      previous === undefined &&
      strictest !== undefined &&
      LEVELS.indexOf(entry.level) < LEVELS.indexOf(strictest)
    ) {
      changes.push(
        `adds ${name} as ${entry.level} while ${goneNames} (${strictest}) is gone, possibly the same action renamed`,
      );
    } else if (previous === undefined) {
      if (entry.level === "public") changes.push(`adds ${name} as public`);
    } else if (previous.level === undefined) {
      changes.push(
        `changes ${name} from ${JSON.stringify(previous.value)}, which the guard cannot rank`,
      );
    } else if (LEVELS.indexOf(entry.level) < LEVELS.indexOf(previous.level)) {
      changes.push(`loosens ${name} from ${previous.level} to ${entry.level}`);
    }
    if (
      entry.approval !== undefined &&
      !isDeepStrictEqual(entry.approval, previous?.approval)
    ) {
      changes.push(
        `${previous?.approval === undefined ? "adds" : "changes"} the approval record of ${name}`,
      );
    }
  }
  return changes;
}

const CHECK = "check-action-guards.mjs";

/**
 * What decides how CI runs the check, in the text of ci.yml: the job that
 * runs it, with its settings, its checkout step (the history the comparison
 * needs) and the step that runs it, but without its other steps. Comments
 * and blank lines do not count. Null when no job runs the check.
 */
export function checkSteps(text) {
  const jobs = [];
  let inJobs = false;
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (/^\S/.test(line)) {
      inJobs = /^jobs:(\s|$)/.test(line);
    } else if (inJobs && /^ {2}\S/.test(line)) {
      jobs.push([line.trimEnd()]);
    } else if (inJobs) {
      jobs.at(-1)?.push(line.trimEnd());
    }
  }
  const job = jobs.find((lines) => lines.some((line) => line.includes(CHECK)));
  if (!job) return null;
  // The steps are the list items right below `steps:`.
  const stepsAt = job.findIndex((line) => /^\s+steps:$/.test(line));
  const itemIndent = stepsAt === -1 ? -1 : job[stepsAt].search(/\S/) + 2;
  const groups = [];
  job.forEach((line, index) => {
    const indent = line.search(/\S/);
    if (
      stepsAt !== -1 &&
      index > stepsAt &&
      indent === itemIndent &&
      line.trimStart().startsWith("- ")
    ) {
      groups.push({ step: true, lines: [line] });
    } else if (groups.at(-1)?.step && indent > itemIndent) {
      groups.at(-1).lines.push(line);
    } else {
      groups.push({ step: false, lines: [line] });
    }
  });
  return groups
    .filter(
      ({ step, lines }) =>
        !step ||
        lines.some(
          (line) => line.includes(CHECK) || line.includes("actions/checkout"),
        ),
    )
    .flatMap(({ lines }) => lines)
    .join("\n");
}

/** Section 8 of AGENTS.md, or null. */
export function guardSection(text) {
  const start = text.indexOf(SECTION_HEADING);
  if (start === -1) return null;
  const next = text.slice(start + SECTION_HEADING.length).search(/\n#{1,2} /);
  return next === -1
    ? text.slice(start)
    : text.slice(start, start + SECTION_HEADING.length + next);
}

/**
 * Why a file change needs approval, or null. `committed`: the table at HEAD,
 * for an edit of the table (see tableChanges()).
 */
export function fileChange(path, before, after, committed = null) {
  if (before === after) return null;
  const name = basename(path);
  if (path.endsWith("/scripts/action-guards.json")) {
    let changes;
    try {
      changes = tableChanges(before || "{}", after, committed);
    } catch (error) {
      return `edits scripts/action-guards.json into something the guard cannot read (${error.message}), so it cannot tell whether an entry gets weaker`;
    }
    return changes.length > 0
      ? `${changes.join(", ")} in scripts/action-guards.json`
      : null;
  }
  if (
    path.endsWith(`/scripts/${CHECK}`) ||
    path.endsWith("/.claude/hooks/action-guards-guard.mjs")
  ) {
    return `changes the enforcement of the Server Action guard table (${name})`;
  }
  if (/\/\.claude\/settings(\.local)?\.json$/.test(path)) {
    return `changes .claude/${name}, which can turn the Server Action guard hook off`;
  }
  if (/\/\.github\/workflows\/ci\.ya?ml$/.test(path)) {
    return checkSteps(before) === checkSteps(after)
      ? null
      : `changes how CI runs ${CHECK} (the step, its job's settings or its checkout) in .github/workflows/${name}`;
  }
  if (name === "AGENTS.md") {
    return guardSection(before) !== guardSection(after)
      ? "changes section 8 of AGENTS.md (Server Action guards and loosening approvals)"
      : null;
  }
  return null;
}

// --- Reading shell commands -------------------------------------------------
// The reader of .claude/hooks/dependency-guard.mjs.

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
 * { name, args, assignments, redirects, input, from, fed }. `assignments`:
 * the words that set variables before it. `from`: the words of the
 * commands before it in its pipeline (what xargs passes on) or of the find
 * whose -exec it is; `fed` when its arguments come from there.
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
      if (ASSIGNMENT.test(words[i].text)) assignments.push(words[i]);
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
  if (name === undefined) return [self];
  if (SHELLS.test(basename(name))) {
    const { values, operands } = getopt(args, ["-c", "-o", "-O"]);
    const script = values("-c");
    if (script.length > 0) return [self, ...script.flatMap(simpleCommands)];
    if (operands.length === 0) {
      return [self, ...context.input.flatMap(simpleCommands)];
    }
    return [self];
  }
  if (name === "eval") {
    return [self, ...simpleCommands(args.map((arg) => arg.text).join(" "))];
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

// --- Which files the guard watches -----------------------------------------

const GUARDED_NAMES =
  /action-guards\.json|check-action-guards\.mjs|action-guards-guard\.mjs|\.claude\/settings(\.local)?\.json|workflows\/ci\.ya?ml|AGENTS\.md/;
// The guarded files, relative to the repository. A file anywhere with one of
// these distinctive names counts (after a `cd`, a bare name is all the
// command shows); settings files only below a .claude directory or bare.
const GUARDED_FILES = [
  "scripts/action-guards.json",
  `scripts/${CHECK}`,
  ".claude/hooks/action-guards-guard.mjs",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".github/workflows/ci.yml",
  ".github/workflows/ci.yaml",
  "AGENTS.md",
];
// The directories above them, which a command that writes a whole tree
// (`rm -r scripts`, `git checkout main -- .`) writes too.
const ANCESTORS = new Set(
  GUARDED_FILES.flatMap((file) =>
    file
      .split("/")
      .slice(0, -1)
      .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
  ),
);

/** A shell glob (*, ?, [...], {a,b}) as a RegExp source for one path. */
function globSource(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === "*") {
      const double = glob[i + 1] === "*";
      // `**/` also matches no directory at all.
      if (double && glob[i + 2] === "/") {
        source += "(?:.*/)?";
        i += 2;
        continue;
      }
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
 * Whether a word (a path as the shell would pass it) names a guarded file;
 * with `tree`, also a directory above one. A bare or relative name may be
 * relative to another directory (after `cd`), an absolute path must end in
 * the file's path. A glob counts when it could name one.
 */
export function isGuarded(text, { tree = false } = {}) {
  const path = normalise(text)
    .replace(/^(\.\/)+/, "")
    .replace(/\/\.(?=\/|$)/g, "")
    .replace(/\/+$/, "");
  const absolute = /^[/~]/.test(path);
  if (/[*?[{]/.test(path)) {
    const pattern = new RegExp(`(?:^|/)${globSource(path)}$`);
    return (
      GUARDED_FILES.some((file) =>
        file
          .split("/")
          .some((_, i, parts) => pattern.test(parts.slice(i).join("/"))),
      ) ||
      (tree && [...ANCESTORS].some((dir) => pattern.test(dir)))
    );
  }
  if (
    tree &&
    (path === "" ||
      path === "." ||
      [...ANCESTORS].some(
        (dir) => path === dir || (absolute && path.endsWith(`/${dir}`)),
      ))
  ) {
    return true;
  }
  if (/^(settings|settings\.local)\.json$/.test(path)) return true;
  return GUARDED_FILES.some((file) => {
    if (path === file || path.endsWith(`/${file}`)) return true;
    const name = basename(file);
    return !absolute && !name.startsWith("settings") && basename(path) === name;
  });
}

/** Whether a word names a guarded file, also as the value of `x=` or `--x=`. */
const namesGuarded = (w, options) =>
  isGuarded(w.text, options) ||
  (/^-*[\w-]+=/.test(w.text) &&
    isGuarded(w.text.replace(/^-*[\w-]+=/, ""), options));

// Commands that only read the files they are given (their output goes to
// stdout; a redirect is checked on its own) or that cannot change what a
// file says: formatters, linters, type checkers and test runners.
const READS = new Set([
  "cat",
  "bat",
  "less",
  "more",
  "head",
  "tail",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "wc",
  "diff",
  "cmp",
  "comm",
  "jq",
  "ls",
  "tree",
  "stat",
  "file",
  "du",
  "echo",
  "printf",
  "test",
  "[",
  "true",
  "false",
  "cd",
  "pushd",
  "popd",
  "pwd",
  "which",
  "type",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "sha256sum",
  "shasum",
  "md5",
  "md5sum",
  "cksum",
  "od",
  "hexdump",
  "mkdir",
  "sleep",
  "date",
  "export",
  "gh",
  "npm",
  "tsc",
  "vitest",
  "prettier",
  "eslint",
  "prisma",
  "next",
]);
// The git subcommands that only read the files, or write only the index, a
// commit or a ref.
const GIT_READS = new Set([
  "add",
  "blame",
  "branch",
  "cat-file",
  "commit",
  "config",
  "describe",
  "diff",
  "fetch",
  "grep",
  "init",
  "log",
  "ls-files",
  "ls-tree",
  "merge-base",
  "push",
  "reflog",
  "remote",
  "rev-list",
  "rev-parse",
  "shortlog",
  "show",
  "status",
  "switch",
  "tag",
  "worktree",
]);
// git subcommands that change files they do not name.
const GIT_UNNAMED = new Set(["apply", "am", "cherry-pick", "stash"]);
// Commands that write a whole tree below a directory operand.
const TREE_WRITERS = new Set(["rm", "cp", "mv", "rsync", "ditto", "ln"]);
// Interpreters and the options that hand them code.
const INTERPRETERS = {
  node: ["-e", "--eval", "-p", "--print"],
  nodejs: ["-e", "--eval", "-p", "--print"],
  bun: ["-e", "--eval", "-p", "--print"],
  tsx: ["-e", "--eval", "-p", "--print"],
  "ts-node": ["-e", "--eval", "-p", "--print"],
  deno: [],
  python: ["-c"],
  python3: ["-c"],
  perl: ["-e", "-E"],
  ruby: ["-e"],
  php: ["-r"],
};
// The options of the interpreters that take a value without being code.
const INTERPRETER_VALUES = [
  "-r",
  "--require",
  "--import",
  "--input-type",
  "-m",
  "-W",
  "-X",
  "-I",
  "-M",
];
// Code that writes or removes files: node's fs, python's open() and os,
// perl's and awk's open and print >.
const CODE_WRITES =
  /writeFile|appendFile|copyFile|\bcpSync\b|\brename|\bunlink|\brmSync\b|\brm\s*\(|\btruncate|createWriteStream|\.write\(|\bopen\s*\([^)]*['"][wa+>]|write_text|write_bytes|shutil\.|os\.(remove|replace|rename)|print[^;]*>/;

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

/** Why one simple command may write a guarded file, or null. */
function writes(command, mentioned) {
  const { name, args, input, from, fed } = command;
  for (const { op, target } of command.redirects) {
    if (!OUTPUT_REDIRECTS.has(op) || /^(\d+|-)$/.test(target.text)) continue;
    if (isGuarded(target.text) || (target.dynamic && mentioned)) {
      return target.text;
    }
  }
  if (name === undefined) return null;
  const base = basename(name);
  // What may name the files it writes: its arguments, and what xargs or
  // find -exec feeds it.
  const words = [...args, ...(fed ? from : [])];
  const named = (tree = false) => {
    const hit = words.find((w) => namesGuarded(w, { tree }));
    if (hit) return hit.text;
    return mentioned && words.some((w) => w.dynamic)
      ? (words.find((w) => w.dynamic)?.text ?? null)
      : null;
  };
  // The guarded file inline code names, when it writes files.
  const code = (texts) =>
    texts
      .find((text) => GUARDED_NAMES.test(text) && CODE_WRITES.test(text))
      ?.match(GUARDED_NAMES)[0] ?? null;

  // The commands of `sh -c`, eval and a shell reading a heredoc come on
  // their own (simpleCommands()); a script file may write what it is given.
  if (SHELLS.test(base)) {
    const { values, operands } = getopt(args, ["-c", "-o", "-O"]);
    if (values("-c").length > 0 || operands.length === 0) return null;
    const hit = operands.slice(1).find((w) => namesGuarded(w));
    return hit ? hit.text : null;
  }
  if (READS.has(base) || name === "eval") return null;
  if (base === "npx" || base === "pnpm" || base === "yarn") {
    // The tool they run, with its own arguments.
    const [tool] = getopt(args).operands;
    if (!tool || READS.has(tool.text)) return null;
    return writes(
      {
        ...command,
        name: tool.text,
        args: args.slice(args.indexOf(tool) + 1),
        redirects: [],
      },
      mentioned,
    );
  }
  if (base === "git") {
    const { sub, rest } = gitCommand(args);
    if (sub === undefined || GIT_READS.has(sub)) return null;
    if (GIT_UNNAMED.has(sub)) {
      return mentioned ? `git ${sub}` : null;
    }
    const operands = getopt(rest, [
      "-b",
      "-B",
      "--orphan",
      "-s",
      "--source",
      "--conflict",
      "--pathspec-from-file",
    ]).operands;
    const hit = operands.find((w) => namesGuarded(w, { tree: true }));
    return hit ? hit.text : null;
  }
  if (base in INTERPRETERS) {
    const opts = getopt(args, [...INTERPRETERS[base], ...INTERPRETER_VALUES]);
    const inline = opts.values(...INTERPRETERS[base]);
    if (base === "deno" && args[0]?.text === "eval")
      inline.push(args[1]?.text ?? "");
    const inPlace = (base === "perl" || base === "ruby") && opts.has("-i");
    if (inline.length > 0) {
      return code(inline) ?? (inPlace ? named() : null);
    }
    // With -m, every operand goes to the module.
    const [script, ...rest] = opts.has("-m")
      ? [word("-m"), ...opts.operands]
      : opts.operands;
    if (!script || script.text === "-") return code(input);
    // The script runs (it is read); what it is given may be written.
    const hit = rest.find((w) => namesGuarded(w));
    return hit ? hit.text : inPlace ? named() : null;
  }
  if (base === "sed" || base === "gsed") {
    const inPlace = args.some(
      (arg) => /^-[^-]*i/.test(arg.text) || arg.text.startsWith("--in-place"),
    );
    return inPlace ? named() : null;
  }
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
    ]);
    if (opts.values("-i", "--include").includes("inplace")) return named();
    return code(opts.operands.slice(0, 1).map((w) => w.text));
  }
  if (base === "yq") {
    return getopt(args).has("-i", "--inplace") ? named() : null;
  }
  if (base === "find") {
    return args.some((arg) => arg.text === "-delete") ? named(true) : null;
  }
  if (base === "tee" || base === "sponge" || base === "dd") return named();
  // Anything else may write what it is given: a guarded file among its
  // arguments, a directory above one for the commands that write trees, or
  // a guarded file named in the heredoc it reads (a patch, a script).
  return (
    named(TREE_WRITERS.has(base)) ??
    input.find((text) => GUARDED_NAMES.test(text))?.match(GUARDED_NAMES)[0] ??
    null
  );
}

const shell = (what) =>
  `may change ${what} from the shell, where the guard cannot see what changes`;

/**
 * Whether a command line names a guarded file in a word, a redirect or a
 * variable it sets (`F=scripts/action-guards.json; cp x "$F"`), so that a
 * write it cannot follow (to "$F", by `git apply`) may be to one. Heredoc
 * bodies are data and do not count: a PR body may name every file.
 */
function mentions(commands) {
  return commands.some((command) =>
    [
      ...(command.name === undefined ? [] : [word(command.name)]),
      ...command.args,
      ...command.redirects.map((redirect) => redirect.target),
      ...command.assignments.map((w) => ({
        ...w,
        text: w.text.replace(ASSIGNMENT, ""),
      })),
    ].some((w) => namesGuarded(w) || (w.dynamic && GUARDED_NAMES.test(w.text))),
  );
}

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
  const mentioned = mentions(commands);
  for (const c of commands) {
    const target = writes(c, mentioned);
    if (target !== null) return shell(target);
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
          permissionDecisionReason: `Server Action guards: this call ${what}. ${RISKS} Approve only if Claude has explained in the chat which action gets weaker, who can call it then, and why that is right. See AGENTS.md, section 8.`,
          additionalContext:
            "This call touched the Server Action guard table or its enforcement and needed the user's approval. If you have not explained it in the chat yet, do it now: which action gets weaker, who can call it then, why, and the risks (AGENTS.md, section 8). Record only an approval the user gave, with their GitHub login.",
        }
      : {
          permissionDecision: "deny",
          permissionDecisionReason: `Blocked by the Server Action guard hook (.claude/hooks/action-guards-guard.mjs): this call ${what}. In the "${mode}" permission mode no one would be asked to approve it. Do not try another way (another tool or a shell edit). Stop and tell the user in the chat which action you want to make weaker, who could call it then, why, and the risks: ${RISKS} The user can make the change themselves, or switch to the default permission mode so they are asked.`,
        };
  return { hookSpecificOutput: { hookEventName: "PreToolUse", ...output } };
}

/**
 * The hook's answer to a parsed PreToolUse input ({ tool_name, tool_input,
 * permission_mode, cwd, ... }), or null to let the call through. `readFile`
 * gives a file's current content ("" when it does not exist), for the diff of
 * Edit and MultiEdit; `readCommitted` the table at HEAD (or null). An input
 * that is not an object throws; any other error asks or denies when the call
 * names a guarded file.
 */
export function decide(
  input,
  { readFile = readCurrent, readCommitted: committedOf = readCommitted } = {},
) {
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
      const after = contentAfter(tool, args, before);
      const committed = path.endsWith("/scripts/action-guards.json")
        ? committedOf(path)
        : null;
      what = fileChange(path, before, after, committed && lf(committed));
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
  readCommitted: committedOf = readCommitted,
} = {}) {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    return;
  }
  const answer = decide(input, { readFile, readCommitted: committedOf });
  if (answer) write(JSON.stringify(answer));
}

/**
 * The table as committed (HEAD), for the edit at `path`, or null when git
 * cannot show it (no repository, no commit, no table there yet).
 */
export function readCommitted(path) {
  try {
    return execFileSync("git", ["show", `HEAD:./${basename(path)}`], {
      cwd: dirname(path),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
  } catch {
    return null;
  }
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
