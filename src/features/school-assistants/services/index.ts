import { prisma, withTransaction, type Db } from "@/lib/prisma";
import { deleteObjects } from "@/lib/storage";
import {
  Prisma,
  Role,
  SchulbegleiterStatus,
  EventType,
  PendingVertretungStatus,
} from "@/generated/prisma";
import { recordAudit, type AuditActor, type AuditDetails } from "@/lib/audit";

export type ProfileWithAttendances = Prisma.SchoolAssistantProfileGetPayload<{
  include: { attendances: { include: { workshop: true } }; pool: true };
}>;

export type UserWorkEvent = Prisma.EventGetPayload<{
  include: { child: true };
}>;

export async function listWorkEventsForUser(
  userId: string,
): Promise<UserWorkEvent[]> {
  return prisma.event.findMany({
    where: { userId, type: EventType.WORK },
    include: { child: true },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
  });
}

export async function listProfiles(): Promise<ProfileWithAttendances[]> {
  return prisma.schoolAssistantProfile.findMany({
    include: { attendances: { include: { workshop: true } }, pool: true },
    orderBy: { createdAt: "desc" },
  });
}

export async function findProfileById(id: string) {
  return prisma.schoolAssistantProfile.findUnique({
    where: { id },
    include: { attendances: { include: { workshop: true } }, pool: true },
  });
}

export async function findProfileByEmail(email: string) {
  return prisma.schoolAssistantProfile.findUnique({
    where: { email },
  });
}

type ProfileFields = {
  leosOne: boolean;
  outlook: boolean;
  weeklyHours: number | null;
  zvNeuNachBescheid: boolean;
  zvNeuNote: string | null;
  introductionDay: Date | null;
};

export async function createProfileWithAttendances(args: {
  email: string;
  name: string;
  fields: ProfileFields;
  attendances: Array<{ workshopId: string; attendedOn: Date }>;
}) {
  return prisma.schoolAssistantProfile.create({
    data: {
      email: args.email,
      name: args.name,
      ...args.fields,
      attendances: {
        create: args.attendances.map((a) => ({
          workshopId: a.workshopId,
          attendedOn: a.attendedOn,
        })),
      },
    },
  });
}

export async function updateProfilePartial(args: {
  profileId: string;
  patch: Partial<ProfileFields> & { name?: string };
  attendances?: Array<{ workshopId: string; attendedOn: Date }>;
}) {
  return prisma.$transaction(async (tx) => {
    if (args.attendances !== undefined) {
      await tx.workshopAttendance.deleteMany({
        where: { profileId: args.profileId },
      });
      if (args.attendances.length > 0) {
        await tx.workshopAttendance.createMany({
          data: args.attendances.map((a) => ({
            profileId: args.profileId,
            workshopId: a.workshopId,
            attendedOn: a.attendedOn,
          })),
        });
      }
    }
    const updated = await tx.schoolAssistantProfile.update({
      where: { id: args.profileId },
      data: args.patch,
    });
    // Keep the linked User.name in sync so assignments, vertretungen and
    // work events (which read user.name via relations) reflect the rename.
    if (args.patch.name !== undefined && updated.userId) {
      await tx.user.update({
        where: { id: updated.userId },
        data: { name: args.patch.name },
      });
    }
    return updated;
  });
}

/** Runs `fn` in one database transaction, see `SchoolAssistantsFacade.delete`. */
export async function runInTransaction<T>(fn: (tx: Db) => Promise<T>) {
  return prisma.$transaction(fn);
}

/**
 * Locks the profile row and its account row until the transaction ends. Adding
 * an entry, report, request, assignment, Vertretung or workshop attendance for
 * them waits for the lock (its foreign-key check reads the locked row), so the
 * counts read after this in the same transaction are exactly what the delete
 * removes. Run it first in the deletion transaction.
 */
export async function lockProfileForDeletion(profileId: string, tx: Db) {
  const [profile] = await tx.$queryRaw<{ userId: string | null }[]>`
    SELECT userId FROM school_assistant_profile WHERE id = ${profileId} FOR UPDATE`;
  if (profile?.userId) {
    await tx.$queryRaw`SELECT id FROM \`user\` WHERE id = ${profile.userId} FOR UPDATE`;
  }
}

/**
 * Deletes the profile and, for a Schulbegleiter login, the account with all
 * its entries, monthly reports and requests (database cascade), on purpose
 * (data minimisation). Writes the SCHOOL_ASSISTANT_DELETED audit record in the
 * same transaction; `audit.details` are the counts read in it.
 */
export async function deleteProfileById(
  profileId: string,
  audit: { actor: AuditActor; details: AuditDetails },
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const profile = await tx.schoolAssistantProfile.findUnique({
      where: { id: profileId },
      select: { userId: true },
    });
    if (!profile) return;
    await tx.schoolAssistantProfile.delete({ where: { id: profileId } });
    if (profile.userId) {
      // Only a Schulbegleiter login goes with its entry. If the linked account
      // has since become an Admin or Hauptadmin, it stays: deleting a
      // Schulbegleiter entry must never delete an admin.
      await tx.user.deleteMany({
        where: { id: profile.userId, role: Role.SCHOOL_ASSISTANT },
      });
    }
    await recordAudit(tx, {
      actor: audit.actor,
      action: "SCHOOL_ASSISTANT_DELETED",
      objectType: "SchoolAssistantProfile",
      objectId: profileId,
      subjectUserId: profile.userId,
      details: audit.details,
    });
  });
}

/**
 * Records what became of the signature files after a deletion. Storage is not
 * part of the database transaction, so this is a record of its own: counts
 * only, no storage keys.
 */
export async function recordSignatureFilesDeleted(
  actor: AuditActor,
  args: { profileId: string; userId: string; deleted: number; failed: number },
) {
  await recordAudit(prisma, {
    actor,
    action: "SIGNATURE_FILES_DELETED",
    objectType: "SchoolAssistantProfile",
    objectId: args.profileId,
    subjectUserId: args.userId,
    details: { deleted: args.deleted, failed: args.failed },
  });
}

/**
 * Raw counts of everything that is deleted with a profile, see
 * `SchoolAssistantsFacade.getDeletionSummary`. `user` is null when no account
 * is linked; the counts under it are only read when there is one. The same
 * counts go into the audit record when read in the deletion transaction.
 */
export async function findDeletionImpact(profileId: string, db: Db = prisma) {
  const profile = await db.schoolAssistantProfile.findUnique({
    where: { id: profileId },
    select: {
      userId: true,
      user: { select: { role: true } },
      _count: {
        select: { substituteVertretungen: true, attendances: true },
      },
    },
  });
  if (!profile) return null;

  const assignedChildren = await db.childAssignment.findMany({
    where: { profileId },
    select: { childId: true },
    distinct: ["childId"],
  });
  const profileCounts = {
    assignedChildren: assignedChildren.length,
    vertretungen: profile._count.substituteVertretungen,
    workshopAttendances: profile._count.attendances,
  };

  const { userId, user } = profile;
  if (!userId || !user) return { ...profileCounts, user: null };

  const [
    entries,
    signedEntries,
    entryRange,
    historyEntries,
    monthlyReports,
    requests,
    openRequests,
  ] = await Promise.all([
    db.event.count({ where: { userId, deleted: false } }),
    db.event.count({
      where: { userId, deleted: false, signatureKey: { not: null } },
    }),
    db.event.aggregate({
      where: { userId, deleted: false },
      _min: { date: true },
      _max: { date: true },
    }),
    db.event.count({ where: { userId, deleted: true } }),
    db.monthlyReport.count({ where: { userId } }),
    db.pendingVertretungRequest.count({
      where: { substituteUserId: userId },
    }),
    db.pendingVertretungRequest.count({
      where: {
        substituteUserId: userId,
        status: PendingVertretungStatus.PENDING,
      },
    }),
  ]);

  return {
    ...profileCounts,
    user: {
      id: userId,
      role: user.role,
      entries,
      signedEntries,
      firstEntryDate: entryRange._min.date,
      lastEntryDate: entryRange._max.date,
      historyEntries,
      monthlyReports,
      requests,
      openRequests,
    },
  };
}

/**
 * Storage keys of every signature image that belongs to the user: entry and
 * confirmation signatures, the supervisor signatures on monthly reports and
 * the signatures on Vertretung and indirect-service requests.
 */
export async function listSignatureKeysForUser(
  userId: string,
  db: Db = prisma,
): Promise<string[]> {
  const [events, reports, requests] = await Promise.all([
    db.event.findMany({
      where: { userId, signatureKey: { not: null } },
      select: { signatureKey: true },
      distinct: ["signatureKey"],
    }),
    db.monthlyReport.findMany({
      where: { userId },
      select: { supervisorSignatureKey: true },
    }),
    db.pendingVertretungRequest.findMany({
      where: { substituteUserId: userId },
      select: { signatureKey: true },
    }),
  ]);
  const keys = new Set<string>();
  for (const e of events) if (e.signatureKey) keys.add(e.signatureKey);
  for (const r of reports) keys.add(r.supervisorSignatureKey);
  for (const r of requests) keys.add(r.signatureKey);
  return [...keys];
}

/** Deletes the files from object storage. Never throws; returns the keys that failed. */
export async function deleteSignatureFiles(keys: string[]) {
  return deleteObjects(keys);
}

export async function linkUserToProfileByEmail(userId: string, email: string) {
  return prisma.schoolAssistantProfile.update({
    where: { email },
    data: { userId, status: SchulbegleiterStatus.ACCEPTED },
  });
}

/**
 * A Schulbegleiter profile for a data-subject export: its fields, pool,
 * workshop attendances, assignments and Vertretungen, with only the name of
 * each child.
 */
export async function findProfileForDataExport(
  where: { id: string } | { userId: string },
) {
  const profile = await prisma.schoolAssistantProfile.findUnique({
    where,
    select: {
      id: true,
      userId: true,
      name: true,
      email: true,
      status: true,
      leosOne: true,
      outlook: true,
      weeklyHours: true,
      zvNeuNachBescheid: true,
      zvNeuNote: true,
      introductionDay: true,
      createdAt: true,
      updatedAt: true,
      pool: { select: { name: true } },
      attendances: {
        select: { attendedOn: true, workshop: { select: { name: true } } },
        orderBy: { attendedOn: "asc" },
      },
      assignments: {
        select: {
          weekday: true,
          startTime: true,
          endTime: true,
          tandem: true,
          createdAt: true,
          child: { select: { firstName: true, lastName: true } },
        },
        orderBy: [{ weekday: "asc" }, { startTime: "asc" }],
      },
      substituteVertretungen: {
        select: {
          date: true,
          startTime: true,
          endTime: true,
          createdAt: true,
          child: { select: { firstName: true, lastName: true } },
        },
        orderBy: [{ date: "asc" }, { startTime: "asc" }],
      },
    },
  });
  if (!profile) return null;
  return {
    ...profile,
    weeklyHours:
      profile.weeklyHours == null ? null : Number(profile.weeklyHours),
  };
}
