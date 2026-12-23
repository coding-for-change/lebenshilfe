import { afterEach, beforeEach, expect, it } from "vitest";
import { GET } from "@/app/api/health/route";
import { logger } from "@/lib/logger";
import { captureServerLog } from "../server-log";
import { describeDb } from "./helpers";

// GET /api/health against the real test database, through the app's own
// Prisma client: the query the container healthcheck relies on really runs.
// It reads no table, so the test needs no rows and empties none.

let log: ReturnType<typeof captureServerLog>;

describeDb("GET /api/health against the database", () => {
  beforeEach(() => {
    log = captureServerLog(logger);
  });
  afterEach(() => {
    log.stop();
  });

  it("answers 200 ok, uncached, and logs nothing", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(log.lines).toEqual([]);
  });
});
