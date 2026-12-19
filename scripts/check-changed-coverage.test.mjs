import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  changedStatements,
  createScopeMatcher,
  evaluate,
  formatLineRanges,
  formatPercent,
  formatReport,
  globToRegExp,
  isCodeLine,
  main,
  meetsMinimum,
  parseArgs,
  parseDeletions,
  parseDiff,
  UsageError,
} from "./check-changed-coverage.mjs";
import { coverageExclude, coverageInclude } from "./coverage-scope.mjs";

/** coverage-final.json entry: one statement per [line, hits]. */
function fileCoverage(path, statements) {
  const statementMap = {};
  const s = {};
  statements.forEach(([line, hits], id) => {
    statementMap[id] = {
      start: { line, column: 0 },
      end: { line, column: 10 },
    };
    s[id] = hits;
  });
  return { path, statementMap, s, fnMap: {}, f: {}, branchMap: {}, b: {} };
}

const lines = (...numbers) => new Map(numbers.map((n) => [n, `code(${n});`]));

/** A range as in coverage-final.json; V8 reports some end columns as null. */
const range = (startLine, startColumn, endLine, endColumn) => ({
  start: { line: startLine, column: startColumn },
  end: { line: endLine, column: endColumn },
});

/** A file's text: its lines, from line 1. */
const code = (...textLines) => `${textLines.join("\n")}\n`;

/**
 * A file's text with `text` from line `firstLine` on (blank lines before),
 * without the lines in `drop`. `before` (on the line above) and `after` wrap
 * it, such as the facade object around a method.
 */
const atRealLines = ({ firstLine, text, before, after }, drop = []) =>
  "\n".repeat(firstLine - 1 - (before === undefined ? 0 : 1)) +
  [
    ...(before === undefined ? [] : [before]),
    ...text.filter((line) => !drop.includes(line)),
    ...(after === undefined ? [] : [after]),
  ].join("\n") +
  "\n";

/** readSource for evaluate(): the text of each repo path. */
const sources = (texts) => (path) => texts[path];

/**
 * coverage-final.json entry with real ranges:
 * statements [range, hits], functions [body range, calls, where the function
 * starts (its name, or the start of an arrow or method); default: the body],
 * branches [range, hits per path, type; default: "binary-expr"].
 */
function rangeCoverage(
  path,
  { statements = [], functions = [], branches = [] },
) {
  const entry = { path, statementMap: {}, s: {}, fnMap: {}, f: {} };
  entry.branchMap = {};
  entry.b = {};
  statements.forEach(([loc, hits], id) => {
    entry.statementMap[id] = loc;
    entry.s[id] = hits;
  });
  functions.forEach(([loc, calls, declStart = loc.start], id) => {
    entry.fnMap[id] = {
      name: `fn${id}`,
      decl: {
        start: declStart,
        end: { line: declStart.line, column: declStart.column + 1 },
      },
      loc,
      line: loc.start.line,
    };
    entry.f[id] = calls;
  });
  branches.forEach(([loc, hits, type = "binary-expr"], id) => {
    entry.branchMap[id] = {
      loc,
      type,
      locations: hits.map(() => loc),
      line: loc.start.line,
    };
    entry.b[id] = hits;
  });
  return entry;
}

// The ranges Vitest reported on test/infrastructure for the review's demo
// edits (none of this code has tests yet):
// 1. src/features/timesheet/services/index.ts:65, inside the query that loads
//    a Schulbegleiter's entries: `where: { userId, deleted: false, ... }`
//    with `userId` removed.
const servicesCoverage = rangeCoverage(
  "/r/src/features/timesheet/services/index.ts",
  {
    statements: [
      [range(64, 2, 70, null), 0], // return prisma.event.findMany({ ... });
      [range(78, 16, 78, null), 0],
      [range(79, 14, 79, null), 0],
      [range(80, 2, 80, null), 0],
    ],
  },
);
// 2. src/features/timesheet/components/tab-day.tsx:390, `{canCancel && (`
//    changed to `{true && (` inside a JSX tree.
const tabDayCoverage = (hits = {}) =>
  rangeCoverage("/r/src/features/timesheet/components/tab-day.tsx", {
    statements: [
      [range(326, 2, 798, null), hits.render ?? 0], // return ( <...> );
      [range(378, 16, 415, null), hits.render ?? 0], // absences.map((a) => (
    ],
    branches: [
      [range(362, 7, 420, null), hits.outer ?? [0, 0]],
      [range(384, 23, 385, null), [0, 0]],
      [range(387, 29, 387, 64), [0, 0]],
      [range(390, 21, 415, null), hits.canCancel ?? [0, 0]], // canCancel && (
    ],
  });

// The follow-up review's demo deletions: one line deleted from a query, with
// no tests. Below are the query functions as on test/infrastructure, at their
// real lines, and the ranges Vitest reported after the deletion.
// 3. `deleted: false,` (line 80) deleted from listEventsForChildInRange, the
//    query that loads the entries billed to a Kostenträger: deleted entries
//    would be billed.
const billingPath = "src/features/kostentraeger-export/services/index.ts";
const billingQuery = {
  firstLine: 70,
  deletedLine: "      deleted: false,",
  text: [
    "export async function listEventsForChildInRange(",
    "  childId: string,",
    "  startInclusive: Date,",
    "  endExclusive: Date,",
    "): Promise<ExportEvent[]> {",
    "  return prisma.event.findMany({",
    "    where: {",
    "      childId,",
    "      type: { in: [EventType.WORK, EventType.INDIRECT] },",
    "      date: { gte: startInclusive, lt: endExclusive },",
    "      deleted: false,",
    "      // Billed only once signed by the Schulbegleiter. Entries an admin created",
    "      // or corrected stay unsigned until confirmed (listUnsignedEvents…).",
    "      signatureKey: { not: null },",
    "    },",
    "    select: {",
    "      id: true,",
    "      type: true,",
    "      date: true,",
    "      startTime: true,",
    "      endTime: true,",
    "      note: true,",
    "      signatureKey: true,",
    "      userId: true,",
    "      user: { select: { id: true, name: true } },",
    "    },",
    '    orderBy: [{ date: "asc" }, { startTime: "asc" }],',
    "  });",
    "}",
  ],
};
const billingCoverage = (path, hits = 0) =>
  rangeCoverage(path, {
    // return prisma.event.findMany({ ... });
    statements: [[range(75, 2, 96, null), hits]],
    // listEventsForChildInRange: its name on line 70, its body from line 74.
    functions: [[range(74, 26, 97, null), hits, { line: 70, column: 22 }]],
  });
// 4. `userId,` (line 207) deleted from signWorkEvents: it would sign the
//    entries of another Schulbegleiter whose ids are passed in.
const signPath = "src/features/timesheet/services/index.ts";
const signQuery = {
  firstLine: 195,
  deletedLine: "      userId,",
  text: [
    "export async function findEventById(id: string) {",
    "  return prisma.event.findUnique({ where: { id } });",
    "}",
    "",
    "export async function signWorkEvents(",
    "  userId: string,",
    "  eventIds: string[],",
    "  signatureKey: string,",
    ") {",
    "  return prisma.event.updateMany({",
    "    where: {",
    "      id: { in: eventIds },",
    "      userId,",
    "      // Admins correct both kinds in the child's history; both need the",
    "      // Schulbegleiter's signature before they are billed.",
    "      type: { in: [EventType.WORK, EventType.INDIRECT] },",
    "      signatureKey: null,",
    "      deleted: false,",
    "    },",
    "    data: { signatureKey },",
    "  });",
    "}",
  ],
};
const signCoverage = (path, hits = 0) =>
  rangeCoverage(path, {
    statements: [
      [range(196, 2, 196, null), 0], // findEventById: return ...;
      [range(204, 2, 214, null), hits], // return prisma.event.updateMany({ ... });
    ],
    functions: [
      [range(195, 48, 197, null), 0, { line: 195, column: 22 }], // findEventById
      [range(203, 2, 215, null), hits, { line: 199, column: 22 }], // signWorkEvents
    ],
  });
/** git diff -U0 of the two deletions, as git prints it. */
const demoDeletionsDiff = [
  `diff --git a/${billingPath} b/${billingPath}`,
  "index 854036c..24319e2 100644",
  `--- a/${billingPath}`,
  `+++ b/${billingPath}`,
  "@@ -80 +79,0 @@ export async function listEventsForChildInRange(",
  "-      deleted: false,",
  `diff --git a/${signPath} b/${signPath}`,
  "index 0a6e996..25b9ec3 100644",
  `--- a/${signPath}`,
  `+++ b/${signPath}`,
  "@@ -207 +206,0 @@ export async function signWorkEvents(",
  "-      userId,",
].join("\n");

// The second follow-up review's demo: a whole check deleted, and one test
// that only imports the two files. Below are the code as on
// test/infrastructure, at its real lines, and the ranges Vitest reported after
// the deletion. The two functions were never called; the statements around
// them ran when the test imported the files.
// 5. `await requireAdmin();` (line 18) deleted from createPoolAction: a
//    non-admin could create a pool.
const poolActionsPath = "src/features/pools/actions.ts";
const poolAction = {
  firstLine: 17,
  deletedLines: ["  await requireAdmin();"],
  text: [
    "export const createPoolAction = serverAction(async (input: CreatePoolInput) => {",
    "  await requireAdmin();",
    "  const created = await PoolsFacade.create(input);",
    "  revalidatePath(ROUTE);",
    "  return { success: true as const, pool: created };",
    "});",
  ],
};
const poolActionsCoverage = (path, calls = 0) =>
  rangeCoverage(path, {
    statements: [
      [range(15, 14, 15, null), 1], // const ROUTE = "/admin/pools";
      [range(17, 32, 21, null), 1], // serverAction(async (input) => { ... })
      [range(18, 18, 18, null), calls],
      [range(19, 2, 19, null), calls],
      [range(20, 2, 20, null), calls],
      [range(23, 32, 30, null), 1], // updatePoolAction: serverAction(...)
    ],
    // async (input) => { ... }
    functions: [[range(17, 79, 21, 1), calls, { line: 17, column: 45 }]],
  });
// 6. The ownership check (lines 191-193) deleted from
//    TimesheetFacade.deleteEvent: a Schulbegleiter could delete another
//    Schulbegleiter's entry by its id.
const facadePath = "src/features/timesheet/facade.ts";
const deleteEventMethod = {
  firstLine: 189,
  before: "export const TimesheetFacade = {",
  after: "};",
  deletedLines: [
    "    if (!event || event.userId !== userId || event.deleted) {",
    '      throw new UserError("Eintrag nicht gefunden.");',
    "    }",
  ],
  text: [
    "  async deleteEvent(userId: string, eventId: string) {",
    "    const event = await findEventById(eventId);",
    "    if (!event || event.userId !== userId || event.deleted) {",
    '      throw new UserError("Eintrag nicht gefunden.");',
    "    }",
    "    const report = await findMonthlyReport(",
    "      userId,",
    "      event.date.getUTCFullYear(),",
    "      event.date.getUTCMonth() + 1,",
    "    );",
    "    assertMonthNotLocked(report);",
    "    await deleteEventById(eventId);",
    "  },",
  ],
};
const facadeCoverage = (path, calls = 0) =>
  rangeCoverage(path, {
    statements: [
      [range(56, 31, 240, null), 1], // TimesheetFacade = { ... }
      [range(190, 18, 190, null), calls],
      [range(191, 19, 195, null), calls],
      [range(196, 4, 196, null), calls],
      [range(197, 4, 197, null), calls],
    ],
    functions: [
      [range(189, 53, 198, null), calls, { line: 189, column: 2 }], // deleteEvent
      [range(200, 77, 225, null), 0, { line: 200, column: 2 }], // submitMonthlyReport
    ],
  });
/** git diff -U0 of the two whole-check deletions, as git prints it. */
const wholeCheckDeletionsDiff = [
  `diff --git a/${poolActionsPath} b/${poolActionsPath}`,
  "index 09fdbb8..9f4270c 100644",
  `--- a/${poolActionsPath}`,
  `+++ b/${poolActionsPath}`,
  "@@ -18 +17,0 @@ export const createPoolAction = serverAction(async (input: CreatePoolInput) => {",
  "-  await requireAdmin();",
  `diff --git a/${facadePath} b/${facadePath}`,
  "index cab6531..b24dcfb 100644",
  `--- a/${facadePath}`,
  `+++ b/${facadePath}`,
  "@@ -191,3 +190,0 @@ export const TimesheetFacade = {",
  "-    if (!event || event.userId !== userId || event.deleted) {",
  '-      throw new UserError("Eintrag nicht gefunden.");',
  "-    }",
].join("\n");

// A changed signature line, with one test that only imports the two files.
// The parameters swap places; both are strings, so it still compiles, but
// every caller now passes them the wrong way round. Below are the code as on
// test/infrastructure and the ranges Vitest reported after the change. The
// two functions were never called; the statements around them ran when the
// test imported the files.
// 7. deleteVertretungAction (line 264):
//    `async (childId: string, date: string) => {` became
//    `async (date: string, childId: string) => {`.
const childActionsPath = "src/features/children/actions.ts";
const vertretungAction = {
  firstLine: 263,
  text: [
    "export const deleteVertretungAction = serverAction(",
    "  async (childId: string, date: string) => {",
    "    await requireAdmin();",
    "    await ChildrenFacade.deleteVertretung(childId, date);",
    "    revalidatePath(ROUTE);",
    "    return { success: true as const };",
    "  },",
    ");",
  ],
  changed: {
    "  async (childId: string, date: string) => {":
      "  async (date: string, childId: string) => {",
  },
};
const childActionsCoverage = (path, calls = 0) =>
  rangeCoverage(path, {
    statements: [
      [range(263, 38, 270, null), 1], // serverAction(async (...) => { ... })
      [range(265, 4, 265, null), calls],
      [range(266, 4, 266, null), calls],
      [range(267, 4, 267, null), calls],
      [range(268, 4, 268, null), calls],
    ],
    // async (date, childId) => { ... }: starts at column 2, body at 43.
    functions: [[range(264, 43, 269, null), calls, { line: 264, column: 2 }]],
  });
// 8. TimesheetFacade.deleteEvent (line 189):
//    `async deleteEvent(userId: string, eventId: string) {` became
//    `async deleteEvent(eventId: string, userId: string) {`.
const deleteEventSignature = {
  ...deleteEventMethod,
  changed: {
    "  async deleteEvent(userId: string, eventId: string) {":
      "  async deleteEvent(eventId: string, userId: string) {",
  },
};
const facadeSignatureCoverage = (path, calls = 0) =>
  rangeCoverage(path, {
    statements: [
      [range(56, 31, 243, null), 1], // TimesheetFacade = { ... }
      [range(190, 18, 190, null), calls],
      [range(191, 4, 193, null), calls], // if (...) { throw ... }
      [range(192, 6, 192, null), calls],
      [range(194, 19, 198, null), calls],
      [range(199, 4, 199, null), calls],
      [range(200, 4, 200, null), calls],
    ],
    functions: [
      [range(189, 53, 201, null), calls, { line: 189, column: 2 }], // deleteEvent
    ],
    branches: [
      [range(191, 4, 193, null), [0, calls]],
      [range(191, 8, 191, 58), [calls, calls, calls]],
    ],
  });
/** git diff -U0 of the two signature changes, as git prints it. */
const signatureChangesDiff = [
  `diff --git a/${childActionsPath} b/${childActionsPath}`,
  "index 3f1c2a0..8d9e4b1 100644",
  `--- a/${childActionsPath}`,
  `+++ b/${childActionsPath}`,
  "@@ -264 +264 @@ export const deleteVertretungAction = serverAction(",
  "-  async (childId: string, date: string) => {",
  "+  async (date: string, childId: string) => {",
  `diff --git a/${facadePath} b/${facadePath}`,
  "index cab6531..5e7f0c2 100644",
  `--- a/${facadePath}`,
  `+++ b/${facadePath}`,
  "@@ -189 +189 @@ export const TimesheetFacade = {",
  "-  async deleteEvent(userId: string, eventId: string) {",
  "+  async deleteEvent(eventId: string, userId: string) {",
].join("\n");

// The final review's demo: the month lock deleted from, or commented out in,
// TimesheetFacade.deleteEvent, where the only test passes the id of an entry
// that does not exist. The method throws "Eintrag nicht gefunden." at its
// first check, so no test gets as far as the month lock. Below are the ranges
// Vitest reported after each change.
// 9. Lines 194-199 (the month lookup and `assertMonthNotLocked(report);`)
//    deleted: a Schulbegleiter could delete entries of a month already handed
//    over. The gate counted only deleteEvent, which ran: `PASSED: 1/1`.
const monthLockLines = deleteEventMethod.text.slice(5, 11);
/**
 * `pastCheck`: a second test deletes the caller's own entry, so a test got
 * past the first check.
 */
const monthLockDeletedCoverage = (path, { pastCheck = false } = {}) =>
  rangeCoverage(path, {
    statements: [
      [range(56, 31, 237, null), 1], // TimesheetFacade = { ... }
      [range(190, 18, 190, null), pastCheck ? 2 : 1],
      [range(191, 4, 193, null), pastCheck ? 2 : 1], // if (...) { throw ... }
      [range(192, 6, 192, null), 1],
      [range(194, 4, 194, null), pastCheck ? 1 : 0], // await deleteEventById(...);
      [range(198, 19, 198, null), 0], // submitMonthlyReport: never called
    ],
    functions: [
      [range(189, 53, 195, null), pastCheck ? 2 : 1, { line: 189, column: 2 }],
      [range(197, 77, 222, null), 0, { line: 197, column: 2 }],
    ],
    branches: [
      [range(191, 4, 193, null), pastCheck ? [1, 1] : [1, 0]],
      [range(191, 8, 191, 58), pastCheck ? [2, 1, 1] : [1, 0, 0]],
    ],
  });
/** git diff -U0 of the deleted month lock, as git prints it. */
const monthLockDeletedDiff = [
  `diff --git a/${facadePath} b/${facadePath}`,
  "index cab6531..8f805bb 100644",
  `--- a/${facadePath}`,
  `+++ b/${facadePath}`,
  "@@ -194,6 +193,0 @@ export const TimesheetFacade = {",
  ...monthLockLines.map((line) => `-${line}`),
].join("\n");
// 10. The same six lines commented out (`// ` in front of each), a debugging
//     leftover. Again the gate counted only deleteEvent: `PASSED: 1/1`.
const commentOut = (line) => line.replace(/^ {4}/, "    // ");
const monthLockCommentedCoverage = (path) =>
  rangeCoverage(path, {
    statements: [
      [range(56, 31, 243, null), 1], // TimesheetFacade = { ... }
      [range(190, 18, 190, null), 1],
      [range(191, 4, 193, null), 1], // if (...) { throw ... }
      [range(192, 6, 192, null), 1],
      [range(200, 4, 200, null), 0], // await deleteEventById(...);
    ],
    functions: [[range(189, 53, 201, null), 1, { line: 189, column: 2 }]],
    branches: [
      [range(191, 4, 193, null), [1, 0]],
      [range(191, 8, 191, 58), [1, 0, 0]],
    ],
  });
const monthLockCommentedText = atRealLines({
  ...deleteEventMethod,
  text: deleteEventMethod.text.map((line) =>
    monthLockLines.includes(line) ? commentOut(line) : line,
  ),
});
/** git diff -U0 of the commented-out month lock, as git prints it. */
const monthLockCommentedDiff = [
  `diff --git a/${facadePath} b/${facadePath}`,
  "index cab6531..0b7e1f2 100644",
  `--- a/${facadePath}`,
  `+++ b/${facadePath}`,
  "@@ -194,6 +194,6 @@ export const TimesheetFacade = {",
  ...monthLockLines.map((line) => `-${line}`),
  ...monthLockLines.map((line) => `+${commentOut(line)}`),
].join("\n");

// A well-tested change, which must still pass: in src/lib/xlsx/xml.ts,
// columnName's parameter renamed, a comment and a constant added. Its tests
// run every line. Below are the changed lines and the ranges Vitest reported.
const xmlPath = "src/lib/xlsx/xml.ts";
const columnNameChange = new Map([
  [70, "export function columnName(index: number): string {"],
  [71, "  // Bijective base 26: there is no zero digit, Z is followed by AA."],
  [72, "  const base = 26;"],
  [
    74,
    "  for (let rest = index; rest > 0; rest = Math.floor((rest - 1) / base)) {",
  ],
  [75, "    name = String.fromCharCode(65 + ((rest - 1) % base)) + name;"],
]);
const columnNameText = atRealLines({
  firstLine: 70,
  text: [
    columnNameChange.get(70),
    columnNameChange.get(71),
    columnNameChange.get(72),
    '  let name = "";',
    columnNameChange.get(74),
    columnNameChange.get(75),
    "  }",
    "  return name;",
    "}",
  ],
});
const columnNameCoverage = (path) =>
  rangeCoverage(path, {
    statements: [
      [range(72, 15, 72, null), 297], // const base = 26;
      [range(73, 13, 73, null), 297], // let name = "";
      [range(74, 2, 76, null), 297], // for (...) { ... }
      [range(74, 18, 74, 23), 297], // let rest = index
      [range(75, 4, 75, null), 317],
      [range(77, 2, 77, null), 297], // return name;
    ],
    functions: [[range(70, 50, 78, null), 297, { line: 70, column: 16 }]],
  });

// The delta review's demos, each with the ranges Vitest reported for it (a
// real coverage run in a throwaway clone). In each, the place sits at the end
// of a block, or right before a nested function, where the gate used to take
// a statement that a test can run without reaching the place.
// 11. The column guard of assertCellPosition (src/lib/xlsx/xml.ts:87-89)
//     deleted, or commented out. The only test calls assertCellPosition(0, 1),
//     which throws at the row guard, so no test got as far as the column
//     guard. The gate before took the row guard, which ran: `PASSED: 1/1`.
const assertCellPositionFn = {
  firstLine: 83,
  text: [
    "export function assertCellPosition(row: number, column: number): void {",
    "  if (!Number.isInteger(row) || row < 1 || row > MAX_ROWS) {",
    "    throw new RangeError(`Invalid row ${row}: must be 1–${MAX_ROWS}.`);",
    "  }",
    "  if (!Number.isInteger(column) || column < 1 || column > MAX_COLUMNS) {",
    "    throw new RangeError(`Invalid column ${column}: must be 1–${MAX_COLUMNS}.`);",
    "  }",
    "}",
  ],
};
const columnGuard = assertCellPositionFn.text.slice(4, 7);
const isColumnGuard = (index) => index >= 4 && index < 7;
const columnGuardDeleted = atRealLines({
  ...assertCellPositionFn,
  text: assertCellPositionFn.text.filter((_, index) => !isColumnGuard(index)),
});
const columnGuardCommented = atRealLines({
  ...assertCellPositionFn,
  text: assertCellPositionFn.text.map((line, index) =>
    isColumnGuard(index) ? line.replace(/^ {2}/, "  // ") : line,
  ),
});
/** `lastLine`: where the function ends; `pastRowGuard`: a test got past it. */
const assertCellPositionCoverage = ({ lastLine, pastRowGuard = false }) =>
  rangeCoverage(`/r/${xmlPath}`, {
    statements: [
      [range(84, 2, 86, null), pastRowGuard ? 2 : 1], // the row guard
      [range(85, 4, 85, null), 1], // throw new RangeError(...)
    ],
    functions: [
      [
        range(83, 70, lastLine, null),
        pastRowGuard ? 2 : 1,
        { line: 83, column: 16 },
      ],
    ],
    branches: [
      [range(84, 2, 86, null), pastRowGuard ? [1, 1] : [1, 0], "if"],
      [range(84, 6, 84, 57), pastRowGuard ? [2, 2, 1] : [1, 1, 0]],
    ],
  });
// 12. Everything after deleteEvent's first check deleted: the month lookup,
//     the month lock and the delete itself (lines 194-200), with the "not
//     found" test only. The gate before failed the smaller deletion (only the
//     month lock, demo 9) but passed this one with `PASSED: 1/1`: at the end
//     of the method it took the first check, which ran.
const afterCheckLines = deleteEventMethod.text.slice(5, 12);
const afterCheckDeletedCoverage = ({
  pastCheck = false,
  path = `/r/${facadePath}`,
} = {}) =>
  rangeCoverage(path, {
    statements: [
      [range(56, 31, 236, null), 1], // TimesheetFacade = { ... }
      [range(190, 18, 190, null), pastCheck ? 2 : 1],
      [range(191, 4, 193, null), pastCheck ? 2 : 1], // if (...) { throw ... }
      [range(192, 6, 192, null), 1],
    ],
    functions: [
      [range(189, 53, 194, null), pastCheck ? 2 : 1, { line: 189, column: 2 }],
    ],
    branches: [
      [range(191, 4, 193, null), pastCheck ? [1, 1] : [1, 0], "if"],
      [range(191, 8, 191, 58), pastCheck ? [2, 1, 1] : [1, 0, 0]],
    ],
  });
/** git diff -U0 of that deletion, as git prints it. */
const afterCheckDeletedDiff = [
  `diff --git a/${facadePath} b/${facadePath}`,
  "index cab6531..4d2e8a1 100644",
  `--- a/${facadePath}`,
  `+++ b/${facadePath}`,
  "@@ -194,7 +193,0 @@ export const TimesheetFacade = {",
  ...afterCheckLines.map((line) => `-${line}`),
].join("\n");
// 13. `throw e;` deleted from a `catch` that has a `finally`; the only test
//     saves without an error, so no test entered the catch. At the end of the
//     catch the gate before took the first statement of the `finally`, which
//     runs on every path: `PASSED: 1/1`.
const rethrowPath = "src/lib/save-under-lock.ts";
const rethrowText = code(
  "export async function saveUnderLock(",
  "  save: () => Promise<void>,",
  "  log: { error: (message: string) => void; release: () => void },",
  "): Promise<void> {",
  "  try {",
  "    await save();",
  "  } catch (e) {",
  "    log.error(String(e));",
  "  } finally {",
  "    log.release();",
  "  }",
  "}",
);
/** `failed`: a second test lets save() throw. */
const rethrowCoverage = ({ failed = false } = {}) =>
  rangeCoverage(`/r/${rethrowPath}`, {
    statements: [
      [range(5, 2, 11, null), 1], // try { ... } catch { ... } finally { ... }
      [range(6, 4, 6, null), 1],
      [range(8, 4, 8, null), failed ? 1 : 0], // log.error(String(e));
      [range(10, 4, 10, null), 1],
    ],
    functions: [[range(4, 17, 12, null), 1, { line: 1, column: 22 }]],
  });
// 14. P4: the end of a then-block that has an `else`. `audit();` deleted after
//     `if (!ready) return "not ready";`; the tests run both ways of the outer
//     `if`, never with `ready`. The gate before took the first statement of
//     the `else`, which ran.
const routeFn = {
  firstLine: 81,
  text: [
    "export function route(",
    "  isAdmin: boolean,",
    "  ready: boolean,",
    "  audit: () => void,",
    "  deny: () => string,",
    ") {",
    "  if (isAdmin) {",
    '    if (!ready) return "not ready";',
    "  } else {",
    "    return deny();",
    "  }",
    '  return "ok";',
    "}",
  ],
};
/** `ready`: a third test passes `ready`. */
const routeCoverage = ({ ready = false } = {}) =>
  rangeCoverage("/r/src/lib/route.ts", {
    statements: [
      [range(87, 2, 91, null), 2], // if (isAdmin) { ... } else { ... }
      [range(88, 4, 88, null), 1], // if (!ready) return "not ready";
      [range(88, 16, 88, null), 1],
      [range(90, 4, 90, null), 1], // return deny();
      [range(92, 2, 92, null), ready ? 1 : 0],
    ],
    functions: [[range(86, 2, 93, null), 2, { line: 81, column: 16 }]],
    branches: [
      [range(87, 2, 91, null), [1, 1], "if"],
      [range(88, 4, 88, null), ready ? [1, 1] : [1, 0], "if"],
    ],
  });
// 15. 🟠1: a comment added at the end of runAction's `try` block
//     (src/lib/run-action.ts:27). Both tests run through it (one returns the
//     data, one throws the refusal); none runs the `catch`. The gate before
//     took the catch's first statement: `FAILED: 1/2`.
const runActionPath = "src/lib/run-action.ts";
const runActionComment =
  "    // The action finished: its result says whether it succeeded.";
const runActionText = atRealLines({
  firstLine: 21,
  text: [
    "export async function runAction<T>(",
    "  pending: Promise<ActionResult<T>>,",
    "): Promise<T> {",
    "  let result: ActionResult<T>;",
    "  try {",
    "    result = await pending;",
    runActionComment,
    "  } catch (error) {",
    "    // Let Next.js redirects through, and leave stale-deployment errors to",
    "    // DeploymentUpdateNotice, which offers a reload.",
    "    unstable_rethrow(error);",
    "    if (isServerActionNotFoundError(error)) throw error;",
    "    throw new Error(GENERIC_ACTION_ERROR, { cause: error });",
    "  }",
    "  if (!result.ok) throw new Error(result.error);",
    "  return result.data;",
    "}",
  ],
});
const runActionCoverage = (path = `/r/${runActionPath}`) =>
  rangeCoverage(path, {
    statements: [
      [range(25, 2, 34, null), 2], // try { ... } catch { ... }
      [range(26, 4, 26, null), 2],
      [range(31, 4, 31, null), 0], // unstable_rethrow(error);
      [range(32, 4, 32, null), 0],
      [range(32, 44, 32, null), 0],
      [range(33, 4, 33, null), 0],
      [range(35, 2, 35, null), 2],
      [range(35, 18, 35, null), 1],
      [range(36, 2, 36, null), 1],
    ],
    functions: [[range(23, 14, 37, null), 2, { line: 21, column: 22 }]],
    branches: [
      [range(32, 4, 32, null), [0, 0], "if"],
      [range(35, 2, 35, null), [1, 1], "if"],
    ],
  });
/** git diff -U0 of that comment, as git prints it. */
const runActionCommentDiff = [
  `diff --git a/${runActionPath} b/${runActionPath}`,
  "index 5b0e7a3..c41f9d2 100644",
  `--- a/${runActionPath}`,
  `+++ b/${runActionPath}`,
  "@@ -26,0 +27 @@ export async function runAction<T>(",
  `+${runActionComment}`,
].join("\n");
// 16. 🟠2: a rendered component whose test checks that `<p>Subtitle</p>` is
//     gone (J1, the line deleted after line 17), and the same component with
//     the comment above handleSave reworded (J2, line 11). Neither test
//     clicks a button. The gate before took a statement inside the next
//     event handler (J1) or inside handleSave (J2): `FAILED: 1/2` each.
const componentPath = "src/components/review-probe.tsx";
const componentLines = [
  '"use client";',
  "",
  "export function ReviewProbe({",
  "  onDelete,",
  "  onSave,",
  "}: {",
  "  onDelete: () => void;",
  "  onSave: (n: number) => void;",
  "}) {",
  "  const n = 1;",
  "  // Saves the value that is shown.",
  "  function handleSave() {",
  "    onSave(n);",
  "  }",
  "  return (",
  "    <div>",
  "      <h1>Title</h1>",
  "      <p>Subtitle</p>",
  "      <button onClick={() => onDelete()}>Delete</button>",
  "      <button onClick={handleSave}>Save</button>",
  "    </div>",
  "  );",
  "}",
];
const subtitle = "      <p>Subtitle</p>";
/**
 * The ranges after the change: without the subtitle (J1, `deleted`) or with
 * it (J2). `saved`: a test clicked "Save".
 */
const componentCoverage = ({ deleted, saved = false }) => {
  const shift = deleted ? 0 : 1;
  return rangeCoverage(`/r/${componentPath}`, {
    statements: [
      [range(1, 0, 1, null), 1], // "use client";
      [range(10, 12, 10, null), 1], // const n = 1;
      [range(13, 4, 13, null), saved ? 1 : 0], // onSave(n);
      [range(15, 2, 20 + shift, null), 1], // return ( ... );
      [range(18 + shift, 29, 18 + shift, 41), 0], // onDelete()
    ],
    functions: [
      [range(9, 3, 22 + shift, null), 1, { line: 3, column: 16 }],
      [range(12, 24, 14, null), saved ? 1 : 0, { line: 12, column: 11 }],
      [
        range(18 + shift, 29, 18 + shift, 41),
        0,
        { line: 18 + shift, column: 14 },
      ],
    ],
  });
};

describe("parseDiff", () => {
  it("reads the added lines of a new file", () => {
    const diff = [
      "diff --git a/src/lib/new.ts b/src/lib/new.ts",
      "new file mode 100644",
      "index 0000000..1111111",
      "--- /dev/null",
      "+++ b/src/lib/new.ts",
      "@@ -0,0 +1,3 @@",
      "+export const a = 1;",
      "+",
      "+export const b = 2;",
    ].join("\n");
    expect(parseDiff(diff)).toEqual(
      new Map([
        [
          "src/lib/new.ts",
          new Map([
            [1, "export const a = 1;"],
            [2, ""],
            [3, "export const b = 2;"],
          ]),
        ],
      ]),
    );
  });

  it("numbers the lines of several hunks by the new file", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1111111..2222222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -3 +3 @@ export function a() {",
      "-  return 1;",
      "+  return 2;",
      "@@ -10,0 +11,2 @@ export function b() {",
      "+  one();",
      "+  two();",
      "@@ -20,2 +22 @@",
      "-  gone();",
      "-  gone();",
      "+  kept();",
      "@@ -30,3 +31,0 @@",
      "-  only();",
      "-  removed();",
      "-  here();",
    ].join("\n");
    expect([...parseDiff(diff).get("src/a.ts").keys()]).toEqual([
      3, 11, 12, 22,
    ]);
  });

  it("attributes a renamed file's changes to its new path", () => {
    const diff = [
      "diff --git a/src/old-name.ts b/src/new-name.ts",
      "similarity index 90%",
      "rename from src/old-name.ts",
      "rename to src/new-name.ts",
      "index 1111111..2222222 100644",
      "--- a/src/old-name.ts",
      "+++ b/src/new-name.ts",
      "@@ -5 +5 @@",
      "-old();",
      "+renamed();",
    ].join("\n");
    const changes = parseDiff(diff);
    expect([...changes.keys()]).toEqual(["src/new-name.ts"]);
    expect([...changes.get("src/new-name.ts").keys()]).toEqual([5]);
  });

  it("ignores a pure rename and a deleted file", () => {
    const diff = [
      "diff --git a/src/moved.ts b/src/lib/moved.ts",
      "similarity index 100%",
      "rename from src/moved.ts",
      "rename to src/lib/moved.ts",
      "diff --git a/src/gone.ts b/src/gone.ts",
      "deleted file mode 100644",
      "index 1111111..0000000",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-export const gone = 1;",
      "-export const alsoGone = 2;",
    ].join("\n");
    expect(parseDiff(diff).size).toBe(0);
  });

  it("does not mistake added lines starting with ++ or -- for headers", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,2 @@",
      "--- i;",
      "---- j;",
      "+++ b/src/other.ts",
      "+++i;",
      "\\ No newline at end of file",
    ].join("\n");
    expect(parseDiff(diff)).toEqual(
      new Map([
        [
          "src/a.ts",
          new Map([
            [1, "++ b/src/other.ts"],
            [2, "++i;"],
          ]),
        ],
      ]),
    );
  });

  it("reads paths with spaces and quoted non-ASCII paths", () => {
    const diff = [
      'diff --git "a/src/f\\303\\274r.ts" "b/src/f\\303\\274r.ts"',
      "--- /dev/null",
      '+++ "b/src/f\\303\\274r.ts"',
      "@@ -0,0 +1 @@",
      "+x();",
      "diff --git a/src/with space.ts b/src/with space.ts",
      "--- /dev/null",
      "+++ b/src/with space.ts\t",
      "@@ -0,0 +1 @@",
      "+y();",
    ].join("\n");
    expect([...parseDiff(diff).keys()]).toEqual([
      "src/für.ts",
      "src/with space.ts",
    ]);
  });

  it("finds nothing in an empty diff", () => {
    expect(parseDiff("").size).toBe(0);
  });

  it("reads the signature changes", () => {
    expect(parseDiff(signatureChangesDiff)).toEqual(
      new Map([
        [
          childActionsPath,
          new Map([[264, "  async (date: string, childId: string) => {"]]),
        ],
        [
          facadePath,
          new Map([
            [189, "  async deleteEvent(eventId: string, userId: string) {"],
          ]),
        ],
      ]),
    );
    expect(parseDeletions(signatureChangesDiff).size).toBe(0);
  });
});

describe("parseDeletions", () => {
  it("finds where a hunk removes more lines than it adds", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1111111..2222222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -3 +3 @@ export function a() {",
      "-  return 1;",
      "+  return 2;",
      "@@ -10,0 +11,2 @@ export function b() {",
      "+  one();",
      "+  two();",
      "@@ -20,2 +22 @@",
      "-  gone();",
      "-  gone();",
      "+  kept();",
      "@@ -30,3 +31,0 @@",
      "-  only();",
      "-  removed();",
      "-  here();",
    ].join("\n");
    // Two lines became one at line 22; three were removed after line 31.
    expect(parseDeletions(diff)).toEqual(new Map([["src/a.ts", [22, 31]]]));
  });

  it("reads the review's demo deletions", () => {
    expect(parseDeletions(demoDeletionsDiff)).toEqual(
      new Map([
        [billingPath, [79]],
        [signPath, [206]],
      ]),
    );
    // No line was added, so without the deletions nothing would count.
    expect(parseDiff(demoDeletionsDiff).size).toBe(0);
  });

  it("reads the whole-check deletions", () => {
    expect(parseDeletions(wholeCheckDeletionsDiff)).toEqual(
      new Map([
        [poolActionsPath, [17]],
        [facadePath, [190]],
      ]),
    );
    expect(parseDiff(wholeCheckDeletionsDiff).size).toBe(0);
  });

  it("finds deletions between context lines (-U1 and up)", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,8 +1,6 @@",
      " a();",
      "-b();",
      "-c();",
      "+x();",
      " d();",
      "-e();",
      " f();",
      " g();",
      "-h();",
      "+y();",
    ].join("\n");
    // b and c became x (line 2); e was removed after d (line 3); h became y.
    expect(parseDeletions(diff)).toEqual(new Map([["src/a.ts", [2, 3]]]));
    const withoutReplacement = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,5 +1,2 @@",
      " a();",
      "-b();",
      "-c();",
      " d();",
      "-e();",
    ].join("\n");
    expect(parseDeletions(withoutReplacement)).toEqual(
      new Map([["src/a.ts", [1, 2]]]),
    );
  });

  it("ignores a deleted file and puts a deletion at the top at line 0", () => {
    const diff = [
      "diff --git a/src/gone.ts b/src/gone.ts",
      "deleted file mode 100644",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-export const gone = 1;",
      "-export const alsoGone = 2;",
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +0,0 @@",
      '-import { x } from "./x";',
      "-",
    ].join("\n");
    expect(parseDeletions(diff)).toEqual(new Map([["src/a.ts", [0]]]));
  });

  it("finds nothing in an empty diff", () => {
    expect(parseDeletions("").size).toBe(0);
  });

  it("skips the no-newline marker inside a hunk", () => {
    // The last line of a file without a final newline, replaced.
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -3 +3 @@",
      "-old();",
      "\\ No newline at end of file",
      "+updated();",
      "\\ No newline at end of file",
    ].join("\n");
    expect(parseDiff(diff)).toEqual(
      new Map([["src/a.ts", new Map([[3, "updated();"]])]]),
    );
    expect(parseDeletions(diff).size).toBe(0);
  });
});

describe("scope", () => {
  const inScope = createScopeMatcher();

  it.each([
    "src/lib/dates.ts",
    "src/features/children/components/child-form.tsx",
    "src/app/api/health/route.ts",
    "src/app/admin/actions.ts",
    "src/app/admin/some-client-part.tsx",
    "scripts/seed.ts",
    "scripts/check-admin-page-guards.mjs",
    ".claude/hooks/dependency-guard.mjs",
  ])("includes %s", (path) => {
    expect(inScope(path)).toBe(true);
  });

  it.each([
    "README.md",
    "docs/admin/kinder.mdx",
    "prisma/schema.prisma",
    "src/app/globals.css",
    "tests/setup.ts",
    "vitest.config.mts",
    "src/generated/prisma/index.js",
    "src/types/globals.d.ts",
    "src/lib/dates.test.ts",
    "src/components/thing.test.tsx",
    "scripts/check-changed-coverage.test.mjs",
    "src/app/page.tsx",
    "src/app/admin/children/page.tsx",
    "src/app/admin/layout.tsx",
    "src/app/(auth)/login/loading.tsx",
    "src/app/admin/error.tsx",
    "src/app/not-found.tsx",
    "src/app/admin/template.tsx",
    "src/app/@modal/default.tsx",
  ])("excludes %s", (path) => {
    expect(inScope(path)).toBe(false);
  });

  // Vitest's coverage provider matches include/exclude with picomatch
  // (dot: true). The gate has no dependencies, so it has its own matcher;
  // it must agree with picomatch on every file in the repository.
  it("agrees with Vitest's picomatch on every tracked file", () => {
    const requireFromVitest = createRequire(
      createRequire(import.meta.url).resolve("vitest/package.json"),
    );
    const picomatch = requireFromVitest("picomatch");
    const isExcluded = picomatch(coverageExclude, { dot: true });
    const isIncluded = picomatch(coverageInclude, {
      dot: true,
      ignore: coverageExclude,
    });
    const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const samples = [
      ...tracked,
      "src/generated/prisma/runtime/library.js",
      "src/app/x/page.ts",
      "src/app/x/pages.tsx",
      "src/.hidden/file.ts",
      ".claude/hooks/nested/hook.ts",
      ".claude/settings.json",
      "src/types.d.mts",
    ];
    const disagreements = samples.filter(
      (path) => inScope(path) !== (isIncluded(path) && !isExcluded(path)),
    );
    expect(disagreements).toEqual([]);
    expect(tracked.filter(inScope).length).toBeGreaterThan(100);
  });

  it("converts globs", () => {
    expect(globToRegExp("src/**").test("src/a/b.ts")).toBe(true);
    expect(globToRegExp("**/*.d.{ts,mts}").test("a.d.mts")).toBe(true);
    expect(globToRegExp("a/{b,{c,d}}.ts").test("a/d.ts")).toBe(true);
    expect(globToRegExp("a/?.ts").test("a/xy.ts")).toBe(false);
    expect(globToRegExp("a.(b)+.ts").test("a.(b)+.ts")).toBe(true);
    expect(() => globToRegExp("a/{b.ts")).toThrow(/Unbalanced/);
  });
});

describe("changedStatements", () => {
  it("counts the statements on the changed lines", () => {
    const coverage = fileCoverage("/r/src/a.ts", [
      [1, 1],
      [2, 0],
      [3, 4],
      [4, 0],
      [4, 0],
    ]);
    expect(changedStatements(coverage, lines(2, 3, 4, 9))).toEqual({
      total: 4,
      covered: 1,
      uncoveredLines: [2, 4],
      uncoveredDeletions: [],
    });
  });

  it("counts a file missing from the report as fully uncovered", () => {
    const added = new Map([
      [1, "// A comment"],
      [2, "/**"],
      [3, " * Docs"],
      [4, " */"],
      [5, ""],
      [6, "export function f() {"],
      [7, "  return 1;"],
      [8, "}"],
    ]);
    expect(changedStatements(undefined, added)).toEqual({
      total: 3,
      covered: 0,
      uncoveredLines: [6, 7, 8],
      uncoveredDeletions: [],
    });
  });

  it("counts a multi-line statement when only an inner line changed", () => {
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(10, 2, 14, null), 0],
        [range(20, 2, 24, 4), 3],
      ],
    });
    expect(changedStatements(coverage, lines(12, 22, 23))).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [12],
      uncoveredDeletions: [],
    });
  });

  it("counts only the innermost statement around a changed line", () => {
    // An untested callback inside a statement that ran when the module loaded.
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(1, 0, 9, null), 1], // export const handler = wrap(() => {
        [range(3, 4, 5, 6), 0], //     return db.find({ ... });
      ],
    });
    expect(changedStatements(coverage, lines(4))).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [4],
      uncoveredDeletions: [],
    });
    // A line that only the outer statement spans counts the outer one.
    expect(changedStatements(coverage, lines(7))).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts every innermost statement on a line with several", () => {
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(1, 0, 3, null), 1],
        [range(3, 2, 3, 15), 0],
        [range(3, 20, 3, 30), 1],
      ],
    });
    expect(changedStatements(coverage, lines(3))).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [3],
      uncoveredDeletions: [],
    });
  });

  it("reads a null end column as the end of the line", () => {
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(1, 0, 3, null), 1],
        [range(2, 4, 3, 10), 0], // inside the first one
      ],
    });
    expect(changedStatements(coverage, lines(3))).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [3],
      uncoveredDeletions: [],
    });
  });

  it("counts a branch around a changed line as covered only if every path ran", () => {
    const branchOn = (hits) =>
      rangeCoverage("/r/src/a.tsx", {
        statements: [[range(1, 2, 9, null), 1]],
        branches: [[range(4, 6, 8, null), hits]],
      });
    expect(changedStatements(branchOn([2, 0]), lines(4))).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [4],
      uncoveredDeletions: [],
    });
    expect(changedStatements(branchOn([2, 1]), lines(4))).toEqual({
      total: 2,
      covered: 2,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
    // A branch that does not span the changed line does not count.
    expect(changedStatements(branchOn([0, 0]), lines(2))).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts each statement and branch once, however many lines changed", () => {
    const coverage = rangeCoverage("/r/src/a.tsx", {
      statements: [[range(1, 2, 9, null), 0]],
      branches: [[range(2, 6, 8, null), [0, 0]]],
    });
    expect(changedStatements(coverage, lines(1, 2, 3, 4, 5, 9))).toEqual({
      total: 2,
      covered: 0,
      uncoveredLines: [1, 2, 3, 4, 5, 9],
      uncoveredDeletions: [],
    });
  });

  it("counts the review's demo edits inside a query and a JSX tree", () => {
    expect(changedStatements(servicesCoverage, lines(65))).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [65],
      uncoveredDeletions: [],
    });
    // The JSX statement around line 390 and both branches spanning it.
    expect(changedStatements(tabDayCoverage(), lines(390))).toEqual({
      total: 3,
      covered: 0,
      uncoveredLines: [390],
      uncoveredDeletions: [],
    });
    // Rendered, but never with canCancel true: the branch is not covered.
    expect(
      changedStatements(
        tabDayCoverage({ render: 4, outer: [4, 4], canCancel: [4, 0] }),
        lines(390),
      ),
    ).toEqual({
      total: 3,
      covered: 2,
      uncoveredLines: [390],
      uncoveredDeletions: [],
    });
  });

  /** A query on lines 10-14 inside a function. */
  const queryText = code(
    "export const a = 1;",
    "export async function find() {",
    ...Array(7).fill(""),
    "  return db.find({",
    "    where: { a },",
    "    take: 1,",
    "    skip: 0,",
    "  });",
    "}",
  );

  it("counts the statement around lines deleted inside it", () => {
    const statementOn = (hits) =>
      rangeCoverage("/r/src/a.ts", {
        statements: [
          [range(1, 0, 1, null), 1],
          [range(10, 2, 14, null), hits],
        ],
      });
    expect(
      changedStatements(statementOn(0), new Map(), [12], queryText),
    ).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [12],
    });
    expect(
      changedStatements(statementOn(3), new Map(), [12], queryText),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts the review's demo deletions inside two queries", () => {
    expect(
      changedStatements(
        billingCoverage(`/r/${billingPath}`),
        new Map(),
        [79],
        atRealLines(billingQuery, [billingQuery.deletedLine]),
      ),
    ).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [79],
    });
    expect(
      changedStatements(
        signCoverage(`/r/${signPath}`),
        new Map(),
        [206],
        atRealLines(signQuery, [signQuery.deletedLine]),
      ),
    ).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [206],
    });
  });

  it("passes a deletion inside a statement that ran", () => {
    expect(
      changedStatements(
        billingCoverage(`/r/${billingPath}`, 2),
        new Map(),
        [79],
        atRealLines(billingQuery, [billingQuery.deletedLine]),
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts the innermost statement and every branch around a deletion", () => {
    const coverage = rangeCoverage("/r/src/a.tsx", {
      statements: [
        [range(1, 0, 20, null), 1], // export const handler = wrap(() => {
        [range(5, 4, 9, 6), 0], //     return db.find({ ... });
      ],
      branches: [[range(4, 4, 10, null), [1, 0]]], // if (...) { ... }
    });
    const text = code(
      "export const handler = wrap(() => {",
      "  const a = load();",
      "  const b = a.b;",
      "  if (b) {",
      "    return db.find({",
      "      where: { a },",
      "      take: 1,",
      "      skip: 0,",
      "    });",
      "  }",
      ...Array(9).fill(""),
      "});",
    );
    // Inside the inner statement: it and the branch count, the outer does not.
    expect(changedStatements(coverage, new Map(), [6], text)).toEqual({
      total: 2,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [6],
    });
    // Only the outer statement spans lines 15 and 16. The place comes after
    // the inner statement, the last one before it in that block. That never
    // ran, so no test reached the place: it counts too.
    expect(changedStatements(coverage, new Map(), [15], text)).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [15],
    });
  });

  it("counts the function around a whole check deleted from an action or a facade method", () => {
    // Only the statement around the function (`serverAction(...)`, the facade
    // object) spans the place besides the function. It ran on import; the
    // function never ran. Nor did the statement right after the place, which
    // a test had to reach: `PoolsFacade.create(input)` and the month lookup.
    expect(
      changedStatements(
        poolActionsCoverage(`/r/${poolActionsPath}`),
        new Map(),
        [17],
        atRealLines(poolAction, poolAction.deletedLines),
      ),
    ).toEqual({
      total: 2,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [17],
    });
    expect(
      changedStatements(
        facadeCoverage(`/r/${facadePath}`),
        new Map(),
        [190],
        atRealLines(deleteEventMethod, deleteEventMethod.deletedLines),
      ),
    ).toEqual({
      total: 2,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [190],
    });
  });

  it("passes a whole-check deletion once a test called the function (a known limit)", () => {
    // The gate cannot tell whether that test checks the deleted rule.
    expect(
      changedStatements(
        poolActionsCoverage(`/r/${poolActionsPath}`, 1),
        new Map(),
        [17],
        atRealLines(poolAction, poolAction.deletedLines),
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
    expect(
      changedStatements(
        facadeCoverage(`/r/${facadePath}`, 3),
        new Map(),
        [190],
        atRealLines(deleteEventMethod, deleteEventMethod.deletedLines),
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts the innermost statement or function around a deletion", () => {
    // export const handler = wrap(async () => {   <- ran on import
    //   ...                                        <- the function: never ran
    //   return db.find({ ... });                   <- lines 5-9
    // });
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(1, 0, 20, null), 1],
        [range(5, 4, 9, 6), 0],
        [range(12, 4, 12, null), 0],
      ],
      functions: [[range(1, 40, 20, 1), 0]],
    });
    const text = code(
      "export const handler = wrap(async () => {",
      "  const a = 1;",
      "  const b = 2;",
      "  // the query",
      "  await db.find({",
      "    where: { a },",
      "    take: 1,",
      "    skip: b,",
      "  });",
      ...Array(2).fill(""),
      "  log(a);",
      ...Array(7).fill(""),
      "});",
    );
    // Inside the query: the query counts, not the function around it.
    expect(changedStatements(coverage, new Map(), [6], text)).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [6],
    });
    // Between two statements of the function: the function counts, not the
    // statement around it, and the statement after the place (line 12),
    // which never ran either.
    expect(changedStatements(coverage, new Map(), [10], text)).toEqual({
      total: 2,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [10],
    });
    // All three places: the query, the function and the statement on line 12
    // (after line 10; the last one before line 14), each once.
    expect(changedStatements(coverage, new Map(), [6, 10, 14], text)).toEqual({
      total: 3,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [6, 10, 14],
    });
  });

  it("counts the function around a deletion directly in a function declaration", () => {
    // export async function f() {   <- no statement around the body
    //   a();                         <- line 4
    //   b({ ... });                  <- lines 5-6
    //   (deleted line)
    //   c();                         <- line 7
    // }
    const declaration = (calls) =>
      rangeCoverage("/r/src/a.ts", {
        statements: [
          [range(4, 2, 4, null), calls],
          [range(5, 2, 6, 4), calls],
          [range(7, 2, 7, null), calls],
        ],
        functions: [[range(3, 28, 8, null), calls]],
      });
    const text = code(
      "// A function declaration.",
      "",
      "export async function f() {",
      "  a();",
      "  b({",
      "  });",
      "  c();",
      "}",
    );
    // The function and `c();`, the statement after the place: neither ran.
    expect(changedStatements(declaration(0), new Map(), [6], text)).toEqual({
      total: 2,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [6],
    });
    // `c();` ran, so a test reached the place: only the function counts.
    expect(changedStatements(declaration(2), new Map(), [6], text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("does not count a deletion that no statement or function spans (a known limit)", () => {
    // Whole statements deleted at the top level of a file: the statement and
    // the function ending on line 2 and the statement starting on line 3 do
    // not span the places in between.
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(1, 2, 2, null), 0],
        [range(3, 2, 4, 3), 0],
      ],
      functions: [[range(1, 20, 2, 1), 0]],
    });
    const text = code(
      "export const f = () => {",
      "};",
      "export const g = [",
      "];",
    );
    expect(changedStatements(coverage, new Map(), [0, 2, 4], text)).toEqual({
      total: 0,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
    // The same at the end of a file without a final newline.
    expect(changedStatements(coverage, new Map(), [4], text.trimEnd())).toEqual(
      {
        total: 0,
        covered: 0,
        uncoveredLines: [],
        uncoveredDeletions: [],
      },
    );
  });

  it("counts the function around a changed signature line of an action or a facade method", () => {
    // Only the statement around the function (`serverAction(...)`, the facade
    // object) spans the line besides the function. It ran on import; the
    // function never ran.
    expect(
      changedStatements(
        childActionsCoverage(`/r/${childActionsPath}`),
        lines(264),
      ),
    ).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [264],
      uncoveredDeletions: [],
    });
    expect(
      changedStatements(
        facadeSignatureCoverage(`/r/${facadePath}`),
        lines(189),
      ),
    ).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [189],
      uncoveredDeletions: [],
    });
  });

  it("passes a changed signature line once a test called the function", () => {
    expect(
      changedStatements(
        childActionsCoverage(`/r/${childActionsPath}`, 1),
        lines(264),
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
    expect(
      changedStatements(
        facadeSignatureCoverage(`/r/${facadePath}`, 2),
        lines(189),
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts the innermost statement or function around a changed line", () => {
    // export const save = wrap(async (     <- line 1, ran on import
    //   userId: string,                    <- line 2: the signature
    //   input: Input,
    // ) => {                               <- the body, lines 4-12
    //   // a comment                       <- line 5
    //   return db.save({ ... });           <- lines 6-9
    // });
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(1, 0, 12, null), 1],
        [range(6, 2, 9, 4), 0],
      ],
      functions: [[range(4, 5, 12, 1), 0, { line: 1, column: 25 }]],
    });
    const text = code(
      "export const save = wrap(async (",
      "  userId: string,",
      "  input: Input,",
      ") => {",
      "  // a comment",
      "  return db.save({",
      "    userId,",
      "    input,",
      "  });",
      ...Array(2).fill(""),
      "});",
    );
    // Inside the query: the query counts, not the function around it.
    expect(changedStatements(coverage, lines(7), [], text)).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [7],
      uncoveredDeletions: [],
    });
    // A parameter line and a comment in the body: the function counts, not
    // the statement around it. The comment sits between statements, so the
    // query after it counts too: a test had to reach it, and none did.
    const signatureAndComment = new Map([
      [2, "  userId: string,"],
      [5, "  // a comment"],
    ]);
    expect(changedStatements(coverage, signatureAndComment, [], text)).toEqual({
      total: 2,
      covered: 0,
      uncoveredLines: [2, 5],
      uncoveredDeletions: [],
    });
    // The parameter line alone: a test that called the function got there.
    expect(
      changedStatements(
        coverage,
        new Map([[2, "  userId: string,"]]),
        [],
        text,
      ),
    ).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [2],
      uncoveredDeletions: [],
    });
    // Line 1 holds the start of the function: it counts, once with the rest.
    expect(changedStatements(coverage, lines(1, 2, 7), [], text)).toEqual({
      total: 2,
      covered: 0,
      uncoveredLines: [1, 2, 7],
      uncoveredDeletions: [],
    });
  });

  it("counts the statement around a changed line outside every function", () => {
    // The line before the function starts (`export const save = wrap(`):
    // only the statement spans it.
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [[range(1, 19, 8, null), 1]],
      functions: [[range(2, 30, 7, 3), 0, { line: 2, column: 2 }]],
    });
    expect(changedStatements(coverage, lines(1))).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts a statement once for a changed line and a deletion inside it", () => {
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [[range(10, 2, 14, null), 0]],
    });
    expect(changedStatements(coverage, lines(11), [12, 12], queryText)).toEqual(
      {
        total: 1,
        covered: 0,
        uncoveredLines: [11],
        uncoveredDeletions: [12],
      },
    );
  });

  it("counts every deletion in a file missing from the report", () => {
    expect(changedStatements(undefined, lines(2), [5, 3, 5])).toEqual({
      total: 3,
      covered: 0,
      uncoveredLines: [2],
      uncoveredDeletions: [3, 5],
    });
  });

  it("fails a check deleted after an early return that every test took", () => {
    // The final review's demo. deleteEvent ran, so it counts as covered. But
    // the statement after the deleted month lock never ran: every test
    // stopped at the first check, so none reached the place.
    expect(
      changedStatements(
        monthLockDeletedCoverage(`/r/${facadePath}`),
        new Map(),
        [193],
        atRealLines(deleteEventMethod, monthLockLines),
      ),
    ).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [193],
    });
  });

  it("passes the same deletion once a test got past the early return", () => {
    // The statement after the place ran, so it is not counted: only
    // deleteEvent counts, as before.
    expect(
      changedStatements(
        monthLockDeletedCoverage(`/r/${facadePath}`, { pastCheck: true }),
        new Map(),
        [193],
        atRealLines(deleteEventMethod, monthLockLines),
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("fails a check commented out after an early return that every test took", () => {
    const commented = new Map(
      monthLockLines.map((line, index) => [194 + index, commentOut(line)]),
    );
    expect(
      changedStatements(
        monthLockCommentedCoverage(`/r/${facadePath}`),
        commented,
        [],
        monthLockCommentedText,
      ),
    ).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [194, 195, 196, 197, 198, 199],
      uncoveredDeletions: [],
    });
  });

  it("passes a well-tested change: a renamed parameter, a comment, a new statement", () => {
    // The function, the new constant, the loop's start value and the loop
    // body. The comment's next statement ran, so it adds nothing.
    expect(
      changedStatements(
        columnNameCoverage(`/r/${xmlPath}`),
        columnNameChange,
        [],
        columnNameText,
      ),
    ).toEqual({
      total: 4,
      covered: 4,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts the statement a test had to reach for code that no statement spans", () => {
    //   async load(userId: string) {             <- line 10, the body from here
    //     const user = await findUser(userId);   <- line 11
    //     if (!user) throw new UserError("…");   <- line 12
    //     const {                                <- line 13: no statement
    //       plan,                                <- line 14: no statement
    //     } = await loadPlan(user.id);           <- line 15, from `await`
    //     return plan;                           <- line 16
    //   },                                       <- line 17
    // pastCheck: one of the two tests found a user; otherwise both stopped at
    // the throw on line 12.
    const load = (pastCheck) =>
      rangeCoverage("/r/src/a.ts", {
        statements: [
          [range(11, 17, 11, null), 2],
          [range(12, 4, 12, 40), 2],
          [range(12, 15, 12, 40), pastCheck ? 1 : 2],
          [range(15, 8, 15, null), pastCheck ? 1 : 0],
          [range(16, 4, 16, null), pastCheck ? 1 : 0],
        ],
        functions: [[range(10, 30, 17, 3), 2, { line: 10, column: 2 }]],
      });
    const text = atRealLines({
      firstLine: 10,
      before: "export const Loader = {",
      text: [
        "  async load(userId: string) {",
        "    const user = await findUser(userId);",
        '    if (!user) throw new UserError("…");',
        "    const {",
        "      plan,",
        "    } = await loadPlan(user.id);",
        "    return plan;",
        "  },",
      ],
      after: "};",
    });
    const pattern = new Map([
      [13, "    const {"],
      [14, "      plan,"],
    ]);
    expect(changedStatements(load(false), pattern, [], text)).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [13, 14],
      uncoveredDeletions: [],
    });
    expect(changedStatements(load(true), pattern, [], text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
    // The closing brace: the last statement before it never ran.
    expect(
      changedStatements(load(false), new Map([[17, "  },"]]), [], text),
    ).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [17],
      uncoveredDeletions: [],
    });
    // The signature: a test that called the function got there.
    expect(
      changedStatements(
        load(false),
        new Map([[10, "  async load(userId: string) {"]]),
        [],
        text,
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts the last statement before a place at the end of a block", () => {
    // function f() {          <- line 1, the body from here
    //   a();                  <- line 2
    //   if (done) return;     <- line 3
    //   b();                  <- line 4
    //   (deleted line)
    // }                       <- line 5
    // function g() { c(); }   <- line 6: never called, not inside f
    const coverage = (bRan) =>
      rangeCoverage("/r/src/a.ts", {
        statements: [
          [range(2, 2, 2, null), 1],
          [range(3, 2, 3, 19), 1],
          [range(3, 12, 3, 19), bRan ? 0 : 1],
          [range(4, 2, 4, null), bRan ? 1 : 0],
          [range(6, 15, 6, 19), 0],
        ],
        functions: [
          [range(1, 13, 5, 1), 1, { line: 1, column: 9 }],
          [range(6, 13, 6, 21), 0, { line: 6, column: 9 }],
        ],
      });
    const text = code(
      "function f() {",
      "  a();",
      "  if (done) return;",
      "  b();",
      "}",
      "function g() { c(); }",
    );
    expect(changedStatements(coverage(false), new Map(), [4], text)).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [4],
    });
    expect(changedStatements(coverage(true), new Map(), [4], text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts the next statement in the same block for a place inside an if", () => {
    // async function f(input) {     <- line 1
    //   if (input.date) {           <- lines 2-5, both ways in tests
    //     await checkDate(input);   <- line 3: throws in every test
    //     (deleted line)
    //     await save(input);        <- line 4
    //   }
    // }
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(2, 2, 5, 3), 3],
        [range(3, 4, 3, null), 2],
        [range(4, 4, 4, null), 0],
      ],
      functions: [[range(1, 24, 6, 1), 3, { line: 1, column: 15 }]],
      branches: [[range(2, 2, 5, 3), [2, 1]]],
    });
    const text = code(
      "async function f(input) {",
      "  if (input.date) {",
      "    await checkDate(input);",
      "    await save(input);",
      "  }",
      "}",
    );
    // The if statement around the place and its branch ran; the statement
    // after the place did not.
    expect(changedStatements(coverage, new Map(), [3], text)).toEqual({
      total: 3,
      covered: 2,
      uncoveredLines: [],
      uncoveredDeletions: [3],
    });
    // The same for a comment there, though only a statement spans it.
    const commented = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(2, 2, 6, 3), 3],
        [range(3, 4, 3, null), 2],
        [range(5, 4, 5, null), 0],
      ],
      functions: [[range(1, 24, 7, 1), 3, { line: 1, column: 15 }]],
      branches: [[range(2, 2, 6, 3), [2, 1]]],
    });
    expect(
      changedStatements(
        commented,
        new Map([[4, "    // Checked above."]]),
        [],
        code(
          "async function f(input) {",
          "  if (input.date) {",
          "    await checkDate(input);",
          "    // Checked above.",
          "    await save(input);",
          "  }",
          "}",
        ),
      ),
    ).toEqual({
      total: 3,
      covered: 2,
      uncoveredLines: [4],
      uncoveredDeletions: [],
    });
  });

  it("takes the outermost of the statements on the next line", () => {
    // function f(x) {       <- line 1
    //   a();                <- line 2
    //   (deleted line)
    //   if (x) { b(); }     <- line 3: ran, never with x true
    // }
    // The if statement ran, so a test reached the place. That `b();` inside
    // it never ran does not matter here.
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(2, 2, 2, null), 1],
        [range(3, 2, 3, 17), 1],
        [range(3, 11, 3, 15), 0],
      ],
      functions: [[range(1, 14, 4, 1), 1, { line: 1, column: 9 }]],
    });
    const text = code("function f(x) {", "  a();", "  if (x) { b(); }", "}");
    expect(changedStatements(coverage, new Map(), [2], text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts only the first statement after the place", () => {
    // function f(x) {          <- line 1
    //   (deleted line)
    //   a();                   <- line 2: ran
    //   if (x) return;         <- line 3: always returned
    //   b();                   <- line 4: never ran, not next to the place
    // }
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [
        [range(2, 2, 2, null), 1],
        [range(3, 2, 3, 16), 1],
        [range(3, 9, 3, 16), 1],
        [range(4, 2, 4, null), 0],
      ],
      functions: [[range(1, 14, 5, 1), 1, { line: 1, column: 9 }]],
      branches: [[range(3, 2, 3, 16), [1, 0], "if"]],
    });
    const text = code(
      "function f(x) {",
      "  a();",
      "  if (x) return;",
      "  b();",
      "}",
    );
    expect(changedStatements(coverage, new Map(), [1], text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
    // Right before the early return: it ran, so a test reached the place,
    // however it went on. Only before the place must an `if` have let a
    // test through.
    expect(changedStatements(coverage, new Map(), [2], text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  // Changed after the delta review (🟠2): the gate counted the first
  // statement of the method below, as if control flowed from the comment into
  // it. It does not: the object literal runs when the file is loaded, and the
  // method below runs only when something calls it, which says nothing about
  // the comment. So a place between two methods counts the facade object
  // alone, whatever ran of the methods around it.
  it("counts only the facade object for a comment between two of its methods", () => {
    // export const F = {     <- lines 10-18, ran on import
    //   async a() {          <- lines 11-13, called
    //     return 1;
    //   },
    //   // a comment         <- line 14
    //   async b() {          <- lines 15-17
    //     return 2;
    //   },
    // };
    const text = atRealLines({
      firstLine: 10,
      text: [
        "export const F = {",
        "  async a() {",
        "    return 1;",
        "  },",
        "  // a comment",
        "  async b() {",
        "    return 2;",
        "  },",
        "};",
      ],
    });
    const facade = (bCalls) =>
      rangeCoverage("/r/src/a.ts", {
        statements: [
          [range(10, 17, 18, 1), 1],
          [range(12, 4, 12, null), 1],
          [range(16, 4, 16, null), bCalls],
        ],
        functions: [
          [range(11, 12, 13, 3), 1, { line: 11, column: 2 }],
          [range(15, 12, 17, 3), bCalls, { line: 15, column: 2 }],
        ],
      });
    const comment = new Map([[14, "  // a comment"]]);
    for (const bCalls of [0, 1]) {
      expect(changedStatements(facade(bCalls), comment, [], text)).toEqual({
        total: 1,
        covered: 1,
        uncoveredLines: [],
        uncoveredDeletions: [],
      });
    }
  });

  it("keeps a function and a statement with the same id apart", () => {
    // Statement 0 (line 1) ran; function 0 (lines 3-5) was never called.
    const coverage = rangeCoverage("/r/src/a.ts", {
      statements: [[range(1, 0, 1, null), 1]],
      functions: [[range(3, 20, 5, 1), 0, { line: 3, column: 9 }]],
    });
    expect(changedStatements(coverage, lines(1, 3))).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [3],
      uncoveredDeletions: [],
    });
  });

  it("tells code lines from comments and blank lines", () => {
    expect(isCodeLine("  const a = 1;")).toBe(true);
    expect(isCodeLine("   ")).toBe(false);
    expect(isCodeLine("  // note")).toBe(false);
  });
});

// After the delta review: the statement that stands in for a place comes from
// the place's own block (from the file's syntax tree), never from inside a
// function nested there; at the end of a block an `if` before the place that
// can return or throw must have let a test through (second delta review: a
// path of it that stays in the block ran, not every path).
describe("changedStatements: the place's own block", () => {
  it("fails the last guard deleted when every test stopped at the guard before it", () => {
    // The function ran, and the row guard before the place ran, but it threw
    // every time: its branch went one way only, so no test got past it.
    expect(
      changedStatements(
        assertCellPositionCoverage({ lastLine: 87 }),
        new Map(),
        [86],
        columnGuardDeleted,
      ),
    ).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [86],
    });
    // A test that passes a valid position got past it.
    expect(
      changedStatements(
        assertCellPositionCoverage({ lastLine: 87, pastRowGuard: true }),
        new Map(),
        [86],
        columnGuardDeleted,
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("fails the last guard commented out when every test stopped at the guard before it", () => {
    const commented = new Map(
      columnGuard.map((line, index) => [87 + index, `  // ${line.slice(2)}`]),
    );
    expect(
      changedStatements(
        assertCellPositionCoverage({ lastLine: 90 }),
        commented,
        [],
        columnGuardCommented,
      ),
    ).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [87, 88, 89],
      uncoveredDeletions: [],
    });
  });

  it("fails everything deleted after deleteEvent's first check, like the month lock alone", () => {
    const text = atRealLines(deleteEventMethod, afterCheckLines);
    expect(
      changedStatements(afterCheckDeletedCoverage(), new Map(), [193], text),
    ).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [193],
    });
    expect(
      changedStatements(
        afterCheckDeletedCoverage({ pastCheck: true }),
        new Map(),
        [193],
        text,
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("never takes the finally's first statement for the end of a catch", () => {
    // The catch's own statement before the place never ran.
    expect(
      changedStatements(rethrowCoverage(), new Map(), [8], rethrowText),
    ).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [8],
    });
    expect(
      changedStatements(
        rethrowCoverage({ failed: true }),
        new Map(),
        [8],
        rethrowText,
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("never takes the else's first statement for the end of a then-block", () => {
    // The `if` around the place went both ways, so it is covered. Before the
    // place, `if (!ready) return` always returned.
    expect(
      changedStatements(routeCoverage(), new Map(), [88], atRealLines(routeFn)),
    ).toEqual({
      total: 3,
      covered: 2,
      uncoveredLines: [],
      uncoveredDeletions: [88],
    });
    expect(
      changedStatements(
        routeCoverage({ ready: true }),
        new Map(),
        [88],
        atRealLines(routeFn),
      ),
    ).toEqual({
      total: 2,
      covered: 2,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("passes a comment at the end of a try block that both tests ran through (🟠1)", () => {
    // Only the try statement counts: the statement before the comment ran,
    // and the catch (never run) is another block.
    expect(
      changedStatements(
        runActionCoverage(),
        new Map([[27, runActionComment]]),
        [],
        runActionText,
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("passes a line deleted at the end of a try block that the tests ran", () => {
    // F1: `result.reverse();` deleted after line 40; the catch never ran.
    const text = atRealLines({
      firstLine: 36,
      text: [
        "export async function loadPositive(load: () => Promise<number[]>) {",
        "  let result: number[] = [];",
        "  try {",
        "    result = await load();",
        "    result = result.filter((n) => n > 0);",
        "  } catch (error) {",
        '    throw new Error("load failed", { cause: error });',
        "  }",
        "  return result;",
        "}",
      ],
    });
    const coverage = rangeCoverage("/r/src/lib/load.ts", {
      statements: [
        [range(37, 25, 37, null), 2],
        [range(38, 2, 43, null), 2], // try { ... } catch { ... }
        [range(39, 4, 39, null), 2],
        [range(40, 4, 40, null), 2],
        [range(40, 34, 40, 39), 4], // n > 0
        [range(42, 4, 42, null), 0], // throw new Error(...)
        [range(44, 2, 44, null), 2],
      ],
      functions: [
        [range(36, 66, 45, null), 2, { line: 36, column: 22 }],
        [range(40, 34, 40, 39), 4, { line: 40, column: 20 }],
      ],
    });
    expect(changedStatements(coverage, new Map(), [40], text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("passes JSX deleted, or a comment changed, above an event handler no test ran (🟠2)", () => {
    // J1: the return statement ran; the handler below the place is a function
    // of its own, not a statement a test had to reach.
    expect(
      changedStatements(
        componentCoverage({ deleted: true }),
        new Map(),
        [17],
        code(...componentLines.filter((line) => line !== subtitle)),
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
    // J2: the next statement after the comment is the return statement, not
    // `onSave(n)` in the function declared below it.
    expect(
      changedStatements(
        componentCoverage({ deleted: false }),
        new Map([[11, componentLines[10]]]),
        [],
        code(...componentLines),
      ),
    ).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("fails a line deleted inside an event handler that no test ran", () => {
    // J3: `onSave(n);` deleted from handleSave: the handler itself counts.
    const text = code(
      ...componentLines.filter((line) => line !== "    onSave(n);"),
    );
    const coverage = rangeCoverage(`/r/${componentPath}`, {
      statements: [
        [range(1, 0, 1, null), 1],
        [range(10, 12, 10, null), 1],
        [range(14, 2, 20, null), 1],
        [range(18, 29, 18, 41), 0],
      ],
      functions: [
        [range(9, 3, 22, null), 1, { line: 3, column: 16 }],
        [range(12, 24, 13, null), 0, { line: 12, column: 11 }],
        [range(18, 29, 18, 41), 0, { line: 18, column: 14 }],
      ],
    });
    expect(changedStatements(coverage, new Map(), [12], text)).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [12],
    });
  });

  it("does not take a statement of a function declared below the place, which may have run before it", () => {
    // `audit(x);` deleted after line 3. The only test calls outer(null):
    // helper() runs at the top (declarations are hoisted), then the early
    // return. The gate before took `log("ready")` in helper, which ran: a
    // false pass. Now the guard before the place counts, and it went one way.
    const text = code(
      "export function outer(x: number | null, audit: (n: number) => void) {",
      "  helper();",
      "  if (x === null) return;",
      "  function helper() {",
      '    log("ready");',
      "  }",
      "}",
    );
    const coverage = rangeCoverage("/r/src/lib/outer.ts", {
      statements: [
        [range(2, 2, 2, null), 1], // helper();
        [range(3, 2, 3, null), 1], // if (x === null) return;
        [range(3, 18, 3, null), 1],
        [range(5, 4, 5, null), 1], // log("ready");
      ],
      functions: [
        [range(1, 69, 7, null), 1, { line: 1, column: 16 }],
        [range(4, 20, 6, null), 1, { line: 4, column: 11 }], // helper
      ],
      branches: [[range(3, 2, 3, null), [1, 0], "if"]],
    });
    expect(changedStatements(coverage, new Map(), [3], text)).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [3],
    });
  });

  it("needs an if that can leave the block to have let a test through, not one that cannot", () => {
    //   export function f(xs: number[], audit: (n: number) => void) {
    //     for (const n of xs) {           <- lines 2-?, the loop body
    //       <the if under test>           <- from line 3
    //       (deleted: audit(n);)          <- at the end of the loop body
    //     }
    //   }
    // Every test ran the `if` one way only (its branch: [1, 0]).
    const check = (ifLines) => {
      const end = 2 + ifLines.length;
      const text = code(
        "export function f(xs: number[], audit: (n: number) => void) {",
        "  outer: for (const n of xs) {",
        ...ifLines.map((line) => `    ${line}`),
        "  }",
        "}",
      );
      const coverage = rangeCoverage("/r/src/lib/f.ts", {
        statements: [
          [range(2, 2, end + 1, null), 1], // the loop
          [range(3, 4, end, null), 1], // the if
        ],
        functions: [[range(1, 61, end + 2, null), 1, { line: 1, column: 16 }]],
        branches: [[range(3, 4, end, null), [1, 0], "if"]],
      });
      const { covered, total } = changedStatements(
        coverage,
        new Map(),
        [end],
        text,
      );
      return `${covered}/${total}`;
    };
    // It leaves the loop body: a test may never have got past it.
    for (const leaves of [
      ["if (n < 0) continue;"],
      ["if (n < 0) break;"],
      ["if (n < 0) return;"],
      ["if (n < 0) {", '  throw new RangeError("n");', "}"],
      [
        "if (n < 0) {",
        "  for (const m of xs) {",
        "    if (m) continue outer;",
        "  }",
        "}",
      ],
      [
        "if (n < 0) {",
        "  for (const m of xs) {",
        "    if (m) break outer;",
        "  }",
        "}",
      ],
    ]) {
      // The loop and the if's branch, which went one way only.
      expect(check(leaves), leaves.join(" ")).toBe("1/2");
    }
    // It cannot leave: having run is enough.
    for (const stays of [
      ["if (n < 0) {", "  audit(-n);", "}"],
      [
        "if (n < 0) {",
        "  for (const m of xs) {",
        "    if (m) continue;",
        "    if (m > n) break;",
        "  }",
        "  switch (n) {",
        "    case -1:",
        "      break;",
        "  }",
        "  xs.forEach(() => {",
        "    return;",
        "  });",
        "  class Local {",
        "    get size() {",
        "      return 1;",
        "    }",
        "  }",
        "  audit(new Local().size);",
        "}",
      ],
    ]) {
      // The loop alone.
      expect(check(stays), stays.join(" ")).toBe("1/1");
    }
  });

  // The second delta review's demos D1-D3, with the ranges Vitest reported
  // (a real coverage run in a throwaway clone). Every test got past the
  // guard before the place: its branch is [0, 3], the `throw` or `continue`
  // never ran. They fail on purpose (third delta review): for an `if`
  // without `else` the report works out "condition false" as (the `if` ran)
  // minus (its then-part ran), and the `if` counts as run when a call before
  // it, or its own condition, threw. A test that stopped there (T1-T3 below)
  // gives the same report as one that got past. So a guard right before a
  // changed place needs a test for each of its paths, as any branch does.
  it("fails a place after a guard that only went past it, on purpose, until the guard went every way", () => {
    // D1: a comment added at the end of assertCellPosition; the tests pass
    // (1, 1), (2, 3) and (100, 26).
    const d1Text = atRealLines({
      ...assertCellPositionFn,
      text: [
        ...assertCellPositionFn.text.slice(0, 7),
        "  // Both guards passed.",
        "}",
      ],
    });
    /** `column`: the column guard's counts, [threw, went past]. */
    const d1Coverage = (column) =>
      rangeCoverage(`/r/${xmlPath}`, {
        statements: [
          [range(84, 2, 86, null), column[0] + column[1]], // the row guard
          [range(85, 4, 85, null), 0],
          [range(87, 2, 89, null), column[0] + column[1]], // the column guard
          [range(88, 4, 88, null), column[0]],
        ],
        functions: [
          [
            range(83, 70, 91, null),
            column[0] + column[1],
            { line: 83, column: 16 },
          ],
        ],
        branches: [
          [range(84, 2, 86, null), [0, column[0] + column[1]], "if"],
          [range(84, 6, 84, 57), [3, 3, 3]],
          [range(87, 2, 89, null), column, "if"],
          [range(87, 6, 87, 69), [3, 3, 3]],
        ],
      });
    const comment = new Map([[90, "  // Both guards passed."]]);
    const notReached = {
      total: 2,
      covered: 1,
      uncoveredLines: [90],
      uncoveredDeletions: [],
    };
    // Every test went past the column guard, or every test threw there.
    expect(changedStatements(d1Coverage([0, 3]), comment, [], d1Text)).toEqual(
      notReached,
    );
    expect(changedStatements(d1Coverage([3, 0]), comment, [], d1Text)).toEqual(
      notReached,
    );
    // A test for each path.
    expect(changedStatements(d1Coverage([1, 3]), comment, [], d1Text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
    // D2: a comment reworded after a guard at the end of a loop body; the
    // tests pass [1, 2, 3] and []. D3: `log(String(n));` deleted after
    // `if (n < 0) continue;`; the test passes [1, 2, 3].
    const loopText = code(
      "export function checkAll(rows: number[]): void {",
      "  for (const n of rows) {",
      '    if (!Number.isFinite(n)) throw new RangeError("not finite");',
      "    // Each row must be a finite number.",
      "  }",
      "}",
      "",
      "export function logValid(rows: number[], log: (s: string) => void): number {",
      "  let count = 0;",
      "  for (const n of rows) {",
      "    count += 1;",
      "    if (n < 0) continue;",
      "  }",
      "  return count;",
      "}",
    );
    /** `left`: how often each guard threw or continued. */
    const loopCoverage = (left) =>
      rangeCoverage("/r/src/lib/rows.ts", {
        statements: [
          [range(2, 2, 5, null), 2], // for (const n of rows) { ... }
          [range(3, 4, 3, null), 3 + left], // if (!Number.isFinite(n)) throw ...
          [range(3, 29, 3, null), left],
          [range(9, 14, 9, null), 1],
          [range(10, 2, 13, null), 1], // for (const n of rows) { ... }
          [range(11, 4, 11, null), 3 + left],
          [range(12, 4, 12, null), 3 + left], // if (n < 0) continue;
          [range(12, 15, 12, null), left],
          [range(14, 2, 14, null), 1],
        ],
        functions: [
          [range(1, 47, 6, null), 2, { line: 1, column: 16 }],
          [range(8, 75, 15, null), 1, { line: 8, column: 16 }],
        ],
        branches: [
          [range(3, 4, 3, null), [left, 3], "if"],
          [range(12, 4, 12, null), [left, 3], "if"],
        ],
      });
    const loopChange = new Map([
      [4, "    // Each row must be a finite number."],
    ]);
    expect(
      changedStatements(loopCoverage(0), loopChange, [12], loopText),
    ).toEqual({
      total: 4,
      covered: 2,
      uncoveredLines: [4],
      uncoveredDeletions: [12],
    });
    expect(
      changedStatements(loopCoverage(1), loopChange, [12], loopText),
    ).toEqual({
      total: 2,
      covered: 2,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("needs a path that stays in the block, also through an else if, and never takes an if that leaves both ways", () => {
    // Ranges from the same real coverage run.
    //   classify: the tests pass -1 and 0, so every call returned.
    //   classifyAll: the tests pass -1, 0 and 1.
    //   bothLeave: both paths return, so the place after it never runs.
    //   (deleted after lines 6 and 15: `log("positive");`)
    const text = code(
      "export function classify(n: number, log: (s: string) => void): void {",
      "  if (n < 0) {",
      '    log("negative");',
      "    return;",
      "  } else if (n === 0) {",
      "    return;",
      "  }",
      "}",
      "",
      "export function classifyAll(n: number, log: (s: string) => void): void {",
      "  if (n < 0) {",
      '    log("negative");',
      "    return;",
      "  } else if (n === 0) {",
      "    return;",
      "  }",
      "}",
      "",
      "export function bothLeave(n: number, log: (s: string) => void): string {",
      "  if (n < 0) {",
      '    return "negative";',
      "  } else {",
      '    log("other");',
      '    return "other";',
      "  }",
      "  // Never reached.",
      "}",
    );
    const coverage = rangeCoverage("/r/src/lib/classify.ts", {
      statements: [
        [range(2, 2, 7, null), 2], // classify's if
        [range(3, 4, 3, null), 1],
        [range(4, 4, 4, null), 1],
        [range(5, 9, 7, null), 1], // else if (n === 0)
        [range(6, 4, 6, null), 1],
        [range(11, 2, 16, null), 3], // classifyAll's if
        [range(12, 4, 12, null), 1],
        [range(13, 4, 13, null), 1],
        [range(14, 9, 16, null), 2], // else if (n === 0)
        [range(15, 4, 15, null), 1],
        [range(20, 2, 25, null), 2], // bothLeave's if
        [range(21, 4, 21, null), 1],
        [range(23, 4, 23, null), 1],
        [range(24, 4, 24, null), 1],
      ],
      functions: [
        [range(1, 68, 8, null), 2, { line: 1, column: 16 }],
        [range(10, 71, 17, null), 3, { line: 10, column: 16 }],
        [range(19, 71, 27, null), 2, { line: 19, column: 16 }],
      ],
      branches: [
        [range(2, 2, 7, null), [1, 1], "if"],
        [range(5, 9, 7, null), [1, 0], "if"],
        [range(11, 2, 16, null), [1, 2], "if"],
        [range(14, 9, 16, null), [1, 1], "if"],
        [range(20, 2, 25, null), [1, 1], "if"],
      ],
    });
    // The outer `if`s went both ways, so the gate before passed all three.
    expect(
      changedStatements(
        coverage,
        new Map([[26, "  // Never reached (changed)."]]),
        [7, 16],
        text,
      ),
    ).toEqual({
      total: 5,
      covered: 3,
      uncoveredLines: [26],
      uncoveredDeletions: [7],
    });
  });

  it("needs every path of a guard before the place, also when its then-block cannot leave", () => {
    // `if (ok) { audit(); } else { return; }`: the then-block cannot leave,
    // but the else can, so the `if` is a guard: every path must have run.
    const text = code(
      "export function f(ok: boolean, audit: () => void, save: () => void) {",
      "  if (ok) {",
      "    audit();",
      "  } else {",
      "    return;",
      "  }",
      "}",
    );
    const coverage = (counts) =>
      rangeCoverage("/r/src/lib/f.ts", {
        statements: [
          [range(2, 2, 6, null), 2],
          [range(3, 4, 3, null), counts[0]],
          [range(5, 4, 5, null), counts[1]],
        ],
        functions: [[range(1, 68, 7, null), 2, { line: 1, column: 16 }]],
        branches: [[range(2, 2, 6, null), counts, "if"]],
      });
    // `save();` deleted after line 6.
    for (const counts of [
      [2, 0],
      [0, 2],
    ]) {
      expect(changedStatements(coverage(counts), new Map(), [6], text)).toEqual(
        {
          total: 2,
          covered: 1,
          uncoveredLines: [],
          uncoveredDeletions: [6],
        },
      );
    }
    expect(changedStatements(coverage([2, 1]), new Map(), [6], text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  // The third delta review's T1-T3, with the ranges Vitest reported (a real
  // coverage run in a throwaway clone). No test got past the guard: a call
  // before it threw (T1), its own condition threw (T2), or a call in its
  // else threw (T3). Yet each guard's branch is [0, 1]: without an `else`,
  // "condition false" is (the `if` ran) minus (its then-part ran), and the
  // `if` counts as run once its block was entered. Taking that path as
  // "got past" passed all three; a guard must have gone every way.
  it("fails a place after a guard that no test got past, though its report says it went past", () => {
    const text = code(
      "function assertOpen(locked: boolean): void {",
      '  if (locked) throw new Error("locked");',
      "}",
      "function parseLimit(raw: string): number {",
      "  const n = Number(raw);",
      '  if (!Number.isInteger(n)) throw new RangeError("not a number");',
      "  return n;",
      "}",
      "export function t1(locked: boolean, n: number, save: () => void): void {",
      "  assertOpen(locked);",
      "  if (n < 0) return;",
      "}",
      "export function t2(raw: string, save: () => void): void {",
      "  if (parseLimit(raw) > 10) return;",
      "}",
      "export function t3(skip: boolean, check: () => void, save: () => void): void {",
      "  if (skip) {",
      "    return;",
      "  } else {",
      "    check();",
      "  }",
      "}",
    );
    // `save();` deleted at the end of t1, t2 and t3. The tests: t1 with
    // `locked`, t2 with "x", t3 with a `check` that throws.
    const coverage = rangeCoverage("/r/src/lib/guards.ts", {
      statements: [
        [range(2, 2, 2, null), 4],
        [range(2, 14, 2, null), 1],
        [range(5, 12, 5, null), 1],
        [range(6, 2, 6, null), 1],
        [range(6, 28, 6, null), 1],
        [range(7, 2, 7, null), 0],
        [range(10, 2, 10, null), 1], // assertOpen(locked); (threw)
        [range(11, 2, 11, null), 1], // if (n < 0) return;
        [range(11, 13, 11, null), 0],
        [range(14, 2, 14, null), 1], // if (parseLimit(raw) > 10) return;
        [range(14, 28, 14, null), 0],
        [range(17, 2, 21, null), 1], // if (skip) { ... } else { ... }
        [range(18, 4, 18, null), 0],
        [range(20, 4, 20, null), 1], // check(); (threw)
      ],
      functions: [
        [range(1, 43, 3, null), 4, { line: 1, column: 9 }],
        [range(4, 41, 8, null), 1, { line: 4, column: 9 }],
        [range(9, 71, 12, null), 1, { line: 9, column: 16 }],
        [range(13, 56, 15, null), 1, { line: 13, column: 16 }],
        [range(16, 77, 22, null), 1, { line: 16, column: 16 }],
      ],
      branches: [
        [range(2, 2, 2, null), [1, 3], "if"],
        [range(6, 2, 6, null), [1, 0], "if"],
        [range(11, 2, 11, null), [0, 1], "if"],
        [range(14, 2, 14, null), [0, 1], "if"],
        [range(17, 2, 21, null), [0, 1], "if"],
      ],
    });
    expect(changedStatements(coverage, new Map(), [11, 14, 21], text)).toEqual({
      total: 6,
      covered: 3,
      uncoveredLines: [],
      uncoveredDeletions: [11, 14, 21],
    });
  });

  it("takes a statement after a call that threw as run (a known limit of V8 coverage)", () => {
    // Pinned so that a fix shows. V8 counts code in blocks, not statements:
    // `save();` gets the count of the block it sits in, 1, although
    // assertOpen threw in the only test and `save();` never ran. So a line
    // deleted or a comment changed below the call passes, and so does a
    // changed line of code there. These are the ranges Vitest reported
    // (a real coverage run in a throwaway clone). Follow-up: switch to
    // statement-level coverage (the istanbul provider), which counts
    // `save();` as 0 here; then this test must expect a failure.
    const text = code(
      "function assertOpen(locked: boolean): void {",
      '  if (locked) throw new Error("locked");',
      "}",
      "",
      "export function saveLocked(",
      "  locked: boolean,",
      "  audit: () => void,",
      "  save: () => void,",
      "): void {",
      "  assertOpen(locked);",
      "  save();",
      "}",
    );
    const coverage = rangeCoverage("/r/src/lib/save-locked.ts", {
      statements: [
        [range(2, 2, 2, null), 1], // if (locked) throw ...
        [range(2, 14, 2, null), 1],
        [range(10, 2, 10, null), 1], // assertOpen(locked);
        [range(11, 2, 11, null), 1], // save(); (never ran)
      ],
      functions: [
        [range(1, 43, 3, null), 1, { line: 1, column: 9 }],
        [range(9, 8, 12, null), 1, { line: 5, column: 16 }],
      ],
      branches: [[range(2, 2, 2, null), [1, 0], "if"]],
    });
    // `audit();` deleted after line 10 (counts saveLocked), and `save();`
    // changed (counts that statement).
    expect(
      changedStatements(coverage, new Map([[11, "  save();"]]), [10], text),
    ).toEqual({
      total: 2,
      covered: 2,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("counts a guard whose branch is missing from the report as not got past", () => {
    const coverage = rangeCoverage("/r/src/lib/outer.ts", {
      statements: [
        [range(2, 2, 2, null), 1], // if (x === null) return;
        [range(2, 18, 2, null), 1],
      ],
      functions: [[range(1, 30, 3, null), 1, { line: 1, column: 16 }]],
    });
    const text = code(
      "export function f(x: unknown) {",
      "  if (x === null) return;",
      "}",
    );
    expect(changedStatements(coverage, new Map(), [2], text)).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [2],
    });
  });

  it("counts an emptied block as reached only when what is counted around it shows that it ran", () => {
    const text = code(
      "export function f(x: boolean, xs: number[], log: () => void) {",
      "  if (x) {",
      "  }",
      "  for (const n of xs) {",
      "  }",
      "  try {",
      "  } finally {",
      "    log();",
      "  }",
      "}",
      "export function g() {",
      "}",
    );
    const coverage = rangeCoverage("/r/src/lib/f.ts", {
      statements: [
        [range(2, 2, 3, null), 1], // if (x) { }
        [range(4, 2, 5, null), 1], // for (...) { }
        [range(6, 2, 9, null), 1], // try { } finally { ... }
        [range(8, 4, 8, null), 1],
      ],
      functions: [
        [range(1, 61, 10, null), 1, { line: 1, column: 16 }],
        [range(11, 20, 12, null), 1, { line: 11, column: 16 }],
      ],
      branches: [[range(2, 2, 3, null), [1, 1], "if"]],
    });
    // A line deleted from the if's block (its branch went both ways), the
    // try block (the try ran) and g's body (g was called) was reached. Not
    // from the loop's body: the loop ran, but nothing shows that its body
    // did (with an empty list it does not). That block counts as uncovered.
    expect(changedStatements(coverage, new Map(), [2, 4, 6, 11], text)).toEqual(
      {
        total: 6,
        covered: 5,
        uncoveredLines: [],
        uncoveredDeletions: [4],
      },
    );
    // The same for the emptied catch block of the review's probe: nothing
    // shows that a test entered it.
    const catchText = code(
      "export async function f(save: () => Promise<void>, log: () => void) {",
      "  try {",
      "    await save();",
      "  } catch (error) {",
      "  } finally {",
      "    log();",
      "  }",
      "}",
    );
    const catchCoverage = rangeCoverage("/r/src/lib/f.ts", {
      statements: [
        [range(2, 2, 7, null), 1],
        [range(3, 4, 3, null), 1],
        [range(6, 4, 6, null), 1],
      ],
      functions: [[range(1, 68, 8, null), 1, { line: 1, column: 22 }]],
    });
    expect(changedStatements(catchCoverage, new Map(), [4], catchText)).toEqual(
      {
        total: 2,
        covered: 1,
        uncoveredLines: [],
        uncoveredDeletions: [4],
      },
    );
  });

  it("counts the statement around a place inside a statement of a catch block", () => {
    // A field deleted from the call in the catch, after line 6: the call
    // spans the place, so it counts, and nothing else.
    const text = code(
      "export async function f(save: () => Promise<void>, log: Log) {",
      "  try {",
      "    await save();",
      "  } catch (e) {",
      "    log.error({",
      "      error: e,",
      "    });",
      "  }",
      "}",
    );
    const coverage = (hits) =>
      rangeCoverage("/r/src/lib/f.ts", {
        statements: [
          [range(2, 2, 8, null), 1],
          [range(3, 4, 3, null), 1],
          [range(5, 4, 7, 6), hits], // log.error({ ... });
        ],
        functions: [[range(1, 61, 9, null), 1, { line: 1, column: 22 }]],
      });
    expect(changedStatements(coverage(1), new Map(), [6], text)).toEqual({
      total: 1,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
    expect(changedStatements(coverage(0), new Map(), [6], text)).toEqual({
      total: 1,
      covered: 0,
      uncoveredLines: [],
      uncoveredDeletions: [6],
    });
  });

  it("does not treat a changed line that a statement spans as a place between statements", () => {
    // Line 4 ends an arrow function and holds the statement `y();`. Both ran,
    // so the line is covered; the `x();` that no test reached in the arrow
    // function is not next to it.
    const text = code(
      "export const g = (a: boolean) => {",
      "  if (a) return;",
      "  x();",
      "}; y();",
    );
    const coverage = rangeCoverage("/r/src/lib/g.ts", {
      statements: [
        [range(2, 2, 2, null), 1],
        [range(2, 9, 2, null), 1],
        [range(3, 2, 3, null), 0], // x();
        [range(4, 3, 4, null), 1], // y();
      ],
      functions: [[range(1, 33, 4, 1), 1, { line: 1, column: 17 }]],
      branches: [[range(2, 2, 2, null), [1, 0], "if"]],
    });
    expect(changedStatements(coverage, lines(4), [], text)).toEqual({
      total: 2,
      covered: 2,
      uncoveredLines: [],
      uncoveredDeletions: [],
    });
  });

  it("takes the statement before the place from all cases of a switch", () => {
    //   export function f(role: string, audit: () => void) {
    //     switch (role) {                <- both cases ran
    //       case "ADMIN":
    //         audit();
    //         break;
    //       default:
    //         if (!role) return;         <- returned every time
    //         (deleted: audit();)
    //     }
    //   }
    const text = code(
      "export function f(role: string, audit: () => void) {",
      "  switch (role) {",
      '    case "ADMIN":',
      "      audit();",
      "      break;",
      "    default:",
      "      if (!role) return;",
      "  }",
      "}",
    );
    const coverage = rangeCoverage("/r/src/lib/f.ts", {
      statements: [
        [range(2, 2, 8, null), 2], // switch (role) { ... }
        [range(4, 6, 4, null), 1],
        [range(5, 6, 5, null), 1],
        [range(7, 6, 7, null), 1], // if (!role) return;
        [range(7, 17, 7, null), 1],
      ],
      functions: [[range(1, 53, 9, null), 2, { line: 1, column: 16 }]],
      branches: [
        [range(2, 2, 8, null), [1, 1], "switch"],
        [range(7, 6, 7, null), [1, 0], "if"],
      ],
    });
    expect(changedStatements(coverage, new Map(), [7], text)).toEqual({
      total: 3,
      covered: 2,
      uncoveredLines: [],
      uncoveredDeletions: [7],
    });
  });

  it("reads a block to the end of its last line", () => {
    // `a();` shares the line of the closing brace (not as Prettier writes
    // it), and is still the statement after the place.
    const text = code("function f() {", "  stop();", "  a(); }");
    const coverage = rangeCoverage("/r/src/lib/f.ts", {
      statements: [
        [range(2, 2, 2, null), 1], // stop(); threw every time
        [range(3, 2, 3, null), 0],
      ],
      functions: [[range(1, 13, 3, null), 1, { line: 1, column: 9 }]],
    });
    expect(changedStatements(coverage, new Map(), [2], text)).toEqual({
      total: 2,
      covered: 1,
      uncoveredLines: [],
      uncoveredDeletions: [2],
    });
  });

  it("takes a return, or a loop with a return inside, before the place as passed once it ran (a known limit)", () => {
    // Only an `if` must have let a test through. A loop or `try` that returned
    // in every test is not caught; a place after a return is never reached.
    const check = (bodyLines) => {
      const end = 2 + bodyLines.length;
      const text = code(
        "export function f(xs: number[]) {",
        "  if (xs.length > 0) {",
        ...bodyLines.map((line) => `    ${line}`),
        "  }",
        "}",
      );
      const coverage = rangeCoverage("/r/src/lib/f.ts", {
        statements: [
          [range(2, 2, end + 1, null), 1], // the if
          [range(3, 4, end, null), 1], // the statement before the place
        ],
        functions: [[range(1, 33, end + 2, null), 1, { line: 1, column: 16 }]],
        branches: [[range(2, 2, end + 1, null), [1, 1], "if"]],
      });
      const { covered, total } = changedStatements(
        coverage,
        new Map(),
        [end],
        text,
      );
      return `${covered}/${total}`;
    };
    expect(check(["return xs[0];"])).toBe("2/2");
    expect(check(['throw new Error("x");'])).toBe("2/2");
    expect(check(["for (const x of xs) {", "  if (x) return x;", "}"])).toBe(
      "2/2",
    );
  });

  it("needs the file's text for a place between statements", () => {
    expect(() => changedStatements(rethrowCoverage(), new Map(), [8])).toThrow(
      `The text of /r/${rethrowPath} is needed to find the block of a place between statements.`,
    );
    // A line inside a statement needs no text.
    expect(
      changedStatements(rethrowCoverage(), new Map([[6, "    await save();"]])),
    ).toMatchObject({ total: 1, covered: 1 });
  });
});

describe("thresholds", () => {
  it.each([
    [80, 100, 80, true],
    [79, 100, 80, false],
    [4, 5, 80, true],
    [3, 4, 80, false],
    [799, 1000, 80, false],
    [2, 3, 66.67, false],
    [2, 3, 66.66, true],
    [0, 7, 0, true],
    [9, 10, 100, false],
    [10, 10, 100, true],
    [0, 0, 80, true],
    [0, 0, 100, true],
  ])("%i of %i statements against %d%% -> %s", (covered, total, min, ok) => {
    expect(meetsMinimum(covered, total, min)).toBe(ok);
  });

  it("never rounds a failing percentage up to the minimum", () => {
    expect(formatPercent(7999, 10000)).toBe("79.9%");
    expect(formatPercent(4, 5)).toBe("80.0%");
    expect(formatPercent(0, 0)).toBe("-");
  });
});

describe("evaluate", () => {
  const inScope = createScopeMatcher();

  it("fails below the minimum and lists the uncovered lines", () => {
    const result = evaluate({
      changes: new Map([["src/lib/a.ts", lines(1, 2, 3, 4, 5)]]),
      coverage: new Map([
        [
          "src/lib/a.ts",
          fileCoverage("/r/src/lib/a.ts", [
            [1, 1],
            [2, 1],
            [3, 1],
            [4, 0],
            [5, 0],
          ]),
        ],
      ]),
      inScope,
      min: 80,
    });
    expect(result).toMatchObject({ total: 5, covered: 3, passed: false });
    const report = formatReport(result, { base: "origin/main" });
    expect(report).toMatch(/src\/lib\/a\.ts\s+5\s+3\s+60\.0%\s+4-5/);
    expect(report).toContain(
      "FAILED: 3/5 changed statements, functions and branches covered (60.0%)",
    );
  });

  it("passes at exactly the minimum", () => {
    const result = evaluate({
      changes: new Map([["src/lib/a.ts", lines(1, 2, 3, 4, 5)]]),
      coverage: new Map([
        [
          "src/lib/a.ts",
          fileCoverage("/r/src/lib/a.ts", [
            [1, 1],
            [2, 1],
            [3, 1],
            [4, 1],
            [5, 0],
          ]),
        ],
      ]),
      inScope,
      min: 80,
    });
    expect(result.passed).toBe(true);
    expect(formatReport(result, { base: "main" })).toContain(
      "PASSED: 4/5 changed statements, functions and branches covered (80.0%).",
    );
  });

  it("counts a changed file in scope but missing from the report as 0%", () => {
    const result = evaluate({
      changes: new Map([["src/lib/untested.ts", lines(10, 11)]]),
      coverage: new Map(),
      inScope,
      min: 0.5,
    });
    expect(result).toMatchObject({ total: 2, covered: 0, passed: false });
    expect(result.files[0]).toMatchObject({
      path: "src/lib/untested.ts",
      missing: true,
      uncoveredLines: [10, 11],
    });
    expect(formatReport(result, { base: "main" })).toContain(
      "src/lib/untested.ts (not in coverage report)",
    );
  });

  it("ignores files outside the scope", () => {
    const result = evaluate({
      changes: new Map([
        ["README.md", lines(1)],
        ["src/app/admin/children/page.tsx", lines(1, 2)],
        ["src/generated/prisma/index.js", lines(1)],
        ["src/lib/dates.test.ts", lines(1)],
      ]),
      coverage: new Map(),
      inScope,
    });
    expect(result).toMatchObject({ total: 0, passed: true, files: [] });
    const report = formatReport(result, { base: "main" });
    expect(report).toContain("No coverable lines changed.");
    expect(report).toContain("Not checked (outside the coverage scope): 4");
    expect(report).toContain("PASSED: no coverable changed lines.");
  });

  it("fails the review's three untested demo edits", () => {
    const result = evaluate({
      changes: new Map([
        [
          "src/features/timesheet/services/index.ts",
          new Map([
            [
              65,
              "    where: { deleted: false, date: { gte: start, lt: endExclusive } },",
            ],
          ]),
        ],
        [
          "src/features/timesheet/components/tab-day.tsx",
          new Map([[390, "                    {true && ("]]),
        ],
        // A route file: outside the coverage scope, listed as not checked.
        [
          "src/app/page.tsx",
          new Map([[54, "    getEventsInRange(user.email, from, to),"]]),
        ],
      ]),
      coverage: new Map([
        ["src/features/timesheet/services/index.ts", servicesCoverage],
        ["src/features/timesheet/components/tab-day.tsx", tabDayCoverage()],
      ]),
      inScope,
      min: 80,
    });
    expect(result).toMatchObject({ total: 4, covered: 0, passed: false });
    const report = formatReport(result, { base: "origin/main" });
    expect(report).toMatch(
      /src\/features\/timesheet\/components\/tab-day\.tsx\s+3\s+0\s+0\.0%\s+390/,
    );
    expect(report).toMatch(
      /src\/features\/timesheet\/services\/index\.ts\s+1\s+0\s+0\.0%\s+65/,
    );
    expect(report).toContain(
      "Not checked (outside the coverage scope): 1 file(s)\n  src/app/page.tsx",
    );
    expect(report).toContain(
      "FAILED: 0/4 changed statements, functions and branches covered (0.0%)",
    );
  });

  it("fails the follow-up review's two untested deletions", () => {
    const result = evaluate({
      changes: parseDiff(demoDeletionsDiff),
      deletions: parseDeletions(demoDeletionsDiff),
      coverage: new Map([
        [billingPath, billingCoverage(`/r/${billingPath}`)],
        [signPath, signCoverage(`/r/${signPath}`)],
      ]),
      inScope,
      min: 80,
      readSource: sources({
        [billingPath]: atRealLines(billingQuery, [billingQuery.deletedLine]),
        [signPath]: atRealLines(signQuery, [signQuery.deletedLine]),
      }),
    });
    expect(result).toMatchObject({ total: 2, covered: 0, passed: false });
    const report = formatReport(result, { base: "origin/main" });
    expect(report).toMatch(
      /src\/features\/kostentraeger-export\/services\/index\.ts\s+1\s+0\s+0\.0%\s+deletion after 79\n/,
    );
    expect(report).toMatch(
      /src\/features\/timesheet\/services\/index\.ts\s+1\s+0\s+0\.0%\s+deletion after 206\n/,
    );
    expect(report).toContain(
      "FAILED: 0/2 changed statements, functions and branches covered (0.0%)",
    );
  });

  it("passes the same deletions once tests run the queries", () => {
    const result = evaluate({
      changes: parseDiff(demoDeletionsDiff),
      deletions: parseDeletions(demoDeletionsDiff),
      coverage: new Map([
        [billingPath, billingCoverage(`/r/${billingPath}`, 1)],
        [signPath, signCoverage(`/r/${signPath}`, 4)],
      ]),
      inScope,
      min: 100,
      readSource: sources({
        [billingPath]: atRealLines(billingQuery, [billingQuery.deletedLine]),
        [signPath]: atRealLines(signQuery, [signQuery.deletedLine]),
      }),
    });
    expect(result).toMatchObject({ total: 2, covered: 2, passed: true });
    expect(formatReport(result, { base: "origin/main" })).toContain(
      "PASSED: 2/2 changed statements, functions and branches covered (100.0%).",
    );
  });

  it("fails the whole checks deleted from an action and a facade method that no test called", () => {
    const result = evaluate({
      changes: parseDiff(wholeCheckDeletionsDiff),
      deletions: parseDeletions(wholeCheckDeletionsDiff),
      coverage: new Map([
        [poolActionsPath, poolActionsCoverage(`/r/${poolActionsPath}`)],
        [facadePath, facadeCoverage(`/r/${facadePath}`)],
      ]),
      inScope,
      min: 80,
      readSource: sources({
        [poolActionsPath]: atRealLines(poolAction, poolAction.deletedLines),
        [facadePath]: atRealLines(
          deleteEventMethod,
          deleteEventMethod.deletedLines,
        ),
      }),
    });
    // Per file: the function and the statement right after the deleted check.
    expect(result).toMatchObject({ total: 4, covered: 0, passed: false });
    const report = formatReport(result, { base: "origin/main" });
    expect(report).toMatch(
      /src\/features\/pools\/actions\.ts\s+2\s+0\s+0\.0%\s+deletion after 17\n/,
    );
    expect(report).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+2\s+0\s+0\.0%\s+deletion after 190\n/,
    );
    expect(report).toContain(
      "FAILED: 0/4 changed statements, functions and branches covered (0.0%)",
    );
  });

  it("passes the same deletions once tests called both functions", () => {
    const result = evaluate({
      changes: parseDiff(wholeCheckDeletionsDiff),
      deletions: parseDeletions(wholeCheckDeletionsDiff),
      coverage: new Map([
        [poolActionsPath, poolActionsCoverage(`/r/${poolActionsPath}`, 1)],
        [facadePath, facadeCoverage(`/r/${facadePath}`, 2)],
      ]),
      inScope,
      min: 100,
      readSource: sources({
        [poolActionsPath]: atRealLines(poolAction, poolAction.deletedLines),
        [facadePath]: atRealLines(
          deleteEventMethod,
          deleteEventMethod.deletedLines,
        ),
      }),
    });
    expect(result).toMatchObject({ total: 2, covered: 2, passed: true });
  });

  it("fails changed signature lines of an action and a facade method that no test called", () => {
    const result = evaluate({
      changes: parseDiff(signatureChangesDiff),
      deletions: parseDeletions(signatureChangesDiff),
      coverage: new Map([
        [childActionsPath, childActionsCoverage(`/r/${childActionsPath}`)],
        [facadePath, facadeSignatureCoverage(`/r/${facadePath}`)],
      ]),
      inScope,
      min: 80,
    });
    expect(result).toMatchObject({ total: 2, covered: 0, passed: false });
    const report = formatReport(result, { base: "origin/main" });
    expect(report).toMatch(
      /src\/features\/children\/actions\.ts\s+1\s+0\s+0\.0%\s+264\n/,
    );
    expect(report).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+1\s+0\s+0\.0%\s+189\n/,
    );
    expect(report).toContain(
      "FAILED: 0/2 changed statements, functions and branches covered (0.0%)",
    );
  });

  it("passes the same signature lines once tests called both functions", () => {
    const result = evaluate({
      changes: parseDiff(signatureChangesDiff),
      deletions: parseDeletions(signatureChangesDiff),
      coverage: new Map([
        [childActionsPath, childActionsCoverage(`/r/${childActionsPath}`, 1)],
        [facadePath, facadeSignatureCoverage(`/r/${facadePath}`, 1)],
      ]),
      inScope,
      min: 100,
    });
    expect(result).toMatchObject({ total: 2, covered: 2, passed: true });
  });

  it("fails the final review's month lock deleted after an early return", () => {
    const result = evaluate({
      changes: parseDiff(monthLockDeletedDiff),
      deletions: parseDeletions(monthLockDeletedDiff),
      coverage: new Map([
        [facadePath, monthLockDeletedCoverage(`/r/${facadePath}`)],
      ]),
      inScope,
      min: 80,
      readSource: sources({
        [facadePath]: atRealLines(deleteEventMethod, monthLockLines),
      }),
    });
    expect(result).toMatchObject({ total: 2, covered: 1, passed: false });
    const report = formatReport(result, { base: "origin/main" });
    expect(report).toContain(
      "Counted: the innermost statement or function and the branches around each changed line and each place where lines were deleted; for a place between statements also the statement a test had to reach for it, when that did not run.",
    );
    expect(report).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+2\s+1\s+50\.0%\s+deletion after 193\n/,
    );
    expect(report).toContain(
      "FAILED: 1/2 changed statements, functions and branches covered (50.0%)",
    );
  });

  it("fails the final review's month lock commented out after an early return", () => {
    const result = evaluate({
      changes: parseDiff(monthLockCommentedDiff),
      deletions: parseDeletions(monthLockCommentedDiff),
      coverage: new Map([
        [facadePath, monthLockCommentedCoverage(`/r/${facadePath}`)],
      ]),
      inScope,
      min: 80,
      readSource: sources({ [facadePath]: monthLockCommentedText }),
    });
    expect(result).toMatchObject({ total: 2, covered: 1, passed: false });
    const report = formatReport(result, { base: "origin/main" });
    expect(report).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+2\s+1\s+50\.0%\s+194-199\n/,
    );
    expect(report).toContain(
      "FAILED: 1/2 changed statements, functions and branches covered (50.0%)",
    );
  });

  it("passes the deleted month lock once a test got past the early return", () => {
    const result = evaluate({
      changes: parseDiff(monthLockDeletedDiff),
      deletions: parseDeletions(monthLockDeletedDiff),
      coverage: new Map([
        [
          facadePath,
          monthLockDeletedCoverage(`/r/${facadePath}`, { pastCheck: true }),
        ],
      ]),
      inScope,
      min: 100,
      readSource: sources({
        [facadePath]: atRealLines(deleteEventMethod, monthLockLines),
      }),
    });
    expect(result).toMatchObject({ total: 1, covered: 1, passed: true });
  });

  it("passes a well-tested change", () => {
    const result = evaluate({
      changes: new Map([[xmlPath, columnNameChange]]),
      coverage: new Map([[xmlPath, columnNameCoverage(`/r/${xmlPath}`)]]),
      inScope,
      min: 100,
      readSource: sources({ [xmlPath]: columnNameText }),
    });
    expect(result).toMatchObject({ total: 4, covered: 4, passed: true });
    expect(formatReport(result, { base: "origin/main" })).toContain(
      "PASSED: 4/4 changed statements, functions and branches covered (100.0%).",
    );
  });

  it("fails the delta review's deletion of everything after the first check", () => {
    const result = evaluate({
      changes: parseDiff(afterCheckDeletedDiff),
      deletions: parseDeletions(afterCheckDeletedDiff),
      coverage: new Map([[facadePath, afterCheckDeletedCoverage()]]),
      inScope,
      min: 80,
      readSource: sources({
        [facadePath]: atRealLines(deleteEventMethod, afterCheckLines),
      }),
    });
    expect(result).toMatchObject({ total: 2, covered: 1, passed: false });
    expect(formatReport(result, { base: "origin/main" })).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+2\s+1\s+50\.0%\s+deletion after 193\n/,
    );
  });

  it("passes the delta review's comment at the end of a try block", () => {
    const result = evaluate({
      changes: parseDiff(runActionCommentDiff),
      deletions: parseDeletions(runActionCommentDiff),
      coverage: new Map([[runActionPath, runActionCoverage()]]),
      inScope,
      min: 100,
      readSource: sources({ [runActionPath]: runActionText }),
    });
    expect(result).toMatchObject({ total: 1, covered: 1, passed: true });
  });

  it("never counts a statement that ran for a place, so the rule cannot turn a fail into a pass", () => {
    // Checks deleted from three functions that tests called and got past,
    // and one changed statement that never ran: 3 of 4 covered (75%), a fail.
    // Counting the statements after the three places, which ran, would make
    // it 6 of 7 (85.7%): a pass.
    const coverage = rangeCoverage("/r/src/lib/a.ts", {
      statements: [
        [range(2, 2, 2, null), 1],
        [range(6, 2, 6, null), 1],
        [range(10, 2, 10, null), 1],
        [range(20, 0, 20, null), 0],
      ],
      functions: [
        [range(1, 14, 3, 1), 1, { line: 1, column: 9 }],
        [range(5, 14, 7, 1), 1, { line: 5, column: 9 }],
        [range(9, 14, 11, 1), 1, { line: 9, column: 9 }],
      ],
    });
    const result = evaluate({
      changes: new Map([["src/lib/a.ts", lines(20)]]),
      deletions: new Map([["src/lib/a.ts", [1, 5, 9]]]),
      coverage: new Map([["src/lib/a.ts", coverage]]),
      inScope,
      min: 80,
      readSource: sources({
        "src/lib/a.ts": code(
          ...["a", "b", "c"].flatMap((name) => [
            `function ${name}() {`,
            `  ${name}1();`,
            "}",
            "",
          ]),
          ...Array(7).fill(""),
          "code(20);",
        ),
      }),
    });
    expect(result).toMatchObject({ total: 4, covered: 3, passed: false });
  });

  it("lists uncovered changed lines and deletions together", () => {
    const result = evaluate({
      changes: new Map([["src/lib/a.ts", lines(11, 12)]]),
      deletions: new Map([["src/lib/a.ts", [40, 30, 20]]]),
      coverage: new Map([
        [
          "src/lib/a.ts",
          rangeCoverage("/r/src/lib/a.ts", {
            statements: [
              [range(10, 2, 13, null), 0],
              [range(19, 2, 21, null), 0],
              [range(29, 2, 31, null), 1],
              [range(39, 2, 41, null), 0],
            ],
          }),
        ],
      ]),
      inScope,
      readSource: sources({
        "src/lib/a.ts": atRealLines({
          firstLine: 9,
          text: [
            "export function f() {",
            ...["a", "b", "c", "d"].flatMap((name, index) => [
              `  ${name}({`,
              "    x,",
              ...(index === 0 ? ["    y,"] : []),
              "  });",
              ...Array(index === 0 ? 5 : 7).fill(""),
            ]),
            "}",
          ],
        }),
      }),
    });
    expect(result).toMatchObject({ total: 4, covered: 1, passed: false });
    expect(result.files[0].uncoveredDeletions).toEqual([20, 40]);
    expect(formatReport(result, { base: "main" })).toMatch(
      /src\/lib\/a\.ts\s+4\s+1\s+25\.0%\s+11-12, deletion after 20, deletion after 40\n/,
    );
  });

  it("lists a file with only deletions outside the scope as not checked", () => {
    const result = evaluate({
      changes: new Map(),
      deletions: new Map([["src/app/page.tsx", [54]]]),
      coverage: new Map(),
      inScope,
    });
    expect(result).toMatchObject({
      total: 0,
      passed: true,
      outOfScope: ["src/app/page.tsx"],
    });
  });

  it("passes when changed in-scope lines hold no statements", () => {
    const result = evaluate({
      changes: new Map([["src/lib/types.ts", lines(3)]]),
      coverage: new Map([
        ["src/lib/types.ts", fileCoverage("/r/src/lib/types.ts", [])],
      ]),
      inScope,
    });
    expect(result).toMatchObject({ total: 0, passed: true });
  });
});

describe("formatLineRanges", () => {
  it("joins consecutive lines into ranges", () => {
    expect(formatLineRanges([3, 4, 5, 9, 11, 12])).toBe("3-5, 9, 11-12");
    expect(formatLineRanges([])).toBe("");
  });
});

describe("parseArgs", () => {
  it("reads --base, --min and --coverage", () => {
    expect(
      parseArgs([
        "--base",
        "origin/main",
        "--min=90.5",
        "--coverage",
        "c.json",
      ]),
    ).toEqual({ base: "origin/main", min: 90.5, coverageFile: "c.json" });
    expect(parseArgs(["--base=origin/feat/x"])).toEqual({
      base: "origin/feat/x",
      min: 80,
      coverageFile: "coverage/coverage-final.json",
    });
  });

  it.each([
    [[], /--base/],
    [["--base"], /needs a value/],
    [["--base", "--min"], /must be a git ref/],
    [["--base", "main", "--min", "abc"], /from 0 to 100/],
    [["--base", "main", "--min", "101"], /from 0 to 100/],
    [["--base", "main", "--min", ""], /from 0 to 100/],
    [["--base", "main", "--nope"], /Unknown argument/],
  ])("rejects %j", (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
    expect(() => parseArgs(argv)).toThrow(message);
  });
});

// The CLI end to end, on a throwaway git repository.
describe("main", () => {
  let repo;
  let output;
  const io = () => ({
    cwd: repo,
    log: (text) => output.push(text),
    error: (text) => output.push(text),
  });
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const writeCoverage = (entries) =>
    write("coverage/coverage-final.json", JSON.stringify(entries));

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "changed-coverage-"));
    output = [];
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.test");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    write("src/lib/a.ts", "export const a = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
    write("src/lib/a.ts", "export const a = 1;\nexport const b = 2;\n");
    write("README.md", "Docs\n");
    git("add", "src", "README.md");
    git("commit", "-q", "-m", "change");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("fails when the changed line is not covered", () => {
    const path = join(repo, "src/lib/a.ts");
    writeCoverage({
      [path]: fileCoverage(path, [
        [1, 1],
        [2, 0],
      ]),
    });
    expect(main(["--base", "main"], io())).toBe(1);
    expect(output.join("\n")).toMatch(/src\/lib\/a\.ts\s+1\s+0\s+0\.0%\s+2/);
  });

  it("passes when the changed line is covered", () => {
    const path = join(repo, "src/lib/a.ts");
    writeCoverage({
      [path]: fileCoverage(path, [
        [1, 1],
        [2, 3],
      ]),
    });
    expect(main(["--base", "main", "--min", "100"], io())).toBe(0);
    expect(output.join("\n")).toContain("PASSED: 1/1");
  });

  it("fails when only an inner line of an untested statement changed", () => {
    git("checkout", "-q", "main");
    write(
      "src/lib/query.ts",
      [
        "export const find = (userId) =>",
        "  db.entries.findMany({",
        "    where: { userId, deleted: false },",
        "  });",
        "",
      ].join("\n"),
    );
    git("add", "src/lib/query.ts");
    git("commit", "-q", "-m", "query");
    git("checkout", "-q", "-b", "inner-change");
    write(
      "src/lib/query.ts",
      [
        "export const find = (userId) =>",
        "  db.entries.findMany({",
        "    where: { deleted: false },",
        "  });",
        "",
      ].join("\n"),
    );
    git("commit", "-q", "-am", "drop the user filter");
    const path = join(repo, "src/lib/query.ts");
    writeCoverage({
      [path]: rangeCoverage(path, {
        statements: [
          [range(1, 13, 4, null), 1],
          [range(2, 2, 4, 4), 0],
        ],
      }),
    });
    expect(main(["--base", "main"], io())).toBe(1);
    const report = output.join("\n");
    expect(report).toMatch(/src\/lib\/query\.ts\s+1\s+0\s+0\.0%\s+3/);
    expect(report).toContain("FAILED: 0/1");
  });

  /**
   * Commits the review's two query functions at their real lines, then a
   * branch that deletes one line from each, and writes the coverage report
   * with the ranges Vitest reported after the deletion.
   */
  const commitDemoDeletions = ({ billingHits, signHits }) => {
    git("checkout", "-q", "main");
    write(billingPath, atRealLines(billingQuery));
    write(signPath, atRealLines(signQuery));
    git("add", ".");
    git("commit", "-q", "-m", "queries");
    git("checkout", "-q", "-b", "drop-filters");
    write(billingPath, atRealLines(billingQuery, [billingQuery.deletedLine]));
    write(signPath, atRealLines(signQuery, [signQuery.deletedLine]));
    git("commit", "-q", "-am", "drop two filters");
    expect(git("diff", "-U0", "main...HEAD")).toContain(
      "@@ -80 +79,0 @@ export async function listEventsForChildInRange(",
    );
    const billing = join(repo, billingPath);
    const sign = join(repo, signPath);
    writeCoverage({
      [billing]: billingCoverage(billing, billingHits),
      [sign]: signCoverage(sign, signHits),
    });
  };

  it("fails the follow-up review's two untested deletions", () => {
    commitDemoDeletions({ billingHits: 0, signHits: 0 });
    expect(main(["--base", "main"], io())).toBe(1);
    const report = output.join("\n");
    expect(report).toMatch(
      /src\/features\/kostentraeger-export\/services\/index\.ts\s+1\s+0\s+0\.0%\s+deletion after 79\n/,
    );
    expect(report).toMatch(
      /src\/features\/timesheet\/services\/index\.ts\s+1\s+0\s+0\.0%\s+deletion after 206\n/,
    );
    expect(report).toContain("FAILED: 0/2");
  });

  it("passes deletions inside statements that ran", () => {
    commitDemoDeletions({ billingHits: 1, signHits: 2 });
    expect(main(["--base", "main", "--min", "100"], io())).toBe(0);
    expect(output.join("\n")).toContain("PASSED: 2/2");
  });

  /**
   * Commits the action and the facade method at their real lines, then a
   * branch that deletes the whole check from each, and writes the coverage
   * report with the ranges Vitest reported after the deletion.
   */
  const commitWholeCheckDeletions = ({ calls }) => {
    git("checkout", "-q", "main");
    write(poolActionsPath, atRealLines(poolAction));
    write(facadePath, atRealLines(deleteEventMethod));
    git("add", ".");
    git("commit", "-q", "-m", "checks");
    git("checkout", "-q", "-b", "drop-checks");
    write(poolActionsPath, atRealLines(poolAction, poolAction.deletedLines));
    write(
      facadePath,
      atRealLines(deleteEventMethod, deleteEventMethod.deletedLines),
    );
    git("commit", "-q", "-am", "drop two checks");
    const diff = git("diff", "-U0", "main...HEAD");
    expect(diff).toContain("@@ -18 +17,0 @@");
    expect(diff).toContain("@@ -191,3 +190,0 @@");
    const actions = join(repo, poolActionsPath);
    const facade = join(repo, facadePath);
    writeCoverage({
      [actions]: poolActionsCoverage(actions, calls),
      [facade]: facadeCoverage(facade, calls),
    });
  };

  it("fails whole checks deleted from functions that no test called", () => {
    commitWholeCheckDeletions({ calls: 0 });
    expect(main(["--base", "main"], io())).toBe(1);
    const report = output.join("\n");
    // Per file: the function and the statement right after the deleted check.
    expect(report).toMatch(
      /src\/features\/pools\/actions\.ts\s+2\s+0\s+0\.0%\s+deletion after 17\n/,
    );
    expect(report).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+2\s+0\s+0\.0%\s+deletion after 190\n/,
    );
    expect(report).toContain("FAILED: 0/4");
  });

  it("passes whole checks deleted from functions that a test called", () => {
    commitWholeCheckDeletions({ calls: 1 });
    expect(main(["--base", "main", "--min", "100"], io())).toBe(0);
    expect(output.join("\n")).toContain("PASSED: 2/2");
  });

  /**
   * Commits the action and the facade method at their real lines, then a
   * branch that swaps the parameters of each, and writes the coverage report
   * with the ranges Vitest reported after the change.
   */
  const commitSignatureChanges = ({ calls }) => {
    const changedAtRealLines = ({ text, changed, ...fixture }) =>
      atRealLines({
        ...fixture,
        text: text.map((line) => changed[line] ?? line),
      });
    git("checkout", "-q", "main");
    write(childActionsPath, atRealLines(vertretungAction));
    write(facadePath, atRealLines(deleteEventSignature));
    git("add", ".");
    git("commit", "-q", "-m", "signatures");
    git("checkout", "-q", "-b", "swap-parameters");
    write(childActionsPath, changedAtRealLines(vertretungAction));
    write(facadePath, changedAtRealLines(deleteEventSignature));
    git("commit", "-q", "-am", "swap the parameters");
    const diff = git("diff", "-U0", "main...HEAD");
    expect(diff).toContain("@@ -264 +264 @@");
    expect(diff).toContain("@@ -189 +189 @@");
    const actions = join(repo, childActionsPath);
    const facade = join(repo, facadePath);
    writeCoverage({
      [actions]: childActionsCoverage(actions, calls),
      [facade]: facadeSignatureCoverage(facade, calls),
    });
  };

  it("fails changed signature lines of functions that no test called", () => {
    commitSignatureChanges({ calls: 0 });
    expect(main(["--base", "main"], io())).toBe(1);
    const report = output.join("\n");
    expect(report).toMatch(
      /src\/features\/children\/actions\.ts\s+1\s+0\s+0\.0%\s+264\n/,
    );
    expect(report).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+1\s+0\s+0\.0%\s+189\n/,
    );
    expect(report).toContain("FAILED: 0/2");
  });

  it("passes changed signature lines of functions that a test called", () => {
    commitSignatureChanges({ calls: 1 });
    expect(main(["--base", "main", "--min", "100"], io())).toBe(0);
    expect(output.join("\n")).toContain("PASSED: 2/2");
  });

  /**
   * Commits deleteEvent at its real lines, then a branch that deletes the
   * month lock (or comments it out), and writes the coverage report with the
   * ranges Vitest reported after the change.
   */
  const commitMonthLockChange = ({ commented = false, pastCheck = false }) => {
    git("checkout", "-q", "main");
    write(facadePath, atRealLines(deleteEventMethod));
    git("add", ".");
    git("commit", "-q", "-m", "deleteEvent");
    git("checkout", "-q", "-b", "drop-month-lock");
    write(
      facadePath,
      commented
        ? atRealLines({
            ...deleteEventMethod,
            text: deleteEventMethod.text.map((line) =>
              monthLockLines.includes(line) ? commentOut(line) : line,
            ),
          })
        : atRealLines(deleteEventMethod, monthLockLines),
    );
    git("commit", "-q", "-am", "drop the month lock");
    expect(git("diff", "-U0", "main...HEAD")).toContain(
      commented ? "@@ -194,6 +194,6 @@" : "@@ -194,6 +193,0 @@",
    );
    const facade = join(repo, facadePath);
    writeCoverage({
      [facade]: commented
        ? monthLockCommentedCoverage(facade)
        : monthLockDeletedCoverage(facade, { pastCheck }),
    });
  };

  it("fails the month lock deleted after an early return that every test took", () => {
    commitMonthLockChange({});
    expect(main(["--base", "main"], io())).toBe(1);
    const report = output.join("\n");
    expect(report).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+2\s+1\s+50\.0%\s+deletion after 193\n/,
    );
    expect(report).toContain("FAILED: 1/2");
  });

  it("fails the month lock commented out after an early return that every test took", () => {
    commitMonthLockChange({ commented: true });
    expect(main(["--base", "main"], io())).toBe(1);
    const report = output.join("\n");
    expect(report).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+2\s+1\s+50\.0%\s+194-199\n/,
    );
    expect(report).toContain("FAILED: 1/2");
  });

  it("passes the deleted month lock once a test got past the early return", () => {
    commitMonthLockChange({ pastCheck: true });
    expect(main(["--base", "main", "--min", "100"], io())).toBe(0);
    expect(output.join("\n")).toContain("PASSED: 1/1");
  });

  /**
   * Commits deleteEvent at its real lines, then a branch that deletes
   * everything after its first check, and writes the coverage report with
   * the ranges Vitest reported after the deletion (only the "not found" test).
   */
  const commitAfterCheckDeleted = () => {
    git("checkout", "-q", "main");
    write(facadePath, atRealLines(deleteEventMethod));
    git("add", ".");
    git("commit", "-q", "-m", "deleteEvent");
    git("checkout", "-q", "-b", "drop-after-check");
    write(facadePath, atRealLines(deleteEventMethod, afterCheckLines));
    git("commit", "-q", "-am", "drop everything after the first check");
    expect(git("diff", "-U0", "main...HEAD")).toContain("@@ -194,7 +193,0 @@");
    const facade = join(repo, facadePath);
    writeCoverage({ [facade]: afterCheckDeletedCoverage({ path: facade }) });
  };

  it("fails everything deleted after the first check that every test stopped at", () => {
    // The gate reads the method from the working tree to find the place's
    // block; at its end, the check before the place went one way only.
    commitAfterCheckDeleted();
    expect(main(["--base", "main"], io())).toBe(1);
    const report = output.join("\n");
    expect(report).toMatch(
      /src\/features\/timesheet\/facade\.ts\s+2\s+1\s+50\.0%\s+deletion after 193\n/,
    );
    expect(report).toContain("FAILED: 1/2");
  });

  it("stops when a changed file cannot be read", () => {
    commitAfterCheckDeleted();
    // A folder where the file was: it exists, but is no file to read.
    rmSync(join(repo, facadePath));
    mkdirSync(join(repo, facadePath));
    expect(main(["--base", "main"], io())).toBe(2);
    expect(output.join("\n")).toContain(
      "Could not check the changed lines: EISDIR",
    );
  });

  it("passes a comment at the end of a try block that both tests ran through", () => {
    git("checkout", "-q", "main");
    write(runActionPath, runActionText.replace(`${runActionComment}\n`, ""));
    git("add", ".");
    git("commit", "-q", "-m", "runAction");
    git("checkout", "-q", "-b", "comment");
    write(runActionPath, runActionText);
    git("commit", "-q", "-am", "a comment at the end of the try block");
    expect(git("diff", "-U0", "main...HEAD")).toContain("@@ -26,0 +27 @@");
    const path = join(repo, runActionPath);
    writeCoverage({ [path]: runActionCoverage(path) });
    expect(main(["--base", "main", "--min", "100"], io())).toBe(0);
    expect(output.join("\n")).toContain("PASSED: 1/1");
  });

  it("stops when the report has files outside the scope", () => {
    const path = join(repo, "tests/helper.ts");
    writeCoverage({ [path]: fileCoverage(path, [[1, 1]]) });
    expect(main(["--base", "main"], io())).toBe(2);
    expect(output.join("\n")).toContain("tests/helper.ts");
  });

  it("stops without a coverage report", () => {
    expect(main(["--base", "main"], io())).toBe(2);
    expect(output.join("\n")).toContain("npm run test:coverage");
  });

  it("stops when the base cannot be diffed", () => {
    writeCoverage({});
    expect(main(["--base", "no-such-branch"], io())).toBe(2);
    expect(output.join("\n")).toContain("Could not diff no-such-branch...HEAD");
  });

  it("stops on bad arguments", () => {
    expect(main(["--min", "80"], io())).toBe(2);
    expect(output.join("\n")).toContain("Usage:");
  });
});

// CI on #392 (run 50413735086): started through a link, as from macOS's temp
// folder (/var/folders is a link to /private/var/folders), this script did
// nothing and exited 0, so the base branch's copy of the gate never checked
// anything there; on the Linux runner, whose /tmp is no link, it ran. Node
// names the started script by its real path, the old check compared it with
// the path as given.
describe("as a command", () => {
  const SCRIPT = fileURLToPath(
    new URL("./check-changed-coverage.mjs", import.meta.url),
  );
  const SCOPE = fileURLToPath(new URL("./coverage-scope.mjs", import.meta.url));
  let dir;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "changed-coverage-cli-")));
    mkdirSync(join(dir, "real"));
    copyFileSync(SCRIPT, join(dir, "real/check-changed-coverage.mjs"));
    copyFileSync(SCOPE, join(dir, "real/coverage-scope.mjs"));
    symlinkSync(join(dir, "real"), join(dir, "link"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([["real"], ["link"]])(
    "runs when started through the %s path",
    (folder) => {
      const result = spawnSync(
        process.execPath,
        [join(dir, folder, "check-changed-coverage.mjs"), "--nope"],
        { cwd: dir, encoding: "utf8" },
      );
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("Unknown argument: --nope");
      expect(result.stderr).toContain("Usage:");
    },
  );

  // With --preserve-symlinks-main (also in NODE_OPTIONS) node names the
  // started script by the link, not its real path.
  it.each([
    ["as an option", ["--preserve-symlinks-main"], {}],
    ["in NODE_OPTIONS", [], { NODE_OPTIONS: "--preserve-symlinks-main" }],
  ])(
    "runs when started through the link with --preserve-symlinks-main %s",
    (_, flags, env) => {
      const result = spawnSync(
        process.execPath,
        [...flags, join(dir, "link/check-changed-coverage.mjs"), "--nope"],
        { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } },
      );
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("Unknown argument: --nope");
    },
  );

  it("does nothing when imported", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `await import(${JSON.stringify(pathToFileURL(join(dir, "link/check-changed-coverage.mjs")).href)});`,
      ],
      { cwd: dir, encoding: "utf8" },
    );
    expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  // The base branch's copy runs from a temporary folder, with no
  // node_modules: it reads the changed files with the typescript package of
  // the repository it checks (its working directory).
  it("reads the changed files with the typescript package of the repository it checks", () => {
    const repo = join(dir, "repo");
    mkdirSync(repo);
    const git = (...args) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    const write = (path, text) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    };
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.test");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    write(facadePath, atRealLines(deleteEventMethod));
    git("add", ".");
    git("commit", "-q", "-m", "deleteEvent");
    write(facadePath, atRealLines(deleteEventMethod, afterCheckLines));
    git("commit", "-q", "-am", "drop everything after the first check");
    const facade = join(repo, facadePath);
    write(
      "coverage/coverage-final.json",
      JSON.stringify({
        [facade]: afterCheckDeletedCoverage({ path: facade }),
      }),
    );
    const gate = () =>
      spawnSync(
        process.execPath,
        [join(dir, "real/check-changed-coverage.mjs"), "--base", "HEAD~1"],
        { cwd: repo, encoding: "utf8" },
      );
    symlinkSync(
      fileURLToPath(new URL("../node_modules", import.meta.url)),
      join(repo, "node_modules"),
    );
    const checked = gate();
    expect(checked.status).toBe(1);
    expect(checked.stdout).toContain("FAILED: 1/2");
    // Without it the gate stops instead of passing.
    rmSync(join(repo, "node_modules"));
    const stopped = gate();
    expect(stopped.status).toBe(2);
    expect(stopped.stderr).toContain(
      "Could not check the changed lines: The typescript package, which reads the changed files, is missing. Run `npm ci` first.",
    );
  });
});
