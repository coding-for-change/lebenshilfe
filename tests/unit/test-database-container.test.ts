import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { NO_TEST_DATABASE } from "../test-database";
import {
  CI_WORKFLOW,
  LABEL,
  ciMysqlImage,
  OWNER_LABEL,
  migrate,
  removeLeftovers,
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

const IMAGE = "mysql:8.0@sha256:" + "ab".repeat(32);
const quick = {
  image: () => IMAGE,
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
    const database = await startTestDatabase({ ...quick, run });
    expect(database.name).toMatch(/^lebenshilfe-test-db-4242-[0-9a-f]{8}$/);
    expect(database.url).toBe(
      "mysql://root:test@127.0.0.1:55012/lebenshilfe_test",
    );
    await database.stop();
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
