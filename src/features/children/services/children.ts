import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import { PendingVertretungStatus, type Prisma } from "@/generated/prisma";

export type ChildWithRelations = Prisma.ChildGetPayload<{
  include: {
    kostentraeger: true;
    school: { include: { holidayPlan: { include: { holidays: true } } } };
    pool: true;
    assignments: { include: { profile: true } };
    assignmentPlans: { include: { blocks: true; profile: true } };
    assignmentDays: { include: { blocks: true; profile: true } };
    schedulePlans: { include: { blocks: true } };
    scheduleDays: { include: { blocks: true } };
    absences: true;
    vertretungen: {
      include: { substituteProfile: true; replacedProfile: true };
    };
  };
}>;

const childInclude = {
  kostentraeger: true,
  school: {
    include: {
      holidayPlan: { include: { holidays: { orderBy: { startDate: "asc" } } } },
    },
  },
  pool: true,
  assignments: { include: { profile: true } },
  // Zuweisungen: versions per Schulbegleiter + dates changed for one of them.
  assignmentPlans: {
    include: {
      blocks: { orderBy: [{ weekday: "asc" }, { startTime: "asc" }] },
      profile: true,
    },
    orderBy: { validFrom: "asc" },
  },
  assignmentDays: {
    include: { blocks: { orderBy: { startTime: "asc" } }, profile: true },
    orderBy: { date: "asc" },
  },
  // Stundenplan: weekly plan versions + days changed individually.
  schedulePlans: {
    include: {
      blocks: { orderBy: [{ weekday: "asc" }, { startTime: "asc" }] },
    },
    orderBy: { validFrom: "asc" },
  },
  scheduleDays: {
    include: { blocks: { orderBy: { startTime: "asc" } } },
    orderBy: { date: "asc" },
  },
  absences: true,
  vertretungen: { include: { substituteProfile: true, replacedProfile: true } },
} satisfies Prisma.ChildInclude;

export async function listChildren(): Promise<ChildWithRelations[]> {
  return prisma.child.findMany({
    include: childInclude,
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
}

export async function findChildById(id: string) {
  return prisma.child.findUnique({ where: { id }, include: childInclude });
}

// Lightweight existence check (no relations) for callers that only need to
// know a child id is valid before referencing it.
export async function childExists(id: string) {
  const child = await prisma.child.findUnique({
    where: { id },
    select: { id: true },
  });
  return child !== null;
}

type ChildFields = {
  firstName?: string;
  lastName?: string;
  leosOne?: boolean;
  bescheid?: string | null;
  sbIb?: string | null;
  approvedDirectHours?: number | null;
  approvedIndirectHours?: number | null;
  vorviertelstunde?: boolean;
  nachviertelstunde?: boolean;
  ausflugSchullandheim?: boolean;
  schweigepflichtsentbindung?: boolean;
  bemerkung?: string | null;
  kostentraegerId?: string | null;
  schoolId?: string | null;
};

export async function createChild(
  fields: ChildFields & {
    firstName: string;
    lastName: string;
  },
) {
  return prisma.child.create({ data: fields });
}

export async function updateChild(id: string, fields: ChildFields) {
  return prisma.child.update({ where: { id }, data: fields });
}

/**
 * Deletes the child. The database deletes its Zuweisungen, Stundenplan, sick
 * days and Vertretungen with it, and sets the child to empty on its entries
 * and on the requests assigned to it (resolvedChildId).
 */
export async function deleteChildById(id: string, db: Db = prisma) {
  await db.child.delete({ where: { id } });
}

/** Runs `fn` in one database transaction, see `ChildrenFacade.delete`. */
export async function runInChildDeletionTransaction<T>(
  fn: (tx: Db) => Promise<T>,
) {
  return prisma.$transaction(fn);
}

/**
 * Locks the child row and its entries until the transaction ends. Anything
 * new for the child waits for the lock (an entry, a Zuweisung, a Stundenplan
 * entry, a sick day, a Vertretung, a request assigned by an admin: each
 * foreign-key check reads the child row), and so does a change to one of its
 * entries, such as a confirmation that signs it. So what
 * findChildDeletionImpact reads after this in the same transaction is what
 * the delete takes. Not covered: a request matched to the child on
 * submission (`matchedChildId` has no foreign key), so one submitted at that
 * moment may be missed in the count; it stays stored either way. The child
 * row first, like every writer that takes the child lock (lockChildren), so
 * they never wait for each other in a circle. Take it first in the
 * transaction: a read before it would fix the transaction's snapshot, and
 * later reads would miss what was saved while it waited.
 */
export async function lockChildForDeletion(id: string, tx: Db) {
  await tx.$queryRaw`SELECT id FROM child WHERE id = ${id} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM event WHERE childId = ${id} FOR UPDATE`;
}

/**
 * Everything deleting the child deletes or unlinks, with what billing reads
 * of its entries: every entry of the child (deleted ones included), and how
 * many Zuweisungen, Stundenplan entries, sick days, Vertretungen and requests
 * it has. The requests are those matched to the child on submission
 * (matchedChildId) or assigned to it by an admin (resolvedChildId), as in the
 * data-subject export. Null when there is no such child.
 */
export async function findChildDeletionImpact(id: string, db: Db = prisma) {
  const child = await db.child.findUnique({
    where: { id },
    select: {
      vorviertelstunde: true,
      nachviertelstunde: true,
      events: {
        select: {
          type: true,
          userId: true,
          date: true,
          startTime: true,
          endTime: true,
          signatureKey: true,
          deleted: true,
        },
      },
      _count: {
        select: {
          assignments: true,
          schedules: true,
          absences: true,
        },
      },
    },
  });
  if (!child) return null;
  const requests = { OR: [{ matchedChildId: id }, { resolvedChildId: id }] };
  // A Vertretung is one substitute on one day; it is stored as one row per
  // time block.
  const vertretungen = await db.childVertretung.findMany({
    where: { childId: id },
    select: { date: true, substituteProfileId: true },
    distinct: ["date", "substituteProfileId"],
  });
  const [requestCount, openRequestCount] = await Promise.all([
    db.pendingVertretungRequest.count({ where: requests }),
    db.pendingVertretungRequest.count({
      where: { ...requests, status: PendingVertretungStatus.PENDING },
    }),
  ]);
  return {
    quarterHours: {
      before: child.vorviertelstunde,
      after: child.nachviertelstunde,
    },
    entries: child.events,
    assignments: child._count.assignments,
    scheduleEntries: child._count.schedules,
    sickDays: child._count.absences,
    vertretungen: vertretungen.length,
    requests: { total: requestCount, open: openRequestCount },
  };
}
