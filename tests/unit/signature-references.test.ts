import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { SIGNATURE_KEY_COLUMNS } from "@/lib/signature-references";

// signatureKeysInUse (src/lib/signature-references.ts) decides which images
// rows still use: the listing of unused images (scripts/
// list-unused-signatures.ts) and the restore's deletion of a replaced image
// rely on it. A column it doesn't know would make a used image look unused,
// so its list must name every column of the schema that holds a signature's
// storage key. tests/db/list-unused-signatures.test.ts checks that each listed
// column is queried.

/** Every `Model.field` of prisma/schema.prisma whose name ends in "signatureKey". */
function signatureKeyFieldsOfSchema(schema: string): string[] {
  const fields: string[] = [];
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
    const field = /^\s+(\w+)\s/.exec(line)?.[1];
    if (model && field && /signaturekey$/i.test(field)) {
      fields.push(`${model}.${field}`);
    }
  }
  return fields;
}

it("names every column of the schema that holds a signature's storage key", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");

  expect([...SIGNATURE_KEY_COLUMNS].sort()).toEqual(
    signatureKeyFieldsOfSchema(schema).sort(),
  );
});

it("finds the columns in a schema, and only in models", () => {
  expect(
    signatureKeyFieldsOfSchema(
      [
        "// a comment about signatureKey",
        "model Thing {",
        "  id            String @id",
        "  signatureKey  String?",
        "  otherSignatureKey String",
        "  // signatureKey in a comment",
        "  name          String",
        "}",
        "enum Kind {",
        "  signatureKey",
        "}",
      ].join("\n"),
    ),
  ).toEqual(["Thing.signatureKey", "Thing.otherSignatureKey"]);
});
