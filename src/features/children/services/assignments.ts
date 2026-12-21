import "server-only";

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";

export type AssignmentWithProfile = Prisma.ChildAssignmentGetPayload<{
  include: { profile: true };
}>;

export async function listAssignmentsForChild(childId: string) {
  return prisma.childAssignment.findMany({
    where: { childId },
    include: { profile: true },
    orderBy: [{ weekday: "asc" }, { startTime: "asc" }],
  });
}

export async function listAssignmentsForUser(userId: string) {
  return prisma.childAssignment.findMany({
    where: { profile: { userId } },
    include: { child: true },
    orderBy: [{ weekday: "asc" }, { startTime: "asc" }],
  });
}

export async function createAssignment(data: {
  childId: string;
  profileId: string;
  weekday: number;
  startTime: string;
  endTime: string;
}) {
  return prisma.childAssignment.create({ data });
}

export async function updateAssignment(
  id: string,
  data: Partial<{
    profileId: string;
    weekday: number;
    startTime: string;
    endTime: string;
  }>,
) {
  return prisma.childAssignment.update({ where: { id }, data });
}

export async function deleteAssignmentById(id: string) {
  await prisma.childAssignment.delete({ where: { id } });
}
