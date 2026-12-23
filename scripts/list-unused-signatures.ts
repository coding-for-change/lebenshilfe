/**
 * Lists the signature images in storage that no row uses and that are older
 * than seven days. Read-only: it deletes nothing. Whether and when such
 * images are deleted is a separate decision.
 *
 * Usage, with DATABASE_URL and the S3_* settings of the app in the
 * environment:
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/list-unused-signatures.ts
 *
 * It prints counts per folder, then the unused keys, one per line. A key
 * holds a user ID (and for a monthly report the month), never a name or the
 * image.
 *
 * Why an image can have no row:
 * - a signed write failed with an error other than a refusal: the image is
 *   kept, since the row may have been saved (src/lib/signature-cleanup.ts);
 * - a Vertretung or indirect-service request the Schulbegleiter withdrew: its
 *   image stays in their folder on purpose (docs-internal/ARCHITECTURE.md,
 *   "Audit log");
 * - the server stopped between the upload and the write.
 *
 * Images younger than seven days, and images whose age the store does not
 * say, are left out: their write may still be on its way.
 */

import { prisma } from "../src/lib/prisma";
import { signatureKeysInUse } from "../src/lib/signature-references";
import { listObjects } from "../src/lib/storage";

/** Every folder the app uploads signature images to. */
export const SIGNATURE_FOLDERS = [
  "signatures/events/",
  "signatures/monthly/",
  "signatures/vertretung-requests/",
  "signatures/indirect-requests/",
];

export const MIN_AGE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export type FolderReport = {
  folder: string;
  /** How many images the folder holds. */
  images: number;
  /** How many of them are older than MIN_AGE_DAYS. */
  old: number;
  /** The keys of the old images no row uses, sorted. */
  unused: string[];
};

/** For each signature folder: its images, the old ones, the unused ones. */
export async function findUnusedSignatures(now: Date): Promise<FolderReport[]> {
  const cutoff = now.getTime() - MIN_AGE_DAYS * DAY_MS;
  const reports: FolderReport[] = [];
  for (const folder of SIGNATURE_FOLDERS) {
    const objects = await listObjects(folder);
    const old = objects
      .filter(
        ({ lastModified }) =>
          lastModified !== null && lastModified.getTime() < cutoff,
      )
      .map(({ key }) => key);
    const inUse = await signatureKeysInUse(prisma, old);
    reports.push({
      folder,
      images: objects.length,
      old: old.length,
      unused: old.filter((key) => !inUse.has(key)).sort(),
    });
  }
  return reports;
}

/** What the script prints: counts per folder, then the unused keys. */
export function reportLines(reports: FolderReport[]): string[] {
  const unused = reports.flatMap((report) => report.unused);
  return [
    `Signature images older than ${MIN_AGE_DAYS} days that no row uses. Nothing was deleted.`,
    ...reports.map(
      (report) =>
        `${report.folder}: ${report.images} images, ${report.old} older than ${MIN_AGE_DAYS} days, ${report.unused.length} unused`,
    ),
    `Unused in total: ${unused.length}`,
    ...unused,
  ];
}

export async function main(now = new Date()) {
  for (const line of reportLines(await findUnusedSignatures(now))) {
    console.log(line);
  }
}

// Started from the command line; a test that imports the file runs nothing.
if (process.argv[1]?.endsWith("list-unused-signatures.ts")) {
  main()
    .catch((error: unknown) => {
      console.error("Could not list the unused signature images:", error);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
