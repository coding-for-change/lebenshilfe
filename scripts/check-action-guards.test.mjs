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
  evaluate,
  formatReport,
  GUARDS_FILE,
  HOW_TO_FIX,
  listSourceFiles,
  main,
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
  ])("fails an entry that is %s, and only once", (_case, value) => {
    const result = evaluate({
      sources: [{ file: FILE, text: deleteChild("requireAdmin") }],
      guardsText: GUARDS_SOURCE,
      tableText: `{\n  "${FILE}": {\n    "deleteChildAction": ${JSON.stringify(value)}\n  }\n}\n`,
    });
    expect(result.mismatches).toEqual([]);
    expect(result.problems).toEqual([
      `${TABLE_FILE}:3  "deleteChildAction" under "${FILE}" is \`${JSON.stringify(value)}\`. Use one of "requireAuth", "requireAdmin", "requireOwner", or { "public": "<why it needs no login>" }.`,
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
  const writeTable = (table) =>
    write(TABLE_FILE, JSON.stringify(table, null, 2) + "\n");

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

  it("takes no arguments", () => {
    expect(main(["--fix"], io())).toBe(2);
    expect(output).toEqual([
      "Usage: node scripts/check-action-guards.mjs (takes no arguments)",
    ]);
  });
});
