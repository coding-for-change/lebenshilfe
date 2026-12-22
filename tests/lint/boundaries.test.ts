import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// Proves that the architecture rules in eslint.config.mjs bite (issue #98).
//
// Every fixture in tests/lint/fixtures/ is linted with the real config, as if
// it lived at the path in its `// lint-as:` header (ESLint's lintText with
// `filePath`), so the import resolver and the layer patterns see a real
// location inside src/.
// - forbidden/: must report exactly the rules listed in `// expect:`. Each
//   `// message:` header must appear in one of the reported messages: it pins
//   down which policy fired, where several would forbid the same import.
// - allowed/: must report no architecture rule at all.
// eslint.config.mjs ignores the fixtures themselves, so `npm run lint` stays
// green.

const rootDir = path.resolve(import.meta.dirname, "../..");
const fixturesDir = path.join(import.meta.dirname, "fixtures");

const isArchitectureRule = (ruleId: string | null) =>
  ruleId !== null &&
  (ruleId.startsWith("boundaries/") || ruleId === "no-restricted-imports");

type Fixture = {
  name: string;
  code: string;
  lintAs: string;
  expectedRules: string[];
  expectedMessages: string[];
};

function header(code: string, key: string): string | undefined {
  return headers(code, key)[0];
}

function headers(code: string, key: string): string[] {
  return [...code.matchAll(new RegExp(`^// ${key}: (.+)$`, "gm"))].map(
    (match) => match[1].trim(),
  );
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
      const expected = header(code, "expect");
      if (kind === "forbidden" && !expected) {
        throw new Error(`${kind}/${file}: missing "// expect: …" header`);
      }
      return {
        name: file.replace(/\.ts$/, ""),
        code,
        lintAs,
        expectedRules: expected ? expected.split(/,\s*/).sort() : [],
        expectedMessages: headers(code, "message"),
      };
    });
}

const eslint = new ESLint({ cwd: rootDir });

async function lint(fixture: Fixture) {
  const [result] = await eslint.lintText(fixture.code, {
    filePath: path.join(rootDir, fixture.lintAs),
  });
  // A message without a rule is a parse error or "file ignored": either way
  // the fixture would prove nothing.
  expect(result.messages.filter((message) => message.ruleId === null)).toEqual(
    [],
  );
  return result.messages.filter((message) =>
    isArchitectureRule(message.ruleId),
  );
}

const forbidden = loadFixtures("forbidden");
const allowed = loadFixtures("allowed");

describe("architecture boundaries", () => {
  // The first lint loads the plugins and the TypeScript resolver.
  beforeAll(async () => {
    await eslint.lintText("", {
      filePath: path.join(rootDir, "src/lib/zz-warm-up.ts"),
    });
  }, 60_000);

  it("has fixtures to check", () => {
    expect(forbidden.length).toBeGreaterThan(0);
    expect(allowed.length).toBeGreaterThan(0);
  });

  describe("forbidden imports fail lint", () => {
    it.for(forbidden)("$name", { timeout: 30_000 }, async (fixture) => {
      const messages = await lint(fixture);
      expect(messages.length).toBeGreaterThan(0);
      expect(messages.every((message) => message.severity === 2)).toBe(true);
      const rules = [...new Set(messages.map((message) => message.ruleId))];
      expect(rules.sort()).toEqual(fixture.expectedRules);
      const texts = messages.map((message) => message.message);
      for (const expectedMessage of fixture.expectedMessages) {
        expect(texts.join("\n")).toContain(expectedMessage);
      }
    });
  });

  describe("allowed imports pass lint", () => {
    it.for(allowed)("$name", { timeout: 30_000 }, async (fixture) => {
      expect(await lint(fixture)).toEqual([]);
    });
  });
});
