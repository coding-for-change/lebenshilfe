import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma, type Db } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  createAssignmentAction,
  createVertretungAction,
  deleteAbsenceAction,
  deleteAssignmentAction,
  deleteVertretungAction,
  updateAssignmentAction,
  updateVertretungAction,
} from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  assign,
  createAbsence,
  createChild,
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
// Vertretung, or the child itself. The action answers with a message and changes nothing, as
// the Stundenplan does (children-stundenplan-vertretungen.test.ts), instead
// of failing on the database and showing the app's generic error.
//
// Each case runs twice: deleted before the action, and deleted at the same
// moment (the deletion holds its locks until the action waits for them, and
// then commits). A check that reads without waiting would still see the row
// in the second case, and the write would fail on the database.

const TUESDAY = "2026-11-03";
const WEDNESDAY = "2026-11-04";
const NEXT_MONDAY = "2026-11-09";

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
];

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
