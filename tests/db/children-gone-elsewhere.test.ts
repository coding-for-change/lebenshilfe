import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma, type Db } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  createAssignmentAction,
  createScheduleAction,
  createVertretungAction,
  createWorkEventAsAdminAction,
  deleteAbsenceAction,
  deleteAssignmentAction,
  deleteVertretungAction,
  saveAbsenceAction,
  updateAssignmentAction,
  updateVertretungAction,
} from "@/features/children/actions";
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
  whileHeld,
} from "./helpers";

// #449: an admin works on a page that is out of date. What they change was
// deleted meanwhile, in another tab or by another admin: a Zuweisung, a sick
// day, a Vertretung, the Schulbegleiter they pick for a Zuweisung or
// Vertretung, or the child itself. The action answers with a message and
// changes nothing, as the Stundenplan does
// (children-stundenplan-vertretungen.test.ts), instead of failing on the
// database and showing the app's generic error.
//
// Each case runs twice: deleted before the action, and deleted at the same
// moment (the deletion holds its locks until the action waits for them, and
// then commits). A check that reads without waiting would still see the row
// in the second case, and the write would fail on the database.

const TUESDAY = "2026-11-03";
const WEDNESDAY = "2026-11-04";
const NEXT_MONDAY = "2026-11-09";
const MONDAY_AFTER = "2026-11-16";

const ASSIGNMENT_GONE =
  "Zuweisung nicht gefunden. Bitte die Ansicht neu laden.";
const SICK_DAY_GONE =
  "Krankheitstag nicht gefunden. Bitte die Ansicht neu laden.";
const VERTRETUNG_GONE =
  "Vertretung nicht gefunden. Bitte die Ansicht neu laden.";
const PERSON_GONE =
  "Der ausgewählte Schulbegleiter wurde nicht gefunden. Bitte die Ansicht neu laden.";
const CHILD_GONE = "Kind nicht gefunden.";

/**
 * A child with a Monday Zuweisung, a sick day on Tuesday 3 November and a
 * Vertretung by `substitute` on Monday 9 November. `other` is a second
 * Schulbegleiter, whom the admin picks.
 */
async function goneFixture() {
  const { profile } = await createSchoolAssistant();
  const substitute = await createSchoolAssistant();
  const other = await createSchoolAssistant();
  const child = await createChild();
  const assignment = await assign(child.id, profile.id, 0);
  const absence = await createAbsence(child.id, { date: TUESDAY });
  await createVertretung(child.id, substitute.profile.id, {
    date: NEXT_MONDAY,
  });
  return {
    child,
    assignment,
    absence,
    substitute: substitute.profile,
    other: other.profile,
  };
}

/** Deletes the child's Vertretung on Monday 9 November, every block of it. */
function removeVertretung(f: GoneFixture, db: Db) {
  return db.childVertretung.deleteMany({
    where: { childId: f.child.id, date: dateOnly(NEXT_MONDAY) },
  });
}

type GoneFixture = Awaited<ReturnType<typeof goneFixture>>;

const GONE: {
  what: string;
  remove: (f: GoneFixture, db: Db) => Promise<unknown>;
  call: (f: GoneFixture) => Promise<ActionResult<unknown>>;
  error: string;
}[] = [
  {
    what: "changing a Zuweisung that is gone",
    remove: (f, db) =>
      db.childAssignment.delete({ where: { id: f.assignment.id } }),
    call: (f) =>
      updateAssignmentAction(f.assignment.id, {
        startTime: "09:00",
        endTime: "12:00",
      }),
    error: ASSIGNMENT_GONE,
  },
  {
    what: "deleting a Zuweisung that is gone",
    remove: (f, db) =>
      db.childAssignment.delete({ where: { id: f.assignment.id } }),
    call: (f) => deleteAssignmentAction(f.assignment.id),
    error: ASSIGNMENT_GONE,
  },
  {
    what: "deleting a sick day that is gone",
    remove: (f, db) => db.childAbsence.delete({ where: { id: f.absence.id } }),
    call: (f) => deleteAbsenceAction(f.absence.id),
    error: SICK_DAY_GONE,
  },
  {
    what: "changing a Vertretung that is gone",
    remove: removeVertretung,
    call: (f) =>
      updateVertretungAction(f.child.id, NEXT_MONDAY, {
        substituteProfileId: f.other.id,
      }),
    error: VERTRETUNG_GONE,
  },
  {
    what: "deleting a Vertretung that is gone",
    remove: removeVertretung,
    call: (f) => deleteVertretungAction(f.child.id, NEXT_MONDAY),
    error: VERTRETUNG_GONE,
  },
  {
    what: "a new Zuweisung for a Schulbegleiter who is gone",
    remove: (f, db) =>
      db.schoolAssistantProfile.delete({ where: { id: f.other.id } }),
    call: (f) =>
      createAssignmentAction({
        childId: f.child.id,
        profileId: f.other.id,
        weekday: 2,
        startTime: "08:00",
        endTime: "12:00",
      }),
    error: PERSON_GONE,
  },
  {
    what: "giving a Zuweisung to a Schulbegleiter who is gone",
    remove: (f, db) =>
      db.schoolAssistantProfile.delete({ where: { id: f.other.id } }),
    call: (f) =>
      updateAssignmentAction(f.assignment.id, { profileId: f.other.id }),
    error: PERSON_GONE,
  },
  {
    what: "a new Vertretung by a Schulbegleiter who is gone",
    remove: (f, db) =>
      db.schoolAssistantProfile.delete({ where: { id: f.other.id } }),
    call: (f) =>
      createVertretungAction({
        childId: f.child.id,
        substituteProfileId: f.other.id,
        date: WEDNESDAY,
      }),
    error: PERSON_GONE,
  },
  {
    what: "handing a Vertretung to a Schulbegleiter who is gone",
    remove: (f, db) =>
      db.schoolAssistantProfile.delete({ where: { id: f.other.id } }),
    call: (f) =>
      updateVertretungAction(f.child.id, NEXT_MONDAY, {
        substituteProfileId: f.other.id,
      }),
    error: PERSON_GONE,
  },
  {
    what: "a new Zuweisung for a child that is gone",
    remove: (f, db) => db.child.delete({ where: { id: f.child.id } }),
    call: (f) =>
      createAssignmentAction({
        childId: f.child.id,
        profileId: f.other.id,
        weekday: 2,
        startTime: "08:00",
        endTime: "12:00",
      }),
    error: CHILD_GONE,
  },
  {
    what: "a new Vertretung for a child that is gone",
    remove: (f, db) => db.child.delete({ where: { id: f.child.id } }),
    call: (f) =>
      createVertretungAction({
        childId: f.child.id,
        substituteProfileId: f.other.id,
        date: WEDNESDAY,
      }),
    error: CHILD_GONE,
  },
  {
    what: "a new Stundenplan entry for a child that is gone",
    remove: (f, db) => db.child.delete({ where: { id: f.child.id } }),
    call: (f) =>
      createScheduleAction({
        childId: f.child.id,
        weekday: 2,
        startTime: "08:00",
        endTime: "12:00",
      }),
    error: CHILD_GONE,
  },
  {
    what: "a sick day for a child that is gone",
    remove: (f, db) => db.child.delete({ where: { id: f.child.id } }),
    call: (f) => saveAbsenceAction({ childId: f.child.id, date: WEDNESDAY }),
    error: CHILD_GONE,
  },
  {
    what: "a new entry for a child that is gone",
    remove: (f, db) => db.child.delete({ where: { id: f.child.id } }),
    call: (f) =>
      createWorkEventAsAdminAction({
        childId: f.child.id,
        profileId: f.other.id,
        date: WEDNESDAY,
        startTime: "08:00",
        endTime: "12:00",
      }),
    error: CHILD_GONE,
  },
];

/**
 * Whether the row `lock` asks for can be locked at once (FOR UPDATE NOWAIT),
 * on a connection of its own: false when another transaction holds it.
 */
async function lockableNow(lock: (tx: Db) => Promise<unknown>) {
  return prisma.$transaction(lock).then(
    () => true,
    (error: Error) => {
      if (/could not be acquired immediately/.test(error.message)) return false;
      throw error;
    },
  );
}

const childLockable = (childId: string) =>
  lockableNow(
    (tx) =>
      tx.$queryRaw`SELECT id FROM child WHERE id = ${childId} FOR UPDATE NOWAIT`,
  );

/** The Vertretung blocks of a child on a date, as [substitute, start, end]. */
async function vertretungBlocks(childId: string, date: string) {
  const rows = await prisma.childVertretung.findMany({
    where: { childId, date: dateOnly(date) },
    orderBy: { startTime: "asc" },
  });
  return rows.map((r) => [r.substituteProfileId, r.startTime, r.endTime]);
}

describeDb("children: a record deleted elsewhere (#449)", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    actAs(null);
  });

  describe("deleted before", () => {
    it.each(GONE)(
      "answers $what with a message, and changes nothing",
      async ({ remove, call, error }) => {
        const f = await goneFixture();
        await remove(f, prisma);
        actAs(admin);
        const before = await databaseSnapshot();

        expect(await call(f)).toEqual({ ok: false, error });

        expect(await databaseSnapshot()).toEqual(before);
      },
    );
  });

  describe("deleted at the same moment", () => {
    it.each(GONE)(
      "answers $what with a message, once the deletion is done",
      async ({ remove, call, error }) => {
        const f = await goneFixture();
        actAs(admin);

        const { outcome, result } = await whileHeld(
          (tx) => remove(f, tx),
          () => call(f),
        );

        expect(outcome).toBe("waiting");
        expect(result).toEqual({ ok: false, error });
      },
    );
  });

  // The order the locks are taken in: the child, then the person, then the
  // plan's own rows (ARCHITECTURE.md). A Schulbegleiter's deletion locks the
  // person and then deletes their Zuweisungen and Vertretungen, and a
  // Stundenplan change locks the child and then rewrites its Vertretungen:
  // taken the other way round, two of them could wait for each other in a
  // circle, and MySQL would cancel one with the generic error. Each test
  // holds one lock, lets the action wait for it, and looks at which other
  // rows the action has locked meanwhile.
  describe("lock order", () => {
    /** Holds the profile's row, as a Schulbegleiter's deletion does. */
    const holdPerson = (profileId: string) => (tx: Db) =>
      tx.$queryRaw`SELECT id FROM school_assistant_profile WHERE id = ${profileId} FOR UPDATE`;

    /** Holds the child's row, as a Stundenplan change does. */
    const holdChild = (childId: string) => (tx: Db) =>
      tx.$queryRaw`SELECT id FROM child WHERE id = ${childId} FOR UPDATE`;

    it("a changed Zuweisung locks the person before the Zuweisung", async () => {
      const f = await goneFixture();
      actAs(admin);
      let assignmentFree: boolean | undefined;

      const { outcome, result } = await whileHeld(
        holdPerson(f.other.id),
        () =>
          updateAssignmentAction(f.assignment.id, { profileId: f.other.id }),
        {
          whileWaiting: async () => {
            assignmentFree = await lockableNow(
              (tx) =>
                tx.$queryRaw`SELECT id FROM child_assignment WHERE id = ${f.assignment.id} FOR UPDATE NOWAIT`,
            );
          },
        },
      );

      expect(outcome).toBe("waiting");
      expect(assignmentFree).toBe(true);
      ok(result);
      expect(
        await prisma.childAssignment.findUniqueOrThrow({
          where: { id: f.assignment.id },
        }),
      ).toMatchObject({ profileId: f.other.id });
    });

    it("a new Zuweisung locks the child before the person", async () => {
      const f = await goneFixture();
      actAs(admin);
      let childFree: boolean | undefined;

      const { outcome, result } = await whileHeld(
        holdPerson(f.other.id),
        () =>
          createAssignmentAction({
            childId: f.child.id,
            profileId: f.other.id,
            weekday: 2,
            startTime: "08:00",
            endTime: "12:00",
          }),
        {
          whileWaiting: async () => {
            childFree = await childLockable(f.child.id);
          },
        },
      );

      expect(outcome).toBe("waiting");
      expect(childFree).toBe(false);
      ok(result);
    });

    it("a Vertretung handed to someone else locks the child, then the person, and only then its rows", async () => {
      const f = await goneFixture();
      actAs(admin);
      let childFree: boolean | undefined;
      let vertretungFree: boolean | undefined;

      const { outcome, result } = await whileHeld(
        holdPerson(f.other.id),
        () =>
          updateVertretungAction(f.child.id, NEXT_MONDAY, {
            substituteProfileId: f.other.id,
          }),
        {
          whileWaiting: async () => {
            childFree = await childLockable(f.child.id);
            vertretungFree = await lockableNow(
              (tx) =>
                tx.$queryRaw`SELECT id FROM child_vertretung WHERE childId = ${f.child.id} FOR UPDATE NOWAIT`,
            );
          },
        },
      );

      expect(outcome).toBe("waiting");
      expect(childFree).toBe(false);
      expect(vertretungFree).toBe(true);
      ok(result);
      expect(await vertretungBlocks(f.child.id, NEXT_MONDAY)).toEqual([
        [f.other.id, "08:00", "12:00"],
      ]);
    });

    // A Stundenplan change reads the child's Vertretungen and writes them
    // anew, under the child's lock. A change or delete of a Vertretung that
    // didn't wait for that lock could be undone by it: the substitute set
    // back, or the deleted Vertretung brought back. So both wait for the
    // child, and touch the Vertretung only after it.
    it.each([
      {
        how: "handed to someone else",
        call: (f: GoneFixture) =>
          updateVertretungAction(f.child.id, NEXT_MONDAY, {
            substituteProfileId: f.other.id,
          }),
        after: (f: GoneFixture) => [[f.other.id, "08:00", "12:00"]],
      },
      {
        how: "deleted",
        call: (f: GoneFixture) =>
          deleteVertretungAction(f.child.id, NEXT_MONDAY),
        after: () => [],
      },
    ])(
      "a Vertretung $how waits for a Stundenplan change of the child",
      async ({ call, after }) => {
        const f = await goneFixture();
        actAs(admin);
        let vertretungFree: boolean | undefined;

        const { outcome, result } = await whileHeld(
          holdChild(f.child.id),
          () => call(f),
          {
            whileWaiting: async () => {
              vertretungFree = await lockableNow(
                (tx) =>
                  tx.$queryRaw`SELECT id FROM child_vertretung WHERE childId = ${f.child.id} FOR UPDATE NOWAIT`,
              );
            },
          },
        );

        expect(outcome).toBe("waiting");
        expect(vertretungFree).toBe(true);
        ok(result);
        expect(await vertretungBlocks(f.child.id, NEXT_MONDAY)).toEqual(
          after(f),
        );
      },
    );

    // A new Vertretung copies the child's Stundenplan of its weekday. It
    // reads it after the child's lock, so a Stundenplan change at that moment
    // is either in the copy or, coming after, copied into it.
    it("a new Vertretung copies the Stundenplan as a change at that moment leaves it", async () => {
      const f = await goneFixture();
      const monday = await createSchedule(f.child.id);
      actAs(admin);

      const { outcome, result } = await whileHeld(
        async (tx) => {
          await holdChild(f.child.id)(tx);
          await tx.schedule.update({
            where: { id: monday.id },
            data: { startTime: "09:00", endTime: "13:00" },
          });
        },
        () =>
          createVertretungAction({
            childId: f.child.id,
            substituteProfileId: f.other.id,
            date: MONDAY_AFTER,
          }),
      );

      expect(outcome).toBe("waiting");
      ok(result);
      expect(await vertretungBlocks(f.child.id, MONDAY_AFTER)).toEqual([
        [f.other.id, "09:00", "13:00"],
      ]);
    });
  });

  // A Vertretung is found by what the change counts. A change that leaves
  // it as it was still counts it as there.
  it("keeps a Vertretung handed to the substitute it already has", async () => {
    const f = await goneFixture();
    actAs(admin);
    const before = await databaseSnapshot();

    ok(
      await updateVertretungAction(f.child.id, NEXT_MONDAY, {
        substituteProfileId: f.substitute.id,
      }),
    );

    expect(await databaseSnapshot()).toEqual(before);
  });
});
