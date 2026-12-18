import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EXCEPTIONS_FILE,
  evaluate,
  formatReport,
  GUARDS_FILE,
  HOW_TO_FIX,
  main,
} from "./check-action-guards.mjs";

// Fixtures: the source of src/lib/auth-guards.ts and of "use server" modules,
// written inline so that tsc and ESLint never read them as project code.

const GUARDS_SOURCE = `
export async function getSession() {}
export async function hasPendingTwoFactor() {}
export async function requireAuth() {}
export async function requireAdmin() {}
export async function requireOwner() {}
`;

const FILE = "src/features/demo/actions.ts";

/** A "use server" module with the usual imports, then `body`. */
const actionsModule = (body) => `"use server";

import { serverAction } from "@/lib/server-action";
import { getSession, requireAdmin, requireAuth, requireOwner } from "@/lib/auth-guards";
import { auditActor } from "@/lib/audit";
import { DemoFacade } from "./facade";

${body}
`;

/** Runs the check on one module (plus `others`) with the given exceptions. */
function check(text, { exceptions, others = [], file = FILE } = {}) {
  return evaluate({
    sources: [{ file, text }, ...others],
    guardsText: GUARDS_SOURCE,
    exceptionsText:
      exceptions === undefined ? undefined : JSON.stringify(exceptions),
  });
}

const failures = (result) => [...result.unguarded, ...result.problems];

describe("actions that start with a guard", () => {
  it.each([
    [
      "export async function",
      `export async function fooAction(id: string) {
        await requireAdmin();
        return DemoFacade.remove(id);
      }`,
      "requireAdmin",
    ],
    [
      "export const with an arrow function",
      `export const fooAction = async (id: string) => {
        const user = await requireAuth();
        return DemoFacade.load(user.id, id);
      };`,
      "requireAuth",
    ],
    [
      "export const with a function expression",
      `export const fooAction = async function (id: string) {
        await requireOwner();
        return DemoFacade.remove(id);
      };`,
      "requireOwner",
    ],
    [
      "serverAction(async arrow)",
      `export const fooAction = serverAction(async (id: string) => {
        await requireAdmin();
        await DemoFacade.remove(id);
      });`,
      "requireAdmin",
    ],
    [
      "serverAction(async function)",
      `export const fooAction = serverAction(async function (id: string) {
        await requireAdmin();
        await DemoFacade.remove(id);
      });`,
      "requireAdmin",
    ],
    [
      "the guard passed straight to auditActor",
      `export const fooAction = serverAction(async (id: string) => {
        const actor = auditActor(await requireOwner());
        await DemoFacade.remove(actor, id);
      });`,
      "requireOwner",
    ],
    [
      "a local function in an export list",
      `async function remove(id: string) {
        await requireAdmin();
        await DemoFacade.remove(id);
      }
      export { remove as fooAction };`,
      "requireAdmin",
    ],
    [
      "serverAction(local function)",
      `async function remove(id: string) {
        await requireAdmin();
        await DemoFacade.remove(id);
      }
      const handler = remove;
      export const fooAction = serverAction(handler);`,
      "requireAdmin",
    ],
  ])("passes: %s", (_shape, body, guard) => {
    const result = check(actionsModule(body));
    expect(failures(result)).toEqual([]);
    expect(result.actions).toEqual([
      { file: FILE, action: "fooAction", line: expect.any(Number), guard },
    ]);
  });

  it.each([
    [
      "export default async function",
      `export default async function () {
        await requireAdmin();
      }`,
    ],
    [
      "export default serverAction(...)",
      `export default serverAction(async () => {
        await requireAdmin();
      });`,
    ],
  ])("passes: %s, as the action `default`", (_shape, body) => {
    const result = check(actionsModule(body));
    expect(failures(result)).toEqual([]);
    expect(result.actions.map((a) => [a.action, a.guard])).toEqual([
      ["default", "requireAdmin"],
    ]);
  });

  it("follows renamed, namespace and relative imports of the guards", () => {
    const text = `"use server";
      import { requireAdmin as mustBeAdmin } from "@/lib/auth-guards";
      import * as guards from "@/lib/auth-guards";
      import { requireOwner } from "../../lib/auth-guards";
      import { serverAction } from "../../lib/server-action";
      export const aAction = serverAction(async () => { await mustBeAdmin(); });
      export const bAction = serverAction(async () => { await guards.requireAuth(); });
      export const cAction = serverAction(async () => { await requireOwner(); });
    `;
    const result = check(text);
    expect(failures(result)).toEqual([]);
    expect(result.actions.map((a) => a.guard)).toEqual([
      "requireAdmin",
      "requireAuth",
      "requireOwner",
    ]);
  });

  it("ignores types and helpers that a browser cannot call", () => {
    const result = check(
      actionsModule(`
        const ROUTE = "/admin/demo";
        function label(id: string) { return id; }
        export type DemoResult = { ok: boolean };
        export interface DemoInput { id: string }
        export type { DemoInput as Input } from "./schemas";
        export { type DemoInput as Other } from "./schemas";
        export const fooAction = serverAction(async (id: string) => {
          await requireAdmin();
          return label(id) + ROUTE;
        });
      `),
    );
    expect(failures(result)).toEqual([]);
    expect(result.actions).toHaveLength(1);
  });

  it('ignores modules without a top-level "use server"', () => {
    const result = check(
      `import { DemoFacade } from "./facade";
       export async function load(id: string) { return DemoFacade.load(id); }`,
    );
    expect(result).toMatchObject({ modules: 0, actions: [], problems: [] });
  });

  it('finds "use server" after another directive', () => {
    const result = check(
      `"use strict";
       "use server";
       export async function fooAction() { return 1; }`,
    );
    expect(result.modules).toBe(1);
    expect(result.unguarded).toHaveLength(1);
  });

  it("passes an unguarded action that the exceptions file lists", () => {
    const entry = {
      file: FILE,
      action: "publicAction",
      reason: "Called from the sign-up page before anyone is signed in.",
    };
    const result = check(
      actionsModule(`export const publicAction = serverAction(async () => {
        return DemoFacade.count();
      });`),
      { exceptions: [entry] },
    );
    expect(failures(result)).toEqual([]);
    expect(result.allowed).toEqual([entry]);
    expect(formatReport(result)).toBe(
      `All 1 Server Actions in 1 "use server" modules start with a permission check (1 public, listed in ${EXCEPTIONS_FILE}).`,
    );
  });
});

describe("actions that do not start with a guard", () => {
  it.each([
    [
      "no guard at all",
      `await DemoFacade.remove(id);`,
      "starts with `await DemoFacade.remove(id);` instead of a guard",
    ],
    [
      "the guard as the second statement",
      `const clean = id.trim();
       await requireAdmin();
       await DemoFacade.remove(clean);`,
      "starts with `const clean = id.trim();` instead of a guard",
    ],
    [
      "the guard only inside an if",
      `if (id !== "") {
         await requireAdmin();
       }
       await DemoFacade.remove(id);`,
      'starts with `if (id !== "") {` instead of a guard',
    ],
    [
      "the guard only in a comment",
      `// await requireAdmin();
       /* await requireOwner(); */
       await DemoFacade.remove(id);`,
      "starts with `await DemoFacade.remove(id);` instead of a guard",
    ],
    [
      "the guard only in a string",
      `const note = "await requireAdmin()";
       await DemoFacade.remove(id, note);`,
      'starts with `const note = "await requireAdmin()";` instead of a guard',
    ],
    [
      "getSession() only",
      `const session = await getSession();
       if (!session) throw new Error("Bitte melde dich an.");
       await DemoFacade.remove(id);`,
      "starts with getSession(), which only reads and never refuses a caller",
    ],
    [
      "a guard that is not awaited",
      `requireAdmin();
       await DemoFacade.remove(id);`,
      "calls requireAdmin() without `await`, so a refusal is lost",
    ],
    [
      "an awaited call that is not a guard, wrapping one that is not awaited",
      `const actor = await auditActor(requireOwner());
       await DemoFacade.remove(actor, id);`,
      "calls requireOwner() without `await`, so a refusal is lost",
    ],
  ])("fails: %s", (_case, body, message) => {
    const result = check(
      actionsModule(`export const fooAction = serverAction(async (id: string) => {
        ${body}
      });`),
    );
    expect(result.problems).toEqual([]);
    expect(result.unguarded).toEqual([`${FILE}:8  fooAction ${message}.`]);
  });

  it("fails a guard with the right name from another module", () => {
    const result = check(`"use server";
      import { requireAdmin } from "@/lib/other-guards";
      export async function fooAction() { await requireAdmin(); }
    `);
    expect(result.unguarded).toEqual([
      `${FILE}:3  fooAction starts with \`await requireAdmin();\` instead of a guard.`,
    ]);
  });

  it("fails an empty action and one without a block body", () => {
    const result = check(
      actionsModule(`export async function emptyAction() {}
        export const shortAction = async () => requireAdmin();`),
    );
    expect(result.unguarded).toEqual([
      `${FILE}:8  emptyAction is empty.`,
      `${FILE}:9  shortAction has no block body, so it cannot start with a guard. Write it as \`async (...) => { await requireAdmin(); ... }\`.`,
    ]);
  });
});

describe("exports the check cannot read", () => {
  it.each([
    [
      "a re-export from another module",
      `export { fooAction } from "./other-actions";`,
      're-exports from "./other-actions", which this check cannot follow',
    ],
    [
      "a star re-export",
      `export * from "./other-actions";`,
      're-exports from "./other-actions", which this check cannot follow',
    ],
    [
      "an imported action in an export list",
      `import { otherAction } from "./other-actions";
       export { otherAction as fooAction };`,
      'exports fooAction, but otherAction is imported from "src/features/demo/other-actions", so it is a re-export the check cannot follow',
    ],
    [
      "an imported action under a new name",
      `import * as other from "./other-actions";
       export const fooAction = other;`,
      'exports fooAction, but other is imported from "src/features/demo/other-actions", so it is a re-export the check cannot follow',
    ],
    [
      "a wrapper other than serverAction",
      `export const fooAction = withLogging(async () => {
         await requireAdmin();
       });`,
      "exports fooAction, but the check cannot read `withLogging(async () => {` as a function",
    ],
    [
      "a value that is not a function",
      `export const ROUTE = "/admin/demo";`,
      'exports ROUTE, but the check cannot read `"/admin/demo"` as a function',
    ],
    [
      "a const without a value",
      `export let fooAction;`,
      "exports fooAction, but it has no value",
    ],
    [
      "a name the file does not define",
      `export { missingAction };`,
      "exports missingAction, but the check cannot find a function missingAction in this file",
    ],
    [
      "a destructured export",
      `export const { fooAction } = DemoFacade;`,
      "exports a destructured value, which this check cannot read",
    ],
    [
      "a class",
      `export class Demo {}`,
      "exports `export class Demo {}`, which is not a function this check can read",
    ],
  ])("fails: %s", (_case, body, message) => {
    const result = check(actionsModule(body));
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatch(new RegExp(`^${FILE}:\\d+  `));
    expect(result.problems[0]).toContain(message);
  });

  it('fails an inline "use server" function in any file', () => {
    const page = "src/app/demo/page.tsx";
    const result = check(
      `export default function Page() {
         async function save() {
           "use server";
           await requireAdmin();
         }
         return <form action={save} />;
       }`,
      { file: page },
    );
    expect(result.problems).toEqual([
      `${page}:2  has an inline "use server" function, which this check cannot read. Move it into an actions module that starts with "use server", and start it with a guard.`,
    ]);
  });
});

describe("the exceptions file", () => {
  const guarded = actionsModule(`export async function fooAction() {
    await requireAdmin();
  }`);

  it("fails an entry that names no Server Action", () => {
    const result = check(guarded, {
      exceptions: [
        { file: FILE, action: "goneAction", reason: "Was public once." },
      ],
    });
    expect(result.problems).toEqual([
      `${EXCEPTIONS_FILE} lists goneAction in ${FILE}, but there is no such Server Action. Remove the entry or correct it.`,
    ]);
  });

  it("fails an entry for an action that starts with a guard", () => {
    const result = check(guarded, {
      exceptions: [{ file: FILE, action: "fooAction", reason: "Public." }],
    });
    expect(result.problems).toEqual([
      `${EXCEPTIONS_FILE} lists fooAction in ${FILE}, but it starts with requireAdmin(). Remove the entry.`,
    ]);
  });

  it.each([
    [
      "an entry without a reason",
      [{ file: FILE, action: "fooAction" }],
      `${EXCEPTIONS_FILE}, entry 1: needs "file", "action" and a "reason" that says why the action must be public.`,
    ],
    [
      "an entry with a blank reason",
      [{ file: FILE, action: "fooAction", reason: "  " }],
      `${EXCEPTIONS_FILE}, entry 1: needs "file", "action" and a "reason" that says why the action must be public.`,
    ],
    [
      "an entry that is not an object",
      ["fooAction"],
      `${EXCEPTIONS_FILE}, entry 1: needs "file", "action" and a "reason" that says why the action must be public.`,
    ],
    [
      "a file that is not a list",
      { file: FILE, action: "fooAction", reason: "Public." },
      `${EXCEPTIONS_FILE} must be a list of { "file", "action", "reason" }.`,
    ],
  ])("fails %s", (_case, exceptions, message) => {
    const result = check(guarded, { exceptions });
    expect(result.problems).toEqual([message]);
  });

  it("fails an action listed twice", () => {
    const entry = { file: FILE, action: "publicAction", reason: "Public." };
    const result = check(
      actionsModule(`export async function publicAction() { return 1; }`),
      { exceptions: [entry, entry] },
    );
    expect(result.problems).toEqual([
      `${EXCEPTIONS_FILE}, entry 2: publicAction in ${FILE} is listed twice.`,
    ]);
    expect(result.allowed).toEqual([entry]);
  });

  it("fails a file that is not JSON", () => {
    const result = evaluate({
      sources: [],
      guardsText: GUARDS_SOURCE,
      exceptionsText: "[{ file: }]",
    });
    expect(result.problems).toEqual([
      expect.stringMatching(
        /^scripts\/action-guard-exceptions\.json is not valid JSON: /,
      ),
    ]);
  });
});

describe("the guards", () => {
  it("fails when auth-guards.ts no longer exports a guard", () => {
    const result = evaluate({
      sources: [],
      guardsText: GUARDS_SOURCE.replace("requireOwner", "requireHauptadmin"),
    });
    expect(result.problems).toEqual([
      `${GUARDS_FILE} no longer exports the function requireOwner(). Update GUARDS in scripts/check-action-guards.mjs.`,
    ]);
  });

  it("fails when auth-guards.ts is missing", () => {
    const result = evaluate({ sources: [], guardsText: undefined });
    expect(result.problems).toEqual([
      `${GUARDS_FILE} is missing. Update GUARDS_FILE in scripts/check-action-guards.mjs.`,
    ]);
  });
});

// The CLI end to end, on a throwaway project.
describe("main", () => {
  let root;
  let output;
  const io = () => ({
    cwd: root,
    log: (text) => output.push(text),
    error: (text) => output.push(text),
  });
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "action-guards-"));
    output = [];
    write(GUARDS_FILE, GUARDS_SOURCE);
    write(
      "src/features/demo/actions.ts",
      actionsModule(`export const removeDemoAction = serverAction(async (id: string) => {
        await requireAdmin();
        await DemoFacade.remove(id);
      });`),
    );
    write(
      "src/app/demo/actions.ts",
      actionsModule(`export async function loadDemoAction() {
        const user = await requireAuth();
        return DemoFacade.load(user.id);
      }`),
    );
    // Not read: the generated Prisma client, type declarations and non-code
    // files.
    write(
      "src/generated/prisma/actions.ts",
      actionsModule("export async function a() {}"),
    );
    write("src/types/demo.d.ts", actionsModule("export async function b() {}"));
    write("src/app/demo/notes.md", '"use server";');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("passes when every action starts with a guard", () => {
    expect(main([], io())).toBe(0);
    expect(output).toEqual([
      'All 2 Server Actions in 2 "use server" modules start with a permission check (none is public).',
    ]);
  });

  it("reads a folder named generated anywhere but src/generated", () => {
    write(
      "src/features/demo/generated/actions.ts",
      actionsModule("export async function generatedAction() {}"),
    );
    expect(main([], io())).toBe(1);
    expect(output.join("\n")).toContain(
      "src/features/demo/generated/actions.ts:8  generatedAction is empty.",
    );
  });

  it("names the file and the action, and says how to fix it", () => {
    write(
      "src/features/demo/actions.ts",
      actionsModule(`export const removeDemoAction = serverAction(async (id: string) => {
        await DemoFacade.remove(id);
      });`),
    );
    expect(main([], io())).toBe(1);
    expect(output.join("\n")).toBe(
      [
        "These Server Actions do not start with a permission check:",
        "  - src/features/demo/actions.ts:8  removeDemoAction starts with `await DemoFacade.remove(id);` instead of a guard.",
        "",
        HOW_TO_FIX,
      ].join("\n"),
    );
    expect(HOW_TO_FIX).toBe(
      "Start the action with `await requireAdmin()` or another guard from `@/lib/auth-guards` (requireAuth, requireAdmin, requireOwner). If it must be public, add it to scripts/action-guard-exceptions.json with a reason.",
    );
  });

  it("reads the exceptions file and reports both kinds of failure", () => {
    write(
      "src/app/demo/actions.ts",
      actionsModule(`export async function loadDemoAction() {
        return DemoFacade.count();
      }`),
    );
    write(
      EXCEPTIONS_FILE,
      JSON.stringify([
        {
          file: "src/app/demo/actions.ts",
          action: "loadDemoAction",
          reason: "Public count.",
        },
        {
          file: "src/app/demo/actions.ts",
          action: "oldAction",
          reason: "Gone.",
        },
      ]),
    );
    expect(main([], io())).toBe(1);
    expect(output.join("\n")).toBe(
      [
        "The Server Action guard check found these problems:",
        `  - ${EXCEPTIONS_FILE} lists oldAction in src/app/demo/actions.ts, but there is no such Server Action. Remove the entry or correct it.`,
      ].join("\n"),
    );
  });

  it("lists unguarded actions before the other problems", () => {
    write(
      "src/features/demo/actions.ts",
      actionsModule(`export async function removeDemoAction() {}
        export * from "./more-actions";`),
    );
    expect(main([], io())).toBe(1);
    const report = output.join("\n");
    expect(report).toContain(
      "  - src/features/demo/actions.ts:8  removeDemoAction is empty.",
    );
    expect(report).toContain(
      `${HOW_TO_FIX}\n\nThe Server Action guard check found these problems:\n  - src/features/demo/actions.ts:9  re-exports from "./more-actions"`,
    );
  });

  it("takes no arguments", () => {
    expect(main(["--fix"], io())).toBe(2);
    expect(output).toEqual([
      "Usage: node scripts/check-action-guards.mjs (takes no arguments)",
    ]);
  });
});
