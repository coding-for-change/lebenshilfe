import { execFileSync } from "node:child_process";
import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  CONTAINER_LABEL,
  IMAGES,
  S3,
  databaseUrl,
  localMysql,
  localS3,
  s3Endpoint,
} from "./env";

// Runs once per `npm run test:e2e`, after Playwright has started the app
// (the webServer in playwright.config.ts). The app starts without a database
// and connects on the first request, which no test sends before this is done.
//
// 1. Locally, starts a throwaway MySQL and S3 server in Docker (in CI they are
//    service containers). Their data lives in memory (tmpfs), and the returned
//    teardown removes the containers.
// 2. Applies the migrations, so the database has the app's schema.
// 3. Creates the bucket for the signature images.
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

function startContainer(
  name: string,
  port: number,
  containerPort: number,
  /** Where the server keeps its data: in memory, gone with the container. */
  tmpfs: string,
  env: Record<string, string>,
  image: string,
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
    ...Object.entries(env).flatMap(([key, value]) => [
      "--env",
      `${key}=${value}`,
    ]),
    image,
  ]);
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

/** Calls `attempt` until it succeeds or `seconds` have passed. */
async function retry(what: string, seconds: number, attempt: () => unknown) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (Date.now() > deadline) {
        throw new Error(`${what} did not succeed within ${seconds} s`, {
          cause: error,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

export default async function globalSetup() {
  const started: string[] = [];
  try {
    if (localMysql) {
      startContainer(
        localMysql.name,
        localMysql.port,
        3306,
        "/var/lib/mysql",
        {
          MYSQL_ROOT_PASSWORD: localMysql.rootPassword,
          MYSQL_DATABASE: localMysql.database,
        },
        IMAGES.mysql,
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
      );
      started.push(localS3.name);
    }

    // MySQL restarts once while it initialises, so the first attempts fail.
    await retry("Applying the migrations", 120, () =>
      execFileSync("npx", ["prisma", "migrate", "deploy"], {
        env: { ...process.env, DATABASE_URL: databaseUrl },
        stdio: "pipe",
      }),
    );

    const s3 = new S3Client({
      endpoint: s3Endpoint,
      region: S3.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: S3.accessKeyId,
        secretAccessKey: S3.secretAccessKey,
      },
    });
    await retry("Creating the S3 bucket", 60, async () => {
      try {
        await s3.send(new CreateBucketCommand({ Bucket: S3.bucket }));
      } catch (error) {
        if (!(error instanceof BucketAlreadyOwnedByYou)) throw error;
      }
    });
    s3.destroy();
  } catch (error) {
    removeContainers(started);
    throw error;
  }

  return () => removeContainers(started);
}
