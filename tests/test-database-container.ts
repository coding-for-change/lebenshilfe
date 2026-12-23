// A throwaway MySQL in Docker for the database tests, started by their global
// setup (tests/db/global-setup.ts) when TEST_DATABASE_URL is not set.
//
// - The container runs the MySQL image of the CI test job, read from
//   .github/workflows/ci.yml at run time (Percona Server 8.4, the server
//   production runs, with a pinned digest), so local runs and CI use the
//   same MySQL and cannot drift apart; scripts/check-runtime-versions.mjs
//   holds that image to production's server and release series. It runs
//   with --rm, a unique name, a port that Docker picks among the free ones
//   (bound to 127.0.0.1 only) and the label lebenshilfe-test-db=1. A second
//   label holds the process id of the test run that owns it. Its server
//   options skip the flushes to disk that only matter after a crash
//   (SPEED_FLAGS).
// - The setup waits for the container's health check (mysqladmin ping over
//   TCP, which MySQL only answers once its first-start setup is done), then
//   applies the migrations, retrying while MySQL warms up.
// - stop() removes the container with its volume (docker rm -f -v). When the
//   run ends another way, handlers on the process do: on exit (an error,
//   process.exit()) and on SIGINT (Ctrl-C), SIGTERM and SIGHUP, which end
//   Node without an exit event. They find the container by the label with
//   this process's id, so a signal while `docker run` is still creating it
//   catches it too: they stop that `docker run` and keep looking for a
//   moment, in case Docker finishes the container anyway. stop() keeps the
//   handlers until its removal is done. Docker gets at most 15 s, so a
//   hanging Docker cannot keep the process from ending. After a signal the
//   handler raises it again, so the process still ends with the signal's
//   usual code (130 for Ctrl-C).
//   A crash, Ctrl-\ (SIGQUIT), kill -9, or a Docker that does not answer
//   within that time can leave a container behind; the next run that starts
//   a database removes it.
// - At start it removes the leftovers of earlier runs: containers with the
//   label whose run has ended (see above). Containers of runs that are still
//   going, and any container without the label, stay. The owner is a
//   process id on this machine, so runs that
//   share one Docker daemon from different machines or containers (a remote
//   daemon, a devcontainer with the Docker socket) could remove each other's
//   database; that setup is not supported.
//
// Every call to Docker or Prisma goes through `run` (`runNow` in the exit and
// signal handlers), so the unit tests
// (tests/unit/test-database-container.test.ts) can replace them.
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
  options?: {
    env?: Record<string, string | undefined>;
    timeout?: number;
    /** Called with the process id of the command once it runs. */
    onSpawn?: (pid: number) => void;
  },
) => Promise<string>;

/**
 * Runs a command and waits for it, for the exit and signal handlers, which
 * cannot await. Gives up after `timeout` milliseconds.
 */
export type RunNow = (
  command: string,
  args: string[],
  timeout: number,
) => { status: number | null; stdout: string };

/** How long the exit and signal handlers may spend on Docker in all. */
export const REMOVE_TIMEOUT = 15_000;
/**
 * How long a handler keeps looking for the container after it stopped a
 * `docker run` that was still creating it: Docker may finish it anyway.
 */
export const CREATE_GRACE = 2_000;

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
  /** Runs Docker from the exit and signal handlers (see RunNow). */
  runNow: RunNow;
  /** Waits without returning to the event loop, for the same handlers. */
  pause: (ms: number) => void;
  /** The time in milliseconds (Date.now). */
  now: () => number;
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
    const child = execFile(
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
    if (child.pid !== undefined) options.onSpawn?.(child.pid);
  });

const runCommandNow: RunNow = (command, args, timeout) => {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return { status: result.status, stdout: result.stdout ?? "" };
};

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
 * The MySQL image of the "test" job in a workflow (the `image:` of its
 * MySQL service in ci.yml), digest included: Oracle's `mysql` or Percona
 * Server (`percona/percona-server`, `percona`). Other jobs do not count.
 * Throws unless the job has exactly one.
 */
export function ciMysqlImage(workflow: string): string {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => /^ {2}test:\s*(?:#.*)?$/.test(line));
  const next = lines.findIndex(
    (line, index) => index > start && /^ {2}[\w-]+:/.test(line),
  );
  const job =
    start === -1 ? [] : lines.slice(start + 1, next === -1 ? undefined : next);
  const images = job
    .map(
      (line) =>
        /^\s+image:\s*["']?((?:mysql|percona(?:\/percona-server)?):[^\s"'#]+)/.exec(
          line,
        )?.[1],
    )
    .filter((image) => image !== undefined);
  if (images.length !== 1) {
    throw new Error(
      `Expected one MySQL image in the "test" job of .github/workflows/ci.yml, found ${images.length}: the local test database runs the same image as CI.`,
    );
  }
  return images[0];
}

/** `docker ps` filters for the containers of the run with this process id. */
const ownerFilter = (pid: number) => [
  "--filter",
  `label=${LABEL}`,
  "--filter",
  `label=${OWNER_LABEL}=${pid}`,
];

/** Removes the containers of the run with this process id; returns their ids. */
export async function removeOwnContainers(
  deps: Pick<Dependencies, "run" | "pid">,
): Promise<string[]> {
  const ids = (
    await deps.run("docker", [
      "ps",
      "--all",
      "--quiet",
      ...ownerFilter(deps.pid),
    ])
  )
    .split(/\s+/)
    .filter(Boolean);
  if (ids.length > 0) {
    await deps.run("docker", ["rm", "--force", "--volumes", ...ids]);
  }
  return ids;
}

/**
 * Removes the containers of the run with this process id at once, for the
 * exit and signal handlers. With `creating` (a `docker run` was still
 * creating the container) it keeps looking for CREATE_GRACE, as Docker may
 * finish the container after the handler first looked. All calls together
 * take at most REMOVE_TIMEOUT.
 */
export function removeOwnContainersNow(
  deps: Pick<Dependencies, "runNow" | "pause" | "now" | "pid">,
  { creating }: { creating: boolean },
): string[] {
  const start = deps.now();
  const deadline = start + REMOVE_TIMEOUT;
  const lookUntil = start + (creating ? CREATE_GRACE : 0);
  for (;;) {
    const left = deadline - deps.now();
    if (left <= 0) return [];
    const ids = deps
      .runNow(
        "docker",
        ["ps", "--all", "--quiet", ...ownerFilter(deps.pid)],
        left,
      )
      .stdout.split(/\s+/)
      .filter(Boolean);
    if (ids.length > 0) {
      const time = deadline - deps.now();
      if (time > 0) {
        deps.runNow("docker", ["rm", "--force", "--volumes", ...ids], time);
      }
      return ids;
    }
    if (deps.now() >= lookUntil) return [];
    deps.pause(200);
  }
}

const defaults: Dependencies = {
  run: runCommand,
  image: () => ciMysqlImage(readFileSync(CI_WORKFLOW, "utf8")),
  isAlive: isRunning,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pid: process.pid,
  log: (message) => console.log(message),
  host: process,
  runNow: runCommandNow,
  pause: (ms) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  },
  now: Date.now,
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
    ...SPEED_FLAGS,
  ];
}

/**
 * Server options for a throwaway test MySQL: it skips the flushes to disk
 * that make data survive a crash (on every commit, the doublewrite buffer,
 * the binary log). A crash loses nothing the tests need: the container is
 * removed at the end of the run anyway. The CI test job's MySQL cannot take
 * options, so the global setup sets what can be set at run time there
 * (tests/db/global-setup.ts).
 */
export const SPEED_FLAGS = [
  "--innodb-flush-log-at-trx-commit=0",
  "--innodb-doublewrite=0",
  "--skip-log-bin",
  "--sync-binlog=0",
];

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
  // While `docker run` creates the container: true, and the process id of
  // that `docker run` once it is known.
  let creating: { pid?: number } | undefined;
  // Ctrl-C, SIGTERM and errors end the process without the global teardown.
  const detach = removeWhenTheProcessEnds(() => {
    if (creating?.pid !== undefined) {
      // Stop the `docker run` (also a download of the image), so it cannot
      // create the container after the handler has looked.
      try {
        deps.host.kill(creating.pid, "SIGKILL");
      } catch {
        // It has ended already.
      }
    }
    removeOwnContainersNow(deps, { creating: creating !== undefined });
  }, deps.host);
  // The handlers stay until the container is gone: a Ctrl-C while
  // `docker rm` runs (it gets the Ctrl-C too) is still caught.
  const stop = async () => {
    try {
      await removeOwnContainers(deps);
    } finally {
      detach();
    }
  };

  deps.log(`Starting a throwaway MySQL (${image}) for the database tests...`);
  try {
    // The first run may pull the image.
    creating = {};
    try {
      await deps.run("docker", runArguments(name, deps.pid, image), {
        timeout: 600_000,
        onSpawn: (pid) => {
          if (creating) creating.pid = pid;
        },
      });
    } finally {
      creating = undefined;
    }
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
