import "server-only";

import { prisma } from "@/lib/prisma";

// Reads for a data-subject export of a child (Art. 15/20 DSGVO). Each field is
// selected by name; the staff who appear are named, nothing else about them.

/**
 * The child record with every field, its school, cost bearer and pool by
 * name, and its Stundenplan (versions and changed dates), absences,
 * Zuweisungen (versions and changed dates) and Vertretungen.
 */
export async function findChildForDataExport(childId: string) {
  const child = await prisma.child.findUnique({
    where: { id: childId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      leosOne: true,
      bescheid: true,
      sbIb: true,
      approvedDirectHours: true,
      approvedIndirectHours: true,
      vorviertelstunde: true,
      nachviertelstunde: true,
      ausflugSchullandheim: true,
      schweigepflichtsentbindung: true,
      bemerkung: true,
      createdAt: true,
      updatedAt: true,
      school: { select: { name: true } },
      kostentraeger: { select: { name: true } },
      pool: { select: { name: true } },
      schedulePlans: {
        select: {
          weekday: true,
          validFrom: true,
          createdAt: true,
          blocks: {
            select: { startTime: true, endTime: true, createdAt: true },
            orderBy: { startTime: "asc" },
          },
        },
        orderBy: [{ validFrom: "asc" }, { weekday: "asc" }],
      },
      scheduleDays: {
        select: {
          date: true,
          createdAt: true,
          updatedAt: true,
          blocks: {
            select: { startTime: true, endTime: true },
            orderBy: { startTime: "asc" },
          },
        },
        orderBy: { date: "asc" },
      },
      absences: {
        select: {
          date: true,
          note: true,
          createdAt: true,
          createdByUser: { select: { name: true } },
        },
        orderBy: { date: "asc" },
      },
      assignmentPlans: {
        select: {
          weekday: true,
          validFrom: true,
          createdAt: true,
          profile: { select: { name: true } },
          blocks: {
            select: { startTime: true, endTime: true, createdAt: true },
            orderBy: { startTime: "asc" },
          },
        },
        orderBy: [
          { validFrom: "asc" },
          { profileId: "asc" },
          { weekday: "asc" },
        ],
      },
      assignmentDays: {
        select: {
          date: true,
          createdAt: true,
          updatedAt: true,
          profile: { select: { name: true } },
          blocks: {
            select: { startTime: true, endTime: true },
            orderBy: { startTime: "asc" },
          },
        },
        orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      },
      vertretungen: {
        select: {
          date: true,
          startTime: true,
          endTime: true,
          createdAt: true,
          substituteProfile: { select: { name: true } },
          replacedProfile: { select: { name: true } },
        },
        orderBy: [
          { date: "asc" },
          { startTime: "asc" },
          { createdAt: "asc" },
          { id: "asc" },
        ],
      },
    },
  });
  if (!child) return null;
  return {
    ...child,
    approvedDirectHours:
      child.approvedDirectHours == null
        ? null
        : Number(child.approvedDirectHours),
    approvedIndirectHours:
      child.approvedIndirectHours == null
        ? null
        : Number(child.approvedIndirectHours),
  };
}

/**
 * Every entry recorded for the child, soft-deleted ones included, with the
 * name of the person who did the work. Whether an entry is signed is passed
 * on as a flag; the signature image is the Schulbegleiter's, not the child's.
 */
export async function listEntriesForChildDataExport(childId: string) {
  const entries = await prisma.event.findMany({
    where: { childId },
    select: {
      id: true,
      type: true,
      date: true,
      startTime: true,
      endTime: true,
      note: true,
      signatureKey: true,
      deleted: true,
      replacesEventId: true,
      createdAt: true,
      updatedAt: true,
      user: { select: { name: true } },
      pool: { select: { name: true } },
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  return entries.map(({ signatureKey, ...entry }) => ({
    ...entry,
    signed: signatureKey !== null,
  }));
}
