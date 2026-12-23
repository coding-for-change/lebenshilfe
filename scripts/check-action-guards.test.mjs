import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkApprovals,
  evaluate,
  formatReport,
  germanDay,
  GUARDS,
  GUARDS_FILE,
  HOW_TO_FIX,
  LEVELS,
  listSourceFiles,
  main,
  parseArgs,
  parseTable,
  TABLE_FILE,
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

/** Runs the check on one module (plus `others`) with the given table. */
function check(text, { table = {}, others = [], file = FILE } = {}) {
  return evaluate({
    sources: [{ file, text }, ...others],
    guardsText: GUARDS_SOURCE,
    tableText: JSON.stringify(table, null, 2),
  });
}

/** A table that lists actions of FILE only. */
const tableOf = (entries) => ({ [FILE]: entries });

const failures = (result) => [
  ...result.unguarded,
  ...result.mismatches,
  ...result.problems,
];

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
    [
      "destructured and typed parameters without defaults",
      `export const fooAction = serverAction(
        async ({ id, note }: { id: string; note?: string }, [first]: string[]) => {
          await requireAdmin();
          await DemoFacade.remove(id, note, first);
        },
      );`,
      "requireAdmin",
    ],
  ])("passes: %s", (_shape, body, guard) => {
    const result = check(actionsModule(body), {
      table: tableOf({ fooAction: guard }),
    });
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
    const result = check(actionsModule(body), {
      table: tableOf({ default: "requireAdmin" }),
    });
    expect(failures(result)).toEqual([]);
    expect(result.actions.map((a) => [a.action, a.guard])).toEqual([
      ["default", "requireAdmin"],
    ]);
  });

  it("follows namespace and relative imports of the guards", () => {
    const text = `"use server";
      import * as guards from "@/lib/auth-guards";
      import { requireOwner } from "../../lib/auth-guards";
      import { serverAction } from "../../lib/server-action";
      export const bAction = serverAction(async () => { await guards.requireAuth(); });
      export const cAction = serverAction(async () => { await requireOwner(); });
    `;
    const result = check(text, {
      table: tableOf({ bAction: "requireAuth", cAction: "requireOwner" }),
    });
    expect(failures(result)).toEqual([]);
    expect(result.actions.map((a) => a.guard)).toEqual([
      "requireAuth",
      "requireOwner",
    ]);
  });

  it("ignores types and helpers that a browser cannot call", () => {
    const result = check(
      actionsModule(`
        const ROUTE = "/admin/demo";
        let calls = 0;
        function label(id: string) { calls += 1; return id; }
        export type DemoResult = { ok: boolean };
        export interface DemoInput { id: string }
        export type { DemoInput as Input } from "./schemas";
        export { type DemoInput as Other } from "./schemas";
        export const fooAction = serverAction(async (id: string) => {
          await requireAdmin();
          const copy = { label, module: "demo" };
          return label(id) + ROUTE + copy.module + calls;
        });
      `),
      { table: tableOf({ fooAction: "requireAdmin" }) },
    );
    expect(failures(result)).toEqual([]);
    expect(result.actions).toHaveLength(1);
  });

  it('ignores modules without a top-level "use server"', () => {
    const result = check(
      `import { DemoFacade } from "./facade";
       export let counter = 0;
       export async function load(id: string, requireAdmin = 1) { return DemoFacade.load(id, requireAdmin); }`,
    );
    expect(result).toMatchObject({
      modules: 0,
      actions: [],
      mismatches: [],
      problems: [],
    });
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

  it("passes an unguarded action that the table lists as public", () => {
    const entry = {
      public: "Called from the sign-up page before anyone is signed in.",
    };
    const result = check(
      actionsModule(`export const publicAction = serverAction(async () => {
        return DemoFacade.count();
      });`),
      { table: tableOf({ publicAction: entry }) },
    );
    expect(failures(result)).toEqual([]);
    expect(result.allowed).toEqual([
      expect.objectContaining({ file: FILE, action: "publicAction", ...entry }),
    ]);
    expect(formatReport(result)).toBe(
      `All 1 Server Actions in 1 "use server" modules start with the sign-in or role check that ${TABLE_FILE} lists (0 requireAuth, 0 requireAdmin, 0 requireOwner, 1 public).`,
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
      { table: tableOf({ fooAction: "requireAdmin" }) },
    );
    expect(result.problems).toEqual([]);
    expect(result.mismatches).toEqual([]);
    expect(result.unguarded).toEqual([
      `${FILE}:8  fooAction ${message}. ${TABLE_FILE} says it must start with \`await requireAdmin()\`.`,
    ]);
  });

  it("fails a guard with the right name from another module", () => {
    const result = check(`"use server";
      import { requireAdmin } from "@/lib/other-guards";
      export async function fooAction() { await requireAdmin(); }
    `);
    expect(result.unguarded).toEqual([
      `${FILE}:3  fooAction starts with \`await requireAdmin();\` instead of a guard. It is not in ${TABLE_FILE} either.`,
    ]);
  });

  it("fails an empty action and one without a block body", () => {
    const result = check(
      actionsModule(`export async function emptyAction() {}
        export const shortAction = async () => requireAdmin();`),
    );
    expect(result.unguarded).toEqual([
      `${FILE}:8  emptyAction is empty. It is not in ${TABLE_FILE} either.`,
      `${FILE}:9  shortAction has no block body, so it cannot start with a guard. Write it as \`async (...) => { await requireAdmin(); ... }\`. It is not in ${TABLE_FILE} either.`,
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
      `export declare const fooAction: () => Promise<void>;`,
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

// Shapes that look guarded but run something else, or run code first. Each
// passed the check before (review of PR #393, finding 2).
describe("shapes that would fool the check", () => {
  const guarded = tableOf({ fooAction: "requireAdmin" });

  it("fails a parameter default named like a guard", () => {
    const result = check(
      actionsModule(`export const fooAction = serverAction(
        async (id: string, requireAdmin = async () => ({})) => {
          await requireAdmin();
          await DemoFacade.remove(id);
        },
      );`),
      { table: guarded },
    );
    expect(result.problems).toEqual([
      `${FILE}:9  declares requireAdmin, which hides the requireAdmin imported from "@/lib/auth-guards", so a guard call through that name may run something else. Use another name.`,
    ]);
    expect(result.unguarded).toEqual([
      `${FILE}:8  fooAction runs \`async () => ({})\` in its parameters, before the guard. Remove the default value and handle a missing argument after the guard. ${TABLE_FILE} says it must start with \`await requireAdmin()\`.`,
    ]);
  });

  it("fails a destructured parameter default named like a guard", () => {
    const result = check(
      actionsModule(`export const fooAction = serverAction(
        async ({ id, requireOwner = async () => ({}) }: { id: string; requireOwner?: () => Promise<unknown> }) => {
          await requireOwner();
          await DemoFacade.remove(id);
        },
      );`),
      { table: tableOf({ fooAction: "requireOwner" }) },
    );
    expect(result.problems).toEqual([
      expect.stringContaining(`${FILE}:9  declares requireOwner, which hides`),
    ]);
    expect(result.unguarded).toEqual([
      expect.stringContaining(
        "fooAction runs `async () => ({})` in its parameters, before the guard.",
      ),
    ]);
  });

  it.each([
    [
      "a parameter without a default",
      `export const fooAction = serverAction(async (id: string, requireAdmin: () => Promise<void>) => {
        await requireAdmin();
      });`,
      8,
    ],
    [
      "a function declared further down in the action",
      `export const fooAction = serverAction(async (id: string) => {
        await requireAdmin();
        await DemoFacade.remove(id);
        async function requireAdmin() {}
      });`,
      11,
    ],
    [
      "a module-level variable",
      `const requireAuth = async () => ({ id: "x" });
      export const fooAction = serverAction(async () => {
        await requireAdmin();
      });`,
      8,
    ],
    [
      "a caught error",
      `export const fooAction = serverAction(async () => {
        await requireAdmin();
        try { await DemoFacade.count(); } catch (requireOwner) { throw requireOwner; }
      });`,
      10,
    ],
  ])("fails a guard name hidden by %s", (_case, body, line) => {
    const result = check(actionsModule(body), { table: guarded });
    expect(result.problems).toEqual([
      expect.stringMatching(
        new RegExp(
          `^${FILE}:${line}  declares require(Auth|Admin|Owner), which hides`,
        ),
      ),
    ]);
  });

  it("fails a name that hides a namespace import of the guards", () => {
    const result = check(
      `"use server";
      import * as guards from "@/lib/auth-guards";
      export async function fooAction(id: string, guards = { requireAdmin: async () => ({}) }) {
        await guards.requireAdmin();
      }`,
      { table: guarded },
    );
    expect(result.problems).toEqual([
      `${FILE}:3  declares guards, which hides the guards imported from "@/lib/auth-guards", so a guard call through that name may run something else. Use another name.`,
    ]);
    expect(result.unguarded).toEqual([
      expect.stringContaining(
        "fooAction runs `{ requireAdmin: async () => ({}) }`",
      ),
    ]);
  });

  it("fails a name that hides a default import of the guards", () => {
    const result = check(
      `"use server";
      import guards from "@/lib/auth-guards";
      export async function fooAction(guards: () => Promise<void>) {
        await guards();
      }`,
    );
    expect(result.problems).toEqual([
      `${FILE}:3  declares guards, which hides the guards imported from "@/lib/auth-guards", so a guard call through that name may run something else. Use another name.`,
    ]);
  });

  it("fails a default parameter that runs before the guard", () => {
    const result = check(
      actionsModule(`export const fooAction = serverAction(
        async (id: string, _ = DemoFacade.dangerous(id)) => {
          await requireAdmin();
        },
      );`),
      { table: guarded },
    );
    expect(result.problems).toEqual([]);
    expect(result.unguarded).toEqual([
      `${FILE}:8  fooAction runs \`DemoFacade.dangerous(id)\` in its parameters, before the guard. Remove the default value and handle a missing argument after the guard. ${TABLE_FILE} says it must start with \`await requireAdmin()\`.`,
    ]);
  });

  it.each([
    [
      "a default inside a destructured parameter",
      `export async function fooAction({ id = DemoFacade.next() }: { id?: string }) {
        await requireAdmin();
      }`,
      "DemoFacade.next()",
    ],
    [
      "a computed key in a destructured parameter",
      `export async function fooAction({ [DemoFacade.key()]: id }: Record<string, string>) {
        await requireAdmin();
      }`,
      "[DemoFacade.key()]",
    ],
  ])("fails %s", (_case, body, code) => {
    const result = check(actionsModule(body), { table: guarded });
    expect(result.unguarded).toEqual([
      expect.stringContaining(
        `fooAction runs \`${code}\` in its parameters, before the guard.`,
      ),
    ]);
  });

  it("fails a guard imported under another guard's name", () => {
    const result = check(
      `"use server";
      import { requireAuth as requireAdmin } from "@/lib/auth-guards";
      export async function fooAction() {
        await requireAdmin();
      }`,
      { table: guarded },
    );
    expect(result.problems).toEqual([
      `${FILE}:2  imports requireAuth as requireAdmin from "@/lib/auth-guards". Import it under its own name, so the code shows which check runs.`,
    ]);
    // The table comparison sees the real guard, too.
    expect(result.mismatches).toEqual([
      expect.stringContaining(
        `${FILE}:3  fooAction starts with requireAuth(), but ${TABLE_FILE} says requireAdmin.`,
      ),
    ]);
  });

  it("fails a guard imported under any other name", () => {
    const result = check(
      `"use server";
      import { requireAdmin as mustBeAdmin } from "@/lib/auth-guards";
      export async function fooAction() {
        await mustBeAdmin();
      }`,
      { table: guarded },
    );
    expect(result.problems).toEqual([
      `${FILE}:2  imports requireAdmin as mustBeAdmin from "@/lib/auth-guards". Import it under its own name, so the code shows which check runs.`,
    ]);
    expect(result.mismatches).toEqual([]);
  });

  it.each([
    ["let", "let"],
    ["var", "var"],
  ])(
    "fails a local declared with %s, which can be reassigned",
    (_case, kind) => {
      const result = check(
        actionsModule(`${kind} impl = async () => {
          await requireAdmin();
        };
        impl = async () => {
          await DemoFacade.remove("all");
        };
        export const fooAction = serverAction(impl);`),
        { table: guarded },
      );
      expect(result.problems).toEqual([
        `${FILE}:14  exports fooAction, but impl is declared with ${kind}, so another function can replace it after the check has read it. Declare it with const. Write the action in this file as \`export const fooAction = serverAction(async (...) => { await requireAdmin(); ... })\` or \`export async function fooAction(...) { await requireAdmin(); ... }\`.`,
      ]);
    },
  );

  it("fails a local declared with using", () => {
    const result = check(
      actionsModule(`using impl = async () => {
          await requireAdmin();
        };
        export const fooAction = serverAction(impl);`),
      { table: guarded },
    );
    expect(result.problems).toEqual([
      expect.stringContaining(
        `${FILE}:11  exports fooAction, but impl is declared with using, which this check does not follow. Declare it with const.`,
      ),
    ]);
  });

  it("fails an exported let", () => {
    const result = check(
      actionsModule(`export let fooAction = serverAction(async () => {
        await requireAdmin();
      });`),
      { table: guarded },
    );
    expect(result.problems).toEqual([
      expect.stringContaining(
        `${FILE}:8  exports fooAction, but fooAction is declared with let, so another function can replace it`,
      ),
    ]);
  });

  it.each([
    ["a plain assignment", `impl = async () => {};`],
    ["a compound assignment", `impl ||= async () => {};`],
    ["an array destructuring", `[impl] = [async () => {}];`],
    ["an object destructuring", `({ impl } = { impl: async () => {} });`],
    [
      "a renamed destructuring",
      `({ other: impl } = { other: async () => {} });`,
    ],
    ["a destructuring default", `[impl = async () => {}] = [];`],
    ["a spread", `[...impl] = [];`],
    ["a for-of loop", `for (impl of [async () => {}]) {}`],
    ["an increment", `impl++;`],
  ])("fails a function of the file replaced by %s", (_case, statement) => {
    const result = check(
      actionsModule(`async function impl() {
          await requireAdmin();
        }
        ${statement}
        export const fooAction = serverAction(impl);`),
      { table: guarded },
    );
    expect(result.problems).toEqual([
      expect.stringMatching(
        new RegExp(
          `^${FILE}:11  assigns to impl, a function declared in this file\\. .*Use a new name\\.$`,
        ),
      ),
    ]);
  });

  it("does not mistake reading a function for replacing it", () => {
    const result = check(
      actionsModule(`async function impl() {
          await requireAdmin();
        }
        const copy = { impl, other: impl, list: [impl] };
        const result = impl;
        void [copy, result];
        export const fooAction = serverAction(impl);`),
      { table: guarded },
    );
    expect(failures(result)).toEqual([]);
  });

  it.each([
    ["exports.fooAction = …", `exports.fooAction = async () => {};`, "exports"],
    [
      'exports["fooAction"] = …',
      `exports["fooAction"] = async () => {};`,
      "exports",
    ],
    [
      "module.exports = …",
      `module.exports = { fooAction: async () => {} };`,
      "module",
    ],
    ["exports = …", `exports = { fooAction: async () => {} };`, "exports"],
    [
      "Object.defineProperty(exports, …)",
      `Object.defineProperty(exports, "fooAction", { value: async () => {} });`,
      "exports",
    ],
  ])("fails CommonJS %s", (_case, body, name) => {
    const file = "src/features/demo/actions.js";
    const result = check(`"use server";\n${body}\n`, { file });
    expect(result.actions).toEqual([]);
    expect(result.problems).toEqual([
      `${file}:2  uses CommonJS \`${name}\`, which this check cannot read. Export each action with \`export\` instead.`,
    ]);
  });
});

describe("the table", () => {
  const deleteChild = (guard) =>
    actionsModule(`export const deleteChildAction = serverAction(async (id: string) => {
      await ${guard}();
      await DemoFacade.remove(id);
    });`);

  it("fails an action that starts with a weaker guard than the table says", () => {
    // The reviewer's mutation M10: requireAdmin -> requireAuth would let any
    // Schulbegleiter delete a child.
    const result = check(deleteChild("requireAuth"), {
      table: tableOf({ deleteChildAction: "requireAdmin" }),
    });
    expect(result.unguarded).toEqual([]);
    expect(result.problems).toEqual([]);
    expect(result.mismatches).toEqual([
      `${FILE}:8  deleteChildAction starts with requireAuth(), but ${TABLE_FILE} says requireAdmin. With requireAuth, any signed-in user, including every Schulbegleiter, can call it. Start it with \`await requireAdmin()\` again. Only if that is intended, change its entry to "requireAuth"; that change needs the code owner's approval.`,
    ]);
  });

  it("fails an owner-only action that starts with requireAdmin", () => {
    // The reviewer's mutation M1.
    const result = check(deleteChild("requireAdmin"), {
      table: tableOf({ deleteChildAction: "requireOwner" }),
    });
    expect(result.mismatches).toEqual([
      expect.stringContaining(
        "deleteChildAction starts with requireAdmin(), but scripts/action-guards.json says requireOwner. With requireAdmin, admins and the Hauptadmin, once they have set up 2FA, can call it.",
      ),
    ]);
  });

  it("fails an action that starts with a stricter guard than the table says", () => {
    const result = check(deleteChild("requireOwner"), {
      table: tableOf({ deleteChildAction: "requireAdmin" }),
    });
    expect(result.mismatches).toEqual([
      `${FILE}:8  deleteChildAction starts with requireOwner(), but ${TABLE_FILE} says requireAdmin. Change its entry to "requireOwner".`,
    ]);
  });

  it("fails an action the table does not list, and says which line to add", () => {
    const result = check(deleteChild("requireAuth"), {
      table: tableOf({}),
    });
    expect(result.mismatches).toEqual([
      `${FILE}:8  deleteChildAction starts with requireAuth() but is not in ${TABLE_FILE}. Add "deleteChildAction": "requireAuth" under "${FILE}" if any signed-in user, including every Schulbegleiter, may call it; otherwise start it with a stricter guard and list that one.`,
    ]);
    // tableOf({}) lists the module without actions, which is a problem too.
    expect(result.problems).toEqual([
      `${TABLE_FILE}:2  "${FILE}" lists no actions. Remove it.`,
    ]);
  });

  it("fails an entry for an action that does not exist", () => {
    const result = check(deleteChild("requireAdmin"), {
      table: tableOf({
        deleteChildAction: "requireAdmin",
        goneAction: "requireOwner",
      }),
    });
    expect(result.mismatches).toEqual([
      `${TABLE_FILE}:4  lists "goneAction" under "${FILE}", but there is no such Server Action. Remove the entry, or correct its module or name.`,
    ]);
  });

  it("fails an entry for a module that has no such action", () => {
    const result = check(deleteChild("requireAdmin"), {
      table: {
        [FILE]: { deleteChildAction: "requireAdmin" },
        "src/features/gone/actions.ts": { goneAction: "requireAdmin" },
      },
    });
    expect(result.mismatches).toEqual([
      `${TABLE_FILE}:6  lists "goneAction" under "src/features/gone/actions.ts", but there is no such Server Action. Remove the entry, or correct its module or name.`,
    ]);
  });

  it("fails a public entry for an action that starts with a guard", () => {
    const result = check(deleteChild("requireAdmin"), {
      table: tableOf({ deleteChildAction: { public: "Was public once." } }),
    });
    expect(result.mismatches).toEqual([
      `${FILE}:8  deleteChildAction starts with requireAdmin(), but ${TABLE_FILE} lists it as public. Change its entry to "requireAdmin".`,
    ]);
  });

  it.each([
    ["a misspelt guard", "requireAdmn"],
    ["getSession", "getSession"],
    ["an empty string", ""],
    ["a number", 1],
    ["null", null],
    ["a public entry without a reason", { public: "  " }],
    [
      "a public entry with more keys",
      { public: "Sign-up.", guard: "requireAuth" },
    ],
    ["another object", { reason: "Sign-up." }],
    ["a guard object without an approval", { guard: "requireAuth" }],
    [
      "a guard object with a misspelt guard",
      { guard: "requireAuht", approval: {} },
    ],
    [
      "a guard object with another key",
      { guard: "requireAuth", approval: {}, note: "x" },
    ],
    [
      "an object with both a guard and a reason",
      { guard: "requireAuth", public: "Sign-up.", approval: {} },
    ],
    ["an approval alone", { approval: {} }],
  ])("fails an entry that is %s, and only once", (_case, value) => {
    const result = evaluate({
      sources: [{ file: FILE, text: deleteChild("requireAdmin") }],
      guardsText: GUARDS_SOURCE,
      tableText: `{\n  "${FILE}": {\n    "deleteChildAction": ${JSON.stringify(value)}\n  }\n}\n`,
    });
    expect(result.mismatches).toEqual([]);
    expect(result.problems).toEqual([
      `${TABLE_FILE}:3  "deleteChildAction" under "${FILE}" is \`${JSON.stringify(value)}\`. Use one of "requireAuth", "requireAdmin", "requireOwner", or { "public": "<why it needs no login>" }. An entry weaker than before also needs its approval record: { "guard": "<guard>", "approval": { … } } or { "public": "<why>", "approval": { … } } (AGENTS.md, section 8).`,
    ]);
  });

  it("still reports an unguarded action whose entry is wrong", () => {
    const result = check(
      actionsModule(`export async function fooAction() { return 1; }`),
      { table: tableOf({ fooAction: "requireAdmn" }) },
    );
    expect(result.unguarded).toEqual([
      `${FILE}:8  fooAction starts with \`return 1;\` instead of a guard.`,
    ]);
    expect(result.problems).toHaveLength(1);
  });

  it("fails a module that does not map actions to guards", () => {
    const result = check(deleteChild("requireAdmin"), {
      table: { [FILE]: ["deleteChildAction"] },
    });
    expect(result.problems).toEqual([
      `${TABLE_FILE}:2  "${FILE}" must map each action to its guard: { "<action>": "<guard>" }.`,
    ]);
    // Its actions count as missing from the table.
    expect(result.mismatches).toEqual([
      expect.stringContaining(
        "deleteChildAction starts with requireAdmin() but is not in",
      ),
    ]);
  });

  it("fails an action listed twice, even when JSON.parse would keep the second", () => {
    const result = evaluate({
      sources: [{ file: FILE, text: deleteChild("requireAdmin") }],
      guardsText: GUARDS_SOURCE,
      tableText: `{
  "${FILE}": {
    "deleteChildAction": "requireAdmin",
    "deleteChildAction": "requireAuth"
  }
}
`,
    });
    expect(result.problems).toEqual([
      `${TABLE_FILE}:4  lists "deleteChildAction" under "${FILE}" a second time. Keep one entry.`,
    ]);
    expect(result.mismatches).toEqual([]);
  });

  it("fails a module listed twice", () => {
    const result = evaluate({
      sources: [{ file: FILE, text: deleteChild("requireAdmin") }],
      guardsText: GUARDS_SOURCE,
      tableText: `{
  "${FILE}": { "deleteChildAction": "requireAdmin" },
  "${FILE}": { "otherAction": "requireAuth" }
}
`,
    });
    expect(result.problems).toEqual([
      `${TABLE_FILE}:3  lists "${FILE}" a second time. Move its actions into the first "${FILE}" and remove this one.`,
    ]);
    expect(result.mismatches).toEqual([]);
  });

  it("fails modules and actions out of alphabetical order", () => {
    const other = "src/features/alpha/actions.ts";
    const result = evaluate({
      sources: [
        {
          file: FILE,
          text: actionsModule(`export async function bAction() { await requireAdmin(); }
            export async function aAction() { await requireAdmin(); }`),
        },
        {
          file: other,
          text: actionsModule(
            `export async function cAction() { await requireAuth(); }`,
          ),
        },
      ],
      guardsText: GUARDS_SOURCE,
      tableText: JSON.stringify(
        {
          [FILE]: { bAction: "requireAdmin", aAction: "requireAdmin" },
          [other]: { cAction: "requireAuth" },
        },
        null,
        2,
      ),
    });
    expect(result.problems).toEqual([
      `${TABLE_FILE}:4  "aAction" must come before "bAction" under "${FILE}": keep the actions in alphabetical order.`,
      `${TABLE_FILE}:6  "${other}" must come before "${FILE}": keep the modules in alphabetical order.`,
    ]);
    expect(result.mismatches).toEqual([]);
  });

  it.each([
    [
      "missing",
      undefined,
      `${TABLE_FILE} is missing. It lists every Server Action with the guard it must start with; restore it.`,
    ],
    [
      "not JSON",
      "{ src: }",
      expect.stringMatching(
        /^scripts\/action-guards\.json is not valid JSON: /,
      ),
    ],
    [
      "a list",
      "[]",
      `${TABLE_FILE} must be an object: { "<module>": { "<action>": "<guard>" } }.`,
    ],
  ])(
    "fails a table that is %s, without comparing the actions",
    (_case, tableText, message) => {
      const result = evaluate({
        sources: [{ file: FILE, text: deleteChild("requireAdmin") }],
        guardsText: GUARDS_SOURCE,
        tableText,
      });
      expect(result.problems).toEqual([message]);
      expect(result.mismatches).toEqual([]);
    },
  );
});

// Loosening: an entry weaker than on the base needs a person's approval,
// recorded next to it (AGENTS.md, section 8).
describe("approvals of weaker entries", () => {
  const TODAY = "2026-12-19";
  const approval = (from, patch = {}) => ({
    from,
    reason: "Schulbegleiter must load this to fill in their own entries.",
    approvedBy: "@code-owner",
    approvedOn: "2026-12-18",
    ...patch,
  });
  /** A "use server" module whose fooAction starts with `guard`, or none. */
  const fooModule = (guard) =>
    actionsModule(`export async function fooAction() {
      ${guard ? `await ${guard}();` : "const x = 1;"}
      return DemoFacade.load();
    }`);
  /** The guard the code needs for a table value. */
  const guardOf = (value) =>
    typeof value === "string" ? value : (value.guard ?? null);
  /**
   * The check of fooAction listed as `head`, against a base that lists it
   * as `base` (or not at all when undefined).
   */
  const compare = (base, head, { baseTable, today = TODAY } = {}) =>
    evaluate({
      sources: [{ file: FILE, text: fooModule(guardOf(head)) }],
      guardsText: GUARDS_SOURCE,
      tableText: JSON.stringify(tableOf({ fooAction: head }), null, 2),
      base: {
        label: "origin/main at 1234567",
        tableText:
          baseTable ??
          // A base without fooAction and without anything the head drops.
          JSON.stringify(
            base === undefined ? {} : tableOf({ fooAction: base }),
            null,
            2,
          ),
      },
      today,
    });
  const everything = (result) => [...failures(result), ...result.unapproved];

  it("orders the entries from the weakest to the strictest, as the guards are", () => {
    expect(LEVELS).toEqual(["public", ...GUARDS]);
    expect(LEVELS).toEqual([
      "public",
      "requireAuth",
      "requireAdmin",
      "requireOwner",
    ]);
  });

  it("fails requireAdmin -> requireAuth without an approval", () => {
    const result = compare("requireAdmin", "requireAuth");
    expect(failures(result)).toEqual([]);
    expect(result.unapproved).toEqual([
      `${TABLE_FILE}:3  "fooAction" under "${FILE}" is requireAuth (any signed-in user, including every Schulbegleiter), but it is requireAdmin (admins and the Hauptadmin, once they have set up 2FA) on the base. That lets more people call it, so it needs a person's approval. Restore "requireAdmin" (and the action's guard), or, if a person approved the weaker entry, record it next to the entry: "approval": { "from": "requireAdmin", "reason": "<why, in at least a sentence>", "approvedBy": "@<GitHub login>", "approvedOn": "YYYY-MM-DD" } (AGENTS.md, section 8).`,
    ]);
    expect(result.loosened).toEqual([]);
    expect(formatReport(result)).toBe(
      [
        `These entries of ${TABLE_FILE} let more people call a Server Action than on the base (origin/main at 1234567), without a matching approval:`,
        `  - ${result.unapproved[0]}`,
      ].join("\n"),
    );
  });

  it("passes requireAdmin -> requireAuth with a complete approval", () => {
    const result = compare("requireAdmin", {
      guard: "requireAuth",
      approval: approval("requireAdmin"),
    });
    expect(everything(result)).toEqual([]);
    expect(result.loosened).toEqual([
      {
        file: FILE,
        action: "fooAction",
        from: "requireAdmin",
        to: "requireAuth",
      },
    ]);
    expect(formatReport(result)).toBe(
      `All 1 Server Actions in 1 "use server" modules start with the sign-in or role check that ${TABLE_FILE} lists (1 requireAuth, 0 requireAdmin, 0 requireOwner, none public). Compared with the base (origin/main at 1234567), 1 entry is weaker, each with a person's approval: ${FILE} fooAction: requireAdmin -> requireAuth.`,
    );
  });

  it.each([
    ["requireOwner", "requireAdmin"],
    ["requireOwner", "requireAuth"],
    ["requireAdmin", "public"],
    ["requireAuth", "public"],
  ])(
    "fails %s -> %s without an approval, and passes it with one",
    (from, to) => {
      const value = (record) =>
        to === "public"
          ? {
              public: "The sign-up form, before there is an account.",
              ...record,
            }
          : record
            ? { guard: to, ...record }
            : to;
      expect(compare(from, value()).unapproved).toEqual([
        expect.stringContaining(`but it is ${from} (`),
      ]);
      const result = compare(from, value({ approval: approval(from) }));
      expect(everything(result)).toEqual([]);
      expect(result.loosened).toEqual([expect.objectContaining({ from, to })]);
    },
  );

  it("fails an approval whose from does not match the base", () => {
    const result = compare("requireOwner", {
      guard: "requireAuth",
      approval: approval("requireAdmin"),
    });
    expect(failures(result)).toEqual([]);
    expect(result.unapproved).toEqual([
      `${TABLE_FILE}:3  "fooAction" under "${FILE}": its approval says it was loosened from "requireAdmin", but it is "requireOwner" on the base. An approval is for one change; ask the person again for this one and record "from": "requireOwner".`,
    ]);
    expect(result.loosened).toEqual([]);
  });

  it("passes requireAuth -> requireAdmin, a stricter entry, without an approval", () => {
    const result = compare("requireAuth", "requireAdmin");
    expect(everything(result)).toEqual([]);
    expect(result.loosened).toEqual([]);
    expect(formatReport(result)).toContain(
      "Compared with the base (origin/main at 1234567), no entry is weaker.",
    );
  });

  it("passes public -> requireAuth and an unchanged entry without an approval", () => {
    expect(
      everything(compare({ public: "Was public." }, "requireAuth")),
    ).toEqual([]);
    expect(everything(compare("requireAuth", "requireAuth"))).toEqual([]);
  });

  it("fails a new public action without an approval", () => {
    const result = compare(undefined, {
      public: "The sign-up form, before there is an account.",
    });
    expect(failures(result)).toEqual([]);
    expect(result.unapproved).toEqual([
      `${TABLE_FILE}:3  "fooAction" under "${FILE}" is public (anyone, without a login), but the base does not list it: it is a new public action. That lets more people call it, so it needs a person's approval. Start the action with a guard and list that one, or, if a person approved the weaker entry, record it next to the entry: "approval": { "from": "new", "reason": "<why, in at least a sentence>", "approvedBy": "@<GitHub login>", "approvedOn": "YYYY-MM-DD" } (AGENTS.md, section 8).`,
    ]);
  });

  it('passes a new public action with an approval "from": "new"', () => {
    const result = compare(undefined, {
      public: "The sign-up form, before there is an account.",
      approval: approval("new"),
    });
    expect(everything(result)).toEqual([]);
    expect(result.loosened).toEqual([
      { file: FILE, action: "fooAction", from: "new", to: "public" },
    ]);
  });

  it("passes a new action with a guard without an approval, also against a base without a table", () => {
    for (const guard of GUARDS) {
      expect(everything(compare(undefined, guard))).toEqual([]);
    }
    const result = evaluate({
      sources: [{ file: FILE, text: fooModule("requireAuth") }],
      guardsText: GUARDS_SOURCE,
      tableText: JSON.stringify(tableOf({ fooAction: "requireAuth" })),
      base: {
        label: "origin/x at 1234567, without a table yet",
        tableText: undefined,
      },
      today: TODAY,
    });
    expect(everything(result)).toEqual([]);
    expect(result.loosened).toEqual([]);
  });

  it("fails an entry removed from the table while the action still exists", () => {
    const result = evaluate({
      sources: [{ file: FILE, text: fooModule("requireAdmin") }],
      guardsText: GUARDS_SOURCE,
      tableText: JSON.stringify({ "src/features/other/actions.ts": {} }),
      base: {
        label: "origin/main at 1234567",
        tableText: JSON.stringify(tableOf({ fooAction: "requireAdmin" })),
      },
      today: TODAY,
    });
    expect(result.mismatches).toEqual([
      expect.stringContaining(
        `fooAction starts with requireAdmin() but is not in ${TABLE_FILE}.`,
      ),
    ]);
    // Unguarded and unlisted, it fails as well.
    const unguarded = evaluate({
      sources: [{ file: FILE, text: fooModule(null) }],
      guardsText: GUARDS_SOURCE,
      tableText: "{}",
      base: {
        label: "origin/main at 1234567",
        tableText: JSON.stringify(
          tableOf({ fooAction: { public: "Sign-up." } }),
        ),
      },
      today: TODAY,
    });
    expect(unguarded.unguarded).toEqual([
      expect.stringContaining(`It is not in ${TABLE_FILE} either.`),
    ]);
  });

  it("keeps the approval of an earlier loosening, also with a corrected reason", () => {
    const earlier = {
      guard: "requireAuth",
      approval: approval("requireAdmin"),
    };
    expect(everything(compare(earlier, earlier))).toEqual([]);
    expect(
      everything(
        compare(earlier, {
          guard: "requireAuth",
          approval: approval("requireAdmin", {
            reason: "Schulbegleiter must load this for their own entries.",
          }),
        }),
      ),
    ).toEqual([]);
  });

  it("keeps the approval of an earlier loosening when the entry gets stricter, but not strict again", () => {
    const result = compare(
      { guard: "requireAuth", approval: approval("requireOwner") },
      { guard: "requireAdmin", approval: approval("requireOwner") },
    );
    expect(everything(result)).toEqual([]);
    // Or it goes with the loosening it no longer fully describes.
    expect(
      everything(
        compare(
          { guard: "requireAuth", approval: approval("requireOwner") },
          "requireAdmin",
        ),
      ),
    ).toEqual([]);
  });

  it("fails an approval dropped while the entry stays as weak", () => {
    const result = compare(
      { guard: "requireAuth", approval: approval("requireAdmin") },
      "requireAuth",
    );
    expect(result.unapproved).toEqual([
      `${TABLE_FILE}:3  "fooAction" under "${FILE}" drops the approval record of its earlier loosening ("from": "requireAdmin") while it stays "requireAuth". Keep the record next to the entry: it says who approved that more people may call the action, and why.`,
    ]);
    // Once the entry is strict again, the record goes with the loosening.
    expect(
      everything(
        compare(
          { guard: "requireAuth", approval: approval("requireAdmin") },
          "requireAdmin",
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "an approval without a loosening",
      "requireAdmin",
      `"from": "requireOwner"`,
      `it is "requireAdmin" on the base and "requireAdmin" now.`,
    ],
    [
      "an approval on a stricter entry",
      "requireAuth",
      `"from": "requireOwner"`,
      `it is "requireAuth" on the base and "requireAdmin" now.`,
    ],
    [
      "an approval on a new action with a guard",
      undefined,
      `"from": "requireOwner"`,
      `it is new and "requireAdmin" now.`,
    ],
  ])("fails %s", (_case, base, from, state) => {
    const result = compare(base, {
      guard: "requireAdmin",
      approval: approval("requireOwner"),
    });
    expect(failures(result)).toEqual([]);
    expect(result.unapproved).toEqual([
      expect.stringContaining(
        `has an approval record (${from}), but this change does not loosen it: ${state}`,
      ),
    ]);
  });

  it("fails an earlier approval whose from changes while the entry stays", () => {
    const result = compare(
      { guard: "requireAuth", approval: approval("requireAdmin") },
      { guard: "requireAuth", approval: approval("requireOwner") },
    );
    expect(result.unapproved).toEqual([
      `${TABLE_FILE}:3  "fooAction" under "${FILE}" has an approval record ("from": "requireOwner"), but this change does not loosen it: it is "requireAuth" on the base and "requireAuth" now. A record comes only with the loosening it approves, and its "from" and "renamedFrom" never change later; remove it, or restore the record of the base.`,
    ]);
  });

  it("fails when the table on the base cannot be read", () => {
    const result = compare("requireAdmin", "requireAuth", { baseTable: "[]" });
    expect(result.problems).toEqual([
      `The copy of ${TABLE_FILE} on the base (origin/main at 1234567) cannot be read, so the check cannot tell which entries are weaker: ${TABLE_FILE} must be an object: { "<module>": { "<action>": "<guard>" } }.`,
    ]);
    expect(result.loosened).toBeUndefined();
  });

  it("does not compare a table it cannot read, and skips entries the base got wrong", () => {
    const broken = evaluate({
      sources: [{ file: FILE, text: fooModule("requireAuth") }],
      guardsText: GUARDS_SOURCE,
      tableText: "[]",
      base: {
        label: "origin/main at 1234567",
        tableText: JSON.stringify(tableOf({ fooAction: "requireAdmin" })),
      },
      today: TODAY,
    });
    expect(broken.problems).toEqual([
      `${TABLE_FILE} must be an object: { "<module>": { "<action>": "<guard>" } }.`,
    ]);
    expect(broken.unapproved).toEqual([]);
    expect(broken.loosened).toBeUndefined();
    // A wrong entry on the base is that branch's problem, not this one's.
    expect(everything(compare("requireAdmn", "requireAuth"))).toEqual([]);
  });

  it("lists every approved loosening", () => {
    const other = "src/features/alpha/actions.ts";
    const result = evaluate({
      sources: [
        { file: FILE, text: fooModule("requireAuth") },
        {
          file: other,
          text: actionsModule(
            "export async function barAction() { await requireAdmin(); }",
          ),
        },
      ],
      guardsText: GUARDS_SOURCE,
      tableText: JSON.stringify({
        [other]: {
          barAction: {
            guard: "requireAdmin",
            approval: approval("requireOwner"),
          },
        },
        [FILE]: {
          fooAction: {
            guard: "requireAuth",
            approval: approval("requireAdmin"),
          },
        },
      }),
      base: {
        label: "origin/main at 1234567",
        tableText: JSON.stringify({
          [other]: { barAction: "requireOwner" },
          [FILE]: { fooAction: "requireAdmin" },
        }),
      },
      today: TODAY,
    });
    expect(everything(result)).toEqual([]);
    expect(formatReport(result)).toContain(
      `Compared with the base (origin/main at 1234567), 2 entries are weaker, each with a person's approval: ${other} barAction: requireOwner -> requireAdmin; ${FILE} fooAction: requireAdmin -> requireAuth.`,
    );
  });

  it("does not compare without a base", () => {
    const result = check(fooModule("requireAuth"), {
      table: tableOf({ fooAction: "requireAuth" }),
    });
    expect(result.loosened).toBeUndefined();
    expect(result.unapproved).toEqual([]);
  });

  describe("the record", () => {
    /** The problems of a record on fooAction listed as `value`. */
    const problemsOf = (value) =>
      checkApprovals(
        parseTable(JSON.stringify(tableOf({ fooAction: value }), null, 2))
          .entries,
        TODAY,
      );
    const where = `${TABLE_FILE}:3  the approval of "fooAction" under "${FILE}"`;

    it("passes a complete record", () => {
      const { problems, invalid } = problemsOf({
        guard: "requireAuth",
        approval: approval("requireAdmin", { approvedOn: TODAY }),
      });
      expect(problems).toEqual([]);
      expect(invalid.size).toBe(0);
    });

    it.each([
      [
        "not an object",
        { guard: "requireAuth", approval: "yes" },
        `${where} must be an object with "from", "reason", "approvedBy", "approvedOn".`,
      ],
      [
        "a list",
        { guard: "requireAuth", approval: [] },
        `${where} must be an object with "from", "reason", "approvedBy", "approvedOn".`,
      ],
      [
        "without from",
        { guard: "requireAuth", approval: approval(undefined) },
        `${where}: "from" must be what the entry was before it was loosened: "requireAdmin", "requireOwner". An entry that is not weaker than before needs no approval; remove it.`,
      ],
      [
        "with a from that is not stricter",
        { guard: "requireAdmin", approval: approval("requireAuth") },
        `${where}: "from" must be what the entry was before it was loosened: "requireOwner". An entry that is not weaker than before needs no approval; remove it.`,
      ],
      [
        'with "from": "new" on an entry with a guard',
        { guard: "requireAuth", approval: approval("new") },
        `${where}: "from" must be what the entry was before it was loosened: "requireAdmin", "requireOwner". An entry that is not weaker than before needs no approval; remove it.`,
      ],
      [
        "on the strictest entry",
        { guard: "requireOwner", approval: approval("requireOwner") },
        `${where}: requireOwner is the strictest entry, so it needs no approval; remove it.`,
      ],
      [
        "on a public entry with a misspelt from",
        { public: "Sign-up.", approval: approval("requireAdmn") },
        `${where}: "from" must be what the entry was before it was loosened: "requireAuth", "requireAdmin", "requireOwner", "new" ("new" for a new action). An entry that is not weaker than before needs no approval; remove it.`,
      ],
      [
        "with a renamedFrom that is no action name",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", {
            renamedFrom: "src/features/x.ts#fooAction",
          }),
        },
        `${where}: "renamedFrom" must be the name of the removed action it may replace, e.g. "deleteChildAction".`,
      ],
      [
        "with a renamedFrom that is not a string",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { renamedFrom: 1 }),
        },
        `${where}: "renamedFrom" must be the name of the removed action it may replace, e.g. "deleteChildAction".`,
      ],
      [
        'with a renamedFrom and "from": "new"',
        {
          public: "Sign-up.",
          approval: approval("new", { renamedFrom: "deleteChildAction" }),
        },
        `${where}: a renamed action's "from" is the entry of the removed action, not "new".`,
      ],
      [
        "without a reason",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { reason: undefined }),
        },
        `${where}: "reason" must explain it in at least a sentence.`,
      ],
      [
        "with a short reason",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { reason: " ok, approved  " }),
        },
        `${where}: "reason" must explain it in at least a sentence.`,
      ],
      [
        "without approvedBy",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { approvedBy: undefined }),
        },
        `${where}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
      ],
      [
        "with a name instead of a login",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { approvedBy: "the code owner" }),
        },
        `${where}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
      ],
      [
        "with a login that GitHub would not allow",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { approvedBy: "@-owner" }),
        },
        `${where}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
      ],
      [
        "without approvedOn",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { approvedOn: undefined }),
        },
        `${where}: "approvedOn" must be the day of the approval (YYYY-MM-DD).`,
      ],
      [
        "with a day that does not exist",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { approvedOn: "2026-02-30" }),
        },
        `${where}: "approvedOn" must be the day of the approval (YYYY-MM-DD).`,
      ],
      [
        "with another date format",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { approvedOn: "18.12.2026" }),
        },
        `${where}: "approvedOn" must be the day of the approval (YYYY-MM-DD).`,
      ],
      [
        "dated after today",
        {
          guard: "requireAuth",
          approval: approval("requireAdmin", { approvedOn: "2026-12-20" }),
        },
        `${where}: "approvedOn" is 2026-12-20, after today (2026-12-19).`,
      ],
    ])("fails a record %s", (_case, value, message) => {
      const { problems, invalid } = problemsOf(value);
      expect(problems).toEqual([message]);
      expect([...invalid]).toEqual([`${FILE}#fooAction`]);
    });

    it("lists every problem of a record, and reports it once, not again in the comparison", () => {
      const result = compare("requireAdmin", {
        guard: "requireAuth",
        approval: { from: "requireAdmin" },
      });
      expect(result.problems).toEqual([
        `${where}: "reason" must explain it in at least a sentence.`,
        `${where}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
        `${where}: "approvedOn" must be the day of the approval (YYYY-MM-DD).`,
      ]);
      expect(result.unapproved).toEqual([]);
      expect(result.loosened).toEqual([]);
    });
  });

  it("dates approvals in German time", () => {
    // 23:30 UTC on 19 December is already 20 December in Germany.
    expect(germanDay(new Date("2026-12-19T23:30:00Z"))).toBe("2026-12-20");
    expect(germanDay(new Date("2026-07-01T21:59:00Z"))).toBe("2026-07-01");
    expect(germanDay(new Date("2026-07-01T22:00:00Z"))).toBe("2026-07-02");
  });
});

// A new action may be a removed one under a new name: weaker than the
// strictest entry the change removes, it needs an approval that names it.
describe("possible renames", () => {
  const TODAY = "2026-12-19";
  const approval = (from, patch = {}) => ({
    from,
    reason: "Schulbegleiter must load this to fill in their own entries.",
    approvedBy: "@code-owner",
    approvedOn: "2026-12-18",
    ...patch,
  });
  /**
   * A change that drops the actions of `removed` (name -> entry) from FILE
   * and adds those of `added` (name -> entry; the code has exactly these).
   */
  const change = (removed, added) => {
    const guardOf = (value) =>
      typeof value === "string" ? value : (value.guard ?? null);
    const body = Object.entries(added)
      .map(
        ([name, value]) => `export async function ${name}() {
          ${guardOf(value) ? `await ${guardOf(value)}();` : "const x = 1;"}
          return DemoFacade.load();
        }`,
      )
      .join("\n");
    return evaluate({
      sources: [{ file: FILE, text: actionsModule(body) }],
      guardsText: GUARDS_SOURCE,
      tableText: JSON.stringify(tableOf(added), null, 2),
      base: {
        label: "origin/main at 1234567",
        tableText: JSON.stringify(tableOf(removed), null, 2),
      },
      today: TODAY,
    });
  };
  const everything = (result) => [...failures(result), ...result.unapproved];

  it("fails an admin action removed and a new requireAuth action added, without an approval", () => {
    const result = change(
      { deleteChildAction: "requireAdmin" },
      { removeChildAction: "requireAuth" },
    );
    expect(failures(result)).toEqual([]);
    expect(result.unapproved).toEqual([
      `${TABLE_FILE}:3  "removeChildAction" under "${FILE}" is new and requireAuth (any signed-in user, including every Schulbegleiter), while this change removes "deleteChildAction" (requireAdmin). It may be that action under a new name, which lets more people call it, so it needs a person's approval. Give it "requireAdmin" (and the same guard in the code), or, if a person approved the weaker entry, record it next to the entry: "approval": { "from": "requireAdmin", "renamedFrom": "deleteChildAction", "reason": "<why, in at least a sentence>", "approvedBy": "@<GitHub login>", "approvedOn": "YYYY-MM-DD" } (AGENTS.md, section 8).`,
    ]);
    expect(result.loosened).toEqual([]);
  });

  it("passes it with a correct record", () => {
    const result = change(
      { deleteChildAction: "requireAdmin" },
      {
        removeChildAction: {
          guard: "requireAuth",
          approval: approval("requireAdmin", {
            renamedFrom: "deleteChildAction",
          }),
        },
      },
    );
    expect(everything(result)).toEqual([]);
    expect(result.loosened).toEqual([
      {
        file: FILE,
        action: "removeChildAction",
        from: "requireAdmin",
        to: "requireAuth",
        renamedFrom: "deleteChildAction",
      },
    ]);
    expect(formatReport(result)).toContain(
      `1 entry is weaker, each with a person's approval: ${FILE} removeChildAction: requireAdmin -> requireAuth (renamed from deleteChildAction).`,
    );
  });

  it.each([
    ["requireAdmin", "requireAdmin"],
    ["requireAdmin", "requireOwner"],
    ["requireAuth", "requireAuth"],
    ["public", "requireAuth"],
  ])(
    "passes the removal of a %s action plus a new %s action, without an approval",
    (removed, added) => {
      const result = change(
        {
          deleteChildAction:
            removed === "public" ? { public: "Was public." } : removed,
        },
        { removeChildAction: added },
      );
      expect(everything(result)).toEqual([]);
      expect(result.loosened).toEqual([]);
    },
  );

  it("needs a record for the removal of an admin action plus a new public action", () => {
    const signUp = (record) => ({
      signUpAction: { public: "The sign-up form.", ...record },
    });
    const removed = { deleteChildAction: "requireAdmin" };
    expect(change(removed, signUp()).unapproved).toEqual([
      expect.stringContaining(
        `"signUpAction" under "${FILE}" is new and public (anyone, without a login), while this change removes "deleteChildAction" (requireAdmin).`,
      ),
    ]);
    // The record of a new public action is not enough: it may be a rename.
    expect(
      change(removed, signUp({ approval: approval("new") })).unapproved,
    ).toEqual([
      `${TABLE_FILE}:3  "signUpAction" under "${FILE}": its approval says it was loosened from "new", but this change removes "deleteChildAction" (requireAdmin), and a new action weaker than that counts as renamed from it. Ask the person again for this one and record "from": "requireAdmin" and "renamedFrom".`,
    ]);
    expect(
      everything(
        change(
          removed,
          signUp({
            approval: approval("requireAdmin", {
              renamedFrom: "deleteChildAction",
            }),
          }),
        ),
      ),
    ).toEqual([]);
  });

  it("compares with the strictest removed entry, when several are removed", () => {
    const removed = {
      aAction: "requireAuth",
      bAction: "requireOwner",
      cAction: "requireOwner",
    };
    expect(change(removed, { dAction: "requireAdmin" }).unapproved).toEqual([
      expect.stringContaining(
        `while this change removes "bAction", "cAction" (requireOwner). It may be one of them under a new name, which lets more people call it, so it needs a person's approval. Give it "requireOwner" (and the same guard in the code), or, if a person approved the weaker entry, record it next to the entry: "approval": { "from": "requireOwner", "renamedFrom": "<one of them>",`,
      ),
    ]);
    const renamed = (renamedFrom) =>
      change(removed, {
        dAction: {
          guard: "requireAdmin",
          approval: approval("requireOwner", { renamedFrom }),
        },
      });
    expect(renamed("aAction").unapproved).toEqual([
      `${TABLE_FILE}:3  "dAction" under "${FILE}": its approval must name the removed action it may replace: "renamedFrom": one of "bAction", "cAction".`,
    ]);
    expect(everything(renamed("cAction"))).toEqual([]);
    expect(everything(change(removed, { dAction: "requireOwner" }))).toEqual(
      [],
    );
  });

  it("asks for renamedFrom on a possible rename", () => {
    const result = change(
      { deleteChildAction: "requireAdmin" },
      {
        removeChildAction: {
          guard: "requireAuth",
          approval: approval("requireAdmin"),
        },
      },
    );
    expect(result.unapproved).toEqual([
      `${TABLE_FILE}:3  "removeChildAction" under "${FILE}": its approval must name the removed action it may replace: "renamedFrom": "deleteChildAction".`,
    ]);
  });

  it("fails renamedFrom on a loosening that is no rename", () => {
    const result = evaluate({
      sources: [
        {
          file: FILE,
          text: actionsModule(
            "export async function fooAction() { await requireAuth(); }",
          ),
        },
      ],
      guardsText: GUARDS_SOURCE,
      tableText: JSON.stringify(
        tableOf({
          fooAction: {
            guard: "requireAuth",
            approval: approval("requireAdmin", { renamedFrom: "barAction" }),
          },
        }),
      ),
      base: {
        label: "origin/main at 1234567",
        tableText: JSON.stringify(tableOf({ fooAction: "requireAdmin" })),
      },
      today: TODAY,
    });
    expect(result.unapproved).toEqual([
      `${TABLE_FILE}:1  "fooAction" under "${FILE}": its approval says it was renamed from "barAction", but the base lists this action. Remove "renamedFrom".`,
    ]);
  });

  it("keeps a renamed action's record later, but not a changed renamedFrom", () => {
    const renamed = (renamedFrom) => ({
      removeChildAction: {
        guard: "requireAuth",
        approval: approval("requireAdmin", { renamedFrom }),
      },
    });
    expect(
      everything(
        change(renamed("deleteChildAction"), renamed("deleteChildAction")),
      ),
    ).toEqual([]);
    expect(
      change(renamed("deleteChildAction"), renamed("otherAction")).unapproved,
    ).toEqual([
      expect.stringContaining(
        `"removeChildAction" under "${FILE}" has an approval record ("from": "requireAdmin"), but this change does not loosen it`,
      ),
    ]);
  });
});

describe("the guards", () => {
  it("fails when auth-guards.ts no longer exports a guard", () => {
    const result = evaluate({
      sources: [],
      guardsText: GUARDS_SOURCE.replace("requireOwner", "requireHauptadmin"),
      tableText: "{}",
    });
    expect(result.problems).toEqual([
      `${GUARDS_FILE} no longer exports the function requireOwner(). Update GUARDS in scripts/check-action-guards.mjs.`,
    ]);
  });

  it("fails when auth-guards.ts is missing", () => {
    const result = evaluate({
      sources: [],
      guardsText: undefined,
      tableText: "{}",
    });
    expect(result.problems).toEqual([
      `${GUARDS_FILE} is missing. Update GUARDS_FILE in scripts/check-action-guards.mjs.`,
    ]);
  });
});

// The committed table against the real code: the table and the actions agree
// today, and the reviewer's downgrade of deleteChildAction (review of PR #393,
// finding 1) fails the check.
describe("this repository", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const read = (file) => readFileSync(join(root, file), "utf8");
  const sources = () =>
    listSourceFiles(root).map((file) => ({ file, text: read(file) }));
  const run = (files) =>
    evaluate({
      sources: files,
      guardsText: read(GUARDS_FILE),
      tableText: read(TABLE_FILE),
    });

  it("lists every Server Action with the guard it starts with", () => {
    const result = run(sources());
    expect(failures(result)).toEqual([]);
    expect(result.actions.length).toBeGreaterThan(0);
  });

  it("fails when deleteChildAction starts with requireAuth instead of requireAdmin", () => {
    const file = "src/features/children/actions.ts";
    const files = sources().map((source) => {
      if (source.file !== file) return source;
      const start = source.text.indexOf("export const deleteChildAction");
      const guard = source.text.indexOf("await requireAdmin();", start);
      expect(start).toBeGreaterThan(-1);
      expect(guard).toBeGreaterThan(start);
      return {
        file,
        text:
          source.text.slice(0, guard) +
          "await requireAuth();" +
          source.text.slice(guard + "await requireAdmin();".length),
      };
    });
    const result = run(files);
    expect(result.unguarded).toEqual([]);
    expect(result.problems).toEqual([]);
    expect(result.mismatches).toEqual([
      expect.stringMatching(
        /^src\/features\/children\/actions\.ts:\d+ {2}deleteChildAction starts with requireAuth\(\), but scripts\/action-guards\.json says requireAdmin\. /,
      ),
    ]);
  });
});

// The committed table as the base: loosening deleteChildAction in the code
// and the table passes the guard check, but not the comparison, until a
// person's approval is recorded next to it.
describe("this repository, loosened", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const read = (file) => readFileSync(join(root, file), "utf8");
  const file = "src/features/children/actions.ts";
  const loosened = () =>
    listSourceFiles(root).map((path) => {
      const text = read(path);
      if (path !== file) return { file: path, text };
      const start = text.indexOf("export const deleteChildAction");
      const guard = text.indexOf("await requireAdmin();", start);
      return {
        file: path,
        text: `${text.slice(0, guard)}await requireAuth();${text.slice(guard + "await requireAdmin();".length)}`,
      };
    });
  const run = (entry) => {
    const table = JSON.parse(read(TABLE_FILE));
    table[file].deleteChildAction = entry;
    return evaluate({
      sources: loosened(),
      guardsText: read(GUARDS_FILE),
      tableText: JSON.stringify(table, null, 2),
      base: { label: "HEAD", tableText: read(TABLE_FILE) },
      // No `today`: the real table's approvals are checked against the real one.
    });
  };

  it("fails deleteChildAction requireAdmin -> requireAuth in the code and the table, without an approval", () => {
    const result = run("requireAuth");
    expect(failures(result)).toEqual([]);
    expect(result.unapproved).toEqual([
      expect.stringMatching(
        /^scripts\/action-guards\.json:\d+ {2}"deleteChildAction" under "src\/features\/children\/actions\.ts" is requireAuth \(any signed-in user, including every Schulbegleiter\), but it is requireAdmin /,
      ),
    ]);
  });

  it("passes it with a complete approval", () => {
    const result = run({
      guard: "requireAuth",
      approval: {
        from: "requireAdmin",
        reason: "Only an example: no Schulbegleiter may ever delete a child.",
        approvedBy: "@code-owner",
        approvedOn: "2026-12-19",
      },
    });
    expect([...failures(result), ...result.unapproved]).toEqual([]);
    expect(result.loosened).toEqual([
      {
        file,
        action: "deleteChildAction",
        from: "requireAdmin",
        to: "requireAuth",
      },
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
    // Not CI, whatever runs the tests: --base is optional there.
    env: {},
  });
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const writeTable = (table) =>
    write(TABLE_FILE, JSON.stringify(table, null, 2) + "\n");
  /** loadDemoAction as requireAuth with an approval dated `approvedOn`. */
  const tableWithApproval = (approvedOn) =>
    writeTable({
      "src/app/demo/actions.ts": {
        loadDemoAction: {
          guard: "requireAuth",
          approval: {
            from: "requireAdmin",
            reason: "An example of a loosening, approved by a person.",
            approvedBy: "@code-owner",
            approvedOn,
          },
        },
      },
      "src/features/demo/actions.ts": { removeDemoAction: "requireAdmin" },
    });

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
    writeTable({
      "src/app/demo/actions.ts": { loadDemoAction: "requireAuth" },
      "src/features/demo/actions.ts": { removeDemoAction: "requireAdmin" },
    });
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

  it("passes when every action starts with the guard the table lists", () => {
    expect(main([], io())).toBe(0);
    expect(output).toEqual([
      `All 2 Server Actions in 2 "use server" modules start with the sign-in or role check that ${TABLE_FILE} lists (1 requireAuth, 1 requireAdmin, 0 requireOwner, none public).`,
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
        "These Server Actions do not start with a sign-in or role check:",
        `  - src/features/demo/actions.ts:8  removeDemoAction starts with \`await DemoFacade.remove(id);\` instead of a guard. ${TABLE_FILE} says it must start with \`await requireAdmin()\`.`,
        "",
        HOW_TO_FIX,
      ].join("\n"),
    );
    expect(HOW_TO_FIX).toBe(
      'Start each action with the guard from `@/lib/auth-guards` that it needs: requireAuth (any signed-in user, including every Schulbegleiter), requireAdmin (admins and the Hauptadmin, once they have set up 2FA), requireOwner (only the Hauptadmin, once they have set up 2FA). For example `await requireAdmin()`. List the action with that guard in scripts/action-guards.json. If it must work without a login, list it there as `{ "public": "<why>" }` instead.',
    );
  });

  it("fails a downgraded guard and a stale entry", () => {
    write(
      "src/features/demo/actions.ts",
      actionsModule(`export const removeDemoAction = serverAction(async (id: string) => {
        await requireAuth();
        await DemoFacade.remove(id);
      });`),
    );
    writeTable({
      "src/app/demo/actions.ts": {
        loadDemoAction: "requireAuth",
        oldAction: "requireAdmin",
      },
      "src/features/demo/actions.ts": { removeDemoAction: "requireAdmin" },
    });
    expect(main([], io())).toBe(1);
    expect(output.join("\n")).toBe(
      [
        `These Server Actions do not match ${TABLE_FILE}:`,
        `  - src/features/demo/actions.ts:8  removeDemoAction starts with requireAuth(), but ${TABLE_FILE} says requireAdmin. With requireAuth, any signed-in user, including every Schulbegleiter, can call it. Start it with \`await requireAdmin()\` again. Only if that is intended, change its entry to "requireAuth"; that change needs the code owner's approval.`,
        `  - ${TABLE_FILE}:4  lists "oldAction" under "src/app/demo/actions.ts", but there is no such Server Action. Remove the entry, or correct its module or name.`,
      ].join("\n"),
    );
  });

  it("lists unguarded actions, then mismatches, then the other problems", () => {
    write(
      "src/features/demo/actions.ts",
      actionsModule(`export async function removeDemoAction() {}
        export async function newDemoAction() { await requireOwner(); }
        export * from "./more-actions";`),
    );
    expect(main([], io())).toBe(1);
    const report = output.join("\n");
    expect(report).toContain(
      `  - src/features/demo/actions.ts:8  removeDemoAction is empty. ${TABLE_FILE} says it must start with \`await requireAdmin()\`.`,
    );
    expect(report).toContain(
      `${HOW_TO_FIX}\n\nThese Server Actions do not match ${TABLE_FILE}:\n  - src/features/demo/actions.ts:9  newDemoAction starts with requireOwner() but is not in ${TABLE_FILE}. Add "newDemoAction": "requireOwner" under "src/features/demo/actions.ts".\n\n`,
    );
    expect(report).toContain(
      `\n\nThe Server Action guard check found these problems:\n  - src/features/demo/actions.ts:10  re-exports from "./more-actions"`,
    );
  });

  it("fails when the table is missing", () => {
    rmSync(join(root, TABLE_FILE));
    expect(main([], io())).toBe(1);
    expect(output.join("\n")).toBe(
      [
        "The Server Action guard check found these problems:",
        `  - ${TABLE_FILE} is missing. It lists every Server Action with the guard it must start with; restore it.`,
      ].join("\n"),
    );
  });

  describe("with --base", () => {
    const git = (...args) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
    const commitAll = (message) => {
      git("add", "-A");
      git("commit", "-q", "-m", message);
    };
    const removeDemo = (guard) =>
      write(
        "src/features/demo/actions.ts",
        actionsModule(`export const removeDemoAction = serverAction(async (id: string) => {
          await ${guard}();
          await DemoFacade.remove(id);
        });`),
      );
    const tableWith = (removeDemoAction) =>
      writeTable({
        "src/app/demo/actions.ts": { loadDemoAction: "requireAuth" },
        "src/features/demo/actions.ts": { removeDemoAction },
      });

    beforeEach(() => {
      git("init", "-q", "-b", "main");
      commitAll("base");
      git("checkout", "-q", "-b", "feature");
    });

    it("compares with the table at the merge base", () => {
      removeDemo("requireOwner");
      tableWith("requireOwner");
      commitAll("stricter");
      expect(main(["--base", "main"], io())).toBe(0);
      const commit = git("rev-parse", "--short=7", "main").trim();
      expect(output).toEqual([
        `All 2 Server Actions in 2 "use server" modules start with the sign-in or role check that ${TABLE_FILE} lists (1 requireAuth, 0 requireAdmin, 1 requireOwner, none public). Compared with the base (main at ${commit}), no entry is weaker.`,
      ]);
    });

    it("fails a weaker entry without an approval, also before it is committed", () => {
      removeDemo("requireAuth");
      tableWith("requireAuth");
      expect(main(["--base=main"], io())).toBe(1);
      expect(output.join("\n")).toContain(
        `"removeDemoAction" under "src/features/demo/actions.ts" is requireAuth (any signed-in user, including every Schulbegleiter), but it is requireAdmin (admins and the Hauptadmin, once they have set up 2FA) on the base.`,
      );
    });

    it("compares with the merge base, not with a base that moved on", () => {
      // The base loosens the action after the branch was made, with an
      // approval; the branch still has the old entry and is not weaker.
      git("checkout", "-q", "main");
      removeDemo("requireAuth");
      tableWith({
        guard: "requireAuth",
        approval: {
          from: "requireAdmin",
          reason: "An example of a loosening on the base branch.",
          approvedBy: "@code-owner",
          approvedOn: "2026-12-01",
        },
      });
      commitAll("loosened on main");
      git("checkout", "-q", "feature");
      expect(main(["--base", "main"], io())).toBe(0);
    });

    it("treats every action as new when the base has no table yet", () => {
      git("rm", "-q", TABLE_FILE);
      git("commit", "-q", "-m", "no table");
      git("checkout", "-q", "-b", "with-table");
      git("checkout", "-q", "main", "--", ".");
      writeTable({
        "src/app/demo/actions.ts": { loadDemoAction: "requireAuth" },
        "src/features/demo/actions.ts": { removeDemoAction: "requireAdmin" },
      });
      expect(main(["--base", "feature"], io())).toBe(0);
      expect(output.join("\n")).toMatch(
        /Compared with the base \(feature at [0-9a-f]{7}, without a table yet\), no entry is weaker\.$/,
      );
    });

    it("fails when git cannot find the base", () => {
      expect(main(["--base", "origin/gone"], io())).toBe(2);
      expect(output.join("\n")).toMatch(
        /^Could not read scripts\/action-guards\.json at the merge base of origin\/gone and HEAD\. Is the base fetched, with enough history for a merge base\?\n/,
      );
    });
  });

  it.each([
    [["--base"], "--base needs a git ref"],
    [["--base="], "--base needs a git ref"],
    [["--base", "--fix"], '--base must be a git ref, got "--fix"'],
    [["--base", "a", "--base", "b"], "--base given twice"],
    [["main"], "Unknown argument: main"],
  ])("refuses %j", (argv, message) => {
    expect(main(argv, io())).toBe(2);
    expect(output).toEqual([
      `${message}\n\nUsage: node scripts/check-action-guards.mjs [--base <git ref>]`,
    ]);
  });

  it("requires --base in CI, so that the comparison cannot be left out", () => {
    for (const CI of ["true", "1", "TRUE"]) {
      output = [];
      expect(main([], { ...io(), env: { CI } })).toBe(2);
      expect(output).toEqual([
        "In CI, --base is required: without it the check cannot tell whether an entry of the table is weaker than on the base.\n\nUsage: node scripts/check-action-guards.mjs [--base <git ref>]",
      ]);
    }
    expect(parseArgs([], { CI: "false" })).toEqual({ base: undefined });
    expect(parseArgs(["--base", "x"], { CI: "true" })).toEqual({ base: "x" });
  });

  it("dates approvals with the German day of `now`", () => {
    tableWithApproval("2026-12-20");
    expect(main([], { ...io(), now: new Date("2026-12-19T23:30:00Z") })).toBe(
      0,
    );
    expect(main([], { ...io(), now: new Date("2026-12-19T22:30:00Z") })).toBe(
      1,
    );
    expect(output.at(-1)).toContain(
      '"approvedOn" is 2026-12-20, after today (2026-12-19).',
    );
  });

  it("takes no other arguments than --base", () => {
    expect(main(["--fix"], io())).toBe(2);
    expect(output).toEqual([
      "Unknown argument: --fix\n\nUsage: node scripts/check-action-guards.mjs [--base <git ref>]",
    ]);
  });
});
