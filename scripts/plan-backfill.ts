// The backfill of the migration that added Stundenplan blocks with validity
// periods (#516): the statements that copy schedule, child_assignment and
// child_vertretung rows into the new tables, read from the migration file so
// there is one copy of them.
//
// The migration ran on an empty table set wherever the database was created
// fresh (tests, the dev seed), so whoever writes old rows afterwards runs the
// statements again: the dev seed (scripts/seed.ts, scripts/seed-children.ts)
// and the test helpers (tests/db/helpers.ts). Each statement inserts only
// rows that are not there yet, so running them again changes nothing.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PLAN_BACKFILL_MIGRATION = fileURLToPath(
  new URL(
    "../prisma/migrations/20261221120000_schedule_blocks_with_validity/migration.sql",
    import.meta.url,
  ),
);

/** The INSERT statements of the migration, in order, without comments. */
export function planBackfillStatements(): string[] {
  return readFileSync(PLAN_BACKFILL_MIGRATION, "utf8")
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => /^INSERT\b/i.test(statement));
}

type RawClient = {
  $executeRawUnsafe(query: string): Promise<number>;
};

/** Runs the backfill statements one after the other. */
export async function runPlanBackfill(client: RawClient): Promise<void> {
  for (const statement of planBackfillStatements()) {
    await client.$executeRawUnsafe(statement);
  }
}
