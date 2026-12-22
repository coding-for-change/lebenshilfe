import { createConnection } from "mariadb";
import { expect, it } from "vitest";
import { connectionSettings } from "@/lib/database-url";
import { describeDb } from "./helpers";

// A failed query's values stay out of the driver's error, with the app's
// connection settings (logParam in src/lib/database-url.ts). By default the
// mariadb driver adds them to the error's message and its `sql` field, after
// the SQL text, and they can be health data about children (AGENTS.md,
// section 3).
//
// The test opens one connection with the driver itself and the app's
// settings, as tests/db/database-tls.test.ts does: Prisma's adapter turns the
// driver's error into one of its own, which carries MySQL's message only.
// The query fails while it runs, after the values were sent: a query that the
// server refuses to prepare fails before the driver has them.

const VALUE = "made-up note 4711";

/** The error that `query` rejects with. */
async function rejectionOf(
  query: Promise<unknown>,
): Promise<{ message: string; sql: string | null }> {
  return query.then(
    () => {
      throw new Error("The query succeeded.");
    },
    (error: { message: string; sql: string | null }) => error,
  );
}

describeDb("the driver's error for a failed query", () => {
  it("names the SQL text, but not the values", async () => {
    const connection = await createConnection(
      connectionSettings(process.env.DATABASE_URL!),
    );
    try {
      // A table of this connection only, gone when it ends.
      await connection.query(
        "CREATE TEMPORARY TABLE short_note (note VARCHAR(5))",
      );

      const error = await rejectionOf(
        connection.execute("INSERT INTO short_note (note) VALUES (?)", [VALUE]),
      );

      expect(error.message).toContain("Data too long for column 'note'");
      expect(error.message).not.toContain(VALUE);
      expect(error.sql).toBe("INSERT INTO short_note (note) VALUES (?)");
    } finally {
      await connection.end();
    }
  });
});
