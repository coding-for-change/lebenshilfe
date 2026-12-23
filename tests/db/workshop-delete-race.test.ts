import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma, type Db } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { deleteWorkshopAction } from "@/features/workshops/actions";
import {
  createSchoolAssistantAction,
  updateSchoolAssistantAction,
} from "@/features/school-assistants/actions";
import { actAs, type TestUser } from "../session";
import {
  createSchoolAssistant,
  createUser,
  createWorkshop,
  dateOnly,
  describeDb,
  resetDatabase,
  whileHeld,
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

const STILL_ATTENDED =
  "Workshop kann nicht gelöscht werden, da Teilnahmen existieren.";
const WORKSHOP_NOT_FOUND = "Workshop nicht gefunden.";
const WORKSHOP_GONE =
  "Ein ausgewählter Workshop wurde nicht gefunden. Bitte die Ansicht neu laden.";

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
      result: { ok: false, error: STILL_ATTENDED },
      workshop: 1,
      attendances: [[workshop.id, profile.id]],
    });
  });
});

// The same race with two connections, in both orders, and a second delete
// of the same workshop: one side holds its locks until the other waits for
// them, then commits (whileHeld() in helpers.ts). So the other side runs
// into a write at the same moment, not into one that was done before it
// started (school-assistants.test.ts, workshops.test.ts).
describeDb(
  "a workshop deleted at the same moment as a save or another delete (#445, #449)",
  () => {
    let admin: TestUser;

    beforeEach(async () => {
      await resetDatabase();
      admin = await createUser(Role.ADMIN);
    });

    afterEach(() => {
      actAs(null);
    });

    /** Holds the workshop's row and deletes it, as the workshop delete does. */
    const deleteHeld = (workshopId: string) => async (tx: Db) => {
      await tx.$queryRaw`SELECT id FROM workshop WHERE id = ${workshopId} FOR UPDATE`;
      await tx.workshop.delete({ where: { id: workshopId } });
    };

    // The delete comes first. The save locks the chosen workshops for reading
    // (lockWorkshopsAndListUnknown, SELECT … FOR SHARE), so it waits for the
    // delete and then finds the workshop gone. Reading without the lock, it
    // would see the workshop as it was before the delete, write the
    // attendance and fail on the foreign key, with the generic error.
    it.each([
      {
        what: "a new Schulbegleiter",
        save: (_profileId: string, workshopId: string) =>
          createSchoolAssistantAction({
            name: "Erika Beispiel",
            email: "erika.beispiel@example.test",
            leosOne: false,
            outlook: false,
            weeklyHours: null,
            zvNeuNachBescheid: false,
            zvNeuNote: null,
            introductionDay: null,
            workshops: [{ workshopId, attendedOn: "2026-11-02" }],
          }),
      },
      {
        what: "a changed Schulbegleiter",
        save: (profileId: string, workshopId: string) =>
          updateSchoolAssistantAction(profileId, {
            workshops: [{ workshopId, attendedOn: "2026-11-02" }],
          }),
      },
    ])(
      "$what saved with a workshop deleted at that moment waits, then says it is gone",
      async ({ save }) => {
        const workshop = await createWorkshop({ name: "Erste Hilfe" });
        const { profile } = await createSchoolAssistant();
        actAs(admin);

        const { outcome, result } = await whileHeld(
          deleteHeld(workshop.id),
          () => save(profile.id, workshop.id).catch((error: Error) => error),
        );

        expect(outcome).toBe("waiting");
        expect(result).toEqual({ ok: false, error: WORKSHOP_GONE });
        expect(await prisma.workshopAttendance.count()).toBe(0);
        expect(
          await prisma.schoolAssistantProfile.count({
            where: { email: "erika.beispiel@example.test" },
          }),
        ).toBe(0);
      },
    );

    // The save comes first: it holds the workshop for reading, as
    // lockWorkshopsAndListUnknown does, and writes the attendance. The delete
    // counted no attendance, because the save had not committed yet. It waits
    // for the save's lock, and then the database refuses it (ON DELETE
    // RESTRICT), so the attendance stays.
    it("a workshop delete waits for a Schulbegleiter saved with it at that moment, then is refused", async () => {
      const workshop = await createWorkshop({ name: "Erste Hilfe" });
      const { profile } = await createSchoolAssistant();
      actAs(admin);

      const { outcome, result } = await whileHeld(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM workshop WHERE id IN (${workshop.id}) FOR SHARE`;
          await tx.workshopAttendance.create({
            data: {
              workshopId: workshop.id,
              profileId: profile.id,
              attendedOn: dateOnly("2026-11-02"),
            },
          });
        },
        () => deleteWorkshopAction(workshop.id).catch((error: Error) => error),
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error: STILL_ATTENDED });
      expect(await prisma.workshop.count({ where: { id: workshop.id } })).toBe(
        1,
      );
      expect(
        (await prisma.workshopAttendance.findMany()).map((a) => [
          a.workshopId,
          a.profileId,
        ]),
      ).toEqual([[workshop.id, profile.id]]);
    });

    // Two admins, or two tabs, delete the same workshop at the same moment.
    // The delete locks the workshop (findWorkshopForUpdate, SELECT … FOR
    // UPDATE) before it looks for it, so the second one waits for the first
    // and then finds it gone. Reading without the lock, it would see the
    // workshop as it was before, delete nothing and report success.
    it("a second delete of the workshop at that moment waits, then says it is gone", async () => {
      const workshop = await createWorkshop({ name: "Erste Hilfe" });
      actAs(admin);

      const { outcome, result } = await whileHeld(deleteHeld(workshop.id), () =>
        deleteWorkshopAction(workshop.id).catch((error: Error) => error),
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error: WORKSHOP_NOT_FOUND });
      expect(await prisma.workshop.count()).toBe(0);
    });
  },
);
