import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import { deleteObjects, listObjectKeys } from "@/lib/storage";
import {
  Prisma,
  Role,
  SchulbegleiterStatus,
  PendingVertretungStatus,
} from "@/generated/prisma";
import { recordAudit, type AuditActor, type AuditDetails } from "@/lib/audit";

/** The transaction client the facade hands back to these services. */
export type { Db };

export type ProfileWithAttendances = Prisma.SchoolAssistantProfileGetPayload<{
  include: { attendances: { include: { workshop: true } }; pool: true };
}>;

export async function listProfiles(): Promise<ProfileWithAttendances[]> {
  return prisma.schoolAssistantProfile.findMany({
    include: { attendances: { include: { workshop: true } }, pool: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export async function findProfileById(id: string) {
  return prisma.schoolAssistantProfile.findUnique({
    where: { id },
    include: { attendances: { include: { workshop: true } }, pool: true },
  });
}

/** The profile ids of these accounts, of those that have a profile. */
export async function findProfileIdsByUserIds(
  userIds: string[],
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await prisma.schoolAssistantProfile.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => r.id);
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

/**
 * The profile `id` as it is now, locked until the transaction ends (SELECT …
 * FOR UPDATE), or null when there is none. Two changes of one profile at the
 * same moment run one after the other, each checking what the other saved.
 */
export async function findProfileForUpdate(id: string, tx: Db) {
  await tx.$queryRaw`SELECT id FROM school_assistant_profile WHERE id = ${id} FOR UPDATE`;
  return tx.schoolAssistantProfile.findUnique({ where: { id } });
}

/**
 * Locks the listed workshops until the transaction ends (SELECT … FOR SHARE)
 * and returns the ids that belong to no workshop. A locked workshop can't be
 * deleted before the transaction ends, and one deleted before is not found,
 * so the attendances written after this in the same transaction point at
 * workshops that exist (#449). Shared locks: two Schulbegleiter saved with
 * the same workshop at the same moment don't wait for each other.
 */
export async function lockWorkshopsAndListUnknown(
  workshopIds: string[],
  tx: Db,
) {
  const ids = [...new Set(workshopIds)];
  if (ids.length === 0) return [];
  const found = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM workshop WHERE id IN (${Prisma.join(ids)}) FOR SHARE`;
  const existing = new Set(found.map((row) => row.id));
  return ids.filter((id) => !existing.has(id));
}

/** Creates a profile with its workshop attendances, in the transaction `tx`. */
export async function createProfileWithAttendances(
  args: {
    email: string;
    name: string;
    fields: ProfileFields;
    attendances: Array<{ workshopId: string; attendedOn: Date }>;
  },
  tx: Db,
) {
  return tx.schoolAssistantProfile.create({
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

/**
 * Changes the fields in `patch` and, when `attendances` is given, replaces
 * the profile's workshop attendances with exactly that set. Run it in the
 * transaction `tx` that found and locked the profile and the workshops.
 */
export async function updateProfilePartial(
  args: {
    profileId: string;
    patch: Partial<ProfileFields> & { name?: string };
    attendances?: Array<{ workshopId: string; attendedOn: Date }>;
  },
  tx: Db,
) {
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
}

/**
 * Runs `fn` in one database transaction: creating, changing or deleting a
 * Schulbegleiter (see SchoolAssistantsFacade). 30 s instead of Prisma's
 * default 5 s for interactive transactions: the deletion's cascade of a
 * long-serving Schulbegleiter (thousands of entries) must not hit the limit.
 */
export async function runInTransaction<T>(fn: (tx: Db) => Promise<T>) {
  return prisma.$transaction(fn, { timeout: 30_000 });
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
 * Thrown by deleteProfileById when the profile's account is a Schulbegleiter
 * login but the caller did not allow deleting it. Nothing is deleted then.
 */
export class AccountDeletionNotAllowedError extends Error {
  constructor() {
    super("Deleting the Schulbegleiter account was not allowed.");
    this.name = "AccountDeletionNotAllowedError";
  }
}

/**
 * Deletes the profile and, if it is linked to a Schulbegleiter login, that
 * account with everything that hangs on it (entries, monthly reports,
 * requests: database cascade), on purpose (data minimisation). Everything
 * runs in one transaction, the caller's `db` if given: if any step fails,
 * nothing is deleted. The SCHOOL_ASSISTANT_DELETED audit record is written in
 * the same transaction; `audit.details` are the counts the caller read in it.
 *
 * Only a Schulbegleiter login goes with its profile. If the linked account
 * has since become an Admin or Hauptadmin, it stays: deleting a Schulbegleiter
 * entry must never delete an admin. If the account is a Schulbegleiter login
 * but `allowAccountDeletion` is false, the transaction is rolled back and
 * AccountDeletionNotAllowedError is thrown.
 *
 * Returns null if the profile does not exist (nothing is recorded then).
 * Otherwise `deletedAccountId` is the ID of the account that was really
 * deleted (null if none was), and `signatureKeys` the storage keys its rows
 * pointed at, read in the same transaction just before they were deleted
 * (empty if no account was).
 */
export async function deleteProfileById(
  profileId: string,
  options: {
    allowAccountDeletion: boolean;
    audit: { actor: AuditActor; details: AuditDetails };
  },
  db?: Db,
): Promise<{
  deletedAccountId: string | null;
  signatureKeys: string[];
} | null> {
  const run = async (tx: Db) => {
    const profile = await tx.schoolAssistantProfile.findUnique({
      where: { id: profileId },
      select: { userId: true },
    });
    if (!profile) return null;

    const { userId } = profile;
    const signatureKeys = userId
      ? await listSignatureKeysForUser(userId, tx)
      : [];
    await tx.schoolAssistantProfile.delete({ where: { id: profileId } });

    let deletedAccountId: string | null = null;
    if (userId) {
      // The role condition decides, at the moment of the delete, whether the
      // account goes; the caller acts on this result, not on an earlier read.
      const { count } = await tx.user.deleteMany({
        where: { id: userId, role: Role.SCHOOL_ASSISTANT },
      });
      if (count > 0) {
        if (!options.allowAccountDeletion) {
          throw new AccountDeletionNotAllowedError();
        }
        deletedAccountId = userId;
      }
    }

    await recordAudit(tx, {
      actor: options.audit.actor,
      action: "SCHOOL_ASSISTANT_DELETED",
      objectType: "SchoolAssistantProfile",
      objectId: profileId,
      subjectUserId: userId,
      details: options.audit.details,
    });
    return {
      deletedAccountId,
      signatureKeys: deletedAccountId ? signatureKeys : [],
    };
  };
  return db ? run(db) : runInTransaction(run);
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
        select: {
          substituteVertretungen: true,
          replacedVertretungen: true,
          attendances: true,
        },
      },
    },
  });
  if (!profile) return null;

  // By a weekly Zuweisung, or by one of single days.
  const assigned = {
    where: { profileId, blocks: { some: {} } },
    select: { childId: true },
    distinct: ["childId" as const],
  };
  const [weekly, singleDays] = await Promise.all([
    db.assignmentPlan.findMany(assigned),
    db.assignmentDay.findMany(assigned),
  ]);
  const assignedChildren = new Set(
    [...weekly, ...singleDays].map((a) => a.childId),
  );
  const profileCounts = {
    assignedChildren: assignedChildren.size,
    // Both go with the profile: those they cover, and those for them.
    vertretungen:
      profile._count.substituteVertretungen +
      profile._count.replacedVertretungen,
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
 * Storage keys of every signature image that a row of the user points at:
 * entry and confirmation signatures, the supervisor signatures on monthly
 * reports and the signatures on Vertretung and indirect-service requests.
 * Also the signature a restore took off an entry (`previousSignatureKey`),
 * whose image is kept as evidence until the person is deleted. Such an entry
 * may have been moved to this person afterwards (an admin's edit of an
 * unsigned entry changes it in place); its image is then left alone while a
 * row of someone else still points at it.
 * Files whose row is already gone are not found here; see
 * signatureFolderPrefixes.
 */
export async function listSignatureKeysForUser(
  userId: string,
  db: Pick<
    Prisma.TransactionClient,
    "event" | "monthlyReport" | "pendingVertretungRequest"
  > = prisma,
): Promise<string[]> {
  const [events, restored, reports, requests] = await Promise.all([
    db.event.findMany({
      where: { userId, signatureKey: { not: null } },
      select: { signatureKey: true },
      distinct: ["signatureKey"],
    }),
    db.event.findMany({
      where: { userId, previousSignatureKey: { not: null } },
      select: { previousSignatureKey: true },
      distinct: ["previousSignatureKey"],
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

  const previous = restored.flatMap((e) =>
    e.previousSignatureKey && !keys.has(e.previousSignatureKey)
      ? [e.previousSignatureKey]
      : [],
  );
  const usedByOthers = await signatureKeysUsedByOthers(userId, previous, db);
  for (const key of previous) if (!usedByOthers.has(key)) keys.add(key);
  return [...keys];
}

/** Which of `keys` a row of someone other than `userId` points at. */
async function signatureKeysUsedByOthers(
  userId: string,
  keys: string[],
  db: Pick<
    Prisma.TransactionClient,
    "event" | "monthlyReport" | "pendingVertretungRequest"
  >,
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const [events, reports, requests] = await Promise.all([
    db.event.findMany({
      where: {
        userId: { not: userId },
        OR: [
          { signatureKey: { in: keys } },
          { previousSignatureKey: { in: keys } },
        ],
      },
      select: { signatureKey: true, previousSignatureKey: true },
    }),
    db.monthlyReport.findMany({
      where: { userId: { not: userId }, supervisorSignatureKey: { in: keys } },
      select: { supervisorSignatureKey: true },
    }),
    db.pendingVertretungRequest.findMany({
      where: { substituteUserId: { not: userId }, signatureKey: { in: keys } },
      select: { signatureKey: true },
    }),
  ]);
  return new Set(
    [
      ...events.flatMap((e) => [e.signatureKey, e.previousSignatureKey]),
      ...reports.map((r) => r.supervisorSignatureKey),
      ...requests.map((r) => r.signatureKey),
    ].filter((key): key is string => key !== null),
  );
}

/**
 * The storage folders that hold only this user's signature images. Every
 * upload path puts the user ID into the key (timesheet and
 * vertretung-requests facades), so these folders also catch files whose row
 * is gone, e.g. of an entry or a Vertretung the Schulbegleiter withdrew.
 *
 * Request signatures uploaded before the user ID went into their keys
 * (`signatures/vertretung-requests/<uuid>.png`) are not in these folders;
 * they are found only through the rows that still point at them.
 */
export function signatureFolderPrefixes(userId: string): string[] {
  // A user ID with a "/" or an empty one would widen the folder to other
  // users' files.
  if (!/^[^/\s]+$/.test(userId)) {
    throw new Error(`Ungültige Benutzer-ID für Speicherpfade: "${userId}"`);
  }
  return [
    `signatures/events/${userId}/`,
    `signatures/monthly/${userId}/`,
    `signatures/vertretung-requests/${userId}/`,
    `signatures/indirect-requests/${userId}/`,
  ];
}

/**
 * Deletes the given files and every file in the given folders from object
 * storage. Never throws: `failed` holds the keys that could not be deleted,
 * `unlistedFolders` the folders that could not be listed (their files are
 * still there), `firstError` the first error.
 */
export async function deleteSignatureFiles(args: {
  keys: string[];
  folders: string[];
}): Promise<{
  deleted: number;
  failed: string[];
  unlistedFolders: string[];
  firstError?: unknown;
}> {
  const keys = new Set(args.keys);
  const unlistedFolders: string[] = [];
  let listError: unknown;
  for (const folder of args.folders) {
    try {
      for (const key of await listObjectKeys(folder)) keys.add(key);
    } catch (error) {
      unlistedFolders.push(folder);
      listError ??= error;
    }
  }
  const result = await deleteObjects([...keys]);
  return {
    deleted: result.deleted,
    failed: result.failed,
    unlistedFolders,
    firstError: listError ?? result.firstError,
  };
}

export async function linkUserToProfileByEmail(userId: string, email: string) {
  return prisma.schoolAssistantProfile.update({
    where: { email },
    data: { userId, status: SchulbegleiterStatus.ACCEPTED },
  });
}

/**
 * A Schulbegleiter profile for a data-subject export: its fields, pool,
 * workshop attendances, Zuweisung versions and one-day changes, the
 * Vertretungen they covered and those in which they were replaced, with only
 * the name of each child and of the other Schulbegleiter.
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
        orderBy: [{ attendedOn: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      },
      assignmentPlans: {
        select: {
          weekday: true,
          validFrom: true,
          createdAt: true,
          child: { select: { firstName: true, lastName: true } },
          blocks: {
            select: { startTime: true, endTime: true, createdAt: true },
            orderBy: { startTime: "asc" },
          },
        },
        orderBy: [{ validFrom: "asc" }, { childId: "asc" }, { weekday: "asc" }],
      },
      assignmentDays: {
        select: {
          date: true,
          createdAt: true,
          updatedAt: true,
          child: { select: { firstName: true, lastName: true } },
          blocks: {
            select: { startTime: true, endTime: true },
            orderBy: { startTime: "asc" },
          },
        },
        orderBy: [{ date: "asc" }, { createdAt: "asc" }],
      },
      substituteVertretungen: {
        select: {
          date: true,
          startTime: true,
          endTime: true,
          createdAt: true,
          child: { select: { firstName: true, lastName: true } },
          replacedProfile: { select: { name: true } },
        },
        orderBy: [
          { date: "asc" },
          { startTime: "asc" },
          { createdAt: "asc" },
          { id: "asc" },
        ],
      },
      replacedVertretungen: {
        select: {
          date: true,
          startTime: true,
          endTime: true,
          createdAt: true,
          child: { select: { firstName: true, lastName: true } },
          substituteProfile: { select: { name: true } },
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
  if (!profile) return null;
  return {
    ...profile,
    weeklyHours:
      profile.weeklyHours == null ? null : Number(profile.weeklyHours),
  };
}
