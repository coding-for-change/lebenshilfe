// Tests for scripts/test-modes-reporter.mjs, and, with a real Vitest run, for
// the run-time check in scripts/check-quality-gates.mjs that reads its report.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  blankLiterals,
  exceptionKey,
  hasSkip,
  lineViolations,
  skippedTestViolations,
  testModeViolations,
} from "./check-quality-gates.mjs";
import TestModesReporter, {
  OUTPUT_FILE,
  testModesOf,
} from "./test-modes-reporter.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const REPORTER = new URL("./test-modes-reporter.mjs", import.meta.url);

// Test data with a `fails` flag is built from variables: the line patterns of
// the gate refuse `fails: true` written out in a test file, data or not.
const flagged = true;

/** A test module as Vitest hands it to onTestRunEnd(), with `tests`. */
const testModule = (moduleId, tests) => ({
  moduleId,
  children: {
    *allTests() {
      for (const [fullName, options] of tests) yield { fullName, options };
    },
  },
});

describe("testModesOf", () => {
  it("lists every test with its file, full name, mode and fails flag", () => {
    expect(
      testModesOf([
        testModule("/repo/a.test.ts", [
          ["a > works", { mode: "run" }],
          ["a > known bug", { mode: "run", fails: flagged }],
        ]),
        testModule("/repo/b.test.ts", [["b later", { mode: "todo" }]]),
        testModule("/repo/c.test.ts", []),
      ]),
    ).toEqual({
      tests: [
        {
          file: "/repo/a.test.ts",
          name: "a > works",
          mode: "run",
          fails: false,
        },
        {
          file: "/repo/a.test.ts",
          name: "a > known bug",
          mode: "run",
          fails: flagged,
        },
        {
          file: "/repo/b.test.ts",
          name: "b later",
          mode: "todo",
          fails: false,
        },
      ],
    });
  });
});

describe("TestModesReporter", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "test-modes-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes the modes next to the JSON report by default", () => {
    expect(OUTPUT_FILE).toBe("./coverage/test-modes.json");
    expect(new TestModesReporter().outputFile).toBe(OUTPUT_FILE);
  });

  it("writes the modes at the end of the run, creating the folder", () => {
    const outputFile = join(dir, "out/test-modes.json");
    new TestModesReporter({ outputFile }).onTestRunEnd([
      testModule("/repo/a.test.ts", [["a", { mode: "skip" }]]),
    ]);
    expect(JSON.parse(readFileSync(outputFile, "utf8"))).toEqual({
      tests: [
        { file: "/repo/a.test.ts", name: "a", mode: "skip", fails: false },
      ],
    });
  });
});

// Final review of #392 (F1): these spellings of `.fails` were reported as
// passed in Vitest's JSON report, and the gate and the guard let them all
// through. A real Vitest run with the reporter shows every one of them.
describe("a real Vitest run", () => {
  let dir;
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const FAILS = [
    [
      "options",
      'it("options", { fails: true }, () => {\n  expect(1).toBe(2);\n});\n',
    ],
    [
      "brackets",
      'it["fails"]("brackets", () => {\n  expect(1).toBe(2);\n});\n',
    ],
    [
      "line break",
      'it.\n  fails("line break", () => {\n    expect(1).toBe(2);\n  });\n',
    ],
    [
      "unicode escape",
      'it.\\u0066ails("unicode escape", () => {\n  expect(1).toBe(2);\n});\n',
    ],
    ["helper", 'knownBug("helper", () => {\n  expect(1).toBe(2);\n});\n'],
    [
      "suite options > inner",
      'describe("suite options", { fails: true }, () => {\n  it("inner", () => {\n    expect(1).toBe(2);\n  });\n});\n',
    ],
  ];
  const PROPERTIES =
    'it("reads properties", () => {\n  const page = { skip: 20 };\n  const filters = { only: true };\n  const result = { todo: [1, 2] };\n  expect(page.skip).toBe(20);\n  expect(filters.only).toBe(true);\n  expect(result.todo).toHaveLength(2);\n});\n';

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "test-modes-run-")));
    symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
    // A helper in src/, not a test file.
    write(
      "src/known-bug.ts",
      'import { it } from "vitest";\n\nexport const knownBug = it.fails;\n',
    );
    write(
      "src/spellings.test.ts",
      `import { describe, expect, it } from "vitest";\nimport { knownBug } from "./known-bug";\n\n${FAILS.map(([, code]) => code).join("\n")}`,
    );
    write(
      "src/properties.test.ts",
      `import { expect, it } from "vitest";\n\n${PROPERTIES}`,
    );
    write(
      "vitest.config.mjs",
      [
        `import TestModesReporter from ${JSON.stringify(REPORTER.href)};`,
        "export default {",
        "  test: {",
        '    include: ["src/**/*.test.ts"],',
        `    reporters: ["json", new TestModesReporter({ outputFile: ${JSON.stringify(join(dir, "out/test-modes.json"))} })],`,
        `    outputFile: { json: ${JSON.stringify(join(dir, "out/test-report.json"))} },`,
        "  },",
        "};",
        "",
      ].join("\n"),
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("fails every spelling of `fails` in the gate, but not a property named skip, only or todo", () => {
    const run = spawnSync(
      process.execPath,
      [
        join(REPO, "node_modules/vitest/vitest.mjs"),
        "run",
        "--root",
        dir,
        "--config",
        join(dir, "vitest.config.mjs"),
      ],
      { cwd: dir, encoding: "utf8", timeout: 120_000 },
    );
    expect(run.status, run.stderr).toBe(0);
    const report = JSON.parse(
      readFileSync(join(dir, "out/test-report.json"), "utf8"),
    );
    const modes = JSON.parse(
      readFileSync(join(dir, "out/test-modes.json"), "utf8"),
    );
    const options = { repoRoot: dir, databaseUrl: "mysql://x/app_test" };
    // The JSON report says they passed, so the skipped-test check sees nothing.
    expect(skippedTestViolations(report, options)).toEqual([]);
    expect(
      report.testResults.flatMap((file) =>
        file.assertionResults.map((test) => test.status),
      ),
    ).toEqual(Array(FAILS.length + 1).fill("passed"));
    // The test modes show every one of them, and nothing else.
    expect(
      testModeViolations(modes, report, options).map(exceptionKey),
    ).toEqual(
      FAILS.map(([name]) =>
        JSON.stringify({
          rule: "test-mode",
          target: "src/spellings.test.ts",
          value: name,
        }),
      ),
    );
    // The line patterns refuse no property of another object.
    const properties = readFileSync(
      join(dir, "src/properties.test.ts"),
      "utf8",
    );
    expect(
      blankLiterals(properties, { keepKeys: true }).split("\n").filter(hasSkip),
    ).toEqual([]);
    expect(
      lineViolations(["src/properties.test.ts"], new Map(), {
        readFile: () => properties,
        inScope: () => false,
      }),
    ).toEqual([]);
  }, 120_000);
});

// The reporter is registered in the repository's Vitest config.
it("is one of the reporters in vitest.config.mts", async () => {
  const { default: config } = await import(
    pathToFileURL(join(REPO, "vitest.config.mts")).href
  );
  expect(
    config.test.reporters.filter(
      (reporter) => reporter instanceof TestModesReporter,
    ),
  ).toHaveLength(1);
});
