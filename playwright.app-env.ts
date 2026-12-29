// The environment variables the app under test gets in an end-to-end run, by
// name. e2e/env.ts gives each of them a test value (appEnv's type requires
// exactly these), and tests/unit/e2e-env.test.ts fails when the app, Next.js,
// Prisma or Better Auth reads a variable that is not listed here.
//
// Why: `next build` loads the developer's .env files for every variable that
// is not already set, so a variable missing here would silently take the
// developer's real value in a local run, and none in CI.
//
// Like playwright.projects.ts, this file must stay free of side effects and
// outside e2e/: the unit test imports it, and the Docker build (which has no
// e2e/) type-checks that test.

export const E2E_APP_ENV_NAMES = [
  // Read by src/, next.config.ts and prisma/schema.prisma (the unit test
  // finds these).
  "NODE_ENV",
  "NEXT_RUNTIME",
  "DATABASE_URL",
  "NEXT_PUBLIC_APP_URL",
  "RATE_LIMIT_ENABLED",
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "SMTP_HOST",
  "SMTP_PORT",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "EMAIL_LOGO_URL",
  "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY",
  "NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID",
  "LOG_PRETTY",
  "NEXT_PUBLIC_LOG_LEVEL",
  "SETTINGS_SOURCE_URL",
  "INSTANCE_ID",
  "SETTINGS_SOURCE_KEY",

  // Read by Better Auth.
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_SECRETS",
  "AUTH_SECRET",
  "BETTER_AUTH_URL",
  "BETTER_AUTH_TRUSTED_ORIGINS",
  "BETTER_AUTH_TELEMETRY",

  // Read by Next.js.
  "NEXT_SERVER_ACTIONS_ENCRYPTION_KEY",
  "NEXT_TELEMETRY_DISABLED",
  "PORT",
  "HOSTNAME",

  // Read by the Prisma CLI (prisma migrate deploy in e2e/global-setup.ts).
  "CHECKPOINT_DISABLE",
] as const;

export type E2eAppEnvName = (typeof E2E_APP_ENV_NAMES)[number];
