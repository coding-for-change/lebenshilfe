import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The audit log is append-only, as far as the app can see to it: no code may
// change or delete audit records, neither through the Prisma client nor with
// raw SQL, no migration may remove or rewrite them, and no foreign key may
// remove or empty one.
//
// What this cannot catch: SQL built from a table name at run time, and anyone
// with direct database access. The database user can still UPDATE and DELETE
// until it is limited to INSERT and SELECT on audit_log (issue #96).

/** Code that runs against the database: the app and the scripts. */
const CODE_DIRS = ["src", "scripts"];

function codeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "generated" ? [] : codeFiles(path);
    }
    return /\.(ts|tsx|js|mjs|cjs)$/.test(name) ? [path] : [];
  });
}

function offenders(files: string[], pattern: RegExp) {
  return files.filter((file) => pattern.test(readFileSync(file, "utf8")));
}

const files = CODE_DIRS.flatMap(codeFiles);

describe("audit log is append-only", () => {
  it("scans the app and the scripts", () => {
    expect(files).toContain(join("src", "lib", "audit.ts"));
    expect(files).toContain(join("scripts", "seed.ts"));
  });

  it("has no Prisma call that changes or deletes audit records", () => {
    expect(
      offenders(
        files,
        /auditLog\s*\.\s*(update|updateMany|upsert|delete|deleteMany)\b/,
      ),
    ).toEqual([]);
  });

  it("has no raw SQL on the audit log table", () => {
    // The app writes records through the Prisma model (auditLog.createMany)
    // and never needs the table's SQL name. A raw statement that changes or
    // deletes records has to name it.
    expect(offenders(files, /audit_log/i)).toEqual([]);
  });

  it("has no migration that deletes, changes or drops audit records", () => {
    const migrations = readdirSync(join("prisma", "migrations"))
      .map((name) => join("prisma", "migrations", name, "migration.sql"))
      .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
    expect(migrations.length).toBeGreaterThan(0);

    const statements = migrations.flatMap((path) =>
      readFileSync(path, "utf8")
        .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, "")
        .split(";")
        .map((statement) => ({ path, statement })),
    );
    const destructive = statements.filter(({ statement }) =>
      /\b(delete|update|truncate|drop|rename|replace)\b[\s\S]*\baudit_log\b|\baudit_log\b[\s\S]*\b(drop|rename|modify|change)\b/i.test(
        statement,
      ),
    );
    expect(destructive).toEqual([]);
  });

  it("has no relation, so nothing cascades into it", () => {
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    const model = schema.match(/model AuditLog \{([\s\S]*?)\n\}/);
    expect(model).not.toBeNull();
    expect(model![1]).not.toMatch(/@relation/);
    // Nor does any other model point at it: the name appears only once.
    const code = schema.replace(/\/\/[^\n]*/g, "");
    expect(code.match(/\bAuditLog\b/g)).toEqual(["AuditLog"]);
  });
});
