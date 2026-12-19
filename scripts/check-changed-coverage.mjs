// Fails when the lines a pull request adds or changes are not covered by tests.
//
//   npm run test:coverage
//   node scripts/check-changed-coverage.mjs --base origin/main [--min 80]
//
// It reads Vitest's coverage report (coverage/coverage-final.json) and
// `git diff -U0 <base>...HEAD`. For every changed file in the coverage scope
// (scripts/coverage-scope.mjs, shared with vitest.config.mts) it counts the
// statements, functions and branches around every added or changed line and
// around every place where lines were deleted (see changedStatements), and
// how many of them the tests ran. It fails when fewer than --min percent of
// those ran, and lists the uncovered changed lines and deletions per file. A
// changed file in scope that is missing from the report counts as fully
// uncovered. A change without any coverable lines (docs, config, excluded
// files) passes.
//
// For each changed line and each deletion the gate counts the innermost
// statement or function around it, and every branch. A function spans its
// signature and its body, and counts as covered when a test called it at
// least once.
// - A change inside a multi-line Prisma query, or a field deleted from it,
//   counts the query.
// - A changed signature line, or a whole statement deleted directly in a
//   function's body, counts that function. Examples: the parameters of
//   `export const x = serverAction(async (a, b) => { ... })` swapped, or its
//   `await requireAdmin();` deleted; an ownership check
//   (`if (...) throw ...`) deleted from a method of a facade (all facades are
//   one `export const XFacade = { ... }` object). Without the function, the
//   innermost statement would be the `serverAction(...)` call or the facade
//   object, and those ran as soon as a test imported the file.
//
// A place between statements must also have been reached by a test. Such a
// place is a deletion, a changed comment or blank line, or a changed line of
// code in a function's body that no statement spans (a destructuring pattern,
// a closing brace). For it the gate also counts the statement a test had to
// reach for that place to run. It takes that statement from the place's own
// block, which it finds in the file's syntax tree: the `{ ... }` of a
// function, an `if` or `else`, a `try`, `catch` or `finally`, a loop, or the
// cases of a `switch`.
// - Normally it is the first statement after the place in that block: when
//   it ran, a test got past the place. (Not after a call that threw: V8
//   counts blocks, not statements, see the known limits.)
// - At the end of the block it is the last statement before the place. When
//   that is an `if` that can return, throw, break or continue out of the
//   block (a guard), its branch must have gone every way, as any branch the
//   gate counts, and one of its paths must stay in the block: a path that
//   can leave proves nothing, even when it ran, so an `if` that leaves the
//   block both ways never lets a test through. An `else if` must pass the
//   same check.
// - That is strict on purpose: a guard right before a changed place needs a
//   test for each of its paths, even when every test got past it. The report
//   can't show that a test got past a guard. For an `if` without `else`, the
//   "condition false" count is worked out as (the `if` ran) minus (its
//   then-part ran), and the `if` counts as run when a call before it in the
//   block threw, or its own condition threw (see the known limits). So a
//   test that stopped before the guard looks exactly like one that got past
//   it. A visible false failure is safer than a silent false pass.
// - Statements inside a function nested in the block (an event handler, a
//   callback, a function declared there) never stand in: they run when
//   something calls them, not because a test passed the place. A function
//   declaration is hoisted, so it can even run before the place.
// - A block with no statement left counts as reached when what is counted
//   around the place shows that it ran: the function around its body, an
//   `if`'s branch, a `try` statement for its `try` or `finally` block. An
//   emptied `catch` block or loop body counts as one uncovered item: nothing
//   in the coverage report shows that a test entered it.
// - Example: the only test of `TimesheetFacade.deleteEvent` passes the id of
//   an entry that does not exist, so the method throws at its first check.
//   Someone deletes or comments out the month-lock check further down, or
//   everything after the first check. The method ran, but no test got past
//   the first check: the gate fails.
// - These statements, branches and blocks are counted only when they did not
//   run. So this rule can turn a pass into a fail, but never a fail into a
//   pass: counting the ones that ran would raise the share of covered items.
// - For authors this means: in a function that no test calls, or past a
//   `return`, `throw` or guard where every test of it stops (not past a call
//   that threw, see the known limits), a changed comment, blank line, local
//   type or destructuring line fails too, as does a changed signature line of
//   a function no test calls, and a changed comment or deleted line in a
//   `catch` block or loop body with no statements left. So does such a place
//   right after a guard at the end of a block, until tests run the guard
//   every way.
//
// Known limits. Coverage shows only that code ran, not that a test checks it.
// - A change or deletion that a test reached passes, even when no test checks
//   the rule that was changed or deleted. Example: a test calls an action as
//   an admin, and someone deletes the action's `await requireAdmin();`. The
//   function still runs, so the gate passes. Only a test that checks the
//   behaviour (a non-admin is refused) catches this. For the Server Actions'
//   sign-in and role checks, #393 adds a CI check that every action starts
//   with the check listed for it.
// - Coverage comes from V8, which counts code in blocks, not statements: a
//   statement gets the count of the block it sits in, and V8 starts a new
//   block only at points such as an `if`, a loop, a `try`, a `return` or an
//   `await`. So after a plain call that throws (an assert function,
//   `Schema.parse()`, `redirect()`), the statements that follow in the same
//   block count as run, up to the next such point. A place there passes when
//   every test stopped at the call, also in the middle of a block, and so
//   does a changed line of code there. Example: the only test of a facade
//   method passes invalid input, so `VertretungSchema.parse(input)` throws;
//   a comment changed or a line deleted below that call passes.
//   Statement-level coverage (the istanbul provider) would catch this;
//   switching to it is a follow-up.
// - That reaches one step further: an `if` without `else` after such a call,
//   or whose own condition threw, counts its "condition false" path as run.
//   That is why a guard before a place at the end of a block must have gone
//   every way. Once a test took the guard's other path, a test that threw
//   before the guard (or in its condition) still counts as having got past
//   it.
// - At the end of a block, the statement before the place may have run
//   without ever letting a test through: a call that threw every time (see
//   above), also when it is all that an `if` there does, or a loop, `switch`
//   or `try` that returned, threw or broke out (`break label`,
//   `continue label`) every time. Only an `if` that can leave the block must
//   have gone every way, with a path that stays in it.
// - A place right after a `return` or `throw` at the end of a block lies in
//   code that never runs. It passes once that statement ran.
// - Between two `case`s of a `switch`, the first statement of the next case
//   stands in. It also runs when that case matches, without the place.
// - A deletion that no statement or function spans counts nothing: at the
//   top level of a file, such as a whole function or constant removed.
// - A whole method deleted from a facade, or a comment between two of its
//   methods, counts only the facade object, which ran on import. (If
//   anything still calls a deleted method, the build fails.)
// - An optional call (`a?.b(x)`) is no branch in the coverage report: when
//   `a` was undefined in every test, a changed argument in the call that
//   never happened passes once the line ran.
// - Lines outside every statement and function, such as imports, count
//   nothing. Module-level constants (a Zod schema) are statements that ran on
//   import.
//
// Plain Node, except TypeScript's parser (the `typescript` devDependency),
// which it loads on first use, from next to this file or from the
// repository it checks. Without it (no `npm ci`) it stops with exit 2.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { coverageExclude, coverageInclude } from "./coverage-scope.mjs";

export const DEFAULT_MIN = 80;
export const DEFAULT_COVERAGE_FILE = "coverage/coverage-final.json";

// ---------------------------------------------------------------------------
// Scope: the same globs as Vitest's coverage config.

const REGEX_SPECIAL = /[.+^$()|[\]\\]/;

/** One path segment of a glob (`*`, `?`, `{a,b}`, literals) as a RegExp source. */
function segmentToRegExpSource(segment) {
  let source = "";
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i];
    if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "{") {
      let depth = 1;
      let j = i + 1;
      for (; j < segment.length && depth > 0; j++) {
        if (segment[j] === "{") depth++;
        if (segment[j] === "}") depth--;
      }
      if (depth !== 0) throw new Error(`Unbalanced "{" in glob: ${segment}`);
      const alternatives = splitAlternatives(segment.slice(i + 1, j - 1));
      source += `(?:${alternatives.map(segmentToRegExpSource).join("|")})`;
      i = j - 1;
    } else {
      source += REGEX_SPECIAL.test(char) ? `\\${char}` : char;
    }
  }
  return source;
}

/** Splits "a,b,{c,d}" at the top-level commas. */
function splitAlternatives(body) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "{") depth++;
    else if (body[i] === "}") depth--;
    else if (body[i] === "," && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

/**
 * Converts a glob (`**`, `*`, `?`, `{a,b}`) to a RegExp for repository-relative
 * paths with forward slashes. Wildcards match dotfiles, as in Vitest's
 * coverage provider (picomatch with `dot: true`).
 */
export function globToRegExp(glob) {
  const segments = glob.split("/");
  let source = "";
  segments.forEach((segment, index) => {
    const last = index === segments.length - 1;
    if (segment === "**") {
      // Any number of directories; as the last segment, anything below.
      source += last ? ".*" : "(?:[^/]+/)*";
    } else {
      source += segmentToRegExpSource(segment) + (last ? "" : "/");
    }
  });
  return new RegExp(`^${source}$`);
}

/** A predicate telling whether a repository-relative path is in scope. */
export function createScopeMatcher(
  include = coverageInclude,
  exclude = coverageExclude,
) {
  const includes = include.map(globToRegExp);
  const excludes = exclude.map(globToRegExp);
  return (path) =>
    includes.some((re) => re.test(path)) &&
    !excludes.some((re) => re.test(path));
}

// ---------------------------------------------------------------------------
// The diff.

/** Undoes git's C-style quoting of unusual paths ("a/f\303\274r.ts"). */
function unquoteGitPath(raw) {
  if (!raw.startsWith('"')) return raw;
  const bytes = [];
  const escapes = { n: 10, t: 9, r: 13, b: 8, f: 12, v: 11, a: 7 };
  for (let i = 1; i < raw.length - 1; i++) {
    const char = raw[i];
    if (char !== "\\") {
      bytes.push(...Buffer.from(char, "utf8"));
      continue;
    }
    const next = raw[++i];
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(raw.slice(i, i + 3), 8));
      i += 2;
    } else {
      bytes.push(escapes[next] ?? next.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/** The path of a `+++ b/path` line, or null for `+++ /dev/null` (deleted). */
function parseNewPath(line) {
  // Git ends the name with a tab when it contains a space.
  const raw = unquoteGitPath(line.slice(4).replace(/\t$/, ""));
  if (raw === "/dev/null") return null;
  return raw.startsWith("b/") ? raw.slice(2) : raw;
}

/**
 * Parses `git diff -U0` output into what changed in each file:
 * Map<path (after any rename), { added, deletions }>.
 * - added: Map<line number, line text> of the lines the file gained.
 * - deletions: the places where lines were removed and not replaced line for
 *   line (a run of removed lines with fewer added lines after them), each as
 *   the line of the new file after which they were removed (0: at the top).
 * Deleted files are left out.
 */
function parseDiffFiles(diffText) {
  const files = new Map();
  const lines = diffText.split("\n");
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("+++ ")) {
      const path = parseNewPath(line);
      current =
        path === null
          ? null
          : (files.get(path) ?? { added: new Map(), deletions: [] });
      if (path !== null) files.set(path, current);
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk) continue;
    // Walk the hunk by its line counts, so that an added line starting with
    // "++" or "--" is not mistaken for a file header.
    let oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
    let newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
    // The number the next line of the new file gets. For an empty range
    // ("+79,0": lines deleted after line 79) git gives the line before it.
    let lineNumber = Number(hunk[2]) + (newLeft === 0 ? 1 : 0);
    // One run of removed and added lines (with -U0 the whole hunk). When it
    // removes more lines than it adds, the rest were deleted after its last
    // added line.
    let removed = 0;
    let added = 0;
    const endRun = () => {
      if (removed > added) current?.deletions.push(lineNumber - 1);
      removed = 0;
      added = 0;
    };
    while ((oldLeft > 0 || newLeft > 0) && i + 1 < lines.length) {
      const body = lines[++i];
      if (body.startsWith("+")) {
        current?.added.set(lineNumber++, body.slice(1));
        added++;
        newLeft--;
      } else if (body.startsWith("-")) {
        removed++;
        oldLeft--;
      } else if (body.startsWith(" ")) {
        // Context line (only with -U1 and up).
        endRun();
        lineNumber++;
        oldLeft--;
        newLeft--;
      }
      // "\ No newline at end of file" counts for nothing.
    }
    endRun();
  }
  return files;
}

/**
 * Parses `git diff -U0` output into the lines each file gained:
 * Map<path (after any rename), Map<line number, line text>>.
 * Deleted files, pure renames and pure deletions have no added lines and are
 * left out.
 */
export function parseDiff(diffText) {
  const files = new Map();
  for (const [path, { added }] of parseDiffFiles(diffText)) {
    if (added.size > 0) files.set(path, added);
  }
  return files;
}

/**
 * Parses `git diff -U0` output into the places where each file lost lines:
 * Map<path (after any rename), new-file line numbers after which lines were
 * removed>. Only runs that remove more lines than they add count; a line
 * replaced by another is an added line (parseDiff). Deleted files are left
 * out: nothing of them is left to test.
 */
export function parseDeletions(diffText) {
  const files = new Map();
  for (const [path, { deletions }] of parseDiffFiles(diffText)) {
    if (deletions.length > 0) files.set(path, deletions);
  }
  return files;
}

// ---------------------------------------------------------------------------
// Coverage of the changed lines.

/**
 * Whether an added line is code. Used only for a file missing from the
 * coverage report, where every code line counts as one uncovered statement.
 */
export function isCodeLine(text) {
  const trimmed = text.trim();
  return (
    trimmed !== "" &&
    !trimmed.startsWith("//") &&
    !trimmed.startsWith("/*") &&
    !trimmed.startsWith("*")
  );
}

/**
 * Counts the statements, functions and branches of one file that the changed
 * lines and the deletions touch. For every changed line it counts:
 * - the innermost statement or function whose range spans the line (several,
 *   when they sit side by side on it). A function's range runs from its start
 *   (its name, or the start of an arrow or method) to the end of its body, and
 *   it is covered when a test called it at least once. So a change inside a
 *   multi-line statement (a Prisma query, a JSX tree) counts that statement,
 *   and a changed signature line counts the function, not the
 *   `serverAction(...)` call or facade object around it. Whatever encloses
 *   the innermost one does not count as well: it ran whenever the inner one
 *   did.
 * - every branch (if, switch, &&, ||, ??, ?:, default value) whose range
 *   spans the line. A branch is covered only when every one of its paths ran.
 * For every deletion (parseDeletions: lines removed after line n) it counts
 * the same for the place where the lines were: what spans both line n and
 * line n + 1. So deleting `deleted: false,` from a query counts the query,
 * and deleting `await requireAdmin();` from `serverAction(async () => { ... })`
 * counts the arrow function.
 * A place between statements (a deletion, a comment or blank line, a line of
 * code in a function's body that no statement spans) must also have been
 * reached: the statement a test had to reach for it to run counts too when it
 * did not run (see `reached`). So deleting a check after an early return
 * fails when every test returned early.
 * Each statement, function and branch counts once, however many changed lines
 * and deletions it spans. A changed line or deletion is listed as uncovered
 * when anything it touches is, or when no test reached it.
 * `fileCoverage` is the file's entry in coverage-final.json, or undefined
 * when the file is missing from the report. Then every changed code line and
 * every deletion counts as one uncovered statement.
 */
export function changedStatements(
  fileCoverage,
  addedLines,
  deletions = [],
  source = undefined,
) {
  if (!fileCoverage) {
    const uncovered = [...addedLines]
      .filter(([, text]) => isCodeLine(text))
      .map(([line]) => line);
    const uncoveredDeletions = [...new Set(deletions)].sort((a, b) => a - b);
    return {
      total: uncovered.length + uncoveredDeletions.length,
      covered: 0,
      uncoveredLines: uncovered,
      uncoveredDeletions,
    };
  }
  const statements = Object.entries(fileCoverage.statementMap).map(
    ([id, range]) => ({
      key: `s${id}`,
      range,
      covered: fileCoverage.s[id] > 0,
    }),
  );
  const branches = Object.entries(fileCoverage.branchMap).map(
    ([id, branch]) => ({
      key: `b${id}`,
      range: branch.loc,
      counts: fileCoverage.b[id],
      covered: fileCoverage.b[id].every((hits) => hits > 0),
    }),
  );
  // A function counts as covered when a test called it at least once. Its
  // range runs from its start (`decl`: the name of a function declaration, or
  // where an arrow function or a method begins) to the end of its body
  // (`loc`), so it spans the signature too.
  const functions = Object.entries(fileCoverage.fnMap).map(([id, fn]) => ({
    key: `f${id}`,
    range: {
      start:
        comparePositions(fn.decl.start, fn.loc.start, 0) < 0
          ? fn.decl.start
          : fn.loc.start,
      end: fn.loc.end,
    },
    // The line where its body starts: the lines before it are the signature.
    bodyStartLine: fn.loc.start.line,
    covered: fileCoverage.f[id] > 0,
  }));
  // Functions are candidates next to statements: a changed signature line or
  // a check deleted from a facade method or an action counts that method or
  // arrow function, not the object literal or `serverAction(...)` call around
  // it, which ran as soon as a test imported the file.
  const candidates = [...statements, ...functions];
  const counted = new Map();
  // The file's syntax tree, parsed when a place first needs it.
  let tree;
  /**
   * The innermost statements or functions whose range spans a place (several
   * when they sit side by side): whatever encloses them ran whenever they did.
   */
  const innermost = (spans) => {
    const around = candidates.filter(({ range }) => spans(range));
    return around.filter(
      (outer) =>
        !around.some((inner) => strictlyWithin(inner.range, outer.range)),
    );
  };
  /**
   * Counts the innermost statements or functions and every branch around a
   * place; returns whether all of it is covered.
   */
  const count = (around, spans) => {
    const touched = [
      ...around,
      ...branches.filter(({ range }) => spans(range)),
    ];
    for (const { key, covered } of touched) counted.set(key, covered);
    return touched.every(({ covered }) => covered);
  };
  /**
   * Whether a test reached a place between statements, judged by the
   * statement it had to reach for the place to run. That statement lies in
   * the place's own block (from the file's syntax tree: a function's body, an
   * `if`'s or a `catch`'s block, a `case`), inside the innermost statements
   * or functions around the place, and not inside a function nested in them:
   * the first statement after the place, or at the end of the block the last
   * one before it. A function that ran but stopped earlier (an early return
   * or throw) did not reach the place.
   * That statement counts only when it did not run. So this rule can fail a
   * change that passed without it, but never pass one that failed: counting
   * the ones that ran would raise the share of covered statements.
   */
  const reached = (around, lastBefore, firstAfter) => {
    tree ??= parseSource(source, fileCoverage);
    const block = blockAround(tree, lastBefore, firstAfter);
    // A function inside `around` runs when something calls it, not because
    // control passed the place, so its statements stand in for nothing. (One
    // declared below the place may even have run before it: declarations are
    // hoisted.)
    const nested = functions.filter((fn) =>
      around.some(({ range }) => strictlyWithin(fn.range, range)),
    );
    const inside = statements.filter(
      (statement) =>
        around.some(({ range }) => strictlyWithin(statement.range, range)) &&
        strictlyWithin(statement.range, block.range) &&
        !nested.some(({ range }) => strictlyWithin(statement.range, range)),
    );
    const after = inside.filter(({ range }) => range.start.line >= firstAfter);
    const before = inside.filter(({ range }) => range.end.line <= lastBefore);
    let near;
    if (after.length > 0) {
      const first = Math.min(...after.map(({ range }) => range.start.line));
      near = after.filter(({ range }) => range.start.line === first);
    } else if (before.length > 0) {
      const last = Math.max(...before.map(({ range }) => range.end.line));
      near = before.filter(({ range }) => range.end.line === last);
    } else {
      // No statement of the block stands in. Then the place lies inside what
      // is counted around it, or in a block that ran whenever that did (see
      // blockAround). Not in an emptied `catch` block or loop body: nothing
      // shows that a test entered it.
      if (
        block.entered ||
        around.some(({ range }) => strictlyWithin(range, block.range))
      ) {
        return true;
      }
      counted.set(block.key, false);
      return false;
    }
    // Of the statements there, the outermost: one that holds others ran
    // whenever they did.
    const outermost = near.filter(
      (statement) =>
        !near.some((other) => strictlyWithin(statement.range, other.range)),
    );
    const missed = outermost.filter(({ covered }) => !covered);
    // At the end of a block the statement before the place stands in. When
    // it is an `if` that can return, throw, break or continue, having run is
    // not enough: it must have gone every way, and one of its paths must stay
    // in the block (see blockAround). Strict on purpose: the report can't
    // show that a test got past it (see the header).
    if (after.length === 0) {
      // An `if`'s branch starts where it does.
      const countsAt = (position) =>
        branches.find(
          ({ range }) => comparePositions(range.start, position, 0) === 0,
        )?.counts;
      for (const statement of outermost) {
        if (block.passed(statement.range.start, countsAt) === false) {
          missed.push({ key: `past-${statement.key}`, covered: false });
        }
      }
    }
    for (const { key } of missed) counted.set(key, false);
    return missed.length === 0;
  };
  const uncoveredLines = [...addedLines]
    .filter(([line, text]) => {
      const spans = (range) => spansLine(range, line);
      const around = innermost(spans);
      const ran = count(around, spans);
      // Like a deletion, a comment or a blank line sits between statements.
      // So does a line of code in a function's body that no statement spans:
      // a destructuring pattern (`const {` ... `} = await load();`), a
      // declaration without a value, a closing brace. Not the signature: a
      // test that called the function got there.
      const between =
        !isCodeLine(text) ||
        (around.length > 0 &&
          around.every(({ bodyStartLine }) => line > bodyStartLine));
      const wasReached = between ? reached(around, line - 1, line + 1) : true;
      return !(ran && wasReached);
    })
    .map(([line]) => line);
  const uncoveredDeletions = [...new Set(deletions)].filter((after) => {
    const spans = (range) =>
      spansLine(range, after) && spansLine(range, after + 1);
    const around = innermost(spans);
    const ran = count(around, spans);
    const wasReached = reached(around, after, after + 1);
    return !(ran && wasReached);
  });
  const results = [...counted.values()];
  return {
    total: results.length,
    covered: results.filter(Boolean).length,
    uncoveredLines: uncoveredLines.sort((a, b) => a - b),
    uncoveredDeletions: uncoveredDeletions.sort((a, b) => a - b),
  };
}

function spansLine(range, line) {
  return range.start.line <= line && line <= range.end.line;
}

/**
 * Orders two positions. V8 reports some end columns as null, meaning the end
 * of the line, so a missing column counts as `missingColumn`.
 */
function comparePositions(a, b, missingColumn) {
  if (a.line !== b.line) return a.line - b.line;
  return (a.column ?? missingColumn) - (b.column ?? missingColumn);
}

/** Whether range `inner` lies within range `outer` and is not the same. */
function strictlyWithin(inner, outer) {
  const start = comparePositions(outer.start, inner.start, 0);
  const end = comparePositions(inner.end, outer.end, Number.MAX_SAFE_INTEGER);
  return start <= 0 && end <= 0 && (start < 0 || end < 0);
}

// ---------------------------------------------------------------------------
// The blocks of a file, from its syntax tree.

let typescript;

/**
 * TypeScript's parser (the `typescript` devDependency), loaded on first use,
 * so that importing this file needs nothing: from the node_modules next to
 * this file, or else from those of the working directory (the base branch's
 * copy of this script runs from a temporary folder, in the repository).
 */
function loadTypeScript() {
  for (const from of [import.meta.url, join(process.cwd(), "package.json")]) {
    if (typescript) break;
    try {
      typescript = createRequire(from)("typescript");
    } catch {
      // Not installed there.
    }
  }
  if (!typescript) {
    throw new Error(
      "The typescript package, which reads the changed files, is missing. Run `npm ci` first.",
    );
  }
  return typescript;
}

/** A file's syntax tree. Its path (.ts, .tsx, .mjs, …) tells its kind. */
function parseSource(text, fileCoverage) {
  if (typeof text !== "string") {
    throw new Error(
      `The text of ${fileCoverage.path} is needed to find the block of a place between statements.`,
    );
  }
  const ts = loadTypeScript();
  return ts.createSourceFile(
    fileCoverage.path ?? "",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
}

/**
 * The block a place sits in: the innermost list of statements around it (a
 * `{ ... }` block, a `switch`'s cases, the file). The place lies between
 * lines `lastBefore` and `firstAfter`.
 * - range: the block's range, as in the coverage report, to its last line.
 * - entered: whether the block runs whenever what the gate counts around the
 *   place ran: a function's body (the function), an `if`'s block (its
 *   branch, covered only when every path ran), a `try` or `finally` block
 *   (the `try` statement), a `switch`'s cases (the `switch` and its branch),
 *   the file. Not a `catch` block or a loop's body: nothing counted shows
 *   that they ran.
 * - key: the block's key, when it counts as not reached.
 * - passed(position, countsAt): for the block's statement that starts at
 *   that position (as in the coverage report), when it is an `if` that can
 *   return, throw, break or continue out of the block, whether it went every
 *   way and one of its paths stays in the block; undefined for any other
 *   statement. countsAt(position) gives the counts of the branch of the `if`
 *   that starts there: [then, else].
 */
function blockAround(tree, lastBefore, firstAfter) {
  const ts = loadTypeScript();
  const { text } = tree;
  const starts = tree.getLineStarts();
  // Where a line (from 1) starts; past the last line, the end of the text.
  const lineStart = (line) => starts[line - 1] ?? text.length;
  // The place, as offsets in the text: for a changed line the line itself,
  // for a deletion the start of the line after it.
  const from = lineStart(lastBefore + 1);
  const to = lineStart(firstAfter);
  // The innermost node around the place (it starts before it and ends after
  // it), then the innermost statement list around that.
  let block = tree;
  for (let inner = tree; inner; ) {
    block = inner;
    inner = ts.forEachChild(block, (child) =>
      child.getStart(tree) < from && to < child.getEnd() ? child : undefined,
    );
  }
  while (
    !ts.isSourceFile(block) &&
    !ts.isBlock(block) &&
    !ts.isModuleBlock(block) &&
    !ts.isCaseBlock(block)
  ) {
    block = block.parent;
  }
  const position = (offset) => {
    const { line, character } = tree.getLineAndCharacterOfPosition(offset);
    return { line: line + 1, column: character };
  };
  const start = ts.isSourceFile(block)
    ? { line: 1, column: 0 }
    : position(block.getStart(tree));
  const parent = block.parent;
  // Its statements; those of all its `case`s for a `switch`.
  const own = ts.isCaseBlock(block)
    ? block.clauses.flatMap((clause) => [...clause.statements])
    : [...block.statements];
  return {
    range: {
      start,
      end: {
        line: ts.isSourceFile(block)
          ? Number.MAX_SAFE_INTEGER
          : position(block.getEnd()).line,
        column: null,
      },
    },
    entered:
      !ts.isBlock(block) ||
      ts.isFunctionLike(parent) ||
      ts.isIfStatement(parent) ||
      ts.isTryStatement(parent),
    key: `block@${start.line}:${start.column}`,
    passed: ({ line, column }, countsAt) => {
      const statement = own.find(
        (s) => s.getStart(tree) === lineStart(line) + (column ?? 0),
      );
      if (
        statement === undefined ||
        !ts.isIfStatement(statement) ||
        !canLeave(ts, statement)
      ) {
        return undefined;
      }
      // Every path must have run, as for any branch the gate counts. The
      // report can't show that a test got past the `if`: without an `else`,
      // "condition false" is worked out as (the `if` ran) minus (its
      // then-part ran), and the `if` counts as run when a call before it, or
      // its own condition, threw. And a path must stay in the block: one that
      // can leave proves nothing, even when it ran. An `else if` must pass
      // the same check. A branch missing from the report proves nothing.
      const passed = (node) => {
        const counts = countsAt(position(node.getStart(tree))) ?? [];
        if (counts.length === 0 || !counts.every((hits) => hits > 0)) {
          return false;
        }
        if (!canLeave(ts, node.thenStatement)) return true;
        const other = node.elseStatement;
        if (other === undefined) return true;
        if (ts.isIfStatement(other)) return passed(other);
        return !canLeave(ts, other);
      };
      return passed(statement);
    },
  };
}

/**
 * Whether a statement holds a `return` or `throw`, or a `break` or
 * `continue` that leaves it. Nested functions (and methods) do not count.
 */
function canLeave(ts, node, inLoop = false, inSwitch = false) {
  if (ts.isFunctionLike(node)) return false;
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true;
  if (ts.isBreakStatement(node)) {
    return node.label !== undefined || !(inLoop || inSwitch);
  }
  if (ts.isContinueStatement(node)) {
    return node.label !== undefined || !inLoop;
  }
  const loop = inLoop || ts.isIterationStatement(node, false);
  const cases = inSwitch || ts.isSwitchStatement(node);
  return (
    ts.forEachChild(
      node,
      (child) => canLeave(ts, child, loop, cases) || undefined,
    ) === true
  );
}

/**
 * Re-keys coverage-final.json (absolute paths) by repository-relative path.
 */
export function coverageByRepoPath(coverageJson, repoRoot) {
  const root = realPath(repoRoot);
  const byPath = new Map();
  for (const [file, fileCoverage] of Object.entries(coverageJson)) {
    const absolute = fileCoverage.path ?? file;
    const path = relative(root, realPath(absolute)).split(sep).join("/");
    byPath.set(path, fileCoverage);
  }
  return byPath;
}

function realPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Whether `covered` of `total` statements meet `min` percent (exactly). */
export function meetsMinimum(covered, total, min) {
  return total === 0 || covered * 100 >= min * total;
}

/**
 * Checks the changed lines and deletions against the coverage report.
 * - changes: parseDiff() result
 * - deletions: parseDeletions() result
 * - coverage: Map<repo path, file coverage> (coverageByRepoPath)
 * - inScope: predicate from createScopeMatcher()
 * - readSource: repo path -> the file's text, to find the block of each place
 *   between statements (main reads the working tree). It is required when a
 *   changed file has such a place: without it, evaluate throws (main then
 *   stops with exit 2).
 */
export function evaluate({
  changes,
  deletions = new Map(),
  coverage,
  inScope,
  min = DEFAULT_MIN,
  readSource,
}) {
  const files = [];
  const outOfScope = [];
  for (const path of new Set([...changes.keys(), ...deletions.keys()])) {
    if (!inScope(path)) {
      outOfScope.push(path);
      continue;
    }
    const fileCoverage = coverage.get(path);
    const counts = changedStatements(
      fileCoverage,
      changes.get(path) ?? new Map(),
      deletions.get(path) ?? [],
      fileCoverage && readSource ? readSource(path) : undefined,
    );
    if (counts.total === 0) continue;
    files.push({ path, missing: !fileCoverage, ...counts });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const total = files.reduce((sum, file) => sum + file.total, 0);
  const covered = files.reduce((sum, file) => sum + file.covered, 0);
  return {
    files,
    outOfScope: outOfScope.sort(),
    total,
    covered,
    min,
    passed: meetsMinimum(covered, total, min),
  };
}

// ---------------------------------------------------------------------------
// Output.

/** [3, 4, 5, 9, 11, 12] -> "3-5, 9, 11-12" */
export function formatLineRanges(lines) {
  const ranges = [];
  for (const line of lines) {
    const last = ranges.at(-1);
    if (last && line === last[1] + 1) last[1] = line;
    else ranges.push([line, line]);
  }
  return ranges
    .map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`))
    .join(", ");
}

/** A percentage rounded down to one decimal, so 79.96 never shows as 80.0. */
export function formatPercent(covered, total) {
  if (total === 0) return "-";
  return `${(Math.floor((covered * 1000) / total) / 10).toFixed(1)}%`;
}

/** "3-5, 9, deletion after 20": the uncovered changed lines and deletions. */
function formatUncovered({ uncoveredLines, uncoveredDeletions }) {
  const parts = [
    ...(uncoveredLines.length > 0 ? [formatLineRanges(uncoveredLines)] : []),
    ...uncoveredDeletions.map((after) => `deletion after ${after}`),
  ];
  return parts.length > 0 ? parts.join(", ") : "-";
}

export function formatReport(result, { base }) {
  const out = [];
  out.push(`Changed-lines coverage against ${base} (minimum ${result.min}%)`);
  out.push(
    "Counted: the innermost statement or function and the branches around each changed line and each place where lines were deleted; for a place between statements also the statement a test had to reach for it, when that did not run.",
  );
  out.push("");
  if (result.files.length === 0) {
    out.push("No coverable lines changed.");
  } else {
    const rows = result.files.map((file) => [
      file.path + (file.missing ? " (not in coverage report)" : ""),
      String(file.total),
      String(file.covered),
      formatPercent(file.covered, file.total),
      formatUncovered(file),
    ]);
    const header = [
      "File",
      "Counted",
      "Covered",
      "%",
      "Uncovered changed lines",
    ];
    const widths = header.map((title, column) =>
      Math.max(title.length, ...rows.map((row) => row[column].length)),
    );
    const formatRow = (row) =>
      row
        .map((cell, column) =>
          column === row.length - 1 ? cell : cell.padEnd(widths[column]),
        )
        .join("  ");
    out.push(formatRow(header));
    out.push(formatRow(widths.map((width) => "-".repeat(width))));
    for (const row of rows) out.push(formatRow(row));
  }
  if (result.outOfScope.length > 0) {
    out.push("");
    out.push(
      `Not checked (outside the coverage scope): ${result.outOfScope.length} file(s)`,
    );
    for (const path of result.outOfScope) out.push(`  ${path}`);
  }
  out.push("");
  const summary = `${result.covered}/${result.total} changed statements, functions and branches covered (${formatPercent(result.covered, result.total)})`;
  if (result.total === 0) {
    out.push("PASSED: no coverable changed lines.");
  } else if (result.passed) {
    out.push(`PASSED: ${summary}.`);
  } else {
    out.push(`FAILED: ${summary}, below the minimum of ${result.min}%.`);
    out.push(
      "Add tests that run the uncovered changed lines listed above (npm run test:coverage).",
    );
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// CLI.

export function parseArgs(argv) {
  const options = {
    base: undefined,
    min: DEFAULT_MIN,
    coverageFile: DEFAULT_COVERAGE_FILE,
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    const value = () => {
      const next = inline ?? argv[++i];
      if (next === undefined) throw new UsageError(`${flag} needs a value`);
      return next;
    };
    if (flag === "--base") options.base = value();
    else if (flag === "--coverage") options.coverageFile = value();
    else if (flag === "--min") {
      const raw = value();
      const min = Number(raw);
      if (raw.trim() === "" || !Number.isFinite(min) || min < 0 || min > 100) {
        throw new UsageError(
          `--min must be a number from 0 to 100, got "${raw}"`,
        );
      }
      options.min = min;
    } else throw new UsageError(`Unknown argument: ${argv[i]}`);
  }
  if (!options.base) throw new UsageError("--base <git ref> is required");
  if (options.base.startsWith("-")) {
    throw new UsageError(`--base must be a git ref, got "${options.base}"`);
  }
  return options;
}

export class UsageError extends Error {}

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** The PR's diff: what HEAD changed since it branched off `base`. */
export function readDiff(base, repoRoot) {
  return git(
    [
      "-c",
      "core.quotePath=false",
      "diff",
      "-U0",
      "-M",
      "--no-color",
      "--no-ext-diff",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      `${base}...HEAD`,
    ],
    repoRoot,
  );
}

export function main(
  argv,
  { cwd = process.cwd(), log = console.log, error = console.error } = {},
) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    error(`${e.message}\n`);
    error(
      "Usage: node scripts/check-changed-coverage.mjs --base <git ref> [--min 80] [--coverage coverage/coverage-final.json]",
    );
    return 2;
  }

  const repoRoot = git(["rev-parse", "--show-toplevel"], cwd).trim();
  const coverageFile = isAbsolute(options.coverageFile)
    ? options.coverageFile
    : resolve(cwd, options.coverageFile);
  if (!existsSync(coverageFile)) {
    error(
      `No coverage report at ${coverageFile}. Run \`npm run test:coverage\` first.`,
    );
    return 2;
  }

  let diff;
  try {
    diff = readDiff(options.base, repoRoot);
  } catch (e) {
    error(
      `Could not diff ${options.base}...HEAD. Is the base fetched, with enough history for a merge base?\n${e.stderr ?? e.message}`,
    );
    return 2;
  }

  const coverage = coverageByRepoPath(
    JSON.parse(readFileSync(coverageFile, "utf8")),
    repoRoot,
  );
  const inScope = createScopeMatcher();
  // Vitest reports only files in its coverage scope. A reported file outside
  // this script's scope means the two were configured apart: then changed
  // lines of such files would go unchecked.
  const unexpected = [...coverage.keys()].filter((path) => !inScope(path));
  if (unexpected.length > 0) {
    error(
      "The coverage report has files outside scripts/coverage-scope.mjs. " +
        "vitest.config.mts must take its coverage include/exclude from there:\n" +
        unexpected.map((path) => `  ${path}`).join("\n"),
    );
    return 2;
  }

  let result;
  try {
    result = evaluate({
      changes: parseDiff(diff),
      deletions: parseDeletions(diff),
      coverage,
      inScope,
      min: options.min,
      readSource: (path) => readFileSync(join(repoRoot, path), "utf8"),
    });
  } catch (e) {
    error(`Could not check the changed lines: ${e.message}`);
    return 2;
  }
  log(formatReport(result, options));
  return result.passed ? 0 : 1;
}

/**
 * Whether this file is the script node was started with (not imported).
 * Both paths are compared as real paths. Node names the started script by its
 * real path, or by the link with `--preserve-symlinks-main` (also when set in
 * NODE_OPTIONS), and the path it was started with may be a link (macOS's temp
 * folder is one, and the base branch's copy runs from there). Compared as
 * given, a start through a link would do nothing and exit 0.
 */
function isEntryPoint() {
  try {
    return (
      realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = main(process.argv.slice(2));
}
