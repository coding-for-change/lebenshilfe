// No demo seed: the demo instance runs as a real instance, and its data stays
// exactly as it is on every deploy and every restart (docs-internal/DEMO.md).
//
// This file exists only because the demo's start command in infra-v2 (role
// `lebenshilfe_demo`) still runs it between the migrations and the server:
//
//   npx prisma migrate deploy && ALLOW_DEMO_SEED=true RATE_LIMIT_ENABLED=false npx -y tsx scripts/seed-demo.ts && exec node server.js
//
// It opens no database connection and writes nothing, whatever the database
// holds, an empty one included. It logs one line and exits with 0, so the
// server starts. Delete it once the infra team has removed this step from the
// start command.

/** The one line the script logs. */
export const NO_DEMO_SEED =
  "No demo seed on this instance; the start continues.";

console.log(NO_DEMO_SEED);
