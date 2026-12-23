import "server-only";

import type { Prisma } from "@/generated/prisma";

type Db = Prisma.TransactionClient;

/**
 * Marks the entry `eventId` for the admins' list in Handlungsbedarf:
 * the Schulbegleiter saved it at once by a typed name, on a child they
 * support or cover, and another child has the same name (decided
 * 2026-12-23). The Schulbegleiter's own views never read the mark. Write it
 * with the transaction client that writes the entry, so the two commit
 * together; the services of each feature that writes such an entry call it
 * with their client (a Vertretung: vertretung-requests, indirect service:
 * timesheet). The mark's time is `sentAt`, when the Schulbegleiter sent the
 * entry, if the caller has it, and otherwise when it is written.
 */
export async function insertSharedNameCheck(
  db: Db,
  eventId: string,
  sentAt?: Date,
) {
  await db.sharedNameCheck.create({ data: { eventId, createdAt: sentAt } });
}
