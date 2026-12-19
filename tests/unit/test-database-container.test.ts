import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { NO_TEST_DATABASE } from "../test-database";
import {
  CI_WORKFLOW,
  END_SIGNALS,
  LABEL,
  ciMysqlImage,
  isRunning,
  OWNER_LABEL,
  migrate,
  removeLeftovers,
  removeWhenTheProcessEnds,
  runArguments,
  startTestDatabase,
  waitUntilHealthy,
  type Run,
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

const IMAGE = "mysql:8.0@sha256:" + "ab".repeat(32);
const quick = {
  image: () => IMAGE,
  host: fakeHost().host,
  removeNow: () => undefined,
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
  it("reads the pinned MySQL image of the CI test job", () => {
    const workflow = readFileSync(CI_WORKFLOW, "utf8");
    const image = ciMysqlImage(workflow);
    expect(image).toMatch(/^mysql:8\.0@sha256:[0-9a-f]{64}$/);
    expect(workflow).toContain(`        image: ${image}\n`);
  });

  it("refuses a workflow without exactly one MySQL image", () => {
    expect(() => ciMysqlImage("jobs:\n  test:\n")).toThrow(
      "Expected one MySQL image in .github/workflows/ci.yml",
    );
    expect(() =>
      ciMysqlImage("    image: mysql:8.0\n    image: mysql:8.4\n"),
    ).toThrow("found 2");
    expect(
      ciMysqlImage('        image: "mysql:8.0@sha256:ab" # pinned\n'),
    ).toBe("mysql:8.0@sha256:ab");
  });
});

describe("runArguments", () => {
  it("starts the image with --rm, the labels and a free port on 127.0.0.1", () => {
    const args = runArguments("lebenshilfe-test-db-1-ab", 1, IMAGE);
    expect(args.at(-1)).toBe(IMAGE);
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
      "docker ps": ["old 999\n"],
      "docker port": ["127.0.0.1:55012\n"],
      "docker inspect": ["starting", "healthy"],
    });
    const { host, listening } = fakeHost();
    const removeNow = vi.fn();
    const database = await startTestDatabase({
      ...quick,
      run,
      host,
      removeNow,
    });
    expect(database.name).toMatch(/^lebenshilfe-test-db-4242-[0-9a-f]{8}$/);
    expect(database.url).toBe(
      "mysql://root:test@127.0.0.1:55012/lebenshilfe_test",
    );
    expect(listening()).toEqual([1, 1, 1, 1]);
    await database.stop();
    expect(listening()).toEqual([0, 0, 0, 0]);
    host.emit("exit", 0);
    expect(removeNow).not.toHaveBeenCalled();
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
      "docker rm --force",
    ]);
    expect(calls[2].args).toEqual(["rm", "--force", "--volumes", "old"]);
    expect(calls[3].args).toEqual(runArguments(database.name, 4242, IMAGE));
    expect(calls.at(-1)?.args).toEqual([
      "rm",
      "--force",
      "--volumes",
      database.name,
    ]);
    expect(calls.at(-2)?.env).toEqual({ DATABASE_URL: database.url });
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
    const removeNow = vi.fn();
    const database = await startTestDatabase({
      ...quick,
      run,
      host,
      removeNow,
    });
    host.emit("SIGINT", "SIGINT");
    expect(removeNow).toHaveBeenCalledWith(database.name);
    expect(kills).toEqual([[4242, "SIGINT"]]);
  });

  it("removes the container again when a later step fails", async () => {
    const { run, calls } = fake({
      "docker port": ["127.0.0.1:55013"],
      "docker inspect": ["unhealthy"],
    });
    await expect(startTestDatabase({ ...quick, run })).rejects.toThrow(
      /is unhealthy/,
    );
    const name = calls.find((call) => call.args[0] === "run")?.args[4];
    expect(calls.at(-1)?.args).toEqual(["rm", "--force", "--volumes", name]);
  });
});
