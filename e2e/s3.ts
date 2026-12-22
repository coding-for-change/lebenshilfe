import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { S3, s3Endpoint } from "./env";

/** A client for the run's S3 server. Call destroy() when done. */
export function createS3Client() {
  return new S3Client({
    endpoint: s3Endpoint,
    region: S3.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: S3.accessKeyId,
      secretAccessKey: S3.secretAccessKey,
    },
  });
}

/** The keys of the objects in the run's bucket that start with `prefix`. */
export async function listKeys(prefix: string): Promise<string[]> {
  const s3 = createS3Client();
  try {
    const { Contents } = await s3.send(
      new ListObjectsV2Command({ Bucket: S3.bucket, Prefix: prefix }),
    );
    return (Contents ?? []).map((object) => object.Key!).sort();
  } finally {
    s3.destroy();
  }
}

/** The bytes of an object in the run's bucket; throws if there is none. */
export async function readObject(key: string): Promise<Buffer> {
  const s3 = createS3Client();
  try {
    const { Body } = await s3.send(
      new GetObjectCommand({ Bucket: S3.bucket, Key: key }),
    );
    if (!Body) throw new Error(`S3: the object ${key} has no body.`);
    return Buffer.from(await Body.transformToByteArray());
  } finally {
    s3.destroy();
  }
}
