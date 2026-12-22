import { afterEach, describe, expect, it, vi } from "vitest";

// prisma.config.ts checks DATABASE_URL with the app's own rules
// (connectionSettings in src/lib/database-url.ts). The Docker image starts
// with `prisma migrate deploy && node server.js`, so a URL the app would
// refuse stops the start at the migrations, before the server says it is
// ready. Without the check the migrations ran (the Prisma CLI still reads
// Prisma 6's parameters, such as connection_limit) and every page failed.

const PASSWORD = "secret-pw-4711";

async function loadConfig() {
  vi.resetModules();
  return (await import("../../prisma.config")).default;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("prisma.config.ts", () => {
  it("refuses a DATABASE_URL that the app refuses, without repeating it", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      `mysql://app:${PASSWORD}@db.example.test:3306/lebenshilfe?connection_limit=5`,
    );

    const error = await loadConfig().then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "DATABASE_URL has query parameters that the app does not read: connection_limit. It reads only sslaccept and sslcert (TLS); the other connection settings are in src/lib/database-url.ts.",
    );
    expect((error as Error).message).not.toContain(PASSWORD);
  });

  it("refuses a TLS form that the app refuses", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      `mysql://app:${PASSWORD}@db.example.test:3306/lebenshilfe?sslaccept=accept_invalid_certs&sslcert=/etc/ssl/ca.pem`,
    );

    await expect(loadConfig()).rejects.toThrow(
      "DATABASE_URL: sslcert needs sslaccept=strict.",
    );
  });

  it("hands an accepted DATABASE_URL to the Prisma CLI unchanged", async () => {
    const url = `mysql://app:${PASSWORD}@db.example.test:3306/lebenshilfe?sslaccept=accept_invalid_certs`;
    vi.stubEnv("DATABASE_URL", url);

    const config = await loadConfig();

    expect(config.datasource?.url).toBe(url);
    expect(config.schema).toBe("prisma/schema.prisma");
    expect(config.migrations?.path).toBe("prisma/migrations");
  });

  // `prisma generate` needs no database: CI and the Docker build run it
  // without DATABASE_URL.
  it("loads without DATABASE_URL", async () => {
    vi.stubEnv("DATABASE_URL", undefined);

    const config = await loadConfig();

    expect(config.datasource?.url).toBeUndefined();
  });
});
