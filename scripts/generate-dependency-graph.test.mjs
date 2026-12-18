import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  classifyImport,
  collectGraph,
  firstDifference,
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
    ["@/features/users/schemas"],
    ["@/features/users/services"],
    ["@/features/users/components/table"],
    ["@/lib/auth-guards"],
    ["@/generated/prisma"],
    ["@/use-cases"],
    ["react"],
    ["node:fs"],
  ])("%s is neither", ([specifier]) => {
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
        { name: "a", features: ["missing"], useCases: ["b"] },
        {
          name: "b",
          features: ["children", "timesheet", "users"],
          useCases: ["c"],
        },
      ],
      features: ["children", "consent", "missing", "timesheet", "users"],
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
        "  uc_create_indirect_event --> f_vertretung_requests",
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
        "| Use case                  | Features                                    | Calls use cases          |",
        "| ------------------------- | ------------------------------------------- | ------------------------ |",
        "| `create-indirect-event`   | `vertretung-requests`                       | `create-timesheet-event` |",
        "| `create-school-assistant` | `invitations`, `school-assistants`, `users` | —                        |",
        "| `create-timesheet-event`  | `children`, `timesheet`                     | —                        |",
      ].join("\n"),
    );
  });

  it("escapes pipes", () => {
    const graph = normalizeGraph({
      useCases: [{ name: "a|b", features: [], useCases: [] }],
      features: [],
    });
    expect(renderTable(graph).split("\n")[2]).toMatch(
      /^\| `a\\\|b` +\| — +\| — +\|$/,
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

  it("lists the features no use case uses", () => {
    expect(markdown).toContain("Features that no use case uses: `consent`.");
    const allUsed = normalizeGraph({
      useCases: [{ name: "a", features: ["users"], useCases: [] }],
      features: ["users"],
    });
    expect(renderMarkdown(allUsed)).toContain(
      "Features that no use case uses: —.",
    );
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
    root = mkdtempSync(join(tmpdir(), "dependency-graph-"));
    out = [];
    err = [];
    for (const feature of ["children", "consent", "invitations", "users"]) {
      write(`src/features/${feature}/facade.ts`, "export const Facade = {};\n");
    }
    // A use case that uses two features, through the facade and the index.
    write(
      "src/use-cases/invite.ts",
      [
        'import { requireAdmin } from "@/lib/auth-guards";',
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
        { name: "invite", features: ["invitations", "users"], useCases: [] },
        {
          name: "nested/onboard",
          features: ["children"],
          useCases: ["invite"],
        },
      ],
      features: ["children", "consent", "invitations", "users"],
    });
  });

  it("does not depend on the order files were created in", () => {
    const first = renderMarkdown(collectGraph(root));
    const other = mkdtempSync(join(tmpdir(), "dependency-graph-"));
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

  it("fails without src/use-cases", () => {
    rmSync(join(root, "src/use-cases"), { recursive: true });
    expect(() => collectGraph(root)).toThrow(/No src\/use-cases\/ directory/);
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
});
