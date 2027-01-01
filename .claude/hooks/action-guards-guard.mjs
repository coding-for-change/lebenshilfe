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
// off), the CI step that runs the check, or section 8 of AGENTS.md, in a
// short, plain prompt: what changes, and its risk. In a
// permission mode where no one would be asked (acceptEdits,
// bypassPermissions, dontAsk) it blocks the call and tells Claude to explain
// the change to the user instead.
//
// For Bash it reads the command the way the shell does. A command line that
// only reads (isReadOnly() of dependency-guard.mjs) passes. A command that
// writes one of those files itself (a redirect, `sed -i`, `cp`, `mv`, `rm`,
// `tee`, `patch`, inline code of node, python and perl) is refused in every
// mode: the change belongs in an Edit, whose diff the user sees. Any other
// command that may write one of them (`git checkout -- <path>`, a command it
// does not know to only read them, a write it cannot follow) asks: there it
// cannot see what changes. Only the file a command actually writes counts,
// as the dependency guard reads it: a file that is only read, or only named
// in a commit message, a PR body, a heredoc or text written to another file,
// does not, and neither does a path outside every checkout. A script that
// its code shows to write none of what it is given (one of the repository's
// checks or hooks, or one whose code is on disk or on the line) passes too.
//
// This is a speed bump for agents, not the gate: a determined shell command
// can get past it. The gate is scripts/check-action-guards.mjs in CI, which
// compares the table with the base branch.
//
// The shell reader (parseShell, getopt, the wrappers) is the one of the
// sibling .claude/hooks/dependency-guard.mjs, like quality-gate-guard.mjs's.
// The guard loads it when it starts, not with a static import: if that file
// is broken (merge-conflict markers while rebasing), a crashing hook would
// block every call, the edit that fixes it included. Instead the guard then
// still checks every Edit, Write and MultiEdit in full (they do not need the
// reader), and asks about every shell command, or blocks it where no one
// would be asked.
//
// decide() is the whole decision as a function of the hook input (tested in
// action-guards-guard.test.mjs); main() reads stdin, agrees with the other
// guards who asks (speak() of dependency-guard.mjs), and writes the answer.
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
const CONTEXT =
  "If you have not explained it in the chat yet, do it now: which action gets weaker, who can call it then, why, and the risks (AGENTS.md, section 8). Record only an approval the user gave, with their GitHub login.";

// What the user reads (see the findings in dependency-guard.mjs). The
// sentences that dependency-guard.mjs shares are repeated here, so that this
// guard can still say them while that file cannot be loaded; a test keeps
// them the same.
const EXPLAINED =
  "Approve only if Claude has explained this change in the chat first.";
const RULES_RISK =
  "Weaker rules there let agents skip these checks without asking.";
const SETTINGS_RISK = "A change there can switch the guard hooks off.";
const GUARD_RISK = "A weaker guard stops asking before such changes.";
const TABLE_RISK =
  "More people could then call the action, and it may read or change other people's data, including data about children.";
const APPROVAL_RISK =
  "An approval record says that a person agreed to a weaker guard.";
const CHECK_RISK = "A weaker check lets a weaker guard merge unnoticed.";
const CI_RISK = "Without that check, a weaker guard can merge unnoticed.";
const FILES_RISK =
  "A weaker Server Action guard lets more people call an action, which may reach data about children.";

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
        action,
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
  return tableFindings(before, after, committed).map((change) => change.why);
}

/**
 * The changes of tableChanges() as { why, part, approval }: `why` for
 * Claude, `part` for the user ("the guard of the Server Action `x` (...)"),
 * `approval` for a change of an approval record only.
 */
function tableFindings(before, after, committed) {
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
  const goneAtStrictest = gone.filter(([, entry]) => entry.level === strictest);
  const goneNames = [...new Set(goneAtStrictest.map(([name]) => name))].join(
    ", ",
  );
  const goneActions = [
    ...new Set(goneAtStrictest.map(([, entry]) => `\`${entry.action}\``)),
  ].join(", ");
  const changes = [];
  const add = (why, part, approval = false) =>
    changes.push({ why, part, approval });
  for (const [name, entry] of now) {
    const previous = old.get(name);
    if (isDeepStrictEqual(previous?.value, entry.value)) continue;
    const action = `the Server Action \`${entry.action}\``;
    if (entry.level === undefined) {
      add(
        `makes ${name} ${JSON.stringify(entry.value)}, which the guard cannot rank`,
        `the guard of ${action} (to a value the guard cannot rank)`,
      );
      continue;
    }
    if (
      previous === undefined &&
      strictest !== undefined &&
      LEVELS.indexOf(entry.level) < LEVELS.indexOf(strictest)
    ) {
      add(
        `adds ${name} as ${entry.level} while ${goneNames} (${strictest}) is gone, possibly the same action renamed`,
        `the guard of the new Server Action \`${entry.action}\` (${entry.level}, while ${goneActions} with ${strictest} is gone, maybe renamed)`,
      );
    } else if (previous === undefined) {
      if (entry.level === "public") {
        add(
          `adds ${name} as public`,
          `the guard of the new Server Action \`${entry.action}\` (public)`,
        );
      }
    } else if (previous.level === undefined) {
      add(
        `changes ${name} from ${JSON.stringify(previous.value)}, which the guard cannot rank`,
        `the guard of ${action} (from a value the guard cannot rank)`,
      );
    } else if (LEVELS.indexOf(entry.level) < LEVELS.indexOf(previous.level)) {
      add(
        `loosens ${name} from ${previous.level} to ${entry.level}`,
        `the guard of ${action} (${previous.level} to ${entry.level})`,
      );
    }
    if (
      entry.approval !== undefined &&
      !isDeepStrictEqual(entry.approval, previous?.approval)
    ) {
      add(
        `${previous?.approval === undefined ? "adds" : "changes"} the approval record of ${name}`,
        `the approval record of ${action}`,
        true,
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
 * What a file change needs approval for (a finding), or null. `committed`:
 * the table at HEAD, for an edit of the table (see tableChanges()). `shown`:
 * the path as the user reads it (relative to the session's directory).
 */
export function fileChange(
  path,
  before,
  after,
  committed = null,
  shown = path,
) {
  if (before === after) return null;
  const name = basename(path);
  if (path.endsWith("/scripts/action-guards.json")) {
    let found;
    try {
      found = tableFindings(before || "{}", after, committed);
    } catch (error) {
      return ask(
        `edits scripts/action-guards.json into something the guard cannot read (${error.message}), so it cannot tell whether an entry gets weaker`,
        {
          text: `Makes ${shown} unreadable for the guard (${error.message}), so it cannot tell whether a Server Action gets a weaker guard.`,
        },
        TABLE_RISK,
      );
    }
    const parts = [...new Set(found.map((change) => change.part))];
    return found.length > 0
      ? ask(
          `${found.map((change) => change.why).join(", ")} in scripts/action-guards.json`,
          changes(
            parts.length < 3
              ? parts.join(" and ")
              : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`,
            shown,
          ),
          found.every((change) => change.approval) ? APPROVAL_RISK : TABLE_RISK,
        )
      : null;
  }
  if (path.endsWith(`/scripts/${CHECK}`)) {
    return ask(
      `changes the enforcement of the Server Action guard table (${name})`,
      changes("the Server Action guard check", shown),
      CHECK_RISK,
    );
  }
  if (path.endsWith("/.claude/hooks/action-guards-guard.mjs")) {
    return ask(
      `changes the enforcement of the Server Action guard table (${name})`,
      changes("the Server Action guard hook", shown),
      GUARD_RISK,
    );
  }
  if (/\/\.claude\/settings(\.local)?\.json$/.test(path)) {
    return ask(
      `changes .claude/${name}, which can turn the Server Action guard hook off`,
      changes("the hook settings", shown),
      SETTINGS_RISK,
    );
  }
  if (/\/\.github\/workflows\/ci\.ya?ml$/.test(path)) {
    return checkSteps(before) === checkSteps(after)
      ? null
      : ask(
          `changes how CI runs ${CHECK} (the step, its job's settings or its checkout) in .github/workflows/${name}`,
          changes("how CI runs the Server Action guard check", shown),
          CI_RISK,
        );
  }
  if (name === "AGENTS.md") {
    return guardSection(before) !== guardSection(after)
      ? ask(
          "changes section 8 of AGENTS.md (Server Action guards and loosening approvals)",
          changes("the Server Action guard rules (section 8)", shown),
          RULES_RISK,
        )
      : null;
  }
  return null;
}

// --- Reading shell commands -------------------------------------------------

/** Where the shell reader lives. */
export const SHARED = {
  guard: new URL("./dependency-guard.mjs", import.meta.url),
};
let guard;
let loadError = null;

/**
 * Loads the shell reader from `urls`; returns the error when it cannot be
 * loaded (then decide() asks about every shell command).
 */
export async function load(urls = SHARED) {
  try {
    guard = await import(urls.guard.href);
    loadError = null;
  } catch (error) {
    guard = undefined;
    loadError = error;
  }
  return loadError;
}

await load();

// The same as in the reader (dependency-guard.mjs), which does not export
// them.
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
const SHELLS = /^(?:ba|z|k|da|fi)?sh$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const word = (text) => ({ text, dynamic: false, quoted: false });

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
 * The glob's bracket expression that starts at `start` as { source, end },
 * or null: none, or one no RegExp can hold ([z-a]), which the shell matches
 * no file with either. As the dependency guard's bracketSet(): this guard
 * needs it also when that guard cannot be loaded.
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
 * Whether a word (a path as the shell would pass it) names a guarded file;
 * with `tree`, also a directory above one. A bare or relative name may be
 * relative to another directory (after `cd`), an absolute path must end in
 * the file's path. A glob counts when it could name one.
 */
export function isGuarded(text, { tree = false } = {}) {
  // ./x and ../x by name: ../.claude may be the repository's after a cd.
  const path = normalise(text)
    .replace(/^(?:\.\.?(?:\/+|$))+/, "")
    .replace(/\/\.(?=\/|$)/g, "")
    .replace(/\/+$/, "");
  const absolute = /^[/~]/.test(path);
  if (/[*?[{]/.test(path)) {
    const pattern = new RegExp(`(?:^|/)${globSource(path)}$`);
    // An absolute glob (/x/.claude/hooks/*.mjs) names a file when its end
    // is a whole guarded path, as an absolute path does.
    const ends = absolute
      ? path
          .split("/")
          .map((_, i, parts) => parts.slice(i).join("/"))
          .filter((end) => end !== "")
          .map((end) => new RegExp(`^${globSource(end)}$`))
      : [];
    return (
      GUARDED_FILES.some(
        (file) =>
          file
            .split("/")
            .some((_, i, parts) => pattern.test(parts.slice(i).join("/"))) ||
          ends.some((end) => end.test(file)),
      ) ||
      (tree &&
        [...ANCESTORS].some(
          (dir) => pattern.test(dir) || ends.some((end) => end.test(dir)),
        ))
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
  "cut",
  "nl",
  "tr",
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
  // The head of a loop: its body's commands are checked on their own.
  "for",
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

// Commands whose writes the shell reader reads exactly (writesOf()): what
// they write is judged in commandChange(), from where the file really is.
const JUDGED = new Set([
  "cp",
  "mv",
  "ln",
  "rsync",
  "ditto",
  "install",
  "rm",
  "unlink",
  "shred",
  "truncate",
  "ed",
  "ex",
  "dd",
  "tee",
  "sponge",
  "sed",
  "gsed",
  "yq",
]);
// git subcommands whose writes the shell reader reads (writesOf()).
const GIT_JUDGED = new Set(["checkout", "restore", "rm", "mv"]);
// The repository's checks and hooks, which only read what they are given:
// their paths in a checkout.
const OWN_SCRIPTS = /^(?:scripts\/check-[\w-]+|\.claude\/hooks\/[\w-]+)\.mjs$/;
// Code that may write through a call the shell reader does not know (a
// helper, fs-extra, fileinput's inplace, json.dump to a handle).
const WRITE_WORDS =
  /write|dump|save|output|inplace|rename|unlink|remove|copy|move|truncate|chmod|symlink|mkdir|rmdir/i;

/**
 * The script file a command runs: { code, dir } when it is written by a
 * heredoc on the same line (`cat > x.mjs <<'EOF'`) or is on disk, with the
 * folder it is in; { path } as well for one on disk; null when the guard
 * cannot place or read it, or it is large.
 */
function scriptFile(script, read, cwd, line) {
  const where = guard.placed(script, cwd, line);
  if (where.unknown || typeof cwd !== "string") return null;
  const text = normalise(script.text);
  const path = text.startsWith("/")
    ? text
    : `${line.base ?? normalise(cwd)}/${text}`;
  const written = read.commands.findLast((other) =>
    other.redirects.some(
      ({ op, target }) =>
        OUTPUT_REDIRECTS.has(op) && target.text === script.text,
    ),
  );
  if (written !== undefined) {
    return { code: written.input.join("\n"), dir: dirname(path) };
  }
  try {
    const real = realpathSync(path);
    const code = readFileSync(real, "utf8");
    return code.length > 256 * 1024
      ? null
      : { code, dir: dirname(real), path: real };
  } catch {
    return null;
  }
}

/** Whether code imports something next to it (./x, ../x, /x, a .py there). */
function importsLocal(code, lang, dir) {
  const { masked, literals } = guard.scanCode(code, lang);
  const local = (n) => /^(?:\.|\/)/.test(literals[Number(n)].text);
  for (const match of masked.matchAll(
    /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s+)\u0001(\d+)\u0001/g,
  )) {
    if (local(match[1])) return true;
  }
  if (lang !== "py") return false;
  for (const match of masked.matchAll(
    /^\s*(?:from\s+([.\w]+)\s+import|import\s+([\w., ]+))/gm,
  )) {
    for (const imported of (match[1] ?? match[2]).split(",")) {
      const first = imported.trim().split(/[.\s]/)[0];
      if (imported.trim().startsWith(".")) return true;
      if (
        first &&
        (existsSync(`${dir}/${first}.py`) || existsSync(`${dir}/${first}`))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Whether a script an interpreter runs writes none of what it is given:
 * one of the repository's checks or hooks (by its real path in a checkout),
 * or code with no write the reader knows, no word that may write
 * (WRITE_WORDS) and nothing it imports from next to it.
 */
function scriptReadsOnly(script, base, read, cwd, line) {
  if (script.dynamic) return false;
  const file = scriptFile(script, read, cwd, line);
  if (file === null) return false;
  const checkout = file.path ? guard.checkoutOf(file.path) : null;
  if (
    checkout !== null &&
    OWN_SCRIPTS.test(normalise(file.path).slice(checkout.length + 1))
  ) {
    return true;
  }
  const lang = guard.codeLanguage(base);
  const { masked } = guard.scanCode(file.code, lang);
  return (
    guard.codeWrites(file.code, lang) === null &&
    !WRITE_WORDS.test(masked.replace(/\b(?:stdout|stderr)\.write\(/g, "")) &&
    !importsLocal(file.code, lang, file.dir)
  );
}

/**
 * Whether `docker run` (or `docker container run`) mounts every folder of
 * the host read-only: each -v or --volume with ro among its options
 * (src:dst:ro), each --mount with readonly; no --volumes-from, which takes
 * another container's, no --cidfile, which writes a file, no short options
 * run together with -v (-itv), which the guard does not read, and no Docker
 * socket, through which the container can start one that writes.
 */
function dockerReadsOnly(args) {
  const texts = args.map((arg) => arg.text);
  const at = texts[0] === "container" ? 1 : 0;
  if (texts[at] !== "run") return false;
  for (let i = at + 1; i < texts.length; i++) {
    const option = /^(-v|--volume|--mount)(?:=(.*))?$/s.exec(texts[i]);
    let value;
    let mount = false;
    if (option) {
      mount = option[1] === "--mount";
      value = option[2] ?? texts[++i] ?? "";
    } else if (/^-v./s.test(texts[i])) {
      value = texts[i].slice(2);
    } else if (/^(--volumes-from|--cidfile|-[^-]*v)/.test(texts[i])) {
      return false;
    } else {
      continue;
    }
    const readOnly = mount
      ? /(?:^|,)(?:readonly|ro)(?:=(?:true|1))?(?:,|$)/.test(value)
      : /:(?:[\w]+,)*ro(?:,[\w]+)*$/.test(value);
    if (!readOnly || /docker\.sock/.test(value)) return false;
  }
  return true;
}

/**
 * What one simple command may write that is guarded, beyond what the shell
 * reader judges (JUDGED, GIT_JUDGED, redirects and inline code, see
 * commandChange()), or null: the word (its text), or { target, git } for
 * what git changes on the way. A program the reader does not know may
 * write what it is given: a guarded file among its words that is not in a
 * folder outside every checkout, or what a word that expands may stand for
 * (dynamicFile()). `read` is the line (readLine()), `line` its effects on
 * this command.
 */
function writes(command, mentioned, read, cwd, line) {
  const { name, args, input, from, fed } = command;
  if (name === undefined) return null;
  const base = basename(name);
  // What may name the files it writes: its arguments, and what xargs or
  // find -exec feeds it.
  const words = [...args, ...(fed ? from : [])];
  const outside = (w) => guard.placed(w, cwd, line).outside === true;
  const named = (tree = false) => {
    const hit = words.find((w) => namesGuarded(w, { tree }) && !outside(w));
    if (hit) return hit.text;
    for (const w of words.filter((w) => w.dynamic)) {
      const file = guard.dynamicFile(w, read, namesGuarded, GUARDED_NAMES);
      if (file) return file;
    }
    return null;
  };

  // The commands of `sh -c`, eval and a shell reading a heredoc come on
  // their own (simpleCommands()); a script file may write what it is given.
  if (SHELLS.test(base)) {
    const { values, operands } = guard.getopt(args, ["-c", "-o", "-O"]);
    if (values("-c").length > 0 || operands.length === 0) return null;
    const hit = operands.slice(1).find((w) => namesGuarded(w) && !outside(w));
    return hit ? hit.text : null;
  }
  // A function the line defines: its commands come on their own.
  if (READS.has(base) || name === "eval" || read.functions.has(name)) {
    return null;
  }
  if (base === "npx" || base === "pnpm" || base === "yarn") {
    // The tool they run, with its own arguments.
    const [tool] = guard.getopt(args).operands;
    if (!tool || READS.has(tool.text)) return null;
    return writes(
      {
        ...command,
        name: tool.text,
        args: args.slice(args.indexOf(tool) + 1),
        redirects: [],
      },
      mentioned,
      read,
      cwd,
      line,
    );
  }
  // {-i,""} or {x,AGENTS.md} become words this guard does not see.
  const braced = words.find((w) => w.braces);
  if (braced && mentioned) return { target: braced.text, unsure: true };
  if (JUDGED.has(base) || /^[gmn]?awk$/.test(base)) {
    // What xargs or find -exec hands it the reader may misread (an option
    // it does not know): when it writes, every word that names a guarded
    // file counts, as before.
    if (!fed || guard.writesOf(command).length === 0) return null;
    return named(["rm", "cp", "mv", "rsync", "ditto", "ln"].includes(base));
  }
  if (base === "git") {
    const { sub, rest } = gitCommand(args);
    if (sub === undefined || GIT_READS.has(sub) || GIT_JUDGED.has(sub)) {
      return null;
    }
    if (sub === "stash" && ["list", "show"].includes(rest[0]?.text)) {
      return null;
    }
    // git apply --check, --stat, --numstat or --summary only reports.
    if (sub === "apply" && guard.gitApplyOnlyReports(rest)) return null;
    if (GIT_UNNAMED.has(sub)) {
      return mentioned ? { target: `git ${sub}`, git: true } : null;
    }
    const operands = guard.getopt(rest, [
      "-b",
      "-B",
      "--orphan",
      "-s",
      "--source",
      "--conflict",
      "--pathspec-from-file",
    ]).operands;
    const hit = operands.find((w) => namesGuarded(w, { tree: true }));
    return hit ? { target: hit.text, git: true } : null;
  }
  if (base in INTERPRETERS) {
    const opts = guard.getopt(args, [
      ...INTERPRETERS[base],
      ...INTERPRETER_VALUES,
    ]);
    // Inline code, and code on stdin, as commandChange() reads it (again,
    // when npx runs the interpreter, which the shell reader does not see).
    const inline = opts.values(...INTERPRETERS[base]);
    if (base === "deno" && args[0]?.text === "eval") {
      inline.push(args[1]?.text ?? "");
    }
    // With -m, every operand goes to the module.
    const [script, ...rest] = opts.has("-m")
      ? [word("-m"), ...opts.operands]
      : opts.operands;
    const code =
      inline.length > 0
        ? inline
        : !script || script.text === "-"
          ? input
          : null;
    if (code !== null) {
      const found = guard.judgeCode(
        {
          code: code.join("\n"),
          lang: guard.codeLanguage(base),
          given: opts.operands.filter((w) => w.text !== "-"),
        },
        cwd,
        (w) => isGuarded(w.text),
        GUARDED_NAMES,
        line,
      );
      return found?.refuse ?? found?.ask ?? null;
    }
    // The script runs (it is read); what it is given may be written,
    // unless its code shows it writes none of it.
    const hit = rest.find((w) => namesGuarded(w) && !outside(w));
    if (!hit) return null;
    return scriptReadsOnly(script, base, read, cwd, line) ? null : hit.text;
  }
  if (base === "find") {
    return args.some((arg) => arg.text === "-delete") ? named(true) : null;
  }
  // A container reaches the checkout only through the folders it mounts:
  // with each mounted read-only (actionlint, shellcheck), it changes none.
  if (base === "docker" && dockerReadsOnly(args)) return null;
  // A patch may change any file; it asks when the line names a guarded one.
  if (base === "patch") {
    return (
      named() ??
      input.find((text) => GUARDED_NAMES.test(text))?.match(GUARDED_NAMES)[0] ??
      (mentioned ? { target: "patch", unsure: true } : null)
    );
  }
  // Anything else may write what it is given: a guarded file among its
  // arguments, or a guarded file named in the heredoc it reads (a patch, a
  // script).
  return (
    named() ??
    input.find((text) => GUARDED_NAMES.test(text))?.match(GUARDED_NAMES)[0] ??
    null
  );
}

const shell = (what) =>
  `may change ${what} from the shell, where the guard cannot see what changes`;

/**
 * The guarded file a command line names in a word, a redirect or a variable
 * it sets (`F=scripts/action-guards.json; cp x "$F"`), or null: a write it
 * cannot follow (to "$F", by `git apply`) may be to it. Heredoc bodies are
 * data and do not count: a PR body may name every file.
 */
function mentions(commands) {
  for (const command of commands) {
    for (const w of [
      ...(command.name === undefined ? [] : [word(command.name)]),
      ...command.args,
      ...command.redirects.map((redirect) => redirect.target),
      // The reader keeps an assignment as its text, without saying whether
      // its value expands at run time, so it counts as one that may.
      ...command.assignments.map((text) => ({
        text: text.replace(ASSIGNMENT, ""),
        dynamic: true,
        quoted: false,
      })),
    ]) {
      if (namesGuarded(w)) {
        // {x,AGENTS.md} stands for AGENTS.md among others.
        return w.braces ? (w.text.match(GUARDED_NAMES)?.[0] ?? w.text) : w.text;
      }
      if (w.dynamic && GUARDED_NAMES.test(w.text)) {
        return w.text.match(GUARDED_NAMES)[0];
      }
    }
  }
  return null;
}

// What each guarded file holds for this guard, and the risk of changing it,
// as the user reads them.
const ABOUT = {
  "scripts/action-guards.json": ["the Server Action guards", TABLE_RISK],
  [`scripts/${CHECK}`]: ["the Server Action guard check", CHECK_RISK],
  ".claude/hooks/action-guards-guard.mjs": [
    "the Server Action guard hook",
    GUARD_RISK,
  ],
  ".claude/settings.json": ["the hook settings", SETTINGS_RISK],
  ".claude/settings.local.json": ["the hook settings", SETTINGS_RISK],
  ".github/workflows/ci.yml": [
    "how CI runs the Server Action guard check",
    CI_RISK,
  ],
  ".github/workflows/ci.yaml": [
    "how CI runs the Server Action guard check",
    CI_RISK,
  ],
  "AGENTS.md": ["the Server Action guard rules (section 8)", RULES_RISK],
};

/** The guarded file a word names by its name (dd's `of=` too), or undefined. */
const fileNamed = (text) => {
  const path = normalise(text.replace(/^-*[\w-]+=/, "")).replace(/\/+$/, "");
  return /[*?[{]/.test(path)
    ? undefined
    : GUARDED_FILES.find((file) => basename(file) === basename(path));
};

/**
 * A finding that asks about a shell command that may change a guarded file:
 * `target` is what it writes (a guarded file, a folder or glob above some,
 * or a word or a git command that may stand for one, then shown as the
 * guarded file the line names: `mentioned`).
 */
function shellAsk(why, target, mentioned, how, unsure = false) {
  const standsFor = unsure || /^git |[$`]/.test(target);
  const named =
    fileNamed(target) !== undefined ? target : standsFor ? mentioned : null;
  const file = named && fileNamed(named);
  const [part, risk] =
    (file && ABOUT[file]) ??
    (guard.isHooksFolder(target)
      ? guard.HOOKS_FOLDER
      : ["the Server Action guard files", FILES_RISK]);
  // An absolute path stands for the guarded file it names (/tmp/e/AGENTS.md).
  const shown =
    file && /^[/~]/.test(named) ? file : guard.shownWord(named ?? target);
  return ask(why, { verb: "May change", part, file: shown, how }, risk);
}

/**
 * What a shell command needs approval for (a finding), or null: a command
 * line that only reads passes; one that writes a guarded file itself is
 * refused; one that may change a guarded file in a way the guard cannot
 * show asks.
 */
export function commandChange(command, cwd) {
  let read;
  try {
    read = guard.readLine(command, cwd);
  } catch (error) {
    if (!(error instanceof guard.ShellSyntaxError)) throw error;
    const file = command.match(GUARDED_NAMES)?.[0];
    return file
      ? shellAsk(
          `${shell(file)}, and the guard could not read the command (${error.message})`,
          file,
          null,
          guard.VIA_UNREADABLE,
        )
      : null;
  }
  if (guard.isReadOnly(command)) return null;
  // The commands with the line's variables expanded, and where each runs.
  const { commands, line } = read;
  // What the commands write themselves, as the dependency guard reads it.
  const guarded = (w, options) => isGuarded(w.text, options);
  const maybe = [];
  // Commands asked about as a write over a whole folder of a checkout: the
  // named-file rule below would only ask again, in other words.
  const overCheckout = new Set();
  for (const c of commands) {
    for (const write of guard.writesOf(c)) {
      if (write.code !== undefined) {
        const found = guard.judgeCode(
          write,
          cwd,
          guarded,
          GUARDED_NAMES,
          line(c),
        );
        if (found?.refuse)
          return guard.refuse(found.refuse, "with inline code");
        if (found?.ask) {
          maybe.push(
            shellAsk(shell(found.ask), found.ask, null, guard.VIA_SHELL),
          );
        }
      } else if (write.target !== undefined) {
        const judged = guard.judgeWrite(write, cwd, guarded, line(c));
        if (judged?.refuse) return guard.refuse(judged.refuse);
        if (judged?.checkout) {
          overCheckout.add(c);
          maybe.push(
            guard.checkoutAsk(shell(write.target.text), judged.checkout),
          );
        } else if (judged?.backup) {
          maybe.push(guard.backupAsk(shell(write.target.text), judged.backup));
        } else if (judged?.ask) {
          maybe.push(
            shellAsk(
              shell(write.target.text),
              judged.file,
              null,
              judged.git ? guard.VIA_GIT : guard.VIA_SHELL,
            ),
          );
        } else if (judged?.dynamic) {
          // $f of `for f in AGENTS.md`, $(...), $1: what the line may put there.
          const file = guard.dynamicFile(
            write.target,
            read,
            namesGuarded,
            GUARDED_NAMES,
          );
          if (file) {
            maybe.push(shellAsk(shell(file), file, null, guard.VIA_SHELL));
          }
        }
      }
    }
  }
  const mentioned = mentions(commands);
  for (const c of commands) {
    const found = overCheckout.has(c)
      ? null
      : writes(c, mentioned, read, cwd, line(c));
    // touch creates an empty file, or only changes the time stamp.
    if (typeof found === "string" && c.name === "touch") {
      return guard.touchAsk(shell(found), found);
    }
    if (found !== null) {
      const { target, git, unsure } =
        typeof found === "string" ? { target: found } : found;
      return shellAsk(
        shell(target),
        target,
        mentioned,
        git ? guard.VIA_GIT : guard.VIA_SHELL,
        unsure,
      );
    }
  }
  return maybe[0] ?? null;
}

/**
 * The finding for a shell command while the shell reader cannot be loaded
 * (`error`): every command asks, because a command that writes a guarded
 * file need not name it (`rm -r scripts`, a variable, a patch).
 */
const withoutReader = (error) => {
  const reason = String(error.message).split("\n")[0];
  return ask(
    `runs a shell command, and the guard could not load its shell reader from .claude/hooks/dependency-guard.mjs (${reason}), so it cannot tell what the command changes. Fix that file (merge-conflict markers, a syntax error) with Edit or Write, which the guard still checks`,
    {
      text: `May change the Server Action guard files: the guard could not load its shell reader (.claude/hooks/dependency-guard.mjs: ${reason}), so it cannot tell what this command changes.`,
    },
    FILES_RISK,
  );
};

// --- Decision -------------------------------------------------------------

/**
 * The hook's answer to a finding: refuse in every mode a shell write of a
 * guarded file; ask in the modes where someone is asked, with the plain
 * text; deny otherwise, telling Claude why.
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
      `Refused by the Server Action guard hook (.claude/hooks/action-guards-guard.mjs): this call ${finding.why}. ${finding.refusal}`,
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
    `Blocked by the Server Action guard hook (.claude/hooks/action-guards-guard.mjs): this call ${finding.why}. In the "${mode}" permission mode no one would be asked to approve it. Do not try another way (another tool or a shell edit). Stop and tell the user in the chat which action you want to make weaker, who could call it then, why, and the risks: ${RISKS} The user can make the change themselves, or switch to the default permission mode so they are asked.`,
  );
}

/** A path as the user reads it: relative to the session's directory. */
const shownPath = (path, cwd) => {
  const base =
    typeof cwd === "string" ? normalise(cwd).replace(/\/+$/, "") : "";
  return base && path.startsWith(`${base}/`)
    ? path.slice(base.length + 1)
    : path;
};

/**
 * The guard's finding for a parsed PreToolUse input ({ tool_name,
 * tool_input, permission_mode, cwd, ... }), or null to let the call through.
 * `readFile` gives a file's current content ("" when it does not exist), for
 * the diff of Edit and MultiEdit; `readCommitted` the table at HEAD (or
 * null). An input that is not an object throws; any other error asks when
 * the call names a guarded file.
 */
export function findingOf(
  input,
  { readFile = readCurrent, readCommitted: committedOf = readCommitted } = {},
) {
  const tool = input.tool_name;
  const args = input.tool_input ?? {};
  try {
    if (tool === "Bash") {
      return loadError
        ? withoutReader(loadError)
        : commandChange(String(args.command ?? ""), input.cwd);
    }
    if (tool === "Edit" || tool === "Write" || tool === "MultiEdit") {
      const path = normalise(String(args.file_path ?? ""));
      // A scratch file outside every checkout counts for nothing; without
      // the shell reader, every file counts.
      if (!loadError && guard.outsideCheckouts(path, input.cwd)) return null;
      const before = lf(readFile(path));
      const after = contentAfter(tool, args, before);
      const committed = path.endsWith("/scripts/action-guards.json")
        ? committedOf(path)
        : null;
      return fileChange(
        path,
        before,
        after,
        committed && lf(committed),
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
            text: `May change ${file}, and the Server Action guard could not check how (${error.message}).`,
          },
          FILES_RISK,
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

/** The other two guards, which run next to this one (see speak()). */
export const OTHERS = {
  dependency: new URL("./dependency-guard.mjs", import.meta.url),
  quality: new URL("./quality-gate-guard.mjs", import.meta.url),
};

/**
 * Reads the hook input from stdin and writes the answer to stdout. Input that
 * is not JSON is let through without an answer; an input that is not an
 * object throws (rejects), so the hook exits with an error and the call is
 * blocked. When it asks, it first works out with the other guards (`others`)
 * which of them asks (speak() of dependency-guard.mjs); without the shell
 * reader, it answers alone.
 */
export async function main({
  readStdin = () => readFileSync(0, "utf8"),
  write = (text) => process.stdout.write(text),
  readFile = readCurrent,
  readCommitted: committedOf = readCommitted,
  others = OTHERS,
} = {}) {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    return;
  }
  const options = { readFile, readCommitted: committedOf };
  const finding = findingOf(input, options);
  if (finding === null) return;
  let answer = respond(input.permission_mode, finding);
  if (
    finding.decision === "ask" &&
    guard !== undefined &&
    guard.asksPerson(input.permission_mode)
  ) {
    const findings = await guard.findingsOf(others, input, options);
    answer = guard.speak("action", { ...findings, action: finding }, answer);
  }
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

if (isEntryPoint()) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
