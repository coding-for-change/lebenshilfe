import "server-only";

import { prisma } from "@/lib/prisma";
import { EventType, type Prisma } from "@/generated/prisma/client";
import { recordAudit, type AuditEntry } from "@/lib/audit";

/** An export changes no data, so its audit record is a write of its own. */
export async function insertExportAuditRecord(entry: AuditEntry) {
  await recordAudit(prisma, entry);
}

export type ExportChild = {
  id: string;
  firstName: string;
  lastName: string;
  /** Approved direct service hours per month (from the Bescheid). */
  approvedDirectHours: number | null;
  /** Approved indirect service hours per month (from the Bescheid). */
  approvedIndirectHours: number | null;
  /** Bill a quarter hour before the daily direct service. */
  vorviertelstunde: boolean;
  /** Bill a quarter hour after the daily direct service. */
  nachviertelstunde: boolean;
};

/** Minimal child record needed for the Einsatznachweis header and totals. */
export async function findChildForExport(
  childId: string,
): Promise<ExportChild | null> {
  const child = await prisma.child.findUnique({
    where: { id: childId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      approvedDirectHours: true,
      approvedIndirectHours: true,
      vorviertelstunde: true,
      nachviertelstunde: true,
    },
  });
  if (!child) return null;
  return {
    id: child.id,
    firstName: child.firstName,
    lastName: child.lastName,
    approvedDirectHours:
      child.approvedDirectHours == null
        ? null
        : Number(child.approvedDirectHours),
    approvedIndirectHours:
      child.approvedIndirectHours == null
        ? null
        : Number(child.approvedIndirectHours),
    vorviertelstunde: child.vorviertelstunde,
    nachviertelstunde: child.nachviertelstunde,
  };
}

export type ExportEvent = Prisma.EventGetPayload<{
  select: {
    id: true;
    type: true;
    date: true;
    startTime: true;
    endTime: true;
    note: true;
    signatureKey: true;
    userId: true;
    user: { select: { id: true; name: true } };
  };
}>;

/**
 * All signed WORK and INDIRECT events for a child within `[startInclusive,
 * endExclusive)`, excluding soft-deleted entries.
 */
/**
 * The order the billed entries are listed in: by date and start, and two
 * entries with the same start in the order they were saved (then by id). The
 * first block listed gets the Vorviertelstunde on a tie (#395), so without a
 * full order the database could give it to another Schulbegleiter in the
 * next export of the same entries.
 */
const BILLED_ORDER = [
  { date: "asc" },
  { startTime: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.EventOrderByWithRelationInput[];

export async function listEventsForChildInRange(
  childId: string,
  startInclusive: Date,
  endExclusive: Date,
): Promise<ExportEvent[]> {
  return prisma.event.findMany({
    where: {
      childId,
      type: { in: [EventType.WORK, EventType.INDIRECT] },
      date: { gte: startInclusive, lt: endExclusive },
      deleted: false,
      // Billed only once signed by the Schulbegleiter. Entries an admin created
      // or corrected stay unsigned until confirmed (listUnsignedEvents…).
      signatureKey: { not: null },
    },
    select: {
      id: true,
      type: true,
      date: true,
      startTime: true,
      endTime: true,
      note: true,
      signatureKey: true,
      userId: true,
      user: { select: { id: true, name: true } },
    },
    orderBy: BILLED_ORDER,
  });
}

export async function findPoolForExport(poolId: string) {
  return prisma.pool.findUnique({
    where: { id: poolId },
    select: { id: true, name: true },
  });
}

export async function listEventsForPoolInRange(
  poolId: string,
  startInclusive: Date,
  endExclusive: Date,
): Promise<ExportEvent[]> {
  return prisma.event.findMany({
    where: {
      poolId,
      type: EventType.WORK,
      date: { gte: startInclusive, lt: endExclusive },
      deleted: false,
      signatureKey: { not: null },
    },
    select: {
      id: true,
      type: true,
      date: true,
      startTime: true,
      endTime: true,
      note: true,
      signatureKey: true,
      userId: true,
      user: { select: { id: true, name: true } },
    },
    orderBy: BILLED_ORDER,
  });
}

const unsignedSelect = {
  id: true,
  type: true,
  date: true,
  startTime: true,
  endTime: true,
  replacesEventId: true,
  user: { select: { name: true } },
} as const;

/** Entries an admin created or corrected that the Schulbegleiter has not signed yet. */
export async function listUnsignedEventsForChildInRange(
  childId: string,
  startInclusive: Date,
  endExclusive: Date,
) {
  return prisma.event.findMany({
    where: {
      childId,
      type: { in: [EventType.WORK, EventType.INDIRECT] },
      date: { gte: startInclusive, lt: endExclusive },
      deleted: false,
      signatureKey: null,
    },
    select: unsignedSelect,
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
}

export async function listUnsignedEventsForPoolInRange(
  poolId: string,
  startInclusive: Date,
  endExclusive: Date,
) {
  return prisma.event.findMany({
    where: {
      poolId,
      type: EventType.WORK,
      date: { gte: startInclusive, lt: endExclusive },
      deleted: false,
      signatureKey: null,
    },
    select: unsignedSelect,
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
}
