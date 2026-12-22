import { describe, expect, it } from "vitest";
import { connectionSettings, createPrismaClient } from "@/lib/prisma";

// The connection settings of the driver adapter (Prisma 7), from DATABASE_URL.
// tests/db/reconnect.test.ts checks them against a real MySQL.

/** The settings every connection gets, whatever the URL (see prisma.ts). */
const POOL = {
  allowPublicKeyRetrieval: true,
  connectTimeout: 5_000,
  minimumIdle: 0,
  idleTimeout: 300,
};

describe("connectionSettings", () => {
  it("reads host, port, user, password and database from the URL", () => {
    expect(
      connectionSettings("mysql://app:secret@db.internal:3307/lebenshilfe"),
    ).toEqual({
      host: "db.internal",
      port: 3307,
      user: "app",
      password: "secret",
      database: "lebenshilfe",
      ...POOL,
    });
  });

  it("takes port 3306 when the URL names none", () => {
    expect(connectionSettings("mysql://app:secret@db/lebenshilfe").port).toBe(
      3306,
    );
  });

  it("decodes percent-encoded user names, passwords and database names", () => {
    expect(
      connectionSettings("mysql://a%40b:p%40ss%2Fw%3Ard@db/my%2Ddb"),
    ).toMatchObject({ user: "a@b", password: "p@ss/w:rd", database: "my-db" });
  });

  it("takes an IPv6 address without its brackets", () => {
    expect(connectionSettings("mysql://app:secret@[::1]:3306/db").host).toBe(
      "::1",
    );
  });

  it("signs in without a password when the URL has none", () => {
    expect(
      connectionSettings("mysql://unused@127.0.0.1:1/unused_test"),
    ).toMatchObject({ user: "unused", password: "", port: 1 });
  });

  it("lets the driver fetch the server's public key, which a sign-in after a MySQL restart needs", () => {
    expect(
      connectionSettings("mysql://app:secret@db/lebenshilfe")
        .allowPublicKeyRetrieval,
    ).toBe(true);
  });

  it("refuses query parameters, which Prisma 6 read and the adapter would ignore", () => {
    expect(() =>
      connectionSettings(
        "mysql://app:secret@db/lebenshilfe?connection_limit=5&sslaccept=strict",
      ),
    ).toThrow(
      "DATABASE_URL must not have query parameters, found: connection_limit, sslaccept.",
    );
  });

  it("refuses another protocol", () => {
    expect(() =>
      connectionSettings("postgresql://app:secret@db/lebenshilfe"),
    ).toThrow("DATABASE_URL must start with mysql://, not postgresql://.");
  });

  it("refuses a URL without a database", () => {
    expect(() => connectionSettings("mysql://app:secret@db:3306/")).toThrow(
      "DATABASE_URL needs a host and a database",
    );
    expect(() => connectionSettings("mysql://app:secret@db:3306")).toThrow(
      "DATABASE_URL needs a host and a database",
    );
    expect(() => connectionSettings("mysql://app:secret@db/a/b")).toThrow(
      "DATABASE_URL needs a host and a database",
    );
  });

  it("refuses what is not a URL", () => {
    expect(() => connectionSettings("not a url")).toThrow(
      "DATABASE_URL is not a URL",
    );
  });

  it("never repeats the password in its errors", () => {
    for (const url of [
      "mysql://app:s3cr3t-pw@db/lebenshilfe?ssl=true",
      "postgresql://app:s3cr3t-pw@db/lebenshilfe",
      "mysql://app:s3cr3t-pw@db/",
      "mysql//app:s3cr3t-pw@db/lebenshilfe",
    ]) {
      expect(() => connectionSettings(url)).toThrow();
      try {
        connectionSettings(url);
      } catch (error) {
        expect((error as Error).message).not.toContain("s3cr3t-pw");
      }
    }
  });
});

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
    ).toThrow("DATABASE_URL must not have query parameters, found: socket.");
  });
});
