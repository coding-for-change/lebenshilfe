import "server-only";

import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { SafeMessageError } from "./safe-errors";

const endpoint = process.env.S3_ENDPOINT;
const accessKeyId = process.env.S3_ACCESS_KEY_ID;
const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
const bucket = process.env.S3_BUCKET;

let cachedClient: S3Client | null = null;

function getClient(): S3Client {
  if (cachedClient) return cachedClient;
  // Fixed texts, so the server's output writes them (SafeMessageError).
  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) {
    throw new SafeMessageError(
      "Hetzner S3 storage not configured. Set S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY.",
    );
  }
  cachedClient = new S3Client({
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
    region: "auto", //r2 does not need region defined
  });
  return cachedClient;
}

export function getBucketName(): string {
  if (!bucket) throw new SafeMessageError("S3_BUCKET is not set.");
  return bucket;
}

export async function uploadSignaturePng(key: string, dataUrlOrBase64: string) {
  const base64 = dataUrlOrBase64.startsWith("data:")
    ? dataUrlOrBase64.slice(dataUrlOrBase64.indexOf(",") + 1)
    : dataUrlOrBase64;
  const body = Buffer.from(base64, "base64");
  await getClient().send(
    new PutObjectCommand({
      Bucket: getBucketName(),
      Key: key,
      Body: body,
      ContentType: "image/png",
      CacheControl: "private, max-age=31536000, immutable",
    }),
  );
  return key;
}

/** Downloads an object from S3 and returns its raw bytes. */
export async function downloadObject(key: string): Promise<Buffer> {
  const response = await getClient().send(
    new GetObjectCommand({ Bucket: getBucketName(), Key: key }),
  );
  if (!response.Body) {
    throw new Error(`S3-Objekt nicht gefunden: ${key}`);
  }
  const bytes = await response.Body.transformToByteArray();
  return Buffer.from(bytes);
}

/** An object in storage: its key, and when it was last written. */
export type StoredObject = { key: string; lastModified: Date | null };

/**
 * Lists every object under a folder, page by page, with the time it was last
 * written (null if the store does not say). The prefix must name a folder at
 * least two levels deep and end with "/" (for example
 * `signatures/events/<userId>/`): an empty or top-level prefix would list,
 * and a caller might then delete, the whole bucket, and one without the
 * trailing "/" would also match sibling folders (`.../abc` matches
 * `.../abcd/`). Throws when storage is not configured or a request fails.
 */
export async function listObjects(prefix: string): Promise<StoredObject[]> {
  if (!/^[^/]+\/(?:[^/]+\/)+$/.test(prefix)) {
    throw new Error(`Ungültiger Speicherpfad zum Auflisten: "${prefix}"`);
  }
  const client = getClient();
  const bucketName = getBucketName();
  const objects: StoredObject[] = [];
  let continuationToken: string | undefined;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );
    for (const object of page.Contents ?? []) {
      if (object.Key) {
        objects.push({
          key: object.Key,
          lastModified: object.LastModified ?? null,
        });
      }
    }
    continuationToken = page.IsTruncated
      ? page.NextContinuationToken
      : undefined;
  } while (continuationToken);
  return objects;
}

/** The keys of every object under a folder; see listObjects for the prefix. */
export async function listObjectKeys(prefix: string): Promise<string[]> {
  return (await listObjects(prefix)).map((object) => object.key);
}

// How many single-object deletes run at once in deleteObjects.
const DELETE_CONCURRENCY = 10;

/**
 * Deletes objects from S3, a few at a time. Never throws: the keys that could
 * not be deleted come back in `failed` (with the first error), so the caller
 * can finish its own work and log what is left over.
 *
 * Uses one DeleteObject per key instead of the batch DeleteObjects call, which
 * needs a request checksum that not every S3-compatible store accepts.
 * Deleting a key that does not exist counts as success.
 */
export async function deleteObjects(
  keys: string[],
): Promise<{ deleted: number; failed: string[]; firstError?: unknown }> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return { deleted: 0, failed: [] };

  let client: S3Client;
  let bucketName: string;
  try {
    client = getClient();
    bucketName = getBucketName();
  } catch (error) {
    return { deleted: 0, failed: unique, firstError: error };
  }

  let deleted = 0;
  const failed: string[] = [];
  let firstError: unknown;
  for (let i = 0; i < unique.length; i += DELETE_CONCURRENCY) {
    const batch = unique.slice(i, i + DELETE_CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map((key) =>
        client.send(new DeleteObjectCommand({ Bucket: bucketName, Key: key })),
      ),
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        deleted++;
      } else {
        failed.push(batch[index]);
        firstError ??= result.reason;
      }
    });
  }
  return { deleted, failed, firstError };
}
