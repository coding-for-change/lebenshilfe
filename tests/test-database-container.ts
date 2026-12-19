// A throwaway MySQL in Docker for the database tests, started by their global
// setup (tests/db/global-setup.ts) when TEST_DATABASE_URL is not set.
//
// - The container runs the MySQL image of the CI test job, read from
//   .github/workflows/ci.yml at run time (mysql:8.0 with a pinned digest), so
//   local runs and CI use the same MySQL and cannot drift apart. It runs
//   with --rm, a unique name, a port that Docker picks among the free ones
//   (bound to 127.0.0.1 only) and the label lebenshilfe-test-db=1. A second
//   label holds the process id of the test run that owns it.
// - The setup waits for the container's health check (mysqladmin ping over
//   TCP, which MySQL only answers once its first-start setup is done), then
//   applies the migrations, retrying while MySQL warms up.
// - stop() removes the container with its volume (docker rm -f -v). When the
//   run ends another way, handlers on the process do: on exit (an error,
//   process.exit()) and on SIGINT (Ctrl-C), SIGTERM and SIGHUP, which end
//   Node without an exit event. After a signal the handler raises it again,
//   so the process still ends with the signal's usual code (130 for Ctrl-C).
//   Only SIGKILL (kill -9) leaves the container behind.
// - At start it removes the leftovers of earlier runs: containers with the
//   label whose run has ended (a process killed with SIGKILL, a crash).
//   Containers of runs that are still going, and any container without the
//   label, stay. The owner is a process id on this machine, so runs that
//   share one Docker daemon from different machines or containers (a remote
//   daemon, a devcontainer with the Docker socket) could remove each other's
//   database; that setup is not supported.
//
// Every call to Docker or Prisma goes through `run`, so the unit tests
// (tests/unit/test-database-container.test.ts) can replace it.
import { execFile, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NO_TEST_DATABASE } from "./test-database";

/** The CI workflow, whose test job's MySQL service names the image. */
export const CI_WORKFLOW = fileURLToPath(
  new URL("../.github/workflows/ci.yml", import.meta.url),
);
/** The label of every container this module starts, and the filter for leftovers. */
export const LABEL = "lebenshilfe-test-db=1";
/** The label with the process id of the test run that owns a container. */
export const OWNER_LABEL = "lebenshilfe-test-db.pid";
const PASSWORD = "test";
const DATABASE = "lebenshilfe_test";
const REPOSITORY = fileURLToPath(new URL("..", import.meta.url));

/** Runs a command and resolves with its stdout; rejects when it fails. */
export type Run = (
  command: string,
  args: string[],
  options?: { env?: Record<string, string | undefined>; timeout?: number },
) => Promise<string>;

export interface Dependencies {
  run: Run;
  /** The MySQL image to run (ciMysqlImage() of the CI workflow). */
  image: () => string;
  /** Whether the process with this id is still running. */
  isAlive: (pid: number) => boolean;
  wait: (ms: number) => Promise<void>;
  pid: number;
  log: (message: string) => void;
  /** The process whose end removes the container (process itself). */
  host: Host;
  /** Removes a container at once, for the exit and signal handlers. */
  removeNow: (name: string) => void;
  /** Milliseconds to wait for the health check, and between its looks. */
  healthTimeout: number;
  healthInterval: number;
  /** How often to try the migrations, and the pause between tries. */
  migrateTries: number;
  migratePause: number;
}

export interface TestDatabase {
  name: string;
  url: string;
  stop: () => Promise<void>;
}

const runCommand: Run = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        cwd: REPOSITORY,
        env: options.env ? { ...process.env, ...options.env } : process.env,
        timeout: options.timeout ?? 60_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          // The message already holds stderr; Prisma writes to stdout.
          const output = `${stderr}`.trim() || `${stdout}`.trim();
          reject(
            new Error(
              output && !error.message.includes(output)
                ? `${error.message}\n${output}`
                : error.message,
            ),
          );
        } else {
          resolve(`${stdout}`);
        }
      },
    );
  });

/** Whether the process with this id runs; `kill` is for the unit tests. */
export function isRunning(
  pid: number,
  kill: (pid: number, signal: number) => unknown = process.kill,
): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it runs, as another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** What removeWhenTheProcessEnds() needs of the process. */
export type Host = Pick<NodeJS.EventEmitter, "on" | "off" | "listenerCount"> & {
  pid: number;
  kill: (pid: number, signal: NodeJS.Signals) => unknown;
};

/** The signals that end a test run without the global teardown. */
export const END_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Calls `remove` (at most once) when `host` exits or gets one of
 * END_SIGNALS. Node ends on such a signal without an exit event, so exit
 * handlers alone miss Ctrl-C. After a signal the handlers come off and, when
 * no other handler of that signal is left, it is raised again, so the
 * process ends as it would have (exit code 128 + the signal's number). The
 * handler stays on while `remove` runs, so a second Ctrl-C (npx passes one
 * on) cannot end the process halfway. Returns the function that takes the
 * handlers off (for stop()).
 */
export function removeWhenTheProcessEnds(
  remove: () => void,
  host: Host,
): () => void {
  let removed = false;
  const removeOnce = () => {
    if (removed) return;
    removed = true;
    remove();
  };
  const onSignal = (signal: NodeJS.Signals) => {
    removeOnce();
    detach();
    if (host.listenerCount(signal) === 0) host.kill(host.pid, signal);
  };
  const detach = () => {
    host.off("exit", removeOnce);
    for (const signal of END_SIGNALS) host.off(signal, onSignal);
  };
  host.on("exit", removeOnce);
  for (const signal of END_SIGNALS) host.on(signal, onSignal);
  return detach;
}

/**
 * The MySQL image in a workflow (the `image:` of the test job's MySQL
 * service in ci.yml), digest included. Throws unless there is exactly one.
 */
export function ciMysqlImage(workflow: string): string {
  const images = new Set(
    [...workflow.matchAll(/^\s+image:\s*["']?(mysql:[^\s"'#]+)/gm)].map(
      (match) => match[1],
    ),
  );
  if (images.size !== 1) {
    throw new Error(
      `Expected one MySQL image in .github/workflows/ci.yml (the test job's service), found ${images.size}: the local test database runs the same image as CI.`,
    );
  }
  return [...images][0];
}

const defaults: Dependencies = {
  run: runCommand,
  image: () => ciMysqlImage(readFileSync(CI_WORKFLOW, "utf8")),
  isAlive: isRunning,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pid: process.pid,
  log: (message) => console.log(message),
  host: process,
  removeNow: (name) => {
    spawnSync("docker", ["rm", "--force", "--volumes", name], {
      stdio: "ignore",
    });
  },
  healthTimeout: 180_000,
  healthInterval: 500,
  migrateTries: 30,
  migratePause: 2_000,
};

/** The arguments of `docker run` for a container named `name`. */
export function runArguments(
  name: string,
  pid: number,
  image: string,
): string[] {
  return [
    "run",
    "--detach",
    "--rm",
    "--name",
    name,
    "--label",
    LABEL,
    "--label",
    `${OWNER_LABEL}=${pid}`,
    "--env",
    `MYSQL_ROOT_PASSWORD=${PASSWORD}`,
    "--env",
    `MYSQL_DATABASE=${DATABASE}`,
    // An empty host port: Docker picks a free one.
    "--publish",
    "127.0.0.1::3306",
    // Over TCP: during its first start MySQL runs a temporary server that
    // only listens on its socket, then restarts.
    "--health-cmd",
    `mysqladmin ping --host=127.0.0.1 --user=root --password=${PASSWORD} --silent`,
    "--health-interval",
    "1s",
    "--health-timeout",
    "5s",
    "--health-retries",
    "3",
    "--health-start-period",
    "180s",
    image,
  ];
}

/**
 * Removes containers with LABEL whose test run has ended; returns their ids.
 * A container of a run that is still going (another terminal, another
 * agent) stays.
 */
export async function removeLeftovers(
  deps: Pick<Dependencies, "run" | "isAlive">,
): Promise<string[]> {
  const listed = await deps.run("docker", [
    "ps",
    "--all",
    "--filter",
    `label=${LABEL}`,
    "--format",
    `{{.ID}} {{.Label "${OWNER_LABEL}"}}`,
  ]);
  const leftovers = listed
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([id]) => id)
    .filter(([, owner]) => {
      const pid = Number(owner);
      return !(Number.isInteger(pid) && pid > 0 && deps.isAlive(pid));
    })
    .map(([id]) => id);
  for (const id of leftovers) {
    await deps.run("docker", ["rm", "--force", "--volumes", id]);
  }
  return leftovers;
}

/** Waits until the container's health check passes; throws when it fails or takes too long. */
export async function waitUntilHealthy(
  name: string,
  deps: Pick<Dependencies, "run" | "wait" | "healthTimeout" | "healthInterval">,
): Promise<void> {
  for (let waited = 0; ; waited += deps.healthInterval) {
    let status: string;
    try {
      status = (
        await deps.run("docker", [
          "inspect",
          "--format",
          "{{.State.Health.Status}}",
          name,
        ])
      ).trim();
    } catch (error) {
      throw new Error(
        `The test database container ${name} stopped while it started.`,
        { cause: error },
      );
    }
    if (status === "healthy") return;
    if (status === "unhealthy") {
      throw new Error(`The test database container ${name} is unhealthy.`);
    }
    if (waited >= deps.healthTimeout) {
      throw new Error(
        `The test database container ${name} was not healthy after ${deps.healthTimeout / 1000} s (last status: ${status}).`,
      );
    }
    await deps.wait(deps.healthInterval);
  }
}

/** Applies the migrations to `url`, retrying while MySQL warms up. */
export async function migrate(
  url: string,
  deps: Pick<Dependencies, "run" | "wait" | "migrateTries" | "migratePause">,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await deps.run("npx", ["--no", "--", "prisma", "migrate", "deploy"], {
        env: { DATABASE_URL: url },
        timeout: 120_000,
      });
      return;
    } catch (error) {
      if (attempt >= deps.migrateTries) {
        throw new Error(
          `Could not apply the migrations to the test database after ${attempt} tries.`,
          { cause: error },
        );
      }
      await deps.wait(deps.migratePause);
    }
  }
}

/**
 * Starts a throwaway MySQL with the migrations applied. Throws
 * NO_TEST_DATABASE (and Docker's answer) when Docker is not there; removes
 * the container again when anything after its start fails.
 */
export async function startTestDatabase(
  overrides: Partial<Dependencies> = {},
): Promise<TestDatabase> {
  const deps = { ...defaults, ...overrides };
  const started = Date.now();
  // Before Docker: a workflow without the image starts nothing.
  const image = deps.image();
  try {
    await deps.run("docker", ["info", "--format", "{{.ServerVersion}}"], {
      timeout: 30_000,
    });
  } catch (error) {
    throw new Error(
      `${NO_TEST_DATABASE}\nDocker did not answer: ${(error as Error).message}`,
      { cause: error },
    );
  }
  const removed = await removeLeftovers(deps);
  if (removed.length > 0) {
    deps.log(
      `Removed ${removed.length} leftover test database container(s) of earlier runs.`,
    );
  }

  const name = `lebenshilfe-test-db-${deps.pid}-${randomBytes(4).toString("hex")}`;
  const remove = () => deps.run("docker", ["rm", "--force", "--volumes", name]);
  // Ctrl-C, SIGTERM and errors end the process without the global teardown.
  const detach = removeWhenTheProcessEnds(
    () => deps.removeNow(name),
    deps.host,
  );
  const stop = async () => {
    detach();
    await remove();
  };

  deps.log(`Starting a throwaway MySQL (${image}) for the database tests...`);
  try {
    // The first run may pull the image.
    await deps.run("docker", runArguments(name, deps.pid, image), {
      timeout: 600_000,
    });
    const published = await deps.run("docker", ["port", name, "3306/tcp"]);
    const port = /:(\d+)\s*$/m.exec(published)?.[1];
    if (!port) {
      throw new Error(
        `Docker did not say which port ${name} got: ${published}`,
      );
    }
    await waitUntilHealthy(name, deps);
    const url = `mysql://root:${PASSWORD}@127.0.0.1:${port}/${DATABASE}`;
    await migrate(url, deps);
    deps.log(
      `Test database ${name} is ready on 127.0.0.1:${port} after ${((Date.now() - started) / 1000).toFixed(1)} s; it is removed when the run ends.`,
    );
    return { name, url, stop };
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
}
