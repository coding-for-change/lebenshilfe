import { describe, expect, it } from "vitest";
import { createPrismaClient } from "@/lib/prisma";

// The client for a DATABASE_URL. How the URL is read: database-url.test.ts.

describe("createPrismaClient", () => {
  it("fails on the first query when DATABASE_URL is not set, not when it is created", async () => {
    const client = createPrismaClient(undefined);
    await expect(client.$queryRawUnsafe("SELECT 1")).rejects.toThrow(
      "DATABASE_URL is not set.",
    );
  });

  it("refuses a DATABASE_URL it cannot use when it is created", () => {
    expect(() =>
      createPrismaClient("mysql://app:secret@db/lebenshilfe?socket=/tmp/x"),
    ).toThrow(
      "DATABASE_URL has query parameters that the app does not read: socket.",
    );
  });
});
