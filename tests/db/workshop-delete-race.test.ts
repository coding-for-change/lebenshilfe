import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { deleteWorkshopAction } from "@/features/workshops/actions";
import { actAs } from "../session";
import {
  createSchoolAssistant,
  createUser,
  createWorkshop,
  dateOnly,
  describeDb,
  resetDatabase,
} from "./helpers";

// M12: deleting a workshop first counts its attendances and then deletes it,
// in two separate steps. An attendance saved in between (another admin saves
// a Schulbegleiter's workshops at that moment) is deleted with the workshop,
// because an attendance is removed together with its workshop (ON DELETE
// CASCADE), and the delete reports success. The Schulbegleiter's training
// record loses the workshop without anyone noticing.
//
// The test saves the attendance right after the check, which is where the
// other request lands in the race. A fix that checks and deletes in one step
// (a transaction that locks the workshop, or a foreign key that refuses the
// delete) must still refuse here.

const race = vi.hoisted(() => ({
  afterCheck: null as null | (() => Promise<void>),
}));

vi.mock("@/features/workshops/services", async (importOriginal) => {
  const services =
    await importOriginal<typeof import("@/features/workshops/services")>();
  return {
    ...services,
    countAttendancesForWorkshop: async (workshopId: string) => {
      const count = await services.countAttendancesForWorkshop(workshopId);
      await race.afterCheck?.();
      return count;
    },
  };
});

describeDb("deleting a workshop while an attendance is saved (M12)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterEach(() => {
    race.afterCheck = null;
  });

  it("does not delete an attendance saved during the delete", async () => {
    const workshop = await createWorkshop({ name: "Erste Hilfe" });
    const { profile } = await createSchoolAssistant();
    race.afterCheck = async () => {
      await prisma.workshopAttendance.create({
        data: {
          workshopId: workshop.id,
          profileId: profile.id,
          attendedOn: dateOnly("2026-11-02"),
        },
      });
    };
    actAs(await createUser(Role.ADMIN));

    const result = await deleteWorkshopAction(workshop.id).catch(
      (error: Error) => error,
    );

    // The attendance and its workshop are both still there, and the admin
    // is told the workshop could not be deleted.
    const attendances = await prisma.workshopAttendance.findMany();
    expect({
      result,
      workshop: await prisma.workshop.count({ where: { id: workshop.id } }),
      attendances: attendances.map((a) => [a.workshopId, a.profileId]),
    }).toEqual({
      result: { ok: false, error: expect.any(String) },
      workshop: 1,
      attendances: [[workshop.id, profile.id]],
    });
  });
});
