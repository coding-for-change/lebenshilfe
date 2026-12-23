import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorText } from "@/lib/safe-errors";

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

describe("listObjects", () => {
  const FOLDER = "signatures/monthly/user-1/";

  it("lists every object under the folder with when it was last written, page after page", async () => {
    const { listObjects } = await loadStorage();
    const written = new Date("2026-11-30T09:15:00Z");
    s3.send
      .mockResolvedValueOnce({
        Contents: [{ Key: `${FOLDER}2026-10.png`, LastModified: written }],
        IsTruncated: true,
        NextContinuationToken: "page-2",
      })
      // A store that does not say when, and an entry without a key.
      .mockResolvedValueOnce({
        Contents: [{ Key: `${FOLDER}2026-11.png` }, { LastModified: written }],
        IsTruncated: false,
      });

    await expect(listObjects(FOLDER)).resolves.toEqual([
      { key: `${FOLDER}2026-10.png`, lastModified: written },
      { key: `${FOLDER}2026-11.png`, lastModified: null },
    ]);
    expect(
      s3.send.mock.calls.map(([command]) => command.input.ContinuationToken),
    ).toEqual([undefined, "page-2"]);
  });

  it("refuses a top-level folder, as listObjectKeys does", async () => {
    const { listObjects } = await loadStorage();

    await expect(listObjects("signatures/")).rejects.toThrow(
      "Ungültiger Speicherpfad",
    );
    expect(s3.send).not.toHaveBeenCalled();
  });
});

// The first bytes of a PNG file: its 8-byte signature and the start of the
// IHDR chunk.
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const SIGNATURE_KEY = "signatures/events/user-1/batch-1.png";

describe("uploadSignaturePng", () => {
  it("stores the image of a data URL without its prefix, as a private, unchanging PNG", async () => {
    const { uploadSignaturePng } = await loadStorage();

    await expect(
      uploadSignaturePng(
        SIGNATURE_KEY,
        `data:image/png;base64,${PNG.toString("base64")}`,
      ),
    ).resolves.toBe(SIGNATURE_KEY);

    expect(s3.send).toHaveBeenCalledTimes(1);
    const [command] = s3.send.mock.calls[0];
    expect(command.kind).toBe("PutObject");
    expect(command.input).toEqual({
      Bucket: "signatures-test",
      Key: SIGNATURE_KEY,
      Body: PNG,
      ContentType: "image/png",
      CacheControl: "private, max-age=31536000, immutable",
    });
  });

  it("stores plain base64 as is", async () => {
    const { uploadSignaturePng } = await loadStorage();

    await uploadSignaturePng(SIGNATURE_KEY, PNG.toString("base64"));

    const [command] = s3.send.mock.calls[0];
    expect(command.input).toMatchObject({ Key: SIGNATURE_KEY, Body: PNG });
  });

  it("passes a failed upload on to the caller", async () => {
    const { uploadSignaturePng } = await loadStorage();
    s3.send.mockRejectedValueOnce(new Error("SlowDown"));

    await expect(
      uploadSignaturePng(SIGNATURE_KEY, PNG.toString("base64")),
    ).rejects.toThrow("SlowDown");
  });

  it("throws and sends nothing when storage is not configured", async () => {
    const { uploadSignaturePng } = await loadStorage({
      ...CONFIGURED,
      S3_SECRET_ACCESS_KEY: "",
    });

    await expect(
      uploadSignaturePng(SIGNATURE_KEY, PNG.toString("base64")),
    ).rejects.toThrow("not configured");
    expect(s3.send).not.toHaveBeenCalled();
  });
});

describe("downloadObject", () => {
  it("returns the stored bytes of the object in the configured bucket", async () => {
    const { downloadObject } = await loadStorage();
    s3.send.mockResolvedValueOnce({
      Body: { transformToByteArray: async () => new Uint8Array(PNG) },
    });

    const bytes = await downloadObject(SIGNATURE_KEY);

    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(bytes).toEqual(PNG);
    expect(
      s3.send.mock.calls.map(([command]) => [command.kind, command.input]),
    ).toEqual([
      ["GetObject", { Bucket: "signatures-test", Key: SIGNATURE_KEY }],
    ]);
  });

  it("throws, naming the key, when the response has no body", async () => {
    const { downloadObject } = await loadStorage();
    s3.send.mockResolvedValueOnce({});

    await expect(downloadObject(SIGNATURE_KEY)).rejects.toThrow(
      `S3-Objekt nicht gefunden: ${SIGNATURE_KEY}`,
    );
  });

  it("passes a failed request on to the caller", async () => {
    const { downloadObject } = await loadStorage();
    s3.send.mockRejectedValueOnce(new Error("NoSuchKey"));

    await expect(downloadObject(SIGNATURE_KEY)).rejects.toThrow("NoSuchKey");
  });
});

describe("the S3 client", () => {
  it("is created once, path-style for S3-compatible stores, and reused for every later request", async () => {
    const { downloadObject, uploadSignaturePng } = await loadStorage();
    s3.send.mockResolvedValue({
      Body: { transformToByteArray: async () => new Uint8Array(PNG) },
    });

    await uploadSignaturePng(SIGNATURE_KEY, PNG.toString("base64"));
    await downloadObject(SIGNATURE_KEY);
    await downloadObject(SIGNATURE_KEY);

    expect(s3.send).toHaveBeenCalledTimes(3);
    expect(s3.clients).toEqual([
      {
        endpoint: "https://s3.example.test",
        credentials: {
          accessKeyId: "test-key",
          secretAccessKey: "test-secret",
        },
        forcePathStyle: true,
        region: "auto",
      },
    ]);
  });
});

describe("getBucketName", () => {
  it("names the configured bucket", async () => {
    const { getBucketName } = await loadStorage();

    expect(getBucketName()).toBe("signatures-test");
  });

  it("throws when S3_BUCKET is not set", async () => {
    const { getBucketName } = await loadStorage({
      ...CONFIGURED,
      S3_BUCKET: "",
    });

    expect(() => getBucketName()).toThrow("S3_BUCKET is not set.");
  });
});

describe("storage errors in the server's output", () => {
  // The server's output withholds an error's message (src/lib/safe-errors.ts).
  // A missing setting is a fixed text, and says what to fix.
  async function thrownBy(call: () => unknown) {
    try {
      await call();
    } catch (error) {
      return errorText(error).split("\n")[0];
    }
    throw new Error("expected the call to throw");
  }

  it("writes what a missing setting says, never the key of a missing object", async () => {
    const withoutBucket = await loadStorage({ ...CONFIGURED, S3_BUCKET: "" });
    const bucketLine = await thrownBy(() => withoutBucket.getBucketName());
    const clientLine = await thrownBy(() =>
      withoutBucket.uploadSignaturePng("signatures/a.png", "AAAA"),
    );
    const configured = await loadStorage();
    s3.send.mockResolvedValueOnce({});
    const missingLine = await thrownBy(() =>
      configured.downloadObject("signatures/events/user-1/sam.png"),
    );

    expect(bucketLine).toBe("Error (SafeMessageError): S3_BUCKET is not set.");
    expect(clientLine).toMatch(
      /^Error \(SafeMessageError\): .*storage not configured\. Set S3_ENDPOINT/,
    );
    expect(missingLine).toBe("Error");
  });
});
