import "server-only";

import { prisma, type Db } from "@/lib/prisma";

/**
 * The children one Schulbegleiter may work with in a range — with a
 * Zuweisung (whether it applies in the range is resolved by the caller), or
 * as Vertretung in the range — and those in `alsoChildIds`, with what their read-only
 * Stundenplan needs: name, school + holidays, all Vertretungen and absences
 * in the range. No Art. 9 data (Bescheid, Bemerkung, …).
 */
export async function listChildrenPlanForProfile(
  profileId: string,
  from: Date,
  to: Date,
  alsoChildIds: string[],
) {
  const inRange = { gte: from, lte: to };
  return prisma.child.findMany({
    where: {
      OR: [
        { id: { in: alsoChildIds } },
        { assignmentPlans: { some: { profileId } } },
        { assignmentDays: { some: { profileId, date: inRange } } },
        {
          vertretungen: {
            some: { substituteProfileId: profileId, date: inRange },
          },
        },
      ],
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      school: {
        select: {
          name: true,
          holidayPlan: {
            select: {
              holidays: {
                where: { startDate: { lte: to }, endDate: { gte: from } },
                select: { name: true, startDate: true, endDate: true },
              },
            },
          },
        },
      },
      vertretungen: {
        where: { date: inRange },
        select: {
          id: true,
          date: true,
          startTime: true,
          endTime: true,
          substituteProfileId: true,
          replacedProfileId: true,
        },
      },
      absences: { where: { date: inRange }, select: { date: true } },
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
}

/**
 * The children a Schulbegleiter can be assigned to: name, and whether the
 * school has holidays on the date. Children of a pool have no Zuweisungen;
 * they are listed only with one from before (`profileId`).
 */
export async function listChildrenForPlanning(profileId: string, date: Date) {
  return prisma.child.findMany({
    where: {
      OR: [
        { poolId: null },
        { assignmentPlans: { some: { profileId } } },
        { assignmentDays: { some: { profileId, date } } },
      ],
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      school: {
        select: {
          holidayPlan: {
            select: {
              holidays: {
                where: { startDate: { lte: date }, endDate: { gte: date } },
                select: { id: true },
              },
            },
          },
        },
      },
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
}

/** The holidays of the children's schools that touch a range, per child. */
export async function listSchoolHolidaysOfChildren(
  childIds: string[],
  from: Date,
  to: Date,
) {
  if (childIds.length === 0) return [];
  const rows = await prisma.child.findMany({
    where: { id: { in: childIds } },
    select: {
      id: true,
      school: {
        select: {
          holidayPlan: {
            select: {
              holidays: {
                where: { startDate: { lte: to }, endDate: { gte: from } },
                select: { name: true, startDate: true, endDate: true },
              },
            },
          },
        },
      },
    },
  });
  return rows.flatMap((c) =>
    (c.school?.holidayPlan?.holidays ?? []).map((h) => ({
      childId: c.id,
      ...h,
    })),
  );
}

/**
 * Of each child, its name and whether nothing is planned with it on `date`:
 * it is sick then (an absence), or its school has a holiday. Only that, no
 * note of the absence.
 */
export async function listChildrenOffOnDate(
  ids: string[],
  dateIso: string,
  db: Db = prisma,
) {
  if (ids.length === 0) return [];
  const date = new Date(`${dateIso}T00:00:00.000Z`);
  const rows = await db.child.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      absences: { where: { date }, select: { id: true } },
      school: {
        select: {
          holidayPlan: {
            select: {
              holidays: {
                where: { startDate: { lte: date }, endDate: { gte: date } },
                select: { id: true },
              },
            },
          },
        },
      },
    },
  });
  return rows.map((c) => ({
    id: c.id,
    name: `${c.firstName} ${c.lastName}`,
    off:
      c.absences.length > 0 ||
      (c.school?.holidayPlan?.holidays.length ?? 0) > 0,
  }));
}

/** The names of children, by id. */
export async function listChildNames(ids: string[], db: Db = prisma) {
  const rows = await db.child.findMany({
    where: { id: { in: ids } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(rows.map((c) => [c.id, `${c.firstName} ${c.lastName}`]));
}
