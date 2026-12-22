import { auth } from "../../src/lib/auth";
import { prisma } from "../../src/lib/prisma";
import { hamburgDemoDataset } from "./dataset-hamburg-demo";
import { insertDataset, SeedRefusal } from "./engine";

// The seed of the public demo, run by scripts/seed-demo.ts. The demo's start
// command (infra-v2, role `lebenshilfe_demo`) runs it on every container start,
// after `prisma migrate deploy` and before the server, so on every deploy and
// every restart.
//
// It writes only into a completely empty database. As soon as any table of the
// app holds a row, it changes nothing and lets the server start: a deploy or a
// restart never touches the demo's data, whatever is in it. There is no way to
// make it delete anything. To reset the demo, whoever runs the infrastructure
// empties the database and sets DEMO_ACCOUNT_PASSWORD; the next start seeds it.

/** The one line the seed logs when the database already has data. */
export const SEED_SKIPPED = "Demo database already has data; seed skipped.";

/**
 * Whether every table of the app's database is empty, Prisma's migration
 * history aside. The tables come from the database itself, so one that a later
 * migration adds counts too. Each is asked for a row: information_schema's row
 * counts are only estimates for InnoDB.
 */
export async function databaseIsEmpty(): Promise<boolean> {
  const tables = await prisma.$queryRawUnsafe<{ name: string }[]>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY table_name",
  );
  for (const { name } of tables) {
    const rows = await prisma.$queryRawUnsafe<unknown[]>(
      `SELECT 1 FROM \`${name.replaceAll("`", "``")}\` LIMIT 1`,
    );
    if (rows.length > 0) return false;
  }
  return true;
}

/** The password lengths the app accepts at sign-up (Better Auth's defaults where src/lib/auth.ts sets none). */
function passwordLimits() {
  const rules: { minPasswordLength?: number; maxPasswordLength?: number } =
    auth.options.emailAndPassword;
  return {
    min: rules.minPasswordLength ?? 8,
    max: rules.maxPasswordLength ?? 128,
  };
}

/**
 * Seeds the demo dataset into an empty database; skips a database with data.
 * `env` is the process environment:
 * - ALLOW_DEMO_SEED=true, which only the demo's start command sets. Without
 *   it, it refuses, so an empty database of a real instance never gets the
 *   demo's accounts by mistake.
 * - DEMO_ACCOUNT_PASSWORD, the password of every demo account. Needed only to
 *   seed; missing or of a length the app refuses, it refuses before it writes
 *   anything.
 */
export async function seedDemo(env: Record<string, string | undefined>) {
  if (env.ALLOW_DEMO_SEED !== "true") {
    throw new SeedRefusal(
      "Refusing to seed: set ALLOW_DEMO_SEED=true to confirm this is the demo database.",
    );
  }
  if (!(await databaseIsEmpty())) {
    console.log(SEED_SKIPPED);
    return;
  }

  const password = env.DEMO_ACCOUNT_PASSWORD;
  const { min, max } = passwordLimits();
  if (!password || password.length < min || password.length > max) {
    throw new SeedRefusal(
      `Refusing to seed the empty demo database: set DEMO_ACCOUNT_PASSWORD to the demo accounts' password (${min} to ${max} characters). Nothing was written.`,
    );
  }

  try {
    await insertDataset(hamburgDemoDataset, { password, showPassword: false });
  } catch (err) {
    // For example a password that Better Auth's leaked-password check refuses
    // at the first sign-up.
    throw new Error(
      "The demo seed failed after it started writing. The database is no longer empty, so the next start skips the seed: empty it again before the next try.",
      { cause: err },
    );
  }
}
