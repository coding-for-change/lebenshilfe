import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A new record gets a purely random id (decided 2026-12-23): Prisma's
// `uuid()`, a version 4 UUID. Such an id carries no information about when
// or in which order records were made. Rows written before keep their ids.
// tests/db/record-ids.test.ts checks the ids the database gets.

/**
 * The tables of Better Auth. Their ids have no default in the schema:
 * Better Auth writes them (random strings), or the app does with
 * `randomUUID()` (src/features/users/services).
 */
const IDS_WRITTEN_BY_BETTER_AUTH = [
  "Account",
  "Session",
  "TwoFactor",
  "User",
  "Verification",
];

/**
 * Tables whose id is a natural key that the app chooses, like the ids of
 * Better Auth: a Setting row is identified by its key ("branding.name"),
 * defined in src/lib/settings-definitions.ts.
 */
const NATURAL_KEYS = ["Setting"];

type IdField = { model: string; type: string; attributes: string };

/** The `@id` field of every model in a Prisma schema. */
function idFieldsOfSchema(schema: string): IdField[] {
  const fields: IdField[] = [];
  let model: string | null = null;
  for (const line of schema.split("\n")) {
    const opens = /^model (\w+) \{/.exec(line);
    if (opens) {
      model = opens[1];
      continue;
    }
    if (line.startsWith("}")) {
      model = null;
      continue;
    }
    const code = line.replace(/\/\/.*$/, "");
    const field = /^\s+\w+\s+(\w+)\s+(.*@id\b.*)$/.exec(code);
    if (model && field) {
      fields.push({ model, type: field[1], attributes: field[2].trim() });
    }
  }
  return fields;
}

/** The default of a field's attributes, e.g. "uuid()", or null. */
function defaultOf(attributes: string): string | null {
  return /@default\(((?:[^()]|\([^()]*\))*)\)/.exec(attributes)?.[1] ?? null;
}

describe("the ids of new records", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const ids = idFieldsOfSchema(schema).filter((f) => f.type === "String");

  it("default to uuid() in every table whose ids the app leaves to Prisma", () => {
    const prismaIds = ids.filter(
      (f) =>
        !IDS_WRITTEN_BY_BETTER_AUTH.includes(f.model) &&
        !NATURAL_KEYS.includes(f.model),
    );

    expect(prismaIds.length).toBeGreaterThan(0);
    expect(
      prismaIds
        .filter((f) => defaultOf(f.attributes) !== "uuid()")
        .map((f) => `${f.model}: ${defaultOf(f.attributes)}`),
    ).toEqual([]);
  });

  it("have no default in the tables of Better Auth, which writes them", () => {
    expect(
      ids
        .filter((f) => IDS_WRITTEN_BY_BETTER_AUTH.includes(f.model))
        .map((f) => [f.model, defaultOf(f.attributes)])
        .sort(),
    ).toEqual(IDS_WRITTEN_BY_BETTER_AUTH.map((model) => [model, null]));
  });

  it("never come from cuid()", () => {
    expect(
      schema
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, "").trim())
        .filter((code) => /\bcuid\(/.test(code)),
    ).toEqual([]);
  });

  it("are read from the fields of models only", () => {
    expect(
      idFieldsOfSchema(
        [
          "// id String @id @default(cuid()) in a comment",
          "model Thing {",
          "  id    String @id @default(uuid())",
          "  // other String @id",
          "  name  String",
          "}",
          "model Log {",
          "  id    BigInt @id @default(autoincrement())",
          "}",
          "model Auth {",
          "  id    String @id",
          "}",
        ].join("\n"),
      ).map((f) => [f.model, f.type, defaultOf(f.attributes)]),
    ).toEqual([
      ["Thing", "String", "uuid()"],
      ["Log", "BigInt", "autoincrement()"],
      ["Auth", "String", null],
    ]);
  });
});
