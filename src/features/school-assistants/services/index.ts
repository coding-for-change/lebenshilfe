import "server-only";

import { prisma } from "@/lib/prisma";
import { deleteObjects, listObjectKeys } from "@/lib/storage";
import {
  Prisma,
  Role,
  SchulbegleiterStatus,
  EventType,
  PendingVertretungStatus,
} from "@/generated/prisma";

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
 * requests: database cascade). Everything runs in one transaction: if any
 * step fails, nothing is deleted.
 *
 * Only a Schulbegleiter login goes with its profile. If the linked account
 * has since become an Admin or Hauptadmin, it stays: deleting a Schulbegleiter
 * entry must never delete an admin. If the account is a Schulbegleiter login
 * but `allowAccountDeletion` is false, the transaction is rolled back and
 * AccountDeletionNotAllowedError is thrown.
 *
 * Returns null if the profile does not exist. Otherwise `deletedAccountId` is
 * the ID of the account that was really deleted (null if none was), and
 * `signatureKeys` the storage keys its rows pointed at, read in the same
 * transaction just before they were deleted (empty if no account was).
 */
export async function deleteProfileById(
  profileId: string,
  options: { allowAccountDeletion: boolean },
): Promise<{
  deletedAccountId: string | null;
  signatureKeys: string[];
} | null> {
  return prisma.$transaction(
    async (tx) => {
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
      if (!userId) return { deletedAccountId: null, signatureKeys: [] };

      // The role condition decides, at the moment of the delete, whether the
      // account goes; the caller acts on this result, not on an earlier read.
      const { count } = await tx.user.deleteMany({
        where: { id: userId, role: Role.SCHOOL_ASSISTANT },
      });
      if (count === 0) return { deletedAccountId: null, signatureKeys: [] };
      if (!options.allowAccountDeletion) {
        throw new AccountDeletionNotAllowedError();
      }
      return { deletedAccountId: userId, signatureKeys };
    },
    // The cascade of a long-serving Schulbegleiter (thousands of entries) must
    // not hit Prisma's default 5 s limit for interactive transactions.
    { timeout: 30_000 },
  );
}

/**
 * Raw counts of everything that is deleted with a profile, see
 * `SchoolAssistantsFacade.getDeletionSummary`. `user` is null when no account
 * is linked; the counts under it are only read when there is one.
 */
export async function findDeletionImpact(profileId: string) {
  const profile = await prisma.schoolAssistantProfile.findUnique({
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

  const assignedChildren = await prisma.childAssignment.findMany({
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
    prisma.event.count({ where: { userId, deleted: false } }),
    prisma.event.count({
      where: { userId, deleted: false, signatureKey: { not: null } },
    }),
    prisma.event.aggregate({
      where: { userId, deleted: false },
      _min: { date: true },
      _max: { date: true },
    }),
    prisma.event.count({ where: { userId, deleted: true } }),
    prisma.monthlyReport.count({ where: { userId } }),
    prisma.pendingVertretungRequest.count({
      where: { substituteUserId: userId },
    }),
    prisma.pendingVertretungRequest.count({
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
