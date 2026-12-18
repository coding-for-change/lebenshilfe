import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// Proves that the local-time rule in eslint.config.mjs bites: code in src/
// may not read or build dates in the device's time zone.
//
// Every fixture in tests/lint/fixtures/local-time/ is linted with the real
// config, as if it lived at the path in its `// lint-as:` header (ESLint's
// lintText with `filePath`), so the rule's file patterns see a real location
// inside src/.
// - forbidden/: must report exactly `// errors:` local-time errors, each one
//   naming the helpers to use instead.
// - allowed/: must report none.
// eslint.config.mjs ignores the fixtures themselves, so `npm run lint` stays
// green.

const rootDir = path.resolve(import.meta.dirname, "../..");
const fixturesDir = path.join(import.meta.dirname, "fixtures", "local-time");

type Fixture = { name: string; code: string; lintAs: string; errors: number };

function header(code: string, key: string): string | undefined {
  return code.match(new RegExp(`^// ${key}: (.+)$`, "m"))?.[1].trim();
}

function loadFixtures(kind: "forbidden" | "allowed"): Fixture[] {
  const dir = path.join(fixturesDir, kind);
  return readdirSync(dir)
    .filter((file) => file.endsWith(".ts"))
    .sort()
    .map((file) => {
      const code = readFileSync(path.join(dir, file), "utf8");
      const lintAs = header(code, "lint-as");
      if (!lintAs?.startsWith("src/")) {
        throw new Error(`${kind}/${file}: missing "// lint-as: src/…" header`);
      }
      const errors = Number(header(code, "errors") ?? 0);
      if (kind === "forbidden" && !(errors > 0)) {
        throw new Error(`${kind}/${file}: missing "// errors: <count>" header`);
      }
      return { name: file.replace(/\.ts$/, ""), code, lintAs, errors };
    });
}

const eslint = new ESLint({ cwd: rootDir });

async function localTimeErrors(fixture: Fixture) {
  const [result] = await eslint.lintText(fixture.code, {
    filePath: path.join(rootDir, fixture.lintAs),
  });
  // A message without a rule is a parse error or "file ignored": either way
  // the fixture would prove nothing.
  expect(result.messages.filter((message) => message.ruleId === null)).toEqual(
    [],
  );
  return result.messages.filter(
    (message) => message.ruleId === "no-restricted-syntax",
  );
}

const forbidden = loadFixtures("forbidden");
const allowed = loadFixtures("allowed");

describe("no local time in src/", () => {
  // The first lint loads the plugins and the TypeScript parser.
  beforeAll(async () => {
    await eslint.lintText("", {
      filePath: path.join(rootDir, "src/lib/zz-warm-up.ts"),
    });
  }, 60_000);

  it("has fixtures to check", () => {
    expect(forbidden.length).toBeGreaterThan(0);
    expect(allowed.length).toBeGreaterThan(0);
  });

  describe("local-time code fails lint", () => {
    it.for(forbidden)("$name", { timeout: 30_000 }, async (fixture) => {
      const errors = await localTimeErrors(fixture);
      expect(errors).toHaveLength(fixture.errors);
      for (const error of errors) {
        expect(error.severity).toBe(2);
        // Every message says what to use instead.
        expect(error.message).toMatch(/src\/lib\/(dates|utils)\.ts/);
      }
    });
  });

  describe("UTC and Berlin code passes lint", () => {
    it.for(allowed)("$name", { timeout: 30_000 }, async (fixture) => {
      expect(await localTimeErrors(fixture)).toEqual([]);
    });
  });
});
