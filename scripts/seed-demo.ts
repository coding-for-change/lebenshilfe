// The demo's seed script, as the demo's start command in infra-v2 (role
// `lebenshilfe_demo`) runs it on every container start, before the server:
// `ALLOW_DEMO_SEED=true … npx -y tsx scripts/seed-demo.ts`. It seeds only a
// completely empty database and leaves a database with data exactly as it is
// (scripts/seed/demo.ts, docs-internal/DEMO.md). A refusal or a failure exits
// with code 1, so the server does not start; a skipped seed exits with 0.
import { runSeedScript } from "./seed/engine";
import { seedDemo } from "./seed/demo";

/** Settles when the script is done; for the tests. */
export const done = runSeedScript(() => seedDemo(process.env));
