import "server-only";

import { prisma } from "@/lib/prisma";
import { downloadObject } from "@/lib/storage";
import { recordAudit, type AuditEntry } from "@/lib/audit";
import type { Prisma } from "@/generated/prisma/client";
import type { AuditRecordSource } from "../schemas";

const auditSelect = {
  id: true,
  createdAt: true,
  actorUserId: true,
  actorRole: true,
  action: true,
  objectType: true,
  objectId: true,
  childId: true,
  subjectUserId: true,
  ipAddress: true,
  userAgent: true,
  details: true,
} satisfies Prisma.AuditLogSelect;

/**
 * Audit records that concern a person: where they acted, where their data
 * was the subject (by account or by Schulbegleiter profile), and exports to a
 * cost bearer that contained their entries.
 */
export async function listAuditRecordsForPerson(subject: {
  userId: string | null;
  profileId: string | null;
}): Promise<AuditRecordSource[]> {
  const or: Prisma.AuditLogWhereInput[] = [];
  if (subject.userId) {
    or.push(
      { actorUserId: subject.userId },
      { subjectUserId: subject.userId },
      {
        details: {
          path: "$.schulbegleiterUserIds",
          array_contains: [subject.userId],
        },
      },
    );
  }
  if (subject.profileId) {
    or.push({
      objectType: "SchoolAssistantProfile",
      objectId: subject.profileId,
    });
  }
  if (or.length === 0) return [];
  return prisma.auditLog.findMany({
    where: { OR: or },
    select: auditSelect,
    orderBy: { id: "asc" },
  });
}

/** Audit records about a child. */
export async function listAuditRecordsForChild(
  childId: string,
): Promise<AuditRecordSource[]> {
  return prisma.auditLog.findMany({
    where: {
      OR: [{ childId }, { objectType: "Child", objectId: childId }],
    },
    select: auditSelect,
    orderBy: { id: "asc" },
  });
}

/**
 * The `ENTRY_RESTORED` records, oldest first, of the given entries and of
 * every entry restored while it was the given user's (wherever it is now).
 */
export async function listEntryRestoreRecords(args: {
  subjectUserId: string;
  eventIds: string[];
}) {
  const restoredWhileTheirs = await prisma.auditLog.findMany({
    where: {
      action: "ENTRY_RESTORED",
      objectType: "Event",
      subjectUserId: args.subjectUserId,
    },
    select: { objectId: true },
  });
  const eventIds = [
    ...new Set([
      ...args.eventIds,
      ...restoredWhileTheirs.flatMap((r) => (r.objectId ? [r.objectId] : [])),
    ]),
  ];
  if (eventIds.length === 0) return [];
  return prisma.auditLog.findMany({
    where: {
      action: "ENTRY_RESTORED",
      objectType: "Event",
      objectId: { in: eventIds },
    },
    select: { objectId: true, subjectUserId: true, details: true },
    orderBy: { id: "asc" },
  });
}

/** An export changes no data, so its audit record is a write of its own. */
export async function insertExportAuditRecord(entry: AuditEntry) {
  await recordAudit(prisma, entry);
}

/**
 * Downloads signature images from object storage, a few at a time. Keys that
 * cannot be loaded are returned in `missing` instead of failing the export.
 */
export async function downloadSignatureFiles(keys: string[]): Promise<{
  files: Map<string, Buffer>;
  missing: string[];
}> {
  const files = new Map<string, Buffer>();
  const missing: string[] = [];
  const BATCH = 10;
  for (let i = 0; i < keys.length; i += BATCH) {
    const batch = keys.slice(i, i + BATCH);
    const results = await Promise.allSettled(
      batch.map((key) => downloadObject(key)),
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled") files.set(batch[index], result.value);
      else missing.push(batch[index]);
    });
  }
  return { files, missing };
}
