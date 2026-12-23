import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  createAssignmentAction,
  createScheduleAction,
  createVertretungAction,
  deleteAbsenceAction,
  deleteAssignmentAction,
  deleteScheduleAction,
  deleteVertretungAction,
  saveAbsenceAction,
  updateAssignmentAction,
  updateScheduleAction,
  updateVertretungAction,
} from "@/features/children/actions";
import { ChildrenFacade } from "@/features/children/facade";
import type {
  AssignmentInput,
  ScheduleInput,
  UpdateAssignmentInput,
  UpdateScheduleInput,
  VertretungInput,
} from "@/features/children/schemas";
import { actAs, type TestUser } from "../session";
import {
  assign,
  createAbsence,
  createChild,
  createSchedule,
  createSchoolAssistant,
  createUser,
  createVertretung,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";
import { TIME_ZONES, describeAdminOnly } from "./fixtures/children-admin";
import { runInTimeZone } from "../time-zone";

// A child's plan (L7), kept by admins and the Hauptadmin:
// - Zuweisungen (assignments): who accompanies the child on which weekday
//   (Mon = 0 … Sun = 6). They decide who may book work for the child.
// - the Stundenplan (Schedule): when the child is at school on each weekday;
// - sick days entered by an admin;
// - Vertretungen: a substitute covers the child on one date. A Vertretung
//   copies the Stundenplan blocks of that weekday, and a Stundenplan change
//   is copied into the Vertretungen of that weekday.
//
// Not here:
// - the Schulbegleiter's own sick reports (L5), and a second sick day for
//   the same child and date, which is refused (#416): both in
//   child-view-sick-reports.test.ts;
// - undoing a Vertretung the Schulbegleiter entered themselves (#387);
// - which Vertretungen a Stundenplan change rewrites, and that it commits
//   with the change (#432): children-stundenplan-vertretungen.test.ts;
// - duplicate Vertretungen: a known bug, its test ships with the fix;
// - audit records: none of these actions writes one yet (AU1, #81);
// - who entered an admin's sick day: whether the admin is recorded is open
//   (#81), so the tests leave `createdByUserId` alone.

const MONDAY = "2026-11-02";
const TUESDAY = "2026-11-03";
const WEDNESDAY = "2026-11-04";
const NEXT_MONDAY = "2026-11-09";

const NOT_ASSIGNED = "Ein Kind ist diesem Konto nicht zugewiesen.";
const INVALID_TIME = "Ungültige Uhrzeit (HH:MM).";
const END_NOT_AFTER_START = "Ende muss nach Start liegen.";
const WEEKDAY_STAYS =
  "Der Wochentag lässt sich nicht ändern. Bitte den Eintrag löschen und am neuen Tag neu anlegen.";

/** Whether userId may book work for the child on the date. */
async function mayBook(userId: string, childId: string, date: string) {
  return ChildrenFacade.assertChildrenAccessForUser(
    userId,
    [childId],
    dateOnly(date),
  ).then(
    () => true,
    (error: Error) => {
      expect(error.message).toBe(NOT_ASSIGNED);
      return false;
    },
  );
}

/** The Vertretung blocks of a child on a date, as [substitute, start, end]. */
async function vertretungBlocks(childId: string, date: string) {
  const rows = await prisma.childVertretung.findMany({
    where: { childId, date: dateOnly(date) },
    orderBy: [{ startTime: "asc" }, { substituteProfileId: "asc" }],
  });
  return rows.map((r) => [r.substituteProfileId, r.startTime, r.endTime]);
}

/**
 * A child at school on Monday 08:00-12:00, accompanied by its Schulbegleiter
 * then, with a sick day on Tuesday 3 November and a Vertretung by `substitute`
 * on Monday 9 November. `other` is a second Schulbegleiter.
 */
async function planFixture() {
  const { user: schoolAssistant, profile } = await createSchoolAssistant();
  const substitute = await createSchoolAssistant();
  const other = await createSchoolAssistant();
  const child = await createChild();
  const assignment = await assign(child.id, profile.id, 0);
  const schedule = await createSchedule(child.id);
  const absence = await createAbsence(child.id, { date: TUESDAY });
  await createVertretung(child.id, substitute.profile.id, {
    date: NEXT_MONDAY,
  });
  return {
    schoolAssistant,
    profile,
    substitute,
    other,
    child,
    assignment,
    schedule,
    absence,
  };
}

type PlanFixture = Awaited<ReturnType<typeof planFixture>>;

describeDb("children: plan", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  describeAdminOnly<PlanFixture>(planFixture, (f) => f.schoolAssistant, [
    {
      name: "createAssignmentAction",
      call: (f) =>
        createAssignmentAction({
          childId: f.child.id,
          profileId: f.other.profile.id,
          weekday: 2,
          startTime: "08:00",
          endTime: "12:00",
        } as AssignmentInput),
      outcome: async (f) => {
        expect(
          await prisma.childAssignment.findMany({
            where: { profileId: f.other.profile.id },
            select: { childId: true, weekday: true },
          }),
        ).toEqual([{ childId: f.child.id, weekday: 2 }]);
      },
    },
    {
      name: "updateAssignmentAction",
      call: (f) =>
        updateAssignmentAction(f.assignment.id, {
          weekday: 0,
          startTime: "09:00",
          endTime: "13:00",
        }),
      outcome: async (f) => {
        expect(
          await prisma.childAssignment.findUniqueOrThrow({
            where: { id: f.assignment.id },
          }),
        ).toMatchObject({ weekday: 0, startTime: "09:00", endTime: "13:00" });
      },
    },
    {
      name: "deleteAssignmentAction",
      call: (f) => deleteAssignmentAction(f.assignment.id),
      outcome: async (f) => {
        expect(
          await prisma.childAssignment.count({
            where: { childId: f.child.id },
          }),
        ).toBe(0);
      },
    },
    {
      name: "createScheduleAction",
      call: (f) =>
        createScheduleAction({
          childId: f.child.id,
          weekday: 2,
          startTime: "08:00",
          endTime: "13:00",
        }),
      outcome: async (f) => {
        expect(
          await prisma.schedule.findMany({
            where: { childId: f.child.id, weekday: 2 },
            select: { startTime: true, endTime: true },
          }),
        ).toEqual([{ startTime: "08:00", endTime: "13:00" }]);
      },
    },
    {
      name: "updateScheduleAction",
      call: (f) =>
        updateScheduleAction(f.schedule.id, {
          weekday: 0,
          startTime: "08:30",
          endTime: "12:30",
        }),
      outcome: async (f) => {
        expect(
          await prisma.schedule.findUniqueOrThrow({
            where: { id: f.schedule.id },
          }),
        ).toMatchObject({ weekday: 0, startTime: "08:30", endTime: "12:30" });
      },
    },
    {
      name: "deleteScheduleAction",
      call: (f) => deleteScheduleAction(f.schedule.id),
      outcome: async (f) => {
        expect(
          await prisma.schedule.count({ where: { childId: f.child.id } }),
        ).toBe(0);
      },
    },
    {
      name: "saveAbsenceAction",
      call: (f) =>
        saveAbsenceAction({
          childId: f.child.id,
          date: WEDNESDAY,
          note: "Eltern haben angerufen",
        }),
      outcome: async (f) => {
        expect(
          await prisma.childAbsence.findUniqueOrThrow({
            where: {
              childId_date: { childId: f.child.id, date: dateOnly(WEDNESDAY) },
            },
          }),
        ).toMatchObject({ note: "Eltern haben angerufen" });
      },
    },
    {
      name: "deleteAbsenceAction",
      call: (f) => deleteAbsenceAction(f.absence.id),
      outcome: async (f) => {
        expect(
          await prisma.childAbsence.count({ where: { childId: f.child.id } }),
        ).toBe(0);
      },
    },
    {
      name: "createVertretungAction",
      call: (f) =>
        createVertretungAction({
          childId: f.child.id,
          substituteProfileId: f.other.profile.id,
          date: "2026-11-16",
        }),
      outcome: async (f) => {
        expect(await vertretungBlocks(f.child.id, "2026-11-16")).toEqual([
          [f.other.profile.id, "08:00", "12:00"],
        ]);
      },
    },
    {
      name: "updateVertretungAction",
      call: (f) =>
        updateVertretungAction(f.child.id, NEXT_MONDAY, {
          substituteProfileId: f.other.profile.id,
        }),
      outcome: async (f) => {
        expect(await vertretungBlocks(f.child.id, NEXT_MONDAY)).toEqual([
          [f.other.profile.id, "08:00", "12:00"],
        ]);
      },
    },
    {
      name: "deleteVertretungAction",
      call: (f) => deleteVertretungAction(f.child.id, NEXT_MONDAY),
      outcome: async (f) => {
        expect(await vertretungBlocks(f.child.id, NEXT_MONDAY)).toEqual([]);
      },
    },
  ]);

  describe("assignments", () => {
    it("lets a Schulbegleiter book for the child on the assigned weekday, and no longer once the block is deleted", async () => {
      const { child, other } = await planFixture();
      actAs(admin);
      expect(await mayBook(other.user.id, child.id, WEDNESDAY)).toBe(false);

      const { assignment } = ok(
        await createAssignmentAction({
          childId: child.id,
          profileId: other.profile.id,
          weekday: 2,
          startTime: "10:00",
          endTime: "12:00",
        } as AssignmentInput),
      );

      expect(
        await prisma.childAssignment.findUniqueOrThrow({
          where: { id: assignment.id },
        }),
      ).toMatchObject({
        childId: child.id,
        profileId: other.profile.id,
        weekday: 2,
        startTime: "10:00",
        endTime: "12:00",
      });
      expect(await mayBook(other.user.id, child.id, WEDNESDAY)).toBe(true);
      // Only on that weekday.
      expect(await mayBook(other.user.id, child.id, TUESDAY)).toBe(false);

      ok(await deleteAssignmentAction(assignment.id));

      expect(await mayBook(other.user.id, child.id, WEDNESDAY)).toBe(false);
    });

    it("keeps no Tandem flag: the migrated table has only the block's columns (#453)", async () => {
      const columns = await prisma.$queryRaw<{ name: string }[]>`
        SELECT COLUMN_NAME AS name
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'child_assignment'`;

      expect(columns.map((c) => c.name).sort()).toEqual([
        "childId",
        "createdAt",
        "endTime",
        "id",
        "profileId",
        "startTime",
        "weekday",
      ]);
    });

    it("changes the times of one block only", async () => {
      const { child, profile, assignment } = await planFixture();
      const wednesday = await assign(child.id, profile.id, 2);
      actAs(admin);

      ok(
        await updateAssignmentAction(assignment.id, {
          startTime: "07:45",
          endTime: "11:15",
        }),
      );

      expect(
        await prisma.childAssignment.findUniqueOrThrow({
          where: { id: assignment.id },
        }),
      ).toMatchObject({
        weekday: 0,
        startTime: "07:45",
        endTime: "11:15",
      });
      expect(
        await prisma.childAssignment.findUniqueOrThrow({
          where: { id: wednesday.id },
        }),
      ).toMatchObject({
        weekday: 2,
        startTime: "08:00",
        endTime: "12:00",
      });
    });

    it.each<[string, Partial<AssignmentInput>]>([
      ["weekday 7", { weekday: 7 }],
      ["weekday -1", { weekday: -1 }],
      ["a weekday that is not whole", { weekday: 1.5 }],
      ["a start time without two-digit hours", { startTime: "8:00" }],
      ["an end time that is not a time", { endTime: "12 Uhr" }],
      ["no Schulbegleiter", { profileId: "" }],
    ])(
      "refuses to create a block with %s, and stores nothing",
      async (_why, change) => {
        const { child, other } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await createAssignmentAction({
          childId: child.id,
          profileId: other.profile.id,
          weekday: 2,
          startTime: "08:00",
          endTime: "12:00",
          ...change,
        } as AssignmentInput);

        expect(result.ok).toBe(false);
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    // A block ends after it starts, as an entry does (#580). Before, a
    // Zuweisung from 22:00 to 02:00 was stored.
    it.each([
      ["that ends before it starts", "22:00", "02:00"],
      ["that ends when it starts", "08:00", "08:00"],
    ])(
      "refuses to create a block %s, says so, and stores nothing",
      async (_why, startTime, endTime) => {
        const { child, other } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await createAssignmentAction({
          childId: child.id,
          profileId: other.profile.id,
          weekday: 2,
          startTime,
          endTime,
        });

        expect(result).toEqual({ ok: false, error: END_NOT_AFTER_START });
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    // A change is checked like a new block (#580): a drag or a resize in the
    // calendar sends the block's weekday and the new times. Before, the
    // change was saved as sent: weekday 9, "25:00", a block from 13:00 to
    // 12:00. The block the change leaves (the stored times with the changed
    // ones) must end after it starts.
    it.each<[string, UpdateAssignmentInput, string | null]>([
      ["weekday 7", { weekday: 7 }, null],
      ["weekday -1", { weekday: -1 }, null],
      ["an end time that doesn't exist", { endTime: "25:00" }, INVALID_TIME],
      ["a start time that is not a time", { startTime: "abc" }, INVALID_TIME],
      [
        "a start after the stored end (08:00-12:00)",
        { startTime: "13:00" },
        END_NOT_AFTER_START,
      ],
      [
        "an end before the stored start (08:00-12:00)",
        { endTime: "07:00" },
        END_NOT_AFTER_START,
      ],
      [
        "new times that end before they start",
        { startTime: "22:00", endTime: "02:00" },
        END_NOT_AFTER_START,
      ],
      ["no Schulbegleiter", { profileId: "" }, null],
    ])(
      "refuses to change a block to %s, and changes nothing",
      async (_why, change, message) => {
        const { assignment } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await updateAssignmentAction(assignment.id, change);

        expect(result.ok).toBe(false);
        if (message !== null)
          expect(result).toEqual({ ok: false, error: message });
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("changes only the end, when it stays after the stored start", async () => {
      const { assignment } = await planFixture();
      actAs(admin);

      ok(await updateAssignmentAction(assignment.id, { endTime: "13:30" }));

      expect(
        await prisma.childAssignment.findUniqueOrThrow({
          where: { id: assignment.id },
        }),
      ).toMatchObject({ weekday: 0, startTime: "08:00", endTime: "13:30" });
    });

    // A saved Zuweisung keeps its weekday: no screen changes a saved
    // Zuweisung, and an admin moves a block by deleting it and creating it on
    // the other day. Before, the change moved the block. Another weekday is
    // refused before the times are checked: new times can't make a move
    // possible, so the admin learns that first.
    it.each<[string, (f: PlanFixture) => UpdateAssignmentInput]>([
      ["another weekday", () => ({ weekday: 1 })],
      [
        "another weekday with new times",
        () => ({ weekday: 3, startTime: "09:00", endTime: "13:00" }),
      ],
      [
        "another weekday and another Schulbegleiter",
        (f) => ({ weekday: 1, profileId: f.other.profile.id }),
      ],
      [
        "another weekday with times that end before they start",
        () => ({ weekday: 1, startTime: "08:00", endTime: "07:00" }),
      ],
    ])(
      "refuses to move a block to %s, says so, and changes nothing",
      async (_why, change) => {
        const f = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await updateAssignmentAction(f.assignment.id, change(f));

        expect(result).toEqual({ ok: false, error: WEEKDAY_STAYS });
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    // What the calendar sends: the block's own weekday with the new times.
    it("saves new times sent with the block's own weekday", async () => {
      const { child, profile } = await planFixture();
      const wednesday = await assign(child.id, profile.id, 2);
      actAs(admin);

      ok(
        await updateAssignmentAction(wednesday.id, {
          weekday: 2,
          startTime: "09:15",
          endTime: "12:45",
        }),
      );

      expect(
        await prisma.childAssignment.findUniqueOrThrow({
          where: { id: wednesday.id },
        }),
      ).toMatchObject({ weekday: 2, startTime: "09:15", endTime: "12:45" });
    });

    // A Zuweisung belongs to its child: a change can't move it to another
    // one. Before, a childId sent with the change was saved.
    it("keeps the block with its child when a change names another child", async () => {
      const { assignment } = await planFixture();
      const otherChild = await createChild();
      actAs(admin);

      ok(
        await updateAssignmentAction(assignment.id, {
          childId: otherChild.id,
          startTime: "09:00",
        } as UpdateAssignmentInput),
      );

      expect(
        await prisma.childAssignment.findUniqueOrThrow({
          where: { id: assignment.id },
        }),
      ).toMatchObject({ childId: assignment.childId, startTime: "09:00" });
    });
  });

  describe("Stundenplan", () => {
    it("adds and removes a block of one weekday, and leaves the other blocks alone", async () => {
      const { child, schedule } = await planFixture();
      const other = await createChild();
      const otherSchedule = await createSchedule(other.id);
      actAs(admin);

      const { schedule: friday } = ok(
        await createScheduleAction({
          childId: child.id,
          weekday: 4,
          startTime: "08:00",
          endTime: "11:30",
        }),
      );
      ok(
        await updateScheduleAction(friday.id, {
          startTime: "08:15",
          endTime: "11:45",
        }),
      );

      expect(
        await prisma.schedule.findMany({
          where: { childId: child.id },
          orderBy: { weekday: "asc" },
          select: { id: true, weekday: true, startTime: true, endTime: true },
        }),
      ).toEqual([
        { id: schedule.id, weekday: 0, startTime: "08:00", endTime: "12:00" },
        { id: friday.id, weekday: 4, startTime: "08:15", endTime: "11:45" },
      ]);

      ok(await deleteScheduleAction(friday.id));

      expect(
        (await prisma.schedule.findMany({ where: { childId: child.id } })).map(
          (s) => s.id,
        ),
      ).toEqual([schedule.id]);
      expect(
        (await prisma.schedule.findMany({ where: { childId: other.id } })).map(
          (s) => s.id,
        ),
      ).toEqual([otherSchedule.id]);
    });

    it.each<[string, Partial<ScheduleInput>]>([
      ["weekday 7", { weekday: 7 }],
      ["a start time that is not HH:MM", { startTime: "800" }],
      ["no child", { childId: "" }],
    ])(
      "refuses to create a block with %s, and stores nothing",
      async (_why, change) => {
        const { child } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await createScheduleAction({
          childId: child.id,
          weekday: 2,
          startTime: "08:00",
          endTime: "12:00",
          ...change,
        });

        expect(result.ok).toBe(false);
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    // A block ends after it starts (#580). Before, a Stundenplan block from
    // 22:00 to 02:00 was stored, and copied into the upcoming Vertretungen.
    it.each([
      ["that ends before it starts", "22:00", "02:00"],
      ["that ends when it starts", "08:00", "08:00"],
    ])(
      "refuses to create a block %s, says so, and stores nothing",
      async (_why, startTime, endTime) => {
        const { child } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await createScheduleAction({
          childId: child.id,
          weekday: 0,
          startTime,
          endTime,
        });

        expect(result).toEqual({ ok: false, error: END_NOT_AFTER_START });
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    // A change is checked like a new block (#580): a drag, a resize or the
    // phone's edit dialog sends the block's weekday and the new times.
    // Before, the change was saved as sent, and copied into the upcoming
    // Vertretungen: weekday 9, "25:00", a block from 13:00 to 12:00. The
    // block the change leaves (the stored times with the changed ones) must
    // end after it starts. Nothing changes, the Vertretung on Monday 9
    // November included.
    it.each<[string, UpdateScheduleInput, string | null]>([
      ["weekday 7", { weekday: 7 }, null],
      ["a weekday that is not whole", { weekday: 0.5 }, null],
      ["an end time that doesn't exist", { endTime: "25:00" }, INVALID_TIME],
      ["a start time that is not a time", { startTime: "abc" }, INVALID_TIME],
      [
        "a start after the stored end (08:00-12:00)",
        { startTime: "13:00" },
        END_NOT_AFTER_START,
      ],
      [
        "an end at the stored start (08:00-12:00)",
        { endTime: "08:00" },
        END_NOT_AFTER_START,
      ],
      [
        "new times that end before they start",
        { startTime: "22:00", endTime: "02:00" },
        END_NOT_AFTER_START,
      ],
    ])(
      "refuses to change a block to %s, and changes nothing",
      async (_why, change, message) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-11-04T11:00:00.000Z"));
        const { schedule } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await updateScheduleAction(schedule.id, change);

        expect(result.ok).toBe(false);
        if (message !== null)
          expect(result).toEqual({ ok: false, error: message });
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("changes only the start, when it stays before the stored end", async () => {
      const { schedule } = await planFixture();
      actAs(admin);

      ok(await updateScheduleAction(schedule.id, { startTime: "07:30" }));

      expect(
        await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } }),
      ).toMatchObject({ weekday: 0, startTime: "07:30", endTime: "12:00" });
    });

    // A saved block keeps its weekday: the calendar never changes it (a drag
    // stays in its day, the phone edits a block of the day shown), and an
    // admin moves a block by deleting it and creating it on the other day.
    // Before, the change moved the block, and rewrote the upcoming
    // Vertretungen of both weekdays. Nothing changes, the Vertretung on
    // Monday 9 November included. Another weekday is refused before the
    // times are checked: new times can't make a move possible, so the admin
    // learns that first.
    it.each<[string, UpdateScheduleInput]>([
      ["another weekday", { weekday: 1 }],
      [
        "another weekday with new times",
        { weekday: 3, startTime: "09:00", endTime: "13:00" },
      ],
      [
        "another weekday with times that end before they start",
        { weekday: 1, startTime: "08:00", endTime: "07:00" },
      ],
    ])(
      "refuses to move a block to %s, says so, and changes nothing",
      async (_why, change) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-11-04T11:00:00.000Z"));
        const { schedule } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await updateScheduleAction(schedule.id, change);

        expect(result).toEqual({ ok: false, error: WEEKDAY_STAYS });
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    // What the calendar sends: the block's own weekday with the new times.
    it("saves new times sent with the block's own weekday", async () => {
      const { child } = await planFixture();
      const friday = await createSchedule(child.id, {
        weekday: 4,
        startTime: "08:00",
        endTime: "11:30",
      });
      actAs(admin);

      ok(
        await updateScheduleAction(friday.id, {
          weekday: 4,
          startTime: "08:30",
          endTime: "12:00",
        }),
      );

      expect(
        await prisma.schedule.findUniqueOrThrow({ where: { id: friday.id } }),
      ).toMatchObject({ weekday: 4, startTime: "08:30", endTime: "12:00" });
    });

    // A block belongs to its child: a change can't move it to another one.
    // Before, a childId sent with the change was saved.
    it("keeps the block with its child when a change names another child", async () => {
      const { schedule } = await planFixture();
      const otherChild = await createChild();
      actAs(admin);

      ok(
        await updateScheduleAction(schedule.id, {
          childId: otherChild.id,
          startTime: "09:00",
        } as UpdateScheduleInput),
      );

      expect(
        await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } }),
      ).toMatchObject({ childId: schedule.childId, startTime: "09:00" });
    });

    // A Stundenplan change is copied into the upcoming Vertretungen of that
    // weekday, so a substitute works the child's new hours. Here "today" is
    // Wednesday 18 November; the Vertretungen are on the Mondays after it.
    // Past Vertretungen, two substitutes on one date and a weekday without a
    // block left: children-stundenplan-vertretungen.test.ts (#432).
    describe.each(TIME_ZONES)(
      "copied into the upcoming Vertretungen, with the process set to %s",
      (timeZone) => {
        runInTimeZone(timeZone);

        const MONDAY_23 = "2026-11-23";
        const MONDAY_30 = "2026-11-30";
        const TUESDAY_24 = "2026-11-24";
        const MONDAY_DEC_7 = "2026-12-07";

        /**
         * The plan fixture with upcoming Vertretungen on two Mondays and a
         * Tuesday, and a neighbouring child with Monday Vertretungen of its own.
         */
        async function upcomingFixture() {
          vi.useFakeTimers({ toFake: ["Date"] });
          vi.setSystemTime(new Date("2026-11-18T11:00:00.000Z"));
          const f = await planFixture();
          const sub = f.substitute.profile.id;
          await createVertretung(f.child.id, sub, { date: MONDAY_23 });
          await createVertretung(f.child.id, sub, { date: MONDAY_30 });
          await createSchedule(f.child.id, {
            weekday: 1,
            startTime: "08:00",
            endTime: "13:00",
          });
          await createVertretung(f.child.id, sub, {
            date: TUESDAY_24,
            startTime: "08:00",
            endTime: "13:00",
          });
          // Another child on the same Monday, same substitute, and on a Monday
          // the child has no Vertretung, with another substitute.
          const neighbour = await createChild();
          await createSchedule(neighbour.id);
          await createVertretung(neighbour.id, sub, { date: MONDAY_23 });
          await createVertretung(neighbour.id, f.other.profile.id, {
            date: MONDAY_DEC_7,
          });
          return { ...f, sub, neighbour };
        }

        it("adds a new Monday block to every upcoming Monday Vertretung, and nothing else", async () => {
          const { child, sub, neighbour, other } = await upcomingFixture();
          actAs(admin);

          ok(
            await createScheduleAction({
              childId: child.id,
              weekday: 0,
              startTime: "13:00",
              endTime: "15:00",
            }),
          );

          for (const date of [MONDAY_23, MONDAY_30]) {
            expect(await vertretungBlocks(child.id, date)).toEqual([
              [sub, "08:00", "12:00"],
              [sub, "13:00", "15:00"],
            ]);
          }
          expect(await vertretungBlocks(child.id, TUESDAY_24)).toEqual([
            [sub, "08:00", "13:00"],
          ]);
          expect(await vertretungBlocks(neighbour.id, MONDAY_23)).toEqual([
            [sub, "08:00", "12:00"],
          ]);
          // The neighbour's Vertretungen are not copied into the child's plan.
          expect(await vertretungBlocks(child.id, MONDAY_DEC_7)).toEqual([]);
          expect(await vertretungBlocks(neighbour.id, MONDAY_DEC_7)).toEqual([
            [other.profile.id, "08:00", "12:00"],
          ]);
        });

        it("moves the times of an upcoming Monday Vertretung with its Monday block", async () => {
          const { child, schedule, sub } = await upcomingFixture();
          actAs(admin);

          ok(
            await updateScheduleAction(schedule.id, {
              weekday: 0,
              startTime: "09:00",
              endTime: "13:30",
            }),
          );

          for (const date of [MONDAY_23, MONDAY_30]) {
            expect(await vertretungBlocks(child.id, date)).toEqual([
              [sub, "09:00", "13:30"],
            ]);
          }
          expect(await vertretungBlocks(child.id, TUESDAY_24)).toEqual([
            [sub, "08:00", "13:00"],
          ]);
        });

        it("takes a deleted block out of an upcoming Vertretung that keeps another block", async () => {
          const { child, schedule, sub } = await upcomingFixture();
          await createSchedule(child.id, {
            weekday: 0,
            startTime: "13:00",
            endTime: "15:00",
          });
          await createVertretung(child.id, sub, {
            date: MONDAY_23,
            startTime: "13:00",
            endTime: "15:00",
          });
          actAs(admin);

          ok(await deleteScheduleAction(schedule.id));

          expect(await vertretungBlocks(child.id, MONDAY_23)).toEqual([
            [sub, "13:00", "15:00"],
          ]);
          expect(await vertretungBlocks(child.id, MONDAY_30)).toEqual([
            [sub, "13:00", "15:00"],
          ]);
        });

        it("leaves the Vertretungen alone when a weekday without one changes", async () => {
          const { child } = await upcomingFixture();
          actAs(admin);
          const vertretungen = () =>
            prisma.childVertretung.findMany({ orderBy: { id: "asc" } });
          const before = await vertretungen();

          ok(
            await createScheduleAction({
              childId: child.id,
              weekday: 3,
              startTime: "08:00",
              endTime: "12:00",
            }),
          );

          expect(await vertretungen()).toEqual(before);
        });
      },
    );
  });

  describe("sick days", () => {
    it("records a sick day, an empty note as none, and deletes only that day", async () => {
      const { child, absence } = await planFixture();
      actAs(admin);

      ok(await saveAbsenceAction({ childId: child.id, date: WEDNESDAY }));
      ok(
        await saveAbsenceAction({
          childId: child.id,
          date: "2026-11-05",
          note: "",
        }),
      );
      ok(
        await saveAbsenceAction({
          childId: child.id,
          date: "2026-11-06",
          note: "Fieber",
        }),
      );

      const stored = await prisma.childAbsence.findMany({
        where: { childId: child.id },
        orderBy: { date: "asc" },
      });
      expect(
        stored.map((a) => [a.date.toISOString().slice(0, 10), a.note]),
      ).toEqual([
        [TUESDAY, null],
        [WEDNESDAY, null],
        ["2026-11-05", null],
        ["2026-11-06", "Fieber"],
      ]);

      ok(await deleteAbsenceAction(absence.id));

      expect(
        await prisma.childAbsence.count({ where: { childId: child.id } }),
      ).toBe(3);
      expect(
        await prisma.childAbsence.count({ where: { id: absence.id } }),
      ).toBe(0);
    });

    it.each([
      ["a date that is not YYYY-MM-DD", { date: "4.11.2026" }],
      ["no child", { childId: "" }],
      ["a note longer than 2000 characters", { note: "N".repeat(2001) }],
    ])(
      "refuses a sick day with %s, and stores nothing",
      async (_why, change) => {
        const { child } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await saveAbsenceAction({
          childId: child.id,
          date: WEDNESDAY,
          ...change,
        });

        expect(result.ok).toBe(false);
        expect(await databaseSnapshot()).toEqual(before);
      },
    );
  });

  describe("Vertretungen", () => {
    describe.each(TIME_ZONES)("with the process set to %s", (timeZone) => {
      runInTimeZone(timeZone);

      it("copies every Stundenplan block of the date's weekday, and lets the substitute book on that date only", async () => {
        const { child, other } = await planFixture();
        await createSchedule(child.id, {
          weekday: 0,
          startTime: "13:00",
          endTime: "15:00",
        });
        await createSchedule(child.id, {
          weekday: 1,
          startTime: "07:30",
          endTime: "11:00",
        });
        actAs(admin);

        ok(
          await createVertretungAction({
            childId: child.id,
            substituteProfileId: other.profile.id,
            date: "2026-11-16",
          }),
        );

        expect(await vertretungBlocks(child.id, "2026-11-16")).toEqual([
          [other.profile.id, "08:00", "12:00"],
          [other.profile.id, "13:00", "15:00"],
        ]);
        expect(await mayBook(other.user.id, child.id, "2026-11-16")).toBe(true);
        expect(await mayBook(other.user.id, child.id, "2026-11-23")).toBe(
          false,
        );
        expect(await mayBook(other.user.id, child.id, "2026-11-17")).toBe(
          false,
        );
      });

      it("reads the weekday of the date itself, Sunday included", async () => {
        const { child, other } = await planFixture();
        await createSchedule(child.id, {
          weekday: 6,
          startTime: "10:00",
          endTime: "11:00",
        });
        actAs(admin);

        ok(
          await createVertretungAction({
            childId: child.id,
            substituteProfileId: other.profile.id,
            date: "2026-11-08",
          }),
        );
        ok(
          await createVertretungAction({
            childId: child.id,
            substituteProfileId: other.profile.id,
            date: "2026-11-16",
          }),
        );

        expect(await vertretungBlocks(child.id, "2026-11-08")).toEqual([
          [other.profile.id, "10:00", "11:00"],
        ]);
        expect(await vertretungBlocks(child.id, "2026-11-16")).toEqual([
          [other.profile.id, "08:00", "12:00"],
        ]);
      });
    });

    it("covers the whole day when the child has no Stundenplan on that weekday", async () => {
      const { child, other } = await planFixture();
      actAs(admin);

      ok(
        await createVertretungAction({
          childId: child.id,
          substituteProfileId: other.profile.id,
          date: WEDNESDAY,
        }),
      );

      expect(await vertretungBlocks(child.id, WEDNESDAY)).toEqual([
        [other.profile.id, "00:00", "23:59"],
      ]);
    });

    it("hands every block of one date to the new substitute, and leaves other dates and children alone", async () => {
      const { child, substitute, other } = await planFixture();
      const sub = substitute.profile.id;
      await createVertretung(child.id, sub, {
        date: NEXT_MONDAY,
        startTime: "13:00",
        endTime: "15:00",
      });
      await createVertretung(child.id, sub, { date: "2026-11-16" });
      const neighbour = await createChild();
      await createVertretung(neighbour.id, sub, { date: NEXT_MONDAY });
      actAs(admin);

      ok(
        await updateVertretungAction(child.id, NEXT_MONDAY, {
          substituteProfileId: other.profile.id,
        }),
      );

      expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
        [other.profile.id, "08:00", "12:00"],
        [other.profile.id, "13:00", "15:00"],
      ]);
      expect(await vertretungBlocks(child.id, "2026-11-16")).toEqual([
        [sub, "08:00", "12:00"],
      ]);
      expect(await vertretungBlocks(neighbour.id, NEXT_MONDAY)).toEqual([
        [sub, "08:00", "12:00"],
      ]);
      expect(await mayBook(other.user.id, child.id, NEXT_MONDAY)).toBe(true);
      expect(await mayBook(substitute.user.id, child.id, NEXT_MONDAY)).toBe(
        false,
      );
    });

    it("deletes every block of one date, and leaves other dates and children alone", async () => {
      const { child, substitute } = await planFixture();
      const sub = substitute.profile.id;
      await createVertretung(child.id, sub, {
        date: NEXT_MONDAY,
        startTime: "13:00",
        endTime: "15:00",
      });
      await createVertretung(child.id, sub, { date: "2026-11-16" });
      const neighbour = await createChild();
      await createVertretung(neighbour.id, sub, { date: NEXT_MONDAY });
      actAs(admin);

      ok(await deleteVertretungAction(child.id, NEXT_MONDAY));

      expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([]);
      expect(await vertretungBlocks(child.id, "2026-11-16")).toEqual([
        [sub, "08:00", "12:00"],
      ]);
      expect(await vertretungBlocks(neighbour.id, NEXT_MONDAY)).toEqual([
        [sub, "08:00", "12:00"],
      ]);
      expect(await mayBook(substitute.user.id, child.id, NEXT_MONDAY)).toBe(
        false,
      );
    });

    it.each<[string, Partial<VertretungInput>]>([
      ["a date that is not YYYY-MM-DD", { date: "16.11.2026" }],
      ["no substitute", { substituteProfileId: "" }],
      ["no child", { childId: "" }],
    ])(
      "refuses a Vertretung with %s, and stores nothing",
      async (_why, change) => {
        const { child, other } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await createVertretungAction({
          childId: child.id,
          substituteProfileId: other.profile.id,
          date: "2026-11-16",
          ...change,
        });

        expect(result.ok).toBe(false);
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("asks for the substitute when a new Vertretung names none", async () => {
      const { child } = await planFixture();
      actAs(admin);

      const result = await createVertretungAction({
        childId: child.id,
        substituteProfileId: "",
        date: "2026-11-16",
      });

      expect(result).toEqual({
        ok: false,
        error: "Bitte den Vertreter wählen.",
      });
    });

    it("refuses to hand a Vertretung to no one, asks for the substitute, and changes nothing", async () => {
      const { child } = await planFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      const result = await updateVertretungAction(child.id, NEXT_MONDAY, {
        substituteProfileId: "",
      });

      expect(result).toEqual({
        ok: false,
        error: "Bitte den Vertreter wählen.",
      });
      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  it("lets the regular Schulbegleiter book on Mondays, and the substitute only on the date of the Vertretung", async () => {
    // Guards the fixture the tests above rely on.
    const { child, schoolAssistant, substitute } = await planFixture();

    expect(await mayBook(schoolAssistant.id, child.id, MONDAY)).toBe(true);
    expect(await mayBook(schoolAssistant.id, child.id, TUESDAY)).toBe(false);
    expect(await mayBook(substitute.user.id, child.id, NEXT_MONDAY)).toBe(true);
    expect(await mayBook(substitute.user.id, child.id, MONDAY)).toBe(false);
  });
});
