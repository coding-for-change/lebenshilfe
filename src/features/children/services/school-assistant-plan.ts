import "server-only";

import { prisma } from "@/lib/prisma";

/**
 * The children one Schulbegleiter works with in a range — by Zuweisung, or as
 * Vertretung in the range — with what their read-only Stundenplan needs:
 * name, school + holidays, this profile's Zuweisungen, all Vertretungen and
 * absences in the range. No Art. 9 data (Bescheid, Bemerkung, …).
 */
export async function listChildrenPlanForProfile(
  profileId: string,
  from: Date,
  to: Date,
) {
  const inRange = { gte: from, lte: to };
  return prisma.child.findMany({
    where: {
      OR: [
        { assignments: { some: { profileId } } },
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
      assignments: {
        where: { profileId },
        select: { weekday: true, startTime: true, endTime: true },
      },
      vertretungen: {
        where: { date: inRange },
        select: {
          date: true,
          startTime: true,
          endTime: true,
          substituteProfileId: true,
        },
      },
      absences: { where: { date: inRange }, select: { date: true } },
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
}
