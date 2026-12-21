import "server-only";

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";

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

export async function deleteChildById(id: string) {
  await prisma.child.delete({ where: { id } });
}
