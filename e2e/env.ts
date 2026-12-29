import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { E2eAppEnvName } from "../playwright.app-env";

// The environment of one end-to-end run, in one place: ports, the database,
// the S3 server, and the variables the app under test is built and started
// with. Every value here is a test value for a local, throwaway setup.
//
// Isolation: the app gets every variable it reads from appEnv below. Next.js
// never overrides a variable that is already set (an empty one included), so
// a developer's .env or .env.local cannot leak into the run. Which variables
// those are is listed in playwright.app-env.ts, and
// tests/unit/e2e-env.test.ts fails when the app reads one that is not there.
// The .env files that `next build` copies next to the standalone server are
// deleted before it starts (playwright.config.ts). Services are only ever
// local: the checks below refuse anything but localhost.
//
// Values are decided once, in the Playwright runner when it loads the config,
// and stored in process.env (E2E_*). The test workers inherit process.env, so
// the config they load again sees the same ports and names.
//
// CI passes E2E_DATABASE_URL and E2E_S3_ENDPOINT (service containers). Without
// them, e2e/global-setup.ts starts a MySQL and an S3 container for the run and
// removes them afterwards.

/**
 * The same images as docker-compose.yml and the e2e job in CI: Percona Server
 * 8.4, like production. scripts/check-runtime-versions.mjs holds the MySQL
 * image to production's server and release series.
 */
export const IMAGES = {
  mysql:
    "percona/percona-server:8.4@sha256:b07e51c6f1875e52db619aca6cf2da877cadbc22185186396085ef51b3c657df",
  s3: "rustfs/rustfs:1.0.4@sha256:ed9210d6411d77ffceb70d94b964a3cb7d225983368bc25bebe01e995293dcc2",
} as const;

/** The ports this run has picked so far, so none is picked twice. */
const pickedPorts: string[] = [];

/**
 * A port nothing listens on right now, outside the range the OS hands out to
 * outgoing connections: the app, MySQL and S3 bind it only after the build,
 * and a port from that range could be taken by then (see
 * scripts/e2e-free-port.mjs). Synchronous, because the config needs it.
 */
function freePort(): number {
  return Number(
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "e2e-free-port.mjs"),
        ...pickedPorts,
      ],
      { encoding: "utf8" },
    ),
  );
}

/** Reads a port from process.env, or picks a free one and stores it there. */
function portFrom(name: string): number {
  process.env[name] ??= String(freePort());
  pickedPorts.push(process.env[name]);
  return Number(process.env[name]);
}

/** Refuses any service that is not on this machine. */
function assertLocal(url: string, what: string): URL {
  const parsed = new URL(url);
  if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    throw new Error(
      `${what} must run on this machine (localhost), got "${parsed.hostname}".`,
    );
  }
  return parsed;
}

const runId = (process.env.E2E_RUN_ID ??= randomBytes(4).toString("hex"));

/** Docker labels the local containers with this, for cleaning up by hand. */
export const CONTAINER_LABEL = "lebenshilfe-e2e";

export const appPort = portFrom("E2E_APP_PORT");
export const baseURL = `http://localhost:${appPort}`;

// ---- MySQL ----

const DATABASE_NAME = "lebenshilfe_e2e";
const MYSQL_ROOT_PASSWORD = "e2e-root-password";

/** The MySQL container global setup starts, or null when CI provides one. */
export const localMysql = process.env.E2E_DATABASE_URL
  ? null
  : {
      name: `lebenshilfe-e2e-mysql-${runId}`,
      port: portFrom("E2E_MYSQL_PORT"),
      rootPassword: MYSQL_ROOT_PASSWORD,
      database: DATABASE_NAME,
    };

export const databaseUrl =
  process.env.E2E_DATABASE_URL ??
  `mysql://root:${MYSQL_ROOT_PASSWORD}@127.0.0.1:${localMysql!.port}/${DATABASE_NAME}`;

// Every test empties the database, so it must be a throwaway one.
{
  const name = assertLocal(databaseUrl, "The E2E database").pathname.slice(1);
  if (!/e2e|test/i.test(name)) {
    throw new Error(
      `The E2E database name must contain "e2e" or "test", got "${name}".`,
    );
  }
}

// ---- S3 (signature images) ----

/** Bucket and credentials of the S3 server; CI's service uses the same. */
export const S3 = {
  bucket: "lebenshilfe-e2e",
  region: "eu-central-1",
  accessKeyId: "lebenshilfe-e2e",
  secretAccessKey: "lebenshilfe-e2e-secret",
} as const;

/** The S3 container global setup starts, or null when CI provides one. */
export const localS3 = process.env.E2E_S3_ENDPOINT
  ? null
  : { name: `lebenshilfe-e2e-s3-${runId}`, port: portFrom("E2E_S3_PORT") };

export const s3Endpoint =
  process.env.E2E_S3_ENDPOINT ?? `http://127.0.0.1:${localS3!.port}`;
assertLocal(s3Endpoint, "The E2E S3 server");

// ---- Mail ----

/**
 * The mail catcher (e2e/mail.ts): an SMTP server on this machine that global
 * setup starts in the Playwright runner, locally and in CI alike. The app
 * sends every mail to it, and it keeps each one as a file in mailDir, where
 * the tests read them (the "Passwort vergessen" link). No mail leaves the
 * machine.
 */
export const smtpPort = portFrom("E2E_SMTP_PORT");
export const mailDir = path.join(os.tmpdir(), `lebenshilfe-e2e-mail-${runId}`);

// ---- The app under test ----

/**
 * Every variable the app, Next.js, Prisma and Better Auth read
 * (playwright.app-env.ts lists them), so none comes from a .env file. Empty
 * means "not configured".
 */
export const appEnv: Record<E2eAppEnvName, string> = {
  // As in production (the standalone server sets it anyway).
  NODE_ENV: "production",
  // What the app's server code has anyway: `next build` writes "nodejs" in
  // place of process.env.NEXT_RUNTIME in the Node.js server code
  // (src/instrumentation.ts), and the `next` command sets the variable to
  // "nodejs" before it loads any .env file. Next's own server code only
  // checks it for "edge".
  NEXT_RUNTIME: "nodejs",
  PORT: String(appPort),
  HOSTNAME: "127.0.0.1",

  DATABASE_URL: databaseUrl,
  // No usage data from the Prisma CLI (prisma migrate deploy).
  CHECKPOINT_DISABLE: "1",

  // Better Auth. The secret also encrypts the seeded TOTP secret.
  BETTER_AUTH_SECRET: "e2e-only-secret-never-use-it-anywhere-else",
  BETTER_AUTH_SECRETS: "",
  AUTH_SECRET: "",
  BETTER_AUTH_URL: baseURL,
  BETTER_AUTH_TRUSTED_ORIGINS: "",
  BETTER_AUTH_TELEMETRY: "0",
  NEXT_PUBLIC_APP_URL: baseURL,
  // As in production: the sign-in rate limit is on. Every test starts from an
  // empty database, so the counters start at zero.
  RATE_LIMIT_ENABLED: "true",
  NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: "",

  S3_ENDPOINT: s3Endpoint,
  S3_BUCKET: S3.bucket,
  S3_ACCESS_KEY_ID: S3.accessKeyId,
  S3_SECRET_ACCESS_KEY: S3.secretAccessKey,

  // Every mail goes to the mail catcher on this machine (see smtpPort above);
  // without a Resend key the app never uses Resend.
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: String(smtpPort),
  RESEND_API_KEY: "",
  EMAIL_FROM: "e2e@example.test",
  EMAIL_LOGO_URL: "",

  // No Google Maps: the flows don't use the map or the school lookup.
  NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: "",
  NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID: "",

  // No settings source: the settings poller is off, the run uses the settings
  // seeded into the database.
  SETTINGS_SOURCE_URL: "",
  INSTANCE_ID: "",
  SETTINGS_SOURCE_KEY: "",

  LOG_PRETTY: "false",
  NEXT_PUBLIC_LOG_LEVEL: "warn",
  NEXT_TELEMETRY_DISABLED: "1",
};
