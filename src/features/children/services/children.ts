import "server-only";

import { prisma, type Db } from "@/lib/prisma";
import { PendingVertretungStatus, type Prisma } from "@/generated/prisma";
import { CHILD_NAME_ORDER, HOLIDAY_ORDER } from "@/lib/list-order";

export type ChildWithRelations = Prisma.ChildGetPayload<{
  include: {
    kostentraeger: true;
    school: { include: { holidayPlan: { include: { holidays: true } } } };
    pool: true;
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

/** Rows of a weekday plan by weekday and time, then the one made first. */
const BLOCK_ORDER = [{ startTime: "asc" }, { id: "asc" }] as const satisfies {
  startTime?: "asc";
  id?: "asc";
}[];

const PLAN_ORDER = [
  { validFrom: "asc" },
  { weekday: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.SchedulePlanOrderByWithRelationInput[];

// Each list in a fixed order. The child's calendar shows a day's Vertretung
// blocks in this order and names the substitute of the first one.
const childInclude = {
  kostentraeger: true,
  school: {
    include: {
      holidayPlan: { include: { holidays: { orderBy: HOLIDAY_ORDER } } },
    },
  },
  pool: true,
  // Zuweisungen: versions per Schulbegleiter and weekday + dates changed for
  // one of them.
  assignmentPlans: {
    include: { blocks: { orderBy: BLOCK_ORDER }, profile: true },
    orderBy: PLAN_ORDER,
  },
  assignmentDays: {
    include: { blocks: { orderBy: BLOCK_ORDER }, profile: true },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  },
  // Stundenplan: versions per weekday + days changed individually.
  schedulePlans: {
    include: { blocks: { orderBy: BLOCK_ORDER } },
    orderBy: PLAN_ORDER,
  },
  scheduleDays: {
    include: { blocks: { orderBy: BLOCK_ORDER } },
    orderBy: { date: "asc" },
  },
  absences: { orderBy: { date: "asc" } },
  vertretungen: {
    include: { substituteProfile: true, replacedProfile: true },
    orderBy: [
      { date: "asc" },
      { startTime: "asc" },
      { createdAt: "asc" },
      { id: "asc" },
    ],
  },
} satisfies Prisma.ChildInclude;

export async function listChildren(): Promise<ChildWithRelations[]> {
  return prisma.child.findMany({
    include: childInclude,
    orderBy: CHILD_NAME_ORDER,
  });
}

export async function findChildById(id: string) {
  return prisma.child.findUnique({ where: { id }, include: childInclude });
}

// Lightweight existence check (no relations) for callers that only need to
// know a child id is valid before referencing it.
export async function childExists(id: string, db: Db = prisma) {
  const child = await db.child.findUnique({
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
  db: Db = prisma,
) {
  return db.child.create({ data: fields });
}

export async function updateChild(
  id: string,
  fields: ChildFields,
  db: Db = prisma,
) {
  return db.child.update({ where: { id }, data: fields });
}

/** Runs `fn` in one database transaction, see `ChildrenFacade.create`. */
export async function runInChildSaveTransaction<T>(fn: (tx: Db) => Promise<T>) {
  return prisma.$transaction(fn);
}

/**
 * Locks the child's row until the transaction ends (SELECT … FOR UPDATE), by
 * primary key, as every writer that takes the child lock does (lockChildren),
 * and says whether the child exists. A deletion of the child at the same
 * moment, which takes the same row first (lockChildForDeletion), is waited
 * for and then seen: false. Take it first in the transaction.
 */
export async function lockChild(id: string, tx: Db): Promise<boolean> {
  const children = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM child WHERE id = ${id} FOR UPDATE`;
  return children.length > 0;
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
        select: { absences: true },
      },
    },
  });
  if (!child) return null;
  const requests = { OR: [{ matchedChildId: id }, { resolvedChildId: id }] };
  const [
    assignmentBlocks,
    assignmentDays,
    scheduleBlocks,
    scheduleDays,
    vertretungen,
    requestCount,
    openRequestCount,
  ] = await Promise.all([
    db.assignmentPlanBlock.count({ where: { plan: { childId: id } } }),
    db.assignmentDay.count({ where: { childId: id } }),
    db.schedulePlanBlock.count({ where: { plan: { childId: id } } }),
    db.scheduleDay.count({ where: { childId: id } }),
    db.vertretung.count({ where: { childId: id } }),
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
    // The weekly ones, and every date changed on its own.
    assignments: assignmentBlocks + assignmentDays,
    scheduleEntries: scheduleBlocks + scheduleDays,
    sickDays: child._count.absences,
    vertretungen,
    requests: { total: requestCount, open: openRequestCount },
  };
}
