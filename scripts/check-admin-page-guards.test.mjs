import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// scripts/check-admin-page-guards.mjs checks the pages under src/app/admin of
// the directory it runs in, as soon as it is loaded, and ends with
// process.exit(1) when a page does not call `await requireAdmin()` or
// `await requireOwner()` itself. Each test writes a few pages into a temporary
// folder and runs the script there: loaded in this process (so its coverage
// counts), with process.exit replaced, and once as a child process, the way
// CI runs it.

const SCRIPT = fileURLToPath(
  new URL("./check-admin-page-guards.mjs", import.meta.url),
);
const HEADER =
  "These admin pages do not call `await requireAdmin()` themselves:";

/** An admin page whose first statement is `firstLine`. */
const page = (
  firstLine,
) => `import { requireAdmin, requireAuth, requireOwner } from "@/lib/auth-guards";
import { ChildrenFacade } from "@/features/children/facade";

export default async function Page() {
  ${firstLine}
  const children = await ChildrenFacade.listChildren();
  return <ChildrenTable children={children} />;
}
`;

const GUARDED = page("await requireAdmin();");

let root;
const startDirectory = process.cwd();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-admin-page-guards-"));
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
  write(files);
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
    await import("./check-admin-page-guards.mjs");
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

/** The pages a failed run lists, without the header. */
const listed = (stderr) =>
  stderr
    .split("\n")
    .filter((line) => line.startsWith("  - "))
    .map((line) => line.slice(4))
    .sort();

describe("passes", () => {
  it("when every page, at any depth, awaits requireAdmin or requireOwner, and counts them", async () => {
    const result = await check({
      "src/app/admin/page.tsx": GUARDED,
      "src/app/admin/children/[id]/page.tsx": GUARDED,
      "src/app/admin/users/page.tsx": page(
        "const owner = await requireOwner();",
      ),
      "src/app/admin/export/page.ts": page("await  requireAdmin();"),
    });

    expect(result).toEqual({
      code: 0,
      stdout: "All 4 admin pages check admin access.",
      stderr: "",
    });
  });

  it("checks only page files: a layout, a component or an actions module needs no guard of its own", async () => {
    const result = await check({
      "src/app/admin/page.tsx": GUARDED,
      "src/app/admin/layout.tsx": page(""),
      "src/app/admin/children/children-table.tsx": page(""),
      "src/app/admin/children/actions.ts": page(""),
      "src/app/admin/children/page.tsx.bak": page(""),
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toBe("All 1 admin pages check admin access.");
  });

  it("checks nothing outside src/app/admin", async () => {
    const result = await check({
      "src/app/admin/page.tsx": GUARDED,
      "src/app/login/page.tsx": page(""),
      "src/app/page.tsx": page(""),
    });

    expect(result.code).toBe(0);
  });
});

describe("fails with exit code 1 and lists the page", () => {
  it("for a page that loads data without any guard", async () => {
    const result = await check({
      "src/app/admin/page.tsx": GUARDED,
      "src/app/admin/children/page.tsx": page(""),
    });

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.split("\n")[0]).toBe(HEADER);
    expect(listed(result.stderr)).toEqual(["src/app/admin/children/page.tsx"]);
  });

  it("for a page that only checks the sign-in, which every Schulbegleiter passes", async () => {
    const result = await check({
      "src/app/admin/children/page.tsx": page("await requireAuth();"),
    });

    expect(result.code).toBe(1);
    expect(listed(result.stderr)).toEqual(["src/app/admin/children/page.tsx"]);
  });

  it("for a guard that is called but not awaited, so its redirect never stops the page", async () => {
    const result = await check({
      "src/app/admin/children/page.tsx": page("requireAdmin();"),
      "src/app/admin/users/page.tsx": page("void requireOwner();"),
    });

    expect(result.code).toBe(1);
    expect(listed(result.stderr)).toEqual([
      "src/app/admin/children/page.tsx",
      "src/app/admin/users/page.tsx",
    ]);
  });

  it("listing every unguarded page, at any depth, and no guarded one", async () => {
    const result = await check({
      "src/app/admin/page.tsx": GUARDED,
      "src/app/admin/children/page.tsx": page(""),
      "src/app/admin/children/[id]/page.tsx": page(""),
      "src/app/admin/settings/page.ts": page(""),
      "src/app/admin/users/page.tsx": GUARDED,
    });

    expect(result.code).toBe(1);
    expect(listed(result.stderr)).toEqual([
      "src/app/admin/children/[id]/page.tsx",
      "src/app/admin/children/page.tsx",
      "src/app/admin/settings/page.ts",
    ]);
  });

  it("rather than passing, when there is no src/app/admin folder where it runs", async () => {
    vi.resetModules();
    process.chdir(root);
    try {
      await expect(import("./check-admin-page-guards.mjs")).rejects.toThrow(
        "ENOENT",
      );
    } finally {
      process.chdir(startDirectory);
    }
  });
});

describe("run as CI runs it", () => {
  it("exits with 1 and the page on stderr, or with 0", () => {
    write({ "src/app/admin/children/page.tsx": page("") });

    const failing = spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      encoding: "utf8",
    });
    expect(failing.status).toBe(1);
    expect(failing.stderr).toContain(HEADER);
    expect(failing.stderr).toContain("  - src/app/admin/children/page.tsx");

    write({ "src/app/admin/children/page.tsx": GUARDED });
    const passing = spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      encoding: "utf8",
    });
    expect(passing.status).toBe(0);
    expect(passing.stdout.trim()).toBe("All 1 admin pages check admin access.");
  });
});
