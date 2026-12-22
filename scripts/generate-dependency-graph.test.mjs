import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  classifyImport,
  collectGraph,
  firstDifference,
  gitFiles,
  GraphError,
  isEntryPoint,
  isUseCaseFile,
  main,
  mermaidIds,
  normalizeGraph,
  OUTPUT_FILE,
  parseArgs,
  parseImports,
  renderMarkdown,
  renderMermaid,
  renderTable,
  toUseCaseName,
  UsageError,
} from "./generate-dependency-graph.mjs";

const SCRIPT = fileURLToPath(
  new URL("./generate-dependency-graph.mjs", import.meta.url),
);

/** A use case in a graph, with the lists it does not name left empty. */
const useCase = (name, lists = {}) => ({
  name,
  features: [],
  featureFiles: [],
  database: [],
  useCases: [],
  ...lists,
});

describe("parseImports", () => {
  it.for([
    ['import { A } from "@/x";', ["@/x"]],
    ['import A from "@/x";', ["@/x"]],
    ['import * as A from "@/x";', ["@/x"]],
    ['import A, { B } from "@/x";', ["@/x"]],
    ['import "@/x";', ["@/x"]],
    ["import { A } from '@/x'", ["@/x"]],
    ['import {\n  A,\n  B,\n} from "@/x";', ["@/x"]],
    ['import { type A, B } from "@/x";', ["@/x"]],
    ['import A, { type B } from "@/x";', ["@/x"]],
    ['export * from "@/x";', ["@/x"]],
    ['export * as A from "@/x";', ["@/x"]],
    ['export { A } from "@/x";', ["@/x"]],
    ['import A = require("@/x");', ["@/x"]],
    ['const A = await import("@/x");', ["@/x"]],
    ["const A = await import(`@/x`);", ["@/x"]],
    ['function f() { return require("@/x"); }', ["@/x"]],
  ])("counts %j", ([source, expected]) => {
    expect(parseImports(source)).toEqual(expected);
  });

  it.for([
    ['import type { A } from "@/x";'],
    ['import type A from "@/x";'],
    ['import { type A, type B } from "@/x";'],
    ['export type { A } from "@/x";'],
    ['export { type A } from "@/x";'],
    ['import type A = require("@/x");'],
    ['let a: typeof import("@/x");'],
    ['const name = "@/x"; await import(name);'],
    ["await import(`@/${name}`);"],
    ['// import { A } from "@/x";'],
    ['/* import { A } from "@/x"; */'],
    ["const text = 'import { A } from \"@/x\"';"],
    ["export { A };\nconst A = 1;"],
  ])("ignores %j", ([source]) => {
    expect(parseImports(source)).toEqual([]);
  });

  it("parses TSX", () => {
    const source = 'import { A } from "@/x";\nexport const B = () => <A />;';
    expect(parseImports(source, "b.tsx")).toEqual(["@/x"]);
  });

  it("returns each specifier once, sorted", () => {
    const source = [
      'import { B } from "@/b";',
      'import { A } from "@/a";',
      'import { C } from "@/b";',
      'export * from "@/a";',
    ].join("\n");
    expect(parseImports(source)).toEqual(["@/a", "@/b"]);
  });
});

describe("classifyImport", () => {
  const from = "src/use-cases/a.ts";

  it.for([
    ["@/features/users", "users"],
    ["@/features/users/facade", "users"],
    ["@/features/users/index", "users"],
    ["@/features/users/facade.ts", "users"],
    ["@/features/school-assistants/facade", "school-assistants"],
    ["../features/users/facade", "users"],
    ["../features/users", "users"],
    ["@/features/users/", "users"],
    ["../features/users/", "users"],
  ])("%s is the feature %s", ([specifier, name]) => {
    expect(classifyImport(specifier, from)).toEqual({ kind: "feature", name });
  });

  it.for([
    ["./b", "b"],
    ["./b.ts", "b"],
    ["@/use-cases/b", "b"],
    ["./nested/c", "nested/c"],
    ["./nested", "nested"],
    ["./nested/index", "nested"],
    ["./nested/", "nested"],
    ["@/use-cases/b/", "b"],
  ])("%s is the use case %s", ([specifier, name]) => {
    expect(classifyImport(specifier, from)).toEqual({ kind: "use-case", name });
  });

  it("resolves relative imports from a nested use case", () => {
    expect(classifyImport("../b", "src/use-cases/nested/c.ts")).toEqual({
      kind: "use-case",
      name: "b",
    });
    expect(
      classifyImport("../../features/users", "src/use-cases/nested/c.ts"),
    ).toEqual({ kind: "feature", name: "users" });
  });

  it.for([
    ["@/features/users/schemas", "users", "users/schemas"],
    ["@/features/users/schemas.ts", "users", "users/schemas"],
    ["@/features/users/services", "users", "users/services"],
    ["@/features/users/components/table", "users", "users/components/table"],
    ["../features/timesheet/schemas", "timesheet", "timesheet/schemas"],
  ])("%s is the feature file %s", ([specifier, name, file]) => {
    expect(classifyImport(specifier, from)).toEqual({
      kind: "feature-file",
      name,
      file,
    });
  });

  it.for([
    ["@/lib/child-matching", "src/lib/child-matching.ts"],
    ["../lib/child-matching", "src/lib/child-matching.ts"],
    ["@/lib/prisma", "src/lib/prisma.ts"],
  ])("%s is the database module %s", ([specifier, name]) => {
    expect(classifyImport(specifier, from)).toEqual({ kind: "database", name });
  });

  it.for([
    ["@/use-cases"],
    ["@/use-cases/"],
    ["@/use-cases/index"],
    ["."],
    ["./"],
    ["./index"],
  ])("%s is the use case barrel", ([specifier]) => {
    expect(classifyImport(specifier, from)).toEqual({
      kind: "use-case-barrel",
    });
  });

  it.for([
    ["@/lib/auth-guards"],
    ["@/lib/utils"],
    ["@/generated/prisma/client"],
    ["@/features"],
    ["react"],
    ["node:fs"],
  ])("%s is none of these", ([specifier]) => {
    expect(classifyImport(specifier, from)).toBeNull();
  });
});

describe("toUseCaseName", () => {
  it.for([
    ["src/use-cases/a.ts", "a"],
    ["src/use-cases/nested/c.tsx", "nested/c"],
    ["src/use-cases/nested/index.ts", "nested"],
  ])("%s is %s", ([path, name]) => {
    expect(toUseCaseName(path)).toBe(name);
  });
});

describe("isUseCaseFile", () => {
  it.for([
    ["src/use-cases/a.ts"],
    ["src/use-cases/nested/c.tsx"],
    ["src/use-cases/nested/index.ts"],
  ])("%s is a use case", ([file]) => {
    expect(isUseCaseFile(file)).toBe(true);
  });

  it.for([
    ["src/use-cases/a.test.ts"],
    ["src/use-cases/a.spec.ts"],
    ["src/use-cases/types.d.ts"],
    ["src/use-cases/__tests__/helpers.ts"],
    ["src/use-cases/nested/__tests__/fixture.ts"],
    ["src/use-cases/index.ts"],
    ["src/use-cases/README.md"],
    ["src/features/users/facade.ts"],
  ])("%s is not", ([file]) => {
    expect(isUseCaseFile(file)).toBe(false);
  });
});

describe("normalizeGraph", () => {
  it("sorts, removes duplicates and self-calls, and adds used features", () => {
    const graph = normalizeGraph({
      useCases: [
        { name: "b", features: ["users", "children", "users"], useCases: [] },
        { name: "a", features: ["missing"], useCases: ["b", "a", "b"] },
        { name: "b", features: ["timesheet"], useCases: ["c"] },
      ],
      features: ["users", "consent", "children"],
    });
    expect(graph).toEqual({
      useCases: [
        useCase("a", { features: ["missing"], useCases: ["b"] }),
        useCase("b", {
          features: ["children", "timesheet", "users"],
          useCases: ["c"],
        }),
      ],
      features: ["children", "consent", "missing", "timesheet", "users"],
    });
  });

  it("sorts feature files and database modules, and adds their features", () => {
    const graph = normalizeGraph({
      useCases: [
        useCase("a", {
          featureFiles: ["users/schemas", "children/schemas", "users/schemas"],
          database: ["src/lib/prisma.ts", "src/lib/child-matching.ts"],
        }),
      ],
      features: [],
    });
    expect(graph).toEqual({
      useCases: [
        useCase("a", {
          featureFiles: ["children/schemas", "users/schemas"],
          database: ["src/lib/child-matching.ts", "src/lib/prisma.ts"],
        }),
      ],
      features: ["children", "users"],
    });
  });

  it("does not depend on the input order", () => {
    const useCases = [
      { name: "z", features: ["b", "a"], useCases: ["y"] },
      { name: "y", features: ["c"], useCases: [] },
      { name: "Y", features: ["a"], useCases: [] },
    ];
    const forward = normalizeGraph({ useCases, features: ["c", "a", "b"] });
    const backward = normalizeGraph({
      useCases: useCases.map((u) => ({
        ...u,
        features: [...u.features].reverse(),
      })),
      features: ["b", "a", "c"],
    });
    expect(backward).toEqual(forward);
    // Code-unit order, not locale order: upper case first.
    expect(forward.useCases.map((u) => u.name)).toEqual(["Y", "y", "z"]);
  });
});

const sample = normalizeGraph({
  useCases: [
    {
      name: "create-school-assistant",
      features: ["users", "invitations", "school-assistants"],
      useCases: [],
    },
    {
      name: "create-indirect-event",
      features: ["vertretung-requests"],
      featureFiles: ["timesheet/schemas"],
      database: ["src/lib/child-matching.ts"],
      useCases: ["create-timesheet-event"],
    },
    {
      name: "create-timesheet-event",
      features: ["timesheet", "children"],
      useCases: [],
    },
  ],
  features: ["consent", "users", "children"],
});

describe("mermaidIds", () => {
  it("prefixes names and replaces other characters", () => {
    expect([...mermaidIds("uc", ["a-b", "nested/c"])]).toEqual([
      ["a-b", "uc_a_b"],
      ["nested/c", "uc_nested_c"],
    ]);
  });

  it("keeps colliding ids apart", () => {
    expect([...mermaidIds("f", ["a-b", "a_b", "a.b"]).values()]).toEqual([
      "f_a_b",
      "f_a_b_2",
      "f_a_b_3",
    ]);
  });
});

describe("renderMermaid", () => {
  it("labels arrows to other feature files and draws database modules", () => {
    const graph = normalizeGraph({
      useCases: [
        useCase("a", {
          features: ["users"],
          featureFiles: ["users/schemas", "timesheet/components/form"],
          database: ["src/lib/child-matching.ts"],
        }),
      ],
      features: [],
    });
    expect(renderMermaid(graph)).toBe(
      [
        "flowchart LR",
        '  subgraph use_cases["Use cases"]',
        '    uc_a["a"]',
        "  end",
        '  subgraph features["Features"]',
        '    f_timesheet["timesheet"]',
        '    f_users["users"]',
        "  end",
        '  subgraph database["Database access in src/lib"]',
        '    db_src_lib_child_matching_ts["src/lib/child-matching.ts"]',
        "  end",
        "  uc_a --> f_users",
        '  uc_a -->|"components/form"| f_timesheet',
        '  uc_a -->|"schemas"| f_users',
        "  uc_a --> db_src_lib_child_matching_ts",
      ].join("\n"),
    );
  });

  it("draws use cases on the left and the features they use on the right", () => {
    expect(renderMermaid(sample)).toBe(
      [
        "flowchart LR",
        '  subgraph use_cases["Use cases"]',
        '    uc_create_indirect_event["create-indirect-event"]',
        '    uc_create_school_assistant["create-school-assistant"]',
        '    uc_create_timesheet_event["create-timesheet-event"]',
        "  end",
        '  subgraph features["Features"]',
        '    f_children["children"]',
        '    f_invitations["invitations"]',
        '    f_school_assistants["school-assistants"]',
        '    f_timesheet["timesheet"]',
        '    f_users["users"]',
        '    f_vertretung_requests["vertretung-requests"]',
        "  end",
        '  subgraph database["Database access in src/lib"]',
        '    db_src_lib_child_matching_ts["src/lib/child-matching.ts"]',
        "  end",
        "  uc_create_indirect_event --> f_vertretung_requests",
        '  uc_create_indirect_event -->|"schemas"| f_timesheet',
        "  uc_create_indirect_event --> db_src_lib_child_matching_ts",
        "  uc_create_indirect_event -.-> uc_create_timesheet_event",
        "  uc_create_school_assistant --> f_invitations",
        "  uc_create_school_assistant --> f_school_assistants",
        "  uc_create_school_assistant --> f_users",
        "  uc_create_timesheet_event --> f_children",
        "  uc_create_timesheet_event --> f_timesheet",
      ].join("\n"),
    );
  });

  it("draws a called use case that has no file of its own", () => {
    const graph = normalizeGraph({
      useCases: [{ name: "a", features: [], useCases: ["gone"] }],
      features: [],
    });
    const mermaid = renderMermaid(graph);
    expect(mermaid).toContain('    uc_gone["gone"]');
    expect(mermaid).toContain("  uc_a -.-> uc_gone");
  });

  it("escapes quotes in labels", () => {
    const graph = normalizeGraph({
      useCases: [{ name: 'say"hi', features: [], useCases: [] }],
      features: [],
    });
    expect(renderMermaid(graph)).toContain('uc_say_hi["say#quot;hi"]');
  });
});

describe("renderTable", () => {
  it("lists every use case with its features and calls, padded", () => {
    expect(renderTable(sample)).toBe(
      [
        "| Use case                  | Features (facade)                           | Other feature files | Database (src/lib)          | Calls use cases          |",
        "| ------------------------- | ------------------------------------------- | ------------------- | --------------------------- | ------------------------ |",
        "| `create-indirect-event`   | `vertretung-requests`                       | `timesheet/schemas` | `src/lib/child-matching.ts` | `create-timesheet-event` |",
        "| `create-school-assistant` | `invitations`, `school-assistants`, `users` | —                   | —                           | —                        |",
        "| `create-timesheet-event`  | `children`, `timesheet`                     | —                   | —                           | —                        |",
      ].join("\n"),
    );
  });

  it("escapes pipes", () => {
    const graph = normalizeGraph({
      useCases: [{ name: "a|b", features: [], useCases: [] }],
      features: [],
    });
    expect(renderTable(graph).split("\n")[2]).toMatch(
      /^\| `a\\\|b` +\| — +\| — +\| — +\| — +\|$/,
    );
  });
});

describe("renderMarkdown", () => {
  const markdown = renderMarkdown(sample);

  it("says it is generated and how to regenerate it", () => {
    expect(markdown.split("\n")[0]).toMatch(
      /^<!-- Generated by scripts\/generate-dependency-graph\.mjs\. Do not edit by hand/,
    );
    expect(markdown).toContain("`npm run docs:graph`");
    expect(markdown).toContain(
      "`node scripts/generate-dependency-graph.mjs --check`",
    );
  });

  it("puts the diagram before the table", () => {
    const diagram = markdown.indexOf(
      "```mermaid\n" + renderMermaid(sample) + "\n```",
    );
    const table = markdown.indexOf(renderTable(sample));
    expect(diagram).toBeGreaterThan(0);
    expect(table).toBeGreaterThan(diagram);
  });

  it("lists the features whose facade no use case calls", () => {
    const line =
      "Features whose facade no use case calls (server actions may still call them):";
    expect(markdown).toContain(`${line} \`consent\`.`);
    const allUsed = normalizeGraph({
      useCases: [{ name: "a", features: ["users"], useCases: [] }],
      features: ["users"],
    });
    expect(renderMarkdown(allUsed)).toContain(`${line} —.`);
    // Importing only a feature's schemas does not call its facade.
    const schemasOnly = normalizeGraph({
      useCases: [useCase("a", { featureFiles: ["users/schemas"] })],
      features: ["users"],
    });
    expect(renderMarkdown(schemasOnly)).toContain(`${line} \`users\`.`);
  });

  it("is the same for the same graph and ends with one newline", () => {
    expect(renderMarkdown(normalizeGraph(sample))).toBe(markdown);
    expect(markdown.endsWith("\n")).toBe(true);
    expect(markdown.endsWith("\n\n")).toBe(false);
  });
});

describe("parseArgs", () => {
  it("reads --check", () => {
    expect(parseArgs([])).toEqual({ check: false });
    expect(parseArgs(["--check"])).toEqual({ check: true });
  });

  it("reads --root", () => {
    expect(parseArgs(["--check", "--root", "repo"])).toEqual({
      check: true,
      root: "repo",
    });
    expect(() => parseArgs(["--root"])).toThrow(UsageError);
  });

  it("rejects anything else", () => {
    expect(() => parseArgs(["--fix"])).toThrow(UsageError);
  });
});

describe("firstDifference", () => {
  it("finds the first differing line", () => {
    expect(firstDifference("a\nb\nc", "a\nb\nc")).toBeNull();
    expect(firstDifference("a\nb\nc", "a\nx\nc")).toEqual({
      line: 2,
      expected: "b",
      actual: "x",
    });
    expect(firstDifference("a\nb", "a")).toEqual({
      line: 2,
      expected: "b",
      actual: "",
    });
  });
});

/** A new, empty git repository in the temp directory. */
function newRepository() {
  const dir = mkdtempSync(join(tmpdir(), "dependency-graph-"));
  const init = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8" });
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  return dir;
}

describe("isEntryPoint", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dependency-graph-entry-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is true for the script itself, also through a symlink", () => {
    expect(isEntryPoint(SCRIPT)).toBe(true);
    const link = join(dir, "link.mjs");
    symlinkSync(SCRIPT, link);
    expect(isEntryPoint(link)).toBe(true);
  });

  it("is false for another file, a missing path or none", () => {
    writeFileSync(join(dir, "other.mjs"), "");
    expect(isEntryPoint(join(dir, "other.mjs"))).toBe(false);
    expect(isEntryPoint(join(dir, "missing.mjs"))).toBe(false);
    expect(isEntryPoint(undefined)).toBe(false);
  });
});

describe("gitFiles", () => {
  it("fails with a GraphError outside a usable directory", () => {
    expect(() =>
      gitFiles(join(tmpdir(), "dependency-graph-does-not-exist"), ["src"]),
    ).toThrow(GraphError);
  });
});

describe("with a repository on disk", () => {
  let root;
  let out;
  let err;
  const io = () => ({
    root,
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  });
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };

  beforeEach(() => {
    root = newRepository();
    out = [];
    err = [];
    for (const feature of ["children", "consent", "invitations", "users"]) {
      write(`src/features/${feature}/facade.ts`, "export const Facade = {};\n");
    }
    // A use case that uses two features, through the facade and the index,
    // imports a third feature's schemas and reads the database itself.
    write(
      "src/use-cases/invite.ts",
      [
        'import { requireAdmin } from "@/lib/auth-guards";',
        'import { exactMatchChild } from "@/lib/child-matching";',
        'import { InvitationFacade } from "@/features/invitations/facade";',
        'import { UserFacade } from "@/features/users";',
        'import type { ChildInput } from "@/features/children";',
        'import { ChildSchema } from "@/features/children/schemas";',
        "export async function invite() {}",
      ].join("\n"),
    );
    // A use case that calls another one and a third feature.
    write(
      "src/use-cases/nested/onboard.ts",
      [
        'import { invite } from "../invite";',
        'import { ChildrenFacade } from "../../features/children/facade";',
        "export async function onboard() {}",
      ].join("\n"),
    );
    // Neither a test nor a declaration file is a use case.
    write(
      "src/use-cases/invite.test.ts",
      'import { ConsentFacade } from "@/features/consent";\n',
    );
    write("src/use-cases/types.d.ts", "export type X = string;\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("collects the graph", () => {
    expect(collectGraph(root)).toEqual({
      useCases: [
        useCase("invite", {
          features: ["invitations", "users"],
          featureFiles: ["children/schemas"],
          database: ["src/lib/child-matching.ts"],
        }),
        useCase("nested/onboard", {
          features: ["children"],
          useCases: ["invite"],
        }),
      ],
      features: ["children", "consent", "invitations", "users"],
    });
  });

  it("does not depend on the order files were created in", () => {
    const first = renderMarkdown(collectGraph(root));
    const other = newRepository();
    try {
      // Same files, created in reverse order.
      for (const path of [
        "src/use-cases/nested/onboard.ts",
        "src/use-cases/invite.ts",
        "src/features/users/facade.ts",
        "src/features/invitations/facade.ts",
        "src/features/consent/facade.ts",
        "src/features/children/facade.ts",
      ]) {
        mkdirSync(dirname(join(other, path)), { recursive: true });
        writeFileSync(join(other, path), readFileSync(join(root, path)));
      }
      expect(renderMarkdown(collectGraph(other))).toBe(first);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("leaves out spec files, __tests__ helpers and a barrel of use cases", () => {
    write(
      "src/use-cases/invite.spec.ts",
      'import { ConsentFacade } from "@/features/consent";\n',
    );
    write(
      "src/use-cases/__tests__/helpers.ts",
      'import { ConsentFacade } from "@/features/consent";\n',
    );
    write("src/use-cases/index.ts", 'export * from "./invite";\n');
    expect(collectGraph(root).useCases.map((u) => u.name)).toEqual([
      "invite",
      "nested/onboard",
    ]);
  });

  it("fails with a message when a use case imports the barrel", () => {
    write(
      "src/use-cases/uses-barrel.ts",
      'import { invite } from "@/use-cases";\n',
    );
    expect(() => collectGraph(root)).toThrow(GraphError);
    expect(main(["--check"], io())).toBe(1);
    expect(err).toEqual([
      'src/use-cases/uses-barrel.ts imports "@/use-cases", a barrel of all use cases. Import the use case\'s own file, so the graph can show which one it calls.',
    ]);
  });

  it("counts only the feature folders that git knows", () => {
    // An empty folder, and one that .gitignore hides, are not in a fresh
    // checkout, so they are no features. A new file that is not committed
    // yet is: the next commit takes it along with the graph.
    mkdirSync(join(root, "src/features/empty"), { recursive: true });
    write(".gitignore", "src/features/ignored/\n");
    write("src/features/ignored/facade.ts", "export const Facade = {};\n");
    write("src/features/new/facade.ts", "export const Facade = {};\n");
    expect(collectGraph(root).features).toEqual([
      "children",
      "consent",
      "invitations",
      "new",
      "users",
    ]);
  });

  it("fails without src/use-cases", () => {
    rmSync(join(root, "src/use-cases"), { recursive: true });
    expect(() => collectGraph(root)).toThrow(/No src\/use-cases\/ directory/);
    expect(main(["--check"], io())).toBe(1);
    expect(err[0]).toMatch(/^No src\/use-cases\/ directory/);
  });

  it("works without src/features", () => {
    rmSync(join(root, "src/features"), { recursive: true });
    expect(collectGraph(root).features).toEqual([
      "children",
      "invitations",
      "users",
    ]);
  });

  it("writes the file, which --check then accepts", () => {
    expect(main([], io())).toBe(0);
    expect(out).toEqual([`Wrote ${OUTPUT_FILE}: 2 use cases, 4 features.`]);
    const written = readFileSync(join(root, OUTPUT_FILE), "utf8");
    expect(written).toBe(renderMarkdown(collectGraph(root)));

    out = [];
    expect(main(["--check"], io())).toBe(0);
    expect(out).toEqual([`${OUTPUT_FILE} is up to date.`]);
    expect(err).toEqual([]);
  });

  it("--root points at another checkout", () => {
    expect(main(["--root", root], { ...io(), root: "/nowhere" })).toBe(0);
    expect(existsSync(join(root, OUTPUT_FILE))).toBe(true);
  });

  it("--check accepts Windows line endings", () => {
    expect(main([], io())).toBe(0);
    const path = join(root, OUTPUT_FILE);
    writeFileSync(path, readFileSync(path, "utf8").replace(/\n/g, "\r\n"));
    expect(main(["--check"], io())).toBe(0);
  });

  it("--check fails when a use case changed", () => {
    expect(main([], io())).toBe(0);
    write(
      "src/use-cases/consent.ts",
      'import { ConsentFacade } from "@/features/consent/facade";\n',
    );
    expect(main(["--check"], io())).toBe(1);
    expect(err[0]).toBe(
      `${OUTPUT_FILE} is out of date: it does not match the imports in src/use-cases/.`,
    );
    expect(err).toContain("Run `npm run docs:graph` and commit the result.");
  });

  it("--check fails when the file was edited by hand", () => {
    expect(main([], io())).toBe(0);
    const path = join(root, OUTPUT_FILE);
    writeFileSync(path, readFileSync(path, "utf8") + "Edited.\n");
    expect(main(["--check"], io())).toBe(1);
    expect(err).toContain("  committed: Edited.");
  });

  it("--check fails when the file is missing", () => {
    expect(main(["--check"], io())).toBe(1);
    expect(err[0]).toBe(`${OUTPUT_FILE} does not exist.`);
    expect(existsSync(join(root, OUTPUT_FILE))).toBe(false);
  });

  it("rejects unknown arguments", () => {
    expect(main(["--write"], io())).toBe(2);
    expect(err[0]).toBe("Unknown argument: --write\n");
    expect(existsSync(join(root, OUTPUT_FILE))).toBe(false);
  });

  // CI runs `node scripts/generate-dependency-graph.mjs --check` and relies
  // on its exit code. These run it that way, as a separate process.
  describe("as a separate process, the way CI runs it", () => {
    const run = (script, ...args) =>
      spawnSync(process.execPath, [script, ...args], {
        encoding: "utf8",
        timeout: 60_000,
      });
    const makeStale = () =>
      write(
        "src/use-cases/consent.ts",
        'import { ConsentFacade } from "@/features/consent/facade";\n',
      );

    it("--check exits 0 on a fresh graph and 1 on a stale one", () => {
      expect(main([], io())).toBe(0);
      const fresh = run(SCRIPT, "--check", "--root", root);
      expect(fresh.stdout).toBe(`${OUTPUT_FILE} is up to date.\n`);
      expect(fresh.status).toBe(0);

      makeStale();
      const stale = run(SCRIPT, "--check", "--root", root);
      expect(stale.stderr).toContain(`${OUTPUT_FILE} is out of date`);
      expect(stale.status).toBe(1);
    });

    it("--check also fails when started through a symlink", () => {
      expect(main([], io())).toBe(0);
      makeStale();
      const link = join(root, "generate-dependency-graph.mjs");
      symlinkSync(SCRIPT, link);
      const stale = run(link, "--check", "--root", root);
      expect(stale.stderr).toContain(`${OUTPUT_FILE} is out of date`);
      expect(stale.status).toBe(1);
    });
  });
});
