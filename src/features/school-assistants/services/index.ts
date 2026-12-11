import { prisma } from "@/lib/prisma";
import { deleteObjects } from "@/lib/storage";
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

export async function deleteProfileById(profileId: string) {
  const profile = await prisma.schoolAssistantProfile.findUnique({
    where: { id: profileId },
    select: { userId: true },
  });
  if (!profile) return;
  await prisma.schoolAssistantProfile.delete({ where: { id: profileId } });
  if (profile.userId) {
    // Only a Schulbegleiter login goes with its entry. If the linked account has
    // since become an Admin or Hauptadmin, it stays: deleting a Schulbegleiter
    // entry must never delete an admin.
    await prisma.user.deleteMany({
      where: { id: profile.userId, role: Role.SCHOOL_ASSISTANT },
    });
  }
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
 * Storage keys of every signature image that belongs to the user: entry and
 * confirmation signatures, the supervisor signatures on monthly reports and
 * the signatures on Vertretung and indirect-service requests.
 */
export async function listSignatureKeysForUser(
  userId: string,
): Promise<string[]> {
  const [events, reports, requests] = await Promise.all([
    prisma.event.findMany({
      where: { userId, signatureKey: { not: null } },
      select: { signatureKey: true },
      distinct: ["signatureKey"],
    }),
    prisma.monthlyReport.findMany({
      where: { userId },
      select: { supervisorSignatureKey: true },
    }),
    prisma.pendingVertretungRequest.findMany({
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
