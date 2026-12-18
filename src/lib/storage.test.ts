import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// tests/setup.ts replaces @/lib/storage for every test; this file tests the
// real module. The S3 client is mocked at its boundary: every DeleteObject
// request goes to `send`, which the tests control.
vi.unmock("@/lib/storage");

const s3 = vi.hoisted(() => ({
  send: vi.fn<
    (command: { input: { Bucket: string; Key: string } }) => Promise<unknown>
  >(),
  clients: [] as unknown[],
}));

vi.mock("@aws-sdk/client-s3", () => {
  class Command {
    constructor(public input: { Bucket: string; Key: string }) {}
  }
  return {
    S3Client: class {
      constructor(config: unknown) {
        s3.clients.push(config);
      }
      send = s3.send;
    },
    DeleteObjectCommand: class extends Command {},
    GetObjectCommand: class extends Command {},
    PutObjectCommand: class extends Command {},
  };
});

const CONFIGURED = {
  S3_ENDPOINT: "https://s3.example.test",
  S3_ACCESS_KEY_ID: "test-key",
  S3_SECRET_ACCESS_KEY: "test-secret",
  S3_BUCKET: "signatures-test",
};

/** The real module, read fresh: it reads the S3 settings when it loads. */
async function loadStorage(env: Partial<typeof CONFIGURED> = CONFIGURED) {
  for (const name of Object.keys(CONFIGURED)) {
    vi.stubEnv(name, env[name as keyof typeof CONFIGURED] ?? "");
  }
  vi.resetModules();
  return import("@/lib/storage");
}

function requestedKeys() {
  return s3.send.mock.calls.map(([command]) => command.input.Key);
}

beforeEach(() => {
  s3.send.mockReset();
  s3.send.mockResolvedValue({});
  s3.clients.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("deleteObjects", () => {
  it("sends nothing for an empty list", async () => {
    const { deleteObjects } = await loadStorage();

    await expect(deleteObjects([])).resolves.toEqual({
      deleted: 0,
      failed: [],
    });
    expect(s3.send).not.toHaveBeenCalled();
    expect(s3.clients).toHaveLength(0);
  });

  it("sends one DeleteObject per key to the configured bucket, duplicates once", async () => {
    const { deleteObjects } = await loadStorage();

    const result = await deleteObjects([
      "signatures/events/a.png",
      "signatures/monthly/b.png",
      "signatures/events/a.png",
    ]);

    expect(result).toEqual({
      deleted: 2,
      failed: [],
      firstError: undefined,
    });
    expect(s3.send.mock.calls.map(([command]) => command.input)).toEqual([
      { Bucket: "signatures-test", Key: "signatures/events/a.png" },
      { Bucket: "signatures-test", Key: "signatures/monthly/b.png" },
    ]);
    expect(s3.clients).toEqual([
      expect.objectContaining({
        endpoint: "https://s3.example.test",
        credentials: {
          accessKeyId: "test-key",
          secretAccessKey: "test-secret",
        },
      }),
    ]);
  });

  it("deletes many keys at most ten at a time, all of them", async () => {
    const { deleteObjects } = await loadStorage();
    let inFlight = 0;
    let maxInFlight = 0;
    s3.send.mockImplementation(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return {};
    });
    const keys = Array.from(
      { length: 1005 },
      (_, i) => `signatures/events/${i}.png`,
    );

    const result = await deleteObjects(keys);

    expect(result).toEqual({
      deleted: 1005,
      failed: [],
      firstError: undefined,
    });
    expect(requestedKeys()).toEqual(keys);
    expect(maxInFlight).toBe(10);
  });

  it("returns the keys that failed with the first error, and goes on with the rest", async () => {
    const { deleteObjects } = await loadStorage();
    const denied = new Error("AccessDenied");
    s3.send.mockImplementation(async (command) => {
      if (command.input.Key.endsWith("3.png")) throw denied;
      if (command.input.Key.endsWith("13.png")) throw new Error("later");
      return {};
    });
    const keys = Array.from(
      { length: 15 },
      (_, i) => `signatures/events/${i}.png`,
    );

    const result = await deleteObjects(keys);

    expect(result.deleted).toBe(13);
    expect(result.failed).toEqual([
      "signatures/events/3.png",
      "signatures/events/13.png",
    ]);
    expect(result.firstError).toBe(denied);
    expect(requestedKeys()).toHaveLength(15);
  });

  it("does not throw when storage is not configured, and reports every key as failed", async () => {
    const { deleteObjects } = await loadStorage({});

    const result = await deleteObjects(["a.png", "b.png", "a.png"]);

    expect(result.deleted).toBe(0);
    expect(result.failed).toEqual(["a.png", "b.png"]);
    expect(result.firstError).toBeInstanceOf(Error);
    expect(s3.send).not.toHaveBeenCalled();
  });

  it("does not throw when the bucket is missing", async () => {
    const { deleteObjects } = await loadStorage({
      ...CONFIGURED,
      S3_BUCKET: "",
    });

    const result = await deleteObjects(["a.png"]);

    expect(result).toMatchObject({ deleted: 0, failed: ["a.png"] });
    expect(s3.send).not.toHaveBeenCalled();
  });
});
