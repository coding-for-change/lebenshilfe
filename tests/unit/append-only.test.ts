import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The audit log is append-only: the app may insert and read audit records,
// never change or delete them, and no foreign key may remove or empty one.

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "generated" ? [] : sourceFiles(path);
    }
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("audit log is append-only", () => {
  it("has no code path that changes or deletes audit records", () => {
    const offenders = sourceFiles("src").filter((file) =>
      /auditLog\s*\.\s*(update|updateMany|upsert|delete|deleteMany)\b/.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("has no relation, so nothing cascades into it", () => {
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    const model = schema.match(/model AuditLog \{([\s\S]*?)\n\}/);
    expect(model).not.toBeNull();
    expect(model![1]).not.toMatch(/@relation/);
  });
});
