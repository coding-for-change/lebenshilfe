import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// tests/setup.ts replaces @/lib/storage for every test; this file tests the
// real module. The S3 client is mocked at its boundary: every DeleteObject
// request goes to `send`, which the tests control.
vi.unmock("@/lib/storage");

type CommandInput = {
  Bucket: string;
  Key: string;
  Prefix?: string;
  ContinuationToken?: string;
};

const s3 = vi.hoisted(() => ({
  send: vi.fn<
    (command: { kind: string; input: CommandInput }) => Promise<unknown>
  >(),
  clients: [] as unknown[],
}));

vi.mock("@aws-sdk/client-s3", () => {
  class Command {
    kind = "";
    constructor(public input: CommandInput) {}
  }
  return {
    S3Client: class {
      constructor(config: unknown) {
        s3.clients.push(config);
      }
      send = s3.send;
    },
    DeleteObjectCommand: class extends Command {
      kind = "DeleteObject";
    },
    GetObjectCommand: class extends Command {
      kind = "GetObject";
    },
    ListObjectsV2Command: class extends Command {
      kind = "ListObjectsV2";
    },
    PutObjectCommand: class extends Command {
      kind = "PutObject";
    },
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

describe("listObjectKeys", () => {
  const FOLDER = "signatures/events/user-1/";

  it("lists every key under the folder, page after page", async () => {
    const { listObjectKeys } = await loadStorage();
    s3.send
      .mockResolvedValueOnce({
        Contents: [{ Key: `${FOLDER}a.png` }, { Key: `${FOLDER}b.png` }],
        IsTruncated: true,
        NextContinuationToken: "page-2",
      })
      .mockResolvedValueOnce({
        Contents: [{ Key: `${FOLDER}c.png` }, {}],
        IsTruncated: false,
      });

    await expect(listObjectKeys(FOLDER)).resolves.toEqual([
      `${FOLDER}a.png`,
      `${FOLDER}b.png`,
      `${FOLDER}c.png`,
    ]);
    expect(
      s3.send.mock.calls.map(([command]) => [command.kind, command.input]),
    ).toEqual([
      [
        "ListObjectsV2",
        {
          Bucket: "signatures-test",
          Prefix: FOLDER,
          ContinuationToken: undefined,
        },
      ],
      [
        "ListObjectsV2",
        {
          Bucket: "signatures-test",
          Prefix: FOLDER,
          ContinuationToken: "page-2",
        },
      ],
    ]);
  });

  it("is empty for a folder without objects", async () => {
    const { listObjectKeys } = await loadStorage();
    s3.send.mockResolvedValueOnce({ KeyCount: 0, IsTruncated: false });

    await expect(listObjectKeys(FOLDER)).resolves.toEqual([]);
    expect(s3.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an empty prefix", ""],
    ["the bucket root", "/"],
    ["a top-level folder", "signatures/"],
    ["a prefix without the closing slash", "signatures/events/user-1"],
    ["an empty folder name", "signatures/events//"],
    ["a leading slash", "/signatures/events/user-1/"],
  ])("refuses %s, so it can never list the whole bucket", async (_, prefix) => {
    const { listObjectKeys } = await loadStorage();

    await expect(listObjectKeys(prefix)).rejects.toThrow(
      "Ungültiger Speicherpfad",
    );
    expect(s3.send).not.toHaveBeenCalled();
  });

  it("throws when a request fails", async () => {
    const { listObjectKeys } = await loadStorage();
    s3.send.mockRejectedValueOnce(new Error("AccessDenied"));

    await expect(listObjectKeys(FOLDER)).rejects.toThrow("AccessDenied");
  });

  it("throws when storage is not configured", async () => {
    const { listObjectKeys } = await loadStorage({});

    await expect(listObjectKeys(FOLDER)).rejects.toThrow("not configured");
    expect(s3.send).not.toHaveBeenCalled();
  });
});
