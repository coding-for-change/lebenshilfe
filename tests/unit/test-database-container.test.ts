import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { NO_TEST_DATABASE } from "../test-database";
import {
  CI_WORKFLOW,
  CREATE_GRACE,
  END_SIGNALS,
  LABEL,
  REMOVE_TIMEOUT,
  ciMysqlImage,
  isRunning,
  OWNER_LABEL,
  migrate,
  removeLeftovers,
  removeOwnContainersNow,
  removeWhenTheProcessEnds,
  runArguments,
  startTestDatabase,
  waitUntilHealthy,
  type Run,
  type RunNow,
} from "../test-database-container";

// The throwaway MySQL of the database tests, with Docker and Prisma replaced:
// `answers` maps "command first-argument" (e.g. "docker inspect") to what
// each call returns, in order; an Error rejects.
function fake(answers: Record<string, (string | Error)[]>) {
  const calls: { command: string; args: string[]; env?: object }[] = [];
  const run: Run = async (command, args, options) => {
    calls.push({ command, args, env: options?.env });
    const key = `${command} ${args[0]}`;
    const answer = answers[key]?.shift() ?? "";
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { run, calls };
}

// A stand-in for the process: its exit and signal events, and the kills.
function fakeHost() {
  const kills: [number, string][] = [];
  const host = Object.assign(new EventEmitter(), {
    pid: 4242,
    kill: (pid: number, signal: NodeJS.Signals) => {
      kills.push([pid, signal]);
    },
  });
  const listening = () =>
    ["exit", ...END_SIGNALS].map((event) => host.listenerCount(event));
  return { host, kills, listening };
}

// Docker as the exit and signal handlers call it, on a fake clock: each call
// takes `takes` ms (all of its time limit when `takes` is "hang"), and
// pause() moves the clock on. `ps` answers the `docker ps` calls in order.
function fakeDockerNow(ps: string[] = [], takes: number | "hang" = 10) {
  let time = 0;
  const calls: { args: string[]; timeout: number }[] = [];
  const runNow: RunNow = (command, args, timeout) => {
    calls.push({ args, timeout });
    time += takes === "hang" ? timeout : takes;
    return { status: 0, stdout: args[0] === "ps" ? (ps.shift() ?? "") : "" };
  };
  const pause = (ms: number) => {
    time += ms;
  };
  return { runNow, pause, now: () => time, calls };
}

const OWN = [
  "--filter",
  `label=${LABEL}`,
  "--filter",
  `label=${OWNER_LABEL}=4242`,
];

const IMAGE = "mysql:8.0@sha256:" + "ab".repeat(32);
const quick = {
  image: () => IMAGE,
  host: fakeHost().host,
  ...fakeDockerNow(),
  wait: async () => undefined,
  log: () => undefined,
  pid: 4242,
  isAlive: () => false,
  healthTimeout: 10,
  healthInterval: 1,
  migrateTries: 3,
  migratePause: 1,
};

describe("ciMysqlImage", () => {
  // The image is read from ci.yml at run time, so local runs use exactly the
  // MySQL of the CI test job.
  // Which server and release series it is, scripts/check-runtime-versions.mjs
  // holds to production's.
  it("reads the pinned MySQL image of the CI test job", () => {
    const workflow = readFileSync(CI_WORKFLOW, "utf8");
    const image = ciMysqlImage(workflow);
    expect(image).toMatch(
      /^(?:mysql|percona\/percona-server):\d+\.\d+@sha256:[0-9a-f]{64}$/,
    );
    expect(workflow).toContain(`        image: ${image}\n`);
  });

  it("reads Percona Server's image too, and only database images", () => {
    const workflow = [
      "jobs:",
      "  test:",
      "    services:",
      "      mysql:",
      `        image: percona/percona-server:8.4@sha256:${"ef".repeat(32)}`,
      "      s3:",
      "        image: rustfs/rustfs:1.0.4",
      "",
    ].join("\n");
    expect(ciMysqlImage(workflow)).toBe(
      `percona/percona-server:8.4@sha256:${"ef".repeat(32)}`,
    );
    expect(ciMysqlImage("jobs:\n  test:\n        image: percona:8.0\n")).toBe(
      "percona:8.0",
    );
  });

  it("refuses a test job without exactly one MySQL image", () => {
    expect(() => ciMysqlImage("jobs:\n  test:\n")).toThrow(
      'Expected one MySQL image in the "test" job',
    );
    expect(() =>
      ciMysqlImage(
        "jobs:\n  test:\n    image: mysql:8.0\n    image: mysql:8.4\n",
      ),
    ).toThrow("found 2");
    expect(
      ciMysqlImage(
        'jobs:\n  test: # tests\n        image: "mysql:8.0@sha256:ab" # pinned\n',
      ),
    ).toBe("mysql:8.0@sha256:ab");
  });

  it("reads only the test job, not another job's MySQL", () => {
    const workflow = [
      "jobs:",
      "  e2e:",
      "    services:",
      "      mysql:",
      "        image: mysql:8.4",
      "  test:",
      "    services:",
      "      mysql:",
      "        image: mysql:8.0@sha256:cd",
      "  lint:",
      "    container:",
      "      image: mysql:5.7",
      "",
    ].join("\n");
    expect(ciMysqlImage(workflow)).toBe("mysql:8.0@sha256:cd");
  });
});

describe("runArguments", () => {
  it("starts the image with --rm, the labels and a free port on 127.0.0.1", () => {
    const args = runArguments("lebenshilfe-test-db-1-ab", 1, IMAGE);
    expect(args.slice(0, 5)).toEqual([
      "run",
      "--detach",
      "--rm",
      "--name",
      "lebenshilfe-test-db-1-ab",
    ]);
    expect(args.join(" ")).toContain(
      `--label ${LABEL} --label ${OWNER_LABEL}=1`,
    );
    expect(args.join(" ")).toContain("--publish 127.0.0.1::3306");
    expect(args.join(" ")).toContain("MYSQL_DATABASE=lebenshilfe_test");
    expect(args.join(" ")).toContain("mysqladmin ping --host=127.0.0.1");
  });

  it("passes the options that skip flushes to MySQL, after the image", () => {
    const args = runArguments("lebenshilfe-test-db-1-ab", 1, IMAGE);
    expect(args.slice(args.indexOf(IMAGE))).toEqual([
      IMAGE,
      "--innodb-flush-log-at-trx-commit=0",
      "--innodb-doublewrite=0",
      "--skip-log-bin",
      "--sync-binlog=0",
    ]);
    expect(args.filter((arg) => arg === IMAGE)).toHaveLength(1);
  });
});

describe("removeLeftovers", () => {
  it("removes only labelled containers whose test run has ended", async () => {
    const { run, calls } = fake({
      "docker ps": ["aaa 111\nbbb 222\nccc \n"],
    });
    const removed = await removeLeftovers({
      run,
      isAlive: (pid) => pid === 111,
    });
    expect(removed).toEqual(["bbb", "ccc"]);
    expect(calls.map((call) => call.args)).toEqual([
      [
        "ps",
        "--all",
        "--filter",
        `label=${LABEL}`,
        "--format",
        `{{.ID}} {{.Label "${OWNER_LABEL}"}}`,
      ],
      ["rm", "--force", "--volumes", "bbb"],
      ["rm", "--force", "--volumes", "ccc"],
    ]);
  });

  it("removes nothing when there are none", async () => {
    const { run, calls } = fake({ "docker ps": [""] });
    expect(await removeLeftovers({ run, isAlive: () => false })).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

describe("waitUntilHealthy", () => {
  it("waits for the health check, not for a fixed time", async () => {
    const { run, calls } = fake({
      "docker inspect": ["starting\n", "starting\n", "healthy\n"],
    });
    const wait = vi.fn(async () => undefined);
    await waitUntilHealthy("db", { ...quick, run, wait });
    expect(calls).toHaveLength(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it("fails when the container is unhealthy, gone or too slow", async () => {
    const unhealthy = fake({ "docker inspect": ["unhealthy"] });
    await expect(
      waitUntilHealthy("db", { ...quick, run: unhealthy.run }),
    ).rejects.toThrow("The test database container db is unhealthy.");

    const gone = fake({ "docker inspect": [new Error("No such object")] });
    await expect(
      waitUntilHealthy("db", { ...quick, run: gone.run }),
    ).rejects.toThrow(
      "The test database container db stopped while it started.",
    );

    const slow = fake({ "docker inspect": Array(20).fill("starting") });
    await expect(
      waitUntilHealthy("db", { ...quick, run: slow.run }),
    ).rejects.toThrow(/was not healthy after .* \(last status: starting\)/);
  });
});

describe("migrate", () => {
  it("retries while MySQL warms up", async () => {
    const { run, calls } = fake({
      "npx --no": [new Error("P1001"), new Error("P1001"), "applied"],
    });
    await migrate("mysql://x/a_test", { ...quick, run });
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({
      command: "npx",
      args: ["--no", "--", "prisma", "migrate", "deploy"],
      env: { DATABASE_URL: "mysql://x/a_test" },
    });
  });

  it("gives up after the last try", async () => {
    const { run, calls } = fake({
      "npx --no": [new Error("1"), new Error("2"), new Error("3")],
    });
    await expect(
      migrate("mysql://x/a_test", { ...quick, run }),
    ).rejects.toThrow(
      "Could not apply the migrations to the test database after 3 tries.",
    );
    expect(calls).toHaveLength(3);
  });
});

describe("isRunning", () => {
  it("counts a process that exists, also one of another user", () => {
    expect(isRunning(process.pid)).toBe(true);
    expect(isRunning(1, () => true)).toBe(true);
    const fails = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    // EPERM: the process exists, but another user owns it.
    expect(isRunning(1, fails("EPERM"))).toBe(true);
    expect(isRunning(1, fails("ESRCH"))).toBe(false);
  });
});

describe("removeWhenTheProcessEnds", () => {
  it("removes the container once when the process exits", () => {
    const { host, kills } = fakeHost();
    const remove = vi.fn();
    removeWhenTheProcessEnds(remove, host);
    host.emit("exit", 1);
    host.emit("exit", 1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(kills).toEqual([]);
  });

  // Node ends on these signals without an exit event: the container has to
  // go in the signal's handler (review of #485: Ctrl-C left it running).
  it.each(END_SIGNALS)(
    "removes the container on %s, then raises it again",
    (signal) => {
      const { host, kills, listening } = fakeHost();
      const remove = vi.fn();
      removeWhenTheProcessEnds(remove, host);
      host.emit(signal, signal);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(kills).toEqual([[4242, signal]]);
      expect(listening()).toEqual([0, 0, 0, 0]);
    },
  );

  it("keeps its handler while it removes, so a second Ctrl-C cannot end the process halfway", () => {
    const { host } = fakeHost();
    const during: number[] = [];
    removeWhenTheProcessEnds(() => {
      during.push(host.listenerCount("SIGINT"));
    }, host);
    host.emit("SIGINT", "SIGINT");
    expect(during).toEqual([1]);
  });

  it("leaves ending the process to another handler of the signal", () => {
    const { host, kills } = fakeHost();
    const other = vi.fn();
    host.on("SIGTERM", other);
    const remove = vi.fn();
    removeWhenTheProcessEnds(remove, host);
    host.emit("SIGTERM", "SIGTERM");
    expect(remove).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    expect(kills).toEqual([]);
    expect(host.listenerCount("SIGTERM")).toBe(1);
  });

  it("takes its handlers off when detached", () => {
    const { host, kills, listening } = fakeHost();
    const remove = vi.fn();
    const detach = removeWhenTheProcessEnds(remove, host);
    expect(listening()).toEqual([1, 1, 1, 1]);
    detach();
    expect(listening()).toEqual([0, 0, 0, 0]);
    host.emit("exit", 0);
    expect(remove).not.toHaveBeenCalled();
    expect(kills).toEqual([]);
  });
});

describe("startTestDatabase", () => {
  it("fails without Docker, with what to do, and starts nothing", async () => {
    const { run, calls } = fake({
      "docker info": [new Error("Cannot connect to the Docker daemon")],
    });
    const start = startTestDatabase({ ...quick, run });
    await expect(start).rejects.toThrow(NO_TEST_DATABASE);
    await expect(start).rejects.toThrow(
      "Docker did not answer: Cannot connect to the Docker daemon",
    );
    expect(NO_TEST_DATABASE).toContain("Start Docker");
    expect(NO_TEST_DATABASE).toContain("set TEST_DATABASE_URL");
    expect(calls.map((call) => call.args[0])).toEqual(["info"]);
  });

  it("starts a migrated MySQL and removes it with its volume on stop()", async () => {
    const { run, calls } = fake({
      "docker ps": ["old 999\n", "own1\n"],
      "docker port": ["127.0.0.1:55012\n"],
      "docker inspect": ["starting", "healthy"],
    });
    const { host, listening } = fakeHost();
    const docker = fakeDockerNow();
    const database = await startTestDatabase({
      ...quick,
      ...docker,
      run,
      host,
    });
    expect(database.name).toMatch(/^lebenshilfe-test-db-4242-[0-9a-f]{8}$/);
    expect(database.url).toBe(
      "mysql://root:test@127.0.0.1:55012/lebenshilfe_test",
    );
    expect(listening()).toEqual([1, 1, 1, 1]);
    await database.stop();
    expect(listening()).toEqual([0, 0, 0, 0]);
    host.emit("exit", 0);
    expect(docker.calls).toEqual([]);
    expect(
      calls.map((call) => [call.command, ...call.args.slice(0, 2)].join(" ")),
    ).toEqual([
      "docker info --format",
      "docker ps --all",
      "docker rm --force",
      "docker run --detach",
      "docker port " + database.name,
      "docker inspect --format",
      "docker inspect --format",
      "npx --no --",
      "docker ps --all",
      "docker rm --force",
    ]);
    expect(calls[2].args).toEqual(["rm", "--force", "--volumes", "old"]);
    expect(calls[3].args).toEqual(runArguments(database.name, 4242, IMAGE));
    // stop() finds the container by the label with this run's process id.
    expect(calls.at(-2)?.args).toEqual(["ps", "--all", "--quiet", ...OWN]);
    expect(calls.at(-1)?.args).toEqual(["rm", "--force", "--volumes", "own1"]);
    expect(calls.at(-3)?.env).toEqual({ DATABASE_URL: database.url });
  });

  // Delta review of #485: stop() took the handlers off before its
  // `docker rm` ran, and a Ctrl-C in that gap left the container.
  it("keeps the handlers until stop() has removed the container", async () => {
    let finishRemoval = () => {};
    const removal = new Promise<void>((resolve) => {
      finishRemoval = resolve;
    });
    const { run } = fake({
      "docker ps": ["", "own1\n"],
      "docker port": ["127.0.0.1:55015"],
      "docker inspect": ["healthy"],
    });
    const slowRm: Run = async (command, args, options) => {
      if (args[0] === "rm") await removal;
      return run(command, args, options);
    };
    const { host, listening } = fakeHost();
    const database = await startTestDatabase({ ...quick, run: slowRm, host });
    const stopping = database.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listening()).toEqual([1, 1, 1, 1]);
    finishRemoval();
    await stopping;
    expect(listening()).toEqual([0, 0, 0, 0]);
  });

  it("starts nothing when the CI workflow names no MySQL image", async () => {
    const { run, calls } = fake({});
    await expect(
      startTestDatabase({
        ...quick,
        run,
        image: () => ciMysqlImage("jobs: {}\n"),
      }),
    ).rejects.toThrow("Expected one MySQL image");
    expect(calls).toEqual([]);
  });

  it("removes the container at once on Ctrl-C while the run is going", async () => {
    const { run } = fake({
      "docker port": ["127.0.0.1:55014"],
      "docker inspect": ["healthy"],
    });
    const { host, kills } = fakeHost();
    const docker = fakeDockerNow(["own1\n"]);
    await startTestDatabase({ ...quick, ...docker, run, host });
    host.emit("SIGINT", "SIGINT");
    // Found by the label with this run's process id, within the time limit.
    expect(docker.calls.map((call) => call.args)).toEqual([
      ["ps", "--all", "--quiet", ...OWN],
      ["rm", "--force", "--volumes", "own1"],
    ]);
    for (const call of docker.calls) {
      expect(call.timeout).toBeGreaterThan(0);
      expect(call.timeout).toBeLessThanOrEqual(REMOVE_TIMEOUT);
    }
    expect(kills).toEqual([[4242, "SIGINT"]]);
  });

  // Delta review of #485: a signal while `docker run` was still creating the
  // container removed nothing, and the container came up afterwards.
  it("on a signal while `docker run` creates the container, stops it and catches the container Docker still makes", async () => {
    let failRun: (error: Error) => void = () => {};
    const { run, calls } = fake({});
    const pendingRun: Run = (command, args, options) => {
      if (args[0] !== "run") return run(command, args, options);
      calls.push({ command, args });
      options?.onSpawn?.(777);
      return new Promise<string>((_resolve, reject) => {
        failRun = reject;
      });
    };
    const { host, kills } = fakeHost();
    // The container shows up on the third look.
    const docker = fakeDockerNow(["", "", "late1\n"]);
    const start = startTestDatabase({
      ...quick,
      ...docker,
      run: pendingRun,
      host,
    });
    while (!calls.some((call) => call.args[0] === "run")) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    host.emit("SIGTERM", "SIGTERM");
    expect(kills).toEqual([
      [777, "SIGKILL"],
      [4242, "SIGTERM"],
    ]);
    expect(docker.calls.map((call) => call.args)).toEqual([
      ["ps", "--all", "--quiet", ...OWN],
      ["ps", "--all", "--quiet", ...OWN],
      ["ps", "--all", "--quiet", ...OWN],
      ["rm", "--force", "--volumes", "late1"],
    ]);
    failRun(new Error("killed"));
    await expect(start).rejects.toThrow("killed");
  });

  it("removes the container again when a later step fails", async () => {
    const { run, calls } = fake({
      "docker ps": ["", "own2\n"],
      "docker port": ["127.0.0.1:55013"],
      "docker inspect": ["unhealthy"],
    });
    await expect(startTestDatabase({ ...quick, run })).rejects.toThrow(
      /is unhealthy/,
    );
    expect(calls.at(-1)?.args).toEqual(["rm", "--force", "--volumes", "own2"]);
  });
});

describe("removeOwnContainersNow", () => {
  it("looks once when no container was being created", () => {
    const docker = fakeDockerNow([""]);
    expect(
      removeOwnContainersNow({ ...docker, pid: 4242 }, { creating: false }),
    ).toEqual([]);
    expect(docker.calls).toHaveLength(1);
  });

  it("keeps looking for CREATE_GRACE while a container was being created", () => {
    const docker = fakeDockerNow([]);
    expect(
      removeOwnContainersNow({ ...docker, pid: 4242 }, { creating: true }),
    ).toEqual([]);
    expect(docker.calls.length).toBeGreaterThan(1);
    expect(docker.now()).toBeGreaterThanOrEqual(CREATE_GRACE);
    expect(docker.now()).toBeLessThan(CREATE_GRACE + 500);
  });

  // Delta review of #485: a hanging Docker kept the process from ending.
  it("gives a hanging Docker at most REMOVE_TIMEOUT in all", () => {
    const docker = fakeDockerNow(["own1\n"], "hang");
    removeOwnContainersNow({ ...docker, pid: 4242 }, { creating: true });
    expect(docker.now()).toBeLessThanOrEqual(REMOVE_TIMEOUT);
    expect(docker.calls.map((call) => call.timeout)).toEqual([REMOVE_TIMEOUT]);
  });
});
