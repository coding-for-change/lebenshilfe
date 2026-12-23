import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";

// The real chain runs: route → HealthCheckFacade → pingDatabase. Only the
// Prisma client is mocked, so each test decides how the database answers;
// one test hands the call to a real client whose database can't be reached.
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: vi.fn() } }));

import { Prisma, PrismaClient } from "@/generated/prisma";
import { DATABASE_CHECK_TIMEOUT_MS } from "@/features/health-check/facade";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { captureServerLog, type LogLine } from "../../../../tests/server-log";
import { GET, dynamic } from "./route";

const queryRaw = prisma.$queryRaw as unknown as Mock<
  (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>
>;

// What a database error can carry, and the answer and log must not.
const ADDRESS = "anna.beispiel@example.org";
const HOST = "db.internal.example:3306";

let log: ReturnType<typeof captureServerLog>;

beforeEach(() => {
  queryRaw.mockReset();
  log = captureServerLog(logger);
});

afterEach(() => {
  log.stop();
  vi.useRealTimers();
});

async function check() {
  const response = await GET();
  return { response, body: await response.text() };
}

/** A query that never answers, and the means to make it fail later. */
function hangingQuery() {
  let reject: (error: unknown) => void = () => {};
  queryRaw.mockImplementation(
    () =>
      new Promise((_resolve, rej) => {
        reject = rej;
      }),
  );
  return { reject: (error: unknown) => reject(error) };
}

function expectNoLeak(text: string) {
  expect(text).not.toContain(ADDRESS);
  expect(text).not.toContain(HOST);
  expect(text).not.toContain("Unique constraint");
}

describe("GET /api/health", () => {
  it("answers 200 ok when the database answers, and logs nothing", async () => {
    queryRaw.mockResolvedValue([{ 1: BigInt(1) }]);

    const { response, body } = await check();

    expect(response.status).toBe(200);
    expect(body).toBe("ok");
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect([...queryRaw.mock.calls[0][0]]).toEqual(["SELECT 1"]);
    expect(log.lines).toEqual([]);
  });

  it("is never cached: dynamic, and no-store on every answer", async () => {
    expect(dynamic).toBe("force-dynamic");

    queryRaw.mockResolvedValue([{ 1: BigInt(1) }]);
    const healthy = (await check()).response;
    queryRaw.mockRejectedValue(new Error("down"));
    const broken = (await check()).response;

    for (const response of [healthy, broken]) {
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8",
      );
      // Nothing about the app, its versions or its timings.
      expect([...response.headers.keys()].sort()).toEqual([
        "cache-control",
        "content-type",
      ]);
    }
  });

  it("answers 503 error when the query fails, and logs the error by name and code only", async () => {
    queryRaw.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError(
        `Unique constraint failed for ${ADDRESS} on ${HOST}`,
        { code: "P2002", clientVersion: "test", meta: { target: ADDRESS } },
      ),
    );

    const { response, body } = await check();

    expect(response.status).toBe(503);
    expect(body).toBe("error");
    expectNoLeak(body);
    const [line, ...more] = log.parsed();
    expect(more).toEqual([]);
    expect(line).toMatchObject({
      level: "error",
      msg: "[health-check] the database check failed",
      err: { type: "PrismaClientKnownRequestError", code: "P2002" },
    });
    for (const text of log.lines) expectNoLeak(text);
  });

  it("answers 503 error after the timeout when the database hangs", async () => {
    vi.useFakeTimers();
    hangingQuery();

    let settled = false;
    const answer = check().then((result) => {
      settled = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(DATABASE_CHECK_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const { response, body } = await answer;
    expect(response.status).toBe(503);
    expect(body).toBe("error");
    expect(log.parsed()).toEqual([
      expect.objectContaining<LogLine>({
        level: "error",
        msg: "[health-check] the database did not answer in time",
        timeoutMs: 3000,
      }),
    ]);
  });

  it("ignores a query that fails after the timeout, without an unhandled rejection", async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const late = hangingQuery();
      const answer = check();
      await vi.advanceTimersByTimeAsync(DATABASE_CHECK_TIMEOUT_MS);
      expect((await answer).response.status).toBe(503);

      vi.useRealTimers();
      late.reject(new Error(`late failure for ${ADDRESS}`));
      // Give Node a turn to report a rejection nobody handled.
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      // The late failure is not logged a second time.
      expect(log.lines).toHaveLength(1);
      for (const text of log.lines) expectNoLeak(text);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("leaves no timer behind when the database answers in time", async () => {
    vi.useFakeTimers();
    queryRaw.mockResolvedValue([{ 1: BigInt(1) }]);

    expect((await check()).response.status).toBe(200);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers 503 error for a real database it can't reach, without naming the host", async () => {
    // A real Prisma client, pointed at a port where nothing listens: its error
    // message names the host and port.
    const unreachable = new PrismaClient({
      datasourceUrl: "mysql://health@127.0.0.1:1/unreachable_test",
    });
    queryRaw.mockImplementation((query, ...values) =>
      unreachable.$queryRaw(query, ...values),
    );
    try {
      const { response, body } = await check();

      expect(response.status).toBe(503);
      expect(body).toBe("error");
      const [line] = log.parsed();
      expect(line).toMatchObject({
        msg: "[health-check] the database check failed",
        err: { type: "PrismaClientInitializationError" },
      });
      for (const text of log.lines) expect(text).not.toContain("127.0.0.1");
    } finally {
      await unreachable.$disconnect();
    }
  });
});
