import { describe, expect, it } from "vitest";
import { SPEED_SETTINGS, speedUpServer } from "../test-database-server";

describe("speedUpServer", () => {
  it("switches off the flushes that only matter after a crash", async () => {
    const statements: string[] = [];
    const logged: string[] = [];

    const applied = await speedUpServer(
      async (sql) => statements.push(sql),
      (message) => logged.push(message),
    );

    expect(applied).toBe(true);
    expect(statements).toEqual([
      "SET GLOBAL innodb_flush_log_at_trx_commit = 0, sync_binlog = 0",
    ]);
    expect(logged).toEqual([]);
  });

  it("says so in one line and goes on when the user may not change them", async () => {
    const logged: string[] = [];

    // What Prisma says when MySQL refuses SET GLOBAL to a user without the
    // privilege.
    const applied = await speedUpServer(
      async () => {
        throw new Error(
          "\nInvalid `prisma.$executeRawUnsafe()` invocation:\n\n\nServer has closed the connection.",
        );
      },
      (message) => logged.push(message),
    );

    expect(applied).toBe(false);
    expect(logged).toEqual([
      `The test database's server keeps its settings: "${SPEED_SETTINGS}" failed (Server has closed the connection.), it needs the SYSTEM_VARIABLES_ADMIN privilege. The tests run, only slower.`,
    ]);
  });
});
