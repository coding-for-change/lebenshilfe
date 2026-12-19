import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// scripts/check-action-calls.mjs checks the src/ folder of the directory it
// runs in, as soon as it is loaded, and ends with process.exit(1) when a
// Server Action is called without runAction(). Each test writes a small
// source tree into a temporary folder and runs the script there: loaded in
// this process (so its coverage counts), with process.exit replaced, and
// once as a child process, the way CI runs it.

const SCRIPT = fileURLToPath(
  new URL("./check-action-calls.mjs", import.meta.url),
);
const HEADER = "Server Action calls must go through runAction():";
const PASSED = "All Server Action calls go through runAction().";

// A feature's "use server" module. The check skips files named actions.ts.
const ACTIONS = `"use server";
import { serverAction } from "@/lib/server-action";
export const saveAction = serverAction(async (id: string) => id);
export const removeAction = serverAction(async (id: string) => id);
`;

/** A component of the demo feature that imports the actions like the app does. */
const component = (body, imports = "saveAction") => `"use client";
import { runAction } from "@/lib/run-action";
import { ${imports} } from "../actions";

${body}
`;

const COMPONENT = "src/features/demo/components/demo-button.tsx";

let root;
const startDirectory = process.cwd();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-action-calls-"));
});

afterEach(() => {
  process.chdir(startDirectory);
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function write(files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

class ExitCalled extends Error {
  constructor(code) {
    super(`process.exit(${code})`);
    this.code = code;
  }
}

/**
 * Writes `files` (repository path → text) and runs the check on them in this
 * process. Returns the exit code (0 when it never called process.exit) and
 * what it printed.
 */
async function check(files) {
  write({ "src/features/demo/actions.ts": ACTIONS, ...files });
  const stdout = [];
  const stderr = [];
  vi.spyOn(console, "log").mockImplementation((text) => stdout.push(text));
  vi.spyOn(console, "error").mockImplementation((text) => stderr.push(text));
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new ExitCalled(code);
  });
  vi.resetModules();
  process.chdir(root);
  try {
    await import("./check-action-calls.mjs");
    return { code: 0, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  } catch (error) {
    if (!(error instanceof ExitCalled)) throw error;
    return {
      code: error.code,
      stdout: stdout.join("\n"),
      stderr: stderr.join("\n"),
    };
  } finally {
    process.chdir(startDirectory);
  }
}

/** The problem lines of a failed run, without the header. */
const problems = (stderr) =>
  stderr
    .split("\n")
    .filter((line) => line.startsWith("  - "))
    .map((line) => line.slice(4));

describe("passes", () => {
  it("an action called as the direct argument of runAction, and a type use of it", async () => {
    const result = await check({
      [COMPONENT]: component(
        `type Saved = Awaited<ReturnType<typeof saveAction>>;
export async function save(id: string): Promise<unknown> {
  return runAction(saveAction(id));
}`,
      ),
    });

    expect(result).toEqual({ code: 0, stdout: PASSED, stderr: "" });
  });

  it("type-only imports, and calls of functions from modules that are not actions", async () => {
    const result = await check({
      [COMPONENT]: `import type { saveAction } from "../actions";
import { type removeAction } from "@/features/demo/actions";
import { loadAction } from "../queries";
type A = typeof saveAction | typeof removeAction;
export const load = () => loadAction("1");
`,
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toBe(PASSED);
  });

  it("the one listed value use: the root layout hands setMapsConsentAction to the consent provider", async () => {
    const result = await check({
      "src/app/layout.tsx": `import { setMapsConsentAction } from "@/features/consent/actions";
export default function Layout() {
  return <MapsConsentProvider onSetConsent={setMapsConsentAction} />;
}
`,
    });

    expect(result.code).toBe(0);
  });

  it("ignores the generated Prisma client and files that are not .ts or .tsx", async () => {
    const result = await check({
      "src/generated/prisma/client.ts": `import { saveAction } from "@/features/demo/actions";
await saveAction("1");
`,
      "src/features/demo/components/legacy.js": `import { saveAction } from "../actions";
await saveAction("1");
`,
    });

    expect(result.code).toBe(0);
  });
});

describe("fails with exit code 1 and names file and line", () => {
  it("for a bare call whose refusal would be ignored", async () => {
    const result = await check({
      [COMPONENT]: component(`export async function save(id: string) {
  await saveAction(id);
}`),
    });

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.split("\n")[0]).toBe(HEADER);
    expect(problems(result.stderr)).toEqual([
      `${COMPONENT}:6  saveAction(…) is not wrapped in runAction(…)`,
    ]);
  });

  it("for a call that is wrapped in something else before it reaches runAction", async () => {
    const result = await check({
      [COMPONENT]: component(`export async function save(id: string) {
  await runAction(withRetry(saveAction(id)));
  await runAction(Promise.resolve(), saveAction(id));
}`),
    });

    expect(result.code).toBe(1);
    expect(problems(result.stderr)).toEqual([
      `${COMPONENT}:6  saveAction(…) is not wrapped in runAction(…)`,
      `${COMPONENT}:7  saveAction(…) is not wrapped in runAction(…)`,
    ]);
  });

  it("for an action passed on as a value, which the receiver might call bare", async () => {
    const result = await check({
      [COMPONENT]: component(`export function Form() {
  return <form action={saveAction} />;
}`),
    });

    expect(result.code).toBe(1);
    expect(problems(result.stderr)).toEqual([
      `${COMPONENT}:6  saveAction is passed on as a value; call it through runAction(…)`,
    ]);
  });

  it("for an action imported under another name", async () => {
    const result = await check({
      [COMPONENT]: component(
        `export const save = (id: string) => store(id);`,
        "saveAction as store",
      ),
    });

    expect(result.code).toBe(1);
    expect(problems(result.stderr)).toEqual([
      `${COMPONENT}:5  store(…) is not wrapped in runAction(…)`,
    ]);
  });

  it("for setMapsConsentAction passed on anywhere but the root layout, and for another action passed on there", async () => {
    const result = await check({
      "src/app/settings/page.tsx": `import { setMapsConsentAction } from "@/features/consent/actions";
export default function Page() {
  return <MapsConsentProvider onSetConsent={setMapsConsentAction} />;
}
`,
      "src/app/layout.tsx": `import { saveAction } from "@/features/demo/actions";
export default function Layout() {
  return <Provider onSave={saveAction} />;
}
`,
    });

    expect(result.code).toBe(1);
    expect(problems(result.stderr).sort()).toEqual([
      "src/app/layout.tsx:3  saveAction is passed on as a value; call it through runAction(…)",
      "src/app/settings/page.tsx:3  setMapsConsentAction is passed on as a value; call it through runAction(…)",
    ]);
  });

  it("listing every problem in every file, not only the first", async () => {
    const result = await check({
      [COMPONENT]: component(
        `export async function save(id: string) {
  await saveAction(id);
  await runAction(removeAction(id));
  await removeAction(id);
}`,
        "saveAction, removeAction",
      ),
      "src/app/admin/demo/client.tsx": `import { removeAction } from "@/features/demo/actions";
export const remove = (id: string) => removeAction(id);
`,
    });

    expect(result.code).toBe(1);
    expect(problems(result.stderr).sort()).toEqual([
      "src/app/admin/demo/client.tsx:2  removeAction(…) is not wrapped in runAction(…)",
      `${COMPONENT}:6  saveAction(…) is not wrapped in runAction(…)`,
      `${COMPONENT}:8  removeAction(…) is not wrapped in runAction(…)`,
    ]);
  });

  it("rather than passing, when there is no src folder where it runs", async () => {
    rmSync(join(root, "src"), { recursive: true, force: true });
    vi.resetModules();
    process.chdir(root);
    try {
      await expect(import("./check-action-calls.mjs")).rejects.toThrow(
        "ENOENT",
      );
    } finally {
      process.chdir(startDirectory);
    }
  });
});

describe("run as CI runs it", () => {
  it("exits with 1 and the problem on stderr, or with 0", () => {
    write({
      "src/features/demo/actions.ts": ACTIONS,
      [COMPONENT]: component(`export async function save(id: string) {
  await saveAction(id);
}`),
    });

    const failing = spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      encoding: "utf8",
    });
    expect(failing.status).toBe(1);
    expect(failing.stderr).toContain(HEADER);
    expect(failing.stderr).toContain(
      `${COMPONENT}:6  saveAction(…) is not wrapped in runAction(…)`,
    );

    write({
      [COMPONENT]: component(`export async function save(id: string) {
  await runAction(saveAction(id));
}`),
    });
    const passing = spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      encoding: "utf8",
    });
    expect(passing.status).toBe(0);
    expect(passing.stdout.trim()).toBe(PASSED);
  });
});
