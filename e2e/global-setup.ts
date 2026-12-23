import { execFileSync } from "node:child_process";
import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
} from "@aws-sdk/client-s3";
import {
  CONTAINER_LABEL,
  IMAGES,
  S3,
  databaseUrl,
  localMysql,
  localS3,
} from "./env";
import { startMailCatcher } from "./mail";
import { createS3Client } from "./s3";

// Runs once per `npm run test:e2e`, after Playwright has started the app
// (the webServer in playwright.config.ts). The app starts without a database
// and connects on the first request, which no test sends before this is done.
//
// 1. Locally, starts a throwaway MySQL and S3 server in Docker (in CI they are
//    service containers). Their data lives in memory (tmpfs), and the returned
//    teardown removes the containers. Each container has a health check, and
//    setup waits until Docker reports both healthy (in CI, GitHub waits for
//    the services' health checks before the job's steps run).
// 2. Applies the migrations, so the database has the app's schema.
// 3. Creates the bucket for the signature images.
// 4. Starts the mail catcher (e2e/mail.ts) here in the runner, locally and in
//    CI alike; the returned teardown stops it.
//
// Steps 2 and 3 run once: the servers are ready, so a failure there is a real
// one and shows at once with its own message.
//
// The test data is not seeded here: every test seeds its own (e2e/fixtures.ts).

function docker(args: string[]) {
  try {
    return execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        "The E2E tests start MySQL and S3 in Docker, but `docker` was not found. " +
          "Install Docker, or set E2E_DATABASE_URL and E2E_S3_ENDPOINT.",
      );
    }
    throw error;
  }
}

/**
 * Health checks for the local containers, the same as for the services of the
 * E2E job in .github/workflows/ci.yml.
 * - MySQL: a ping over TCP. While the image initialises, it runs a temporary
 *   server without networking and then restarts; a ping over the socket would
 *   already pass then.
 * - S3: RustFS's health endpoint.
 */
const HEALTH_CHECKS = {
  mysql: (rootPassword: string) =>
    `mysqladmin ping --host=127.0.0.1 --protocol=tcp --user=root --password=${rootPassword} --silent`,
  s3: "curl -f http://127.0.0.1:9000/health",
};

function startContainer(
  name: string,
  port: number,
  containerPort: number,
  /** Where the server keeps its data: in memory, gone with the container. */
  tmpfs: string,
  env: Record<string, string>,
  image: string,
  healthCommand: string,
) {
  docker([
    "run",
    "--detach",
    "--rm",
    "--name",
    name,
    "--label",
    CONTAINER_LABEL,
    "--publish",
    `127.0.0.1:${port}:${containerPort}`,
    "--tmpfs",
    tmpfs,
    "--health-cmd",
    healthCommand,
    "--health-interval",
    "1s",
    "--health-timeout",
    "5s",
    // Unhealthy only after two minutes of failed checks: the first run of
    // MySQL on a slow machine takes a while to initialise.
    "--health-retries",
    "120",
    ...Object.entries(env).flatMap(([key, value]) => [
      "--env",
      `${key}=${value}`,
    ]),
    image,
  ]);
}

/**
 * Waits until Docker reports the container healthy, by its own health check.
 * Fails at once, with the container's last log lines, when the check reports
 * it unhealthy or the container stopped.
 */
async function waitUntilHealthy(name: string, seconds: number) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    let state: string;
    try {
      state = docker([
        "inspect",
        "--format",
        "{{.State.Status}} {{.State.Health.Status}}",
        name,
      ]).trim();
    } catch {
      // `--rm` removed a container that stopped.
      state = "removed";
    }
    if (state === "running healthy") return;
    if (state !== "running starting" || Date.now() > deadline) {
      let logs = "";
      try {
        logs = docker(["logs", "--tail", "30", name]);
      } catch {
        logs = "(no logs: the container is gone)";
      }
      throw new Error(
        `The container ${name} did not become healthy within ${seconds} s (state: ${state}). Its last log lines:\n${logs}`,
      );
    }
    // Docker runs the check every second; look again in half that time.
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function removeContainers(names: string[]) {
  for (const name of names) {
    try {
      docker(["rm", "--force", "--volumes", name]);
    } catch (error) {
      console.error(`Could not remove the container ${name}:`, error);
    }
  }
}

export default async function globalSetup() {
  const stopMailCatcher = await startMailCatcher();
  const started: string[] = [];
  try {
    if (localMysql) {
      startContainer(
        localMysql.name,
        localMysql.port,
        3306,
        // Percona runs as the user mysql (uid 1001), not as root: it cannot
        // write to a tmpfs that belongs to root.
        "/var/lib/mysql:uid=1001,gid=1001",
        {
          MYSQL_ROOT_PASSWORD: localMysql.rootPassword,
          MYSQL_DATABASE: localMysql.database,
        },
        IMAGES.mysql,
        HEALTH_CHECKS.mysql(localMysql.rootPassword),
      );
      started.push(localMysql.name);
    }
    if (localS3) {
      startContainer(
        localS3.name,
        localS3.port,
        9000,
        // The server runs as a user without root rights.
        "/data:mode=1777",
        {
          RUSTFS_ACCESS_KEY: S3.accessKeyId,
          RUSTFS_SECRET_KEY: S3.secretAccessKey,
        },
        IMAGES.s3,
        HEALTH_CHECKS.s3,
      );
      started.push(localS3.name);
    }
    for (const name of started) await waitUntilHealthy(name, 180);

    execFileSync("npx", ["prisma", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: "pipe",
    });

    const s3 = createS3Client();
    try {
      await s3.send(new CreateBucketCommand({ Bucket: S3.bucket }));
    } catch (error) {
      if (!(error instanceof BucketAlreadyOwnedByYou)) throw error;
    } finally {
      s3.destroy();
    }
  } catch (error) {
    removeContainers(started);
    await stopMailCatcher();
    throw error;
  }

  return async () => {
    removeContainers(started);
    await stopMailCatcher();
  };
}
