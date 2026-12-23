import "server-only";

import type { Prisma } from "@/generated/prisma";

type Db = Prisma.TransactionClient;

/**
 * Every column that holds the storage key of a signature image, as
 * `Model.column`. `tests/unit/signature-references.test.ts` checks this list
 * against prisma/schema.prisma, so a new column can't be missed here.
 */
export const SIGNATURE_KEY_COLUMNS = [
  "Event.signatureKey",
  "Event.previousSignatureKey",
  "PendingVertretungRequest.signatureKey",
  "MonthlyReport.supervisorSignatureKey",
] as const;

// How many keys go into one `IN (…)` list.
const KEYS_PER_QUERY = 500;

/**
 * Of the given storage keys, those that a row points at as a signature image
 * (SIGNATURE_KEY_COLUMNS), on every row, soft-deleted entries included:
 * - an entry's signature: one image can sign several entries (one per child,
 *   or one confirmation for several entries);
 * - the signature a restore took off an entry (`previousSignatureKey`);
 * - a Vertretung or indirect-service request's, which its entry shares;
 * - the teacher's on a monthly report.
 *
 * Keys are compared the way the database compares them, ignoring case, so a
 * key counts as used rather than unused when in doubt. Called by the services
 * with their database client (src/lib may not import it), one query after the
 * other, so it is safe in a transaction too.
 */
export async function signatureKeysInUse(
  db: Db,
  keys: string[],
): Promise<Set<string>> {
  const unique = [...new Set(keys)];
  const inUse = new Set<string>();
  for (let i = 0; i < unique.length; i += KEYS_PER_QUERY) {
    const chunk = unique.slice(i, i + KEYS_PER_QUERY);
    const events = await db.event.findMany({
      where: {
        OR: [
          { signatureKey: { in: chunk } },
          { previousSignatureKey: { in: chunk } },
        ],
      },
      select: { signatureKey: true, previousSignatureKey: true },
    });
    const requests = await db.pendingVertretungRequest.findMany({
      where: { signatureKey: { in: chunk } },
      select: { signatureKey: true },
    });
    const reports = await db.monthlyReport.findMany({
      where: { supervisorSignatureKey: { in: chunk } },
      select: { supervisorSignatureKey: true },
    });
    const found = new Set(
      [
        ...events.flatMap((e) => [e.signatureKey, e.previousSignatureKey]),
        ...requests.map((r) => r.signatureKey),
        ...reports.map((r) => r.supervisorSignatureKey),
      ].flatMap((key) => (key === null ? [] : [key.toLowerCase()])),
    );
    for (const key of chunk) {
      if (found.has(key.toLowerCase())) inUse.add(key);
    }
  }
  return inUse;
}
