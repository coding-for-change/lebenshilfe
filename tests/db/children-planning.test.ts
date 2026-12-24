import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  changeAssignmentAction,
  createVertretungAction,
  deleteAbsenceAction,
  deleteVertretungAction,
  listAssignmentVersionsFromAction,
  listPlanVersionsFromAction,
  resetAssignmentDayAction,
  resetDayScheduleAction,
  saveAbsenceAction,
  saveWeeklyPlanAction,
  setDayScheduleAction,
  updateVertretungAction,
} from "@/features/children/actions";
import { ChildrenFacade } from "@/features/children/facade";
import type {
  AssignmentChangeInput,
  VertretungInput,
  WeeklyPlanInput,
} from "@/features/children/schemas";
import { actAs, type TestUser } from "../session";
import {
  assign,
  createAbsence,
  createChild,
  createHolidayPlan,
  createSchedule,
  createSchool,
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
import type { WindowBlock } from "@/lib/assignments";
import { resolveDay } from "@/lib/schedule";
import { getSchoolAssistantWeekAction } from "@/features/school-assistants/actions";
import { formatIsoDateUtc } from "@/lib/utils";

// A child's plan (L7), kept by admins and the Hauptadmin:
// - Zuweisungen (assignments): who accompanies the child when. Like the
//   Stundenplan, per Schulbegleiter a weekly version applies from a date on
//   (windows per weekday, Mon = 0 … Sun = 6), and a single date can be
//   changed for that Schulbegleiter only. They decide who may book work for
//   the child.
// - the Stundenplan: when the child is at school. A weekly plan applies from
//   a date on ("Gültig ab", SchedulePlan with its Schedule blocks); a single
//   date can have its own Stundenplan instead (ScheduleDay);
// - sick days entered by an admin;
// - Vertretungen: a substitute covers for one assigned Schulbegleiter on one
//   date, for all of their time or a part. What it covers is worked out from
//   the plan when it is read, so it follows every plan change.
//
// Not here:
// - the Schulbegleiter's own sick reports (L5), and a second sick day for
//   the same child and date, which is refused (#416): both in
//   child-view-sick-reports.test.ts;
// - undoing a Vertretung the Schulbegleiter entered themselves (#387);
// - Vertretungen after a change of the Stundenplan "Gültig ab" a date:
//   children-stundenplan-vertretungen.test.ts;
// - duplicate Vertretungen, and the unchecked fields of an assignment or
//   Stundenplan update: known bugs, their tests ship with the fixes;
// - audit records: none of these actions writes one yet (AU1, #81);
// - who entered an admin's sick day: whether the admin is recorded is open
//   (#81), so the tests leave `createdByUserId` alone.

const MONDAY = "2026-11-02";
const TUESDAY = "2026-11-03";
const WEDNESDAY = "2026-11-04";
const THURSDAY = "2026-11-05";
/** A "Gültig ab" that stays in the future, whenever the tests run. */
const FUTURE_MONDAY = "2030-01-07";
const NEXT_MONDAY = "2026-11-09";

const NOT_ASSIGNED = "Ein Kind ist diesem Konto nicht zugewiesen.";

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

/**
 * One Schulbegleiter's Zuweisung with a child on a date, as [start, end]:
 * the stored versions and one-day changes, resolved as every reader does.
 */
async function zuweisungOn(childId: string, profileId: string, date: string) {
  const [plans, days] = await Promise.all([
    prisma.assignmentPlan.findMany({
      where: { childId, profileId },
      include: { blocks: true },
    }),
    prisma.assignmentDay.findMany({
      where: { childId, profileId },
      include: { blocks: true },
    }),
  ]);
  const window = (b: WindowBlock): WindowBlock => ({
    id: b.id,
    startTime: b.startTime,
    endTime: b.endTime,
  });
  const day = resolveDay(
    plans.map((p) => ({
      id: p.id,
      weekday: p.weekday,
      validFrom: formatIsoDateUtc(p.validFrom),
      blocks: p.blocks.map(window),
    })),
    days.map((d) => ({
      date: formatIsoDateUtc(d.date),
      blocks: d.blocks.map(window),
    })),
    date,
  );
  return day.blocks.map((b) => [b.startTime, b.endTime]);
}

/**
 * The Vertretungen of a child on a date, as [replaced, substitute, start,
 * end] (no times = all of the replaced one's time).
 */
async function vertretungRows(childId: string, date: string) {
  const rows = await prisma.vertretung.findMany({
    where: { childId, date: dateOnly(date) },
    orderBy: [{ startTime: "asc" }, { replacedProfileId: "asc" }],
  });
  return rows.map((r) => [
    r.replacedProfileId,
    r.substituteProfileId,
    r.startTime,
    r.endTime,
  ]);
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
  // Thursday 5 November has a Stundenplan of its own.
  await prisma.scheduleDay.create({
    data: {
      childId: child.id,
      date: dateOnly(THURSDAY),
      blocks: { create: [{ startTime: "09:00", endTime: "11:00" }] },
    },
  });
  const absence = await createAbsence(child.id, { date: TUESDAY });
  const vertretung = await createVertretung(child.id, substitute.profile.id, {
    replacedProfileId: profile.id,
    date: NEXT_MONDAY,
  });
  return {
    vertretung,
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
      name: "changeAssignmentAction",
      call: (f) =>
        changeAssignmentAction({
          childId: f.child.id,
          profileId: f.other.profile.id,
          date: FUTURE_MONDAY,
          scope: "from",
          blocks: [{ startTime: "09:00", endTime: "11:00" }],
        }),
      outcome: async (f) => {
        expect(
          await zuweisungOn(f.child.id, f.other.profile.id, FUTURE_MONDAY),
        ).toEqual([["09:00", "11:00"]]);
      },
    },
    {
      // The Stundenplan ends at 12:00; the Zuweisung extends it.
      name: "changeAssignmentAction, extending the Stundenplan",
      call: (f) =>
        changeAssignmentAction({
          childId: f.child.id,
          profileId: f.other.profile.id,
          date: FUTURE_MONDAY,
          scope: "from",
          blocks: [{ startTime: "11:00", endTime: "13:00" }],
          extendSchedule: true,
        }),
      outcome: async (f) => {
        expect(
          await zuweisungOn(f.child.id, f.other.profile.id, FUTURE_MONDAY),
        ).toEqual([["11:00", "13:00"]]);
        expect(
          await ChildrenFacade.getDatedSchedule(
            [f.child.id],
            dateOnly(FUTURE_MONDAY),
            dateOnly(FUTURE_MONDAY),
          ),
        ).toMatchObject([{ startTime: "08:00", endTime: "13:00" }]);
      },
    },
    {
      // "Ersetzen": the other takes the first two hours over.
      name: "changeAssignmentAction, replacing another Schulbegleiter",
      call: (f) =>
        changeAssignmentAction({
          childId: f.child.id,
          profileId: f.other.profile.id,
          date: FUTURE_MONDAY,
          scope: "from",
          blocks: [{ startTime: "08:00", endTime: "10:00" }],
          replace: {
            profileId: f.profile.id,
            blocks: [{ startTime: "10:00", endTime: "12:00" }],
          },
        }),
      outcome: async (f) => {
        expect(
          await zuweisungOn(f.child.id, f.other.profile.id, FUTURE_MONDAY),
        ).toEqual([["08:00", "10:00"]]);
        expect(
          await zuweisungOn(f.child.id, f.profile.id, FUTURE_MONDAY),
        ).toEqual([["10:00", "12:00"]]);
      },
    },
    {
      name: "resetAssignmentDayAction",
      call: (f) => resetAssignmentDayAction(f.child.id, f.profile.id, MONDAY),
      outcome: async (f) => {
        expect(
          await prisma.assignmentDay.count({ where: { childId: f.child.id } }),
        ).toBe(0);
      },
    },
    {
      name: "listAssignmentVersionsFromAction",
      readOnly: true,
      call: (f) =>
        listAssignmentVersionsFromAction(
          f.child.id,
          f.profile.id,
          // A Monday, like the Zuweisung.
          "1999-12-27",
        ),
      outcome: async (_f, data) => {
        expect(data).toEqual(["2000-01-01"]);
      },
    },
    {
      name: "saveWeeklyPlanAction",
      call: (f) =>
        saveWeeklyPlanAction({
          childId: f.child.id,
          validFrom: FUTURE_MONDAY,
          blocks: [{ weekday: 2, startTime: "08:00", endTime: "13:00" }],
        }),
      outcome: async (f) => {
        expect(
          await prisma.schedulePlan.findMany({
            where: { childId: f.child.id, validFrom: dateOnly(FUTURE_MONDAY) },
            select: {
              weekday: true,
              blocks: { select: { startTime: true, endTime: true } },
            },
            orderBy: { weekday: "asc" },
          }),
        ).toEqual([
          { weekday: 0, blocks: [] },
          { weekday: 2, blocks: [{ startTime: "08:00", endTime: "13:00" }] },
        ]);
      },
    },
    {
      name: "listPlanVersionsFromAction",
      readOnly: true,
      call: (f) => listPlanVersionsFromAction(f.child.id, "2000-01-01"),
      outcome: async (_f, data) => {
        expect(data).toEqual([{ weekday: 0, validFrom: "2000-01-01" }]);
      },
    },
    {
      name: "setDayScheduleAction",
      call: (f) =>
        setDayScheduleAction({
          childId: f.child.id,
          date: WEDNESDAY,
          blocks: [{ startTime: "08:30", endTime: "12:30" }],
        }),
      outcome: async (f) => {
        expect(
          await prisma.scheduleDay.findUniqueOrThrow({
            where: {
              childId_date: { childId: f.child.id, date: dateOnly(WEDNESDAY) },
            },
            select: { blocks: { select: { startTime: true, endTime: true } } },
          }),
        ).toEqual({ blocks: [{ startTime: "08:30", endTime: "12:30" }] });
      },
    },
    {
      name: "resetDayScheduleAction",
      call: (f) => resetDayScheduleAction(f.child.id, THURSDAY),
      outcome: async (f) => {
        expect(
          await prisma.scheduleDay.count({ where: { childId: f.child.id } }),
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
          replacedProfileId: f.profile.id,
          date: "2026-11-16",
        }),
      outcome: async (f) => {
        expect(await vertretungRows(f.child.id, "2026-11-16")).toEqual([
          [f.profile.id, f.other.profile.id, null, null],
        ]);
      },
    },
    {
      name: "updateVertretungAction",
      call: (f) =>
        updateVertretungAction(f.vertretung.id, {
          substituteProfileId: f.other.profile.id,
          startTime: "08:00",
          endTime: "12:00",
        }),
      outcome: async (f) => {
        expect(await vertretungRows(f.child.id, NEXT_MONDAY)).toEqual([
          [f.profile.id, f.other.profile.id, "08:00", "12:00"],
        ]);
      },
    },
    {
      name: "deleteVertretungAction",
      call: (f) => deleteVertretungAction(f.vertretung.id),
      outcome: async (f) => {
        expect(await vertretungRows(f.child.id, NEXT_MONDAY)).toEqual([]);
      },
    },
  ]);

  describe("assignments", () => {
    it("lets a Schulbegleiter book for the child on a date they are assigned, and no longer once it is removed", async () => {
      const { child, other } = await planFixture();
      // A Monday the child is at school 08:00-12:00.
      const DAY = "2026-11-16";
      actAs(admin);
      expect(await mayBook(other.user.id, child.id, DAY)).toBe(false);
      const setWednesday = (blocks: { startTime: string; endTime: string }[]) =>
        changeAssignmentAction({
          childId: child.id,
          profileId: other.profile.id,
          date: DAY,
          scope: "day",
          blocks,
        });

      ok(await setWednesday([{ startTime: "10:00", endTime: "12:00" }]));

      expect(await mayBook(other.user.id, child.id, DAY)).toBe(true);
      // Only on that date.
      expect(await mayBook(other.user.id, child.id, TUESDAY)).toBe(false);
      expect(await mayBook(other.user.id, child.id, "2026-11-23")).toBe(false);

      ok(await setWednesday([]));

      expect(await mayBook(other.user.id, child.id, DAY)).toBe(false);
    });

    it("lets a Schulbegleiter book by the Zuweisung of the date: versions and one-day changes", async () => {
      const { child, profile, schoolAssistant } = await planFixture();
      // From Monday 9 November no longer assigned; on Wednesday 4 November
      // (no Zuweisung that weekday) there for that day only; on Monday
      // 2 November not there.
      await prisma.assignmentPlan.create({
        data: {
          childId: child.id,
          profileId: profile.id,
          weekday: 0,
          validFrom: dateOnly(NEXT_MONDAY),
        },
      });
      await prisma.assignmentDay.create({
        data: {
          childId: child.id,
          profileId: profile.id,
          date: dateOnly(WEDNESDAY),
          blocks: { create: { startTime: "08:00", endTime: "10:00" } },
        },
      });
      await prisma.assignmentDay.create({
        data: {
          childId: child.id,
          profileId: profile.id,
          date: dateOnly(MONDAY),
        },
      });

      expect(await mayBook(schoolAssistant.id, child.id, "2026-10-26")).toBe(
        true,
      );
      expect(await mayBook(schoolAssistant.id, child.id, MONDAY)).toBe(false);
      expect(await mayBook(schoolAssistant.id, child.id, WEDNESDAY)).toBe(true);
      expect(await mayBook(schoolAssistant.id, child.id, NEXT_MONDAY)).toBe(
        false,
      );
    });
  });

  describe("changing a Zuweisung", () => {
    // "Today" is Wednesday 18 November 2026. The Schulbegleiter of the
    // fixture is assigned on Mondays 08:00-12:00 (and here on Wednesdays).
    const MONDAY_16 = "2026-11-16";
    const WEDNESDAY_18 = "2026-11-18";
    const MONDAY_23 = "2026-11-23";
    const WEDNESDAY_25 = "2026-11-25";
    const MONDAY_30 = "2026-11-30";

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-18T11:00:00.000Z"));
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

    async function fixture() {
      const f = await planFixture();
      await assign(f.child.id, f.profile.id, 2);
      actAs(admin);
      const change = (
        date: string,
        scope: "day" | "from",
        blocks: ([string, string] | [null, null])[],
      ) =>
        changeAssignmentAction({
          childId: f.child.id,
          profileId: f.profile.id,
          date,
          scope,
          blocks: blocks.map(([startTime, endTime]) =>
            startTime === null
              ? { startTime: null, endTime: null }
              : { startTime, endTime },
          ),
        });
      const on = (date: string) => zuweisungOn(f.child.id, f.profile.id, date);
      return { ...f, change, on };
    }

    it("changes one date only with “Nur dieser Tag”, also a past one", async () => {
      const { change, on, child, profile } = await fixture();

      ok(await change(MONDAY_23, "day", [["09:00", "10:00"]]));
      ok(await change(MONDAY_16, "day", []));

      expect(await on(MONDAY_16)).toEqual([]);
      expect(await on(MONDAY_23)).toEqual([["09:00", "10:00"]]);
      expect(await on(MONDAY_30)).toEqual([["08:00", "12:00"]]);
      expect(await on(WEDNESDAY_25)).toEqual([["08:00", "12:00"]]);
      expect(
        await prisma.assignmentPlan.count({
          where: { childId: child.id, profileId: profile.id },
        }),
      ).toBe(2); // the Monday's and the Wednesday's, unchanged
    });

    it("changes the weekday from the date on with “Ab diesem Datum”, keeping earlier weeks and the other weekdays", async () => {
      const { change, on } = await fixture();

      ok(
        await change(MONDAY_23, "from", [
          ["08:00", "09:00"],
          ["10:00", "11:30"],
        ]),
      );

      expect(await on(MONDAY_16)).toEqual([["08:00", "12:00"]]);
      expect(await on(MONDAY_23)).toEqual([
        ["08:00", "09:00"],
        ["10:00", "11:30"],
      ]);
      expect(await on(MONDAY_30)).toEqual([
        ["08:00", "09:00"],
        ["10:00", "11:30"],
      ]);
      expect(await on(WEDNESDAY_25)).toEqual([["08:00", "12:00"]]);
    });

    it("starts from today, and ends the Zuweisung of that weekday with no times", async () => {
      const { change, on, schoolAssistant, child } = await fixture();

      ok(await change(WEDNESDAY_18, "from", []));

      expect(await on("2026-11-11")).toEqual([["08:00", "12:00"]]);
      expect(await on(WEDNESDAY_18)).toEqual([]);
      expect(await on(WEDNESDAY_25)).toEqual([]);
      expect(await on(MONDAY_23)).toEqual([["08:00", "12:00"]]);
      expect(await mayBook(schoolAssistant.id, child.id, WEDNESDAY_25)).toBe(
        false,
      );
      expect(await mayBook(schoolAssistant.id, child.id, "2026-11-11")).toBe(
        true,
      );
    });

    it("replaces the versions that start on or after its date, and lists them first", async () => {
      const { change, on, child, profile } = await fixture();
      ok(await change(MONDAY_30, "from", [["10:00", "11:00"]]));

      expect(
        ok(
          await listAssignmentVersionsFromAction(
            child.id,
            profile.id,
            MONDAY_23,
          ),
        ),
      ).toEqual([MONDAY_30]);

      ok(await change(MONDAY_23, "from", [["09:00", "12:00"]]));

      expect(await on(MONDAY_30)).toEqual([["09:00", "12:00"]]);
      expect(
        (
          await prisma.assignmentPlan.findMany({
            where: { childId: child.id, profileId: profile.id, weekday: 0 },
            orderBy: { validFrom: "asc" },
          })
        ).map((p) => formatIsoDateUtc(p.validFrom)),
      ).toEqual(["2000-01-01", MONDAY_23]);
    });

    it("keeps a change planned for another weekday: a new Monday leaves the later Wednesday alone", async () => {
      const { change, on, child } = await fixture();
      await createSchedule(child.id, { weekday: 2 });
      const WEDNESDAY_2 = "2026-12-02";
      ok(await change(WEDNESDAY_2, "from", [["10:00", "11:00"]]));

      ok(await change(MONDAY_23, "from", [["09:00", "12:00"]]));

      expect(await on(MONDAY_30)).toEqual([["09:00", "12:00"]]);
      expect(await on(WEDNESDAY_25)).toEqual([["08:00", "12:00"]]);
      expect(await on(WEDNESDAY_2)).toEqual([["10:00", "11:00"]]);
    });

    it("replaces the date's own change with “Ab diesem Datum”, and keeps the changes of other dates", async () => {
      const { change, on } = await fixture();
      ok(await change(MONDAY_23, "day", [["11:00", "12:00"]]));
      ok(await change(MONDAY_30, "day", [["08:00", "09:00"]]));

      ok(await change(MONDAY_23, "from", [["09:00", "10:00"]]));

      expect(await on(MONDAY_23)).toEqual([["09:00", "10:00"]]);
      expect(await on(MONDAY_30)).toEqual([["08:00", "09:00"]]);
      expect(await on("2026-12-07")).toEqual([["09:00", "10:00"]]);
    });

    it("assigns a Schulbegleiter without any Zuweisung yet from the date on", async () => {
      const { child, other } = await fixture();

      ok(
        await changeAssignmentAction({
          childId: child.id,
          profileId: other.profile.id,
          date: MONDAY_23,
          scope: "from",
          blocks: [{ startTime: null, endTime: null }],
        }),
      );

      const on = (date: string) =>
        zuweisungOn(child.id, other.profile.id, date);
      expect(await on(MONDAY_16)).toEqual([]);
      expect(await on(MONDAY_23)).toEqual([[null, null]]);
      expect(await on(MONDAY_30)).toEqual([[null, null]]);
      expect(await on(WEDNESDAY_25)).toEqual([]);
      expect(await mayBook(other.user.id, child.id, MONDAY_30)).toBe(true);
    });

    it("leaves the other Schulbegleiter of the child alone", async () => {
      const { change, child, other } = await fixture();
      await assign(child.id, other.profile.id, 0, {
        startTime: "10:00",
        endTime: "14:00",
      });

      ok(await change(MONDAY_23, "from", []));
      ok(await change(MONDAY_30, "day", []));

      expect(await zuweisungOn(child.id, other.profile.id, MONDAY_23)).toEqual([
        ["10:00", "14:00"],
      ]);
      expect(await zuweisungOn(child.id, other.profile.id, MONDAY_30)).toEqual([
        ["10:00", "14:00"],
      ]);
    });

    /** The child's Stundenplan on a date, as "start-end" per block. */
    const stundenplanOn = async (childId: string, date: string) =>
      (
        await ChildrenFacade.getDatedSchedule(
          [childId],
          dateOnly(date),
          dateOnly(date),
        )
      ).map((b) => `${b.startTime}-${b.endTime}`);

    it.each<[string, "day" | "from", [string, string][], RegExp]>([
      [
        "past its end on the date",
        "day",
        [["09:00", "13:00"]],
        /12:00–13:00 liegt außerhalb des Stundenplans an diesem Tag \(Stundenplan 08:00–12:00\)\. Bitte die Zeit kürzen oder den Stundenplan mit ändern\./,
      ],
      [
        "before its start on the weekday",
        "from",
        [["07:00", "09:00"]],
        /07:00–08:00 liegt außerhalb des Stundenplans an diesem Wochentag/,
      ],
    ])(
      "refuses a window reaching beyond the Stundenplan %s, and stores nothing: nothing is cut any more",
      async (_why, scope, blocks, message) => {
        const { change } = await fixture();
        const before = await databaseSnapshot();

        const result = await change(MONDAY_23, scope, blocks);

        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(message);
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    describe("with the Stundenplan extended", () => {
      const extend = (
        f: Awaited<ReturnType<typeof fixture>>,
        date: string,
        scope: "day" | "from",
        blocks: [string, string][],
      ) =>
        changeAssignmentAction({
          childId: f.child.id,
          profileId: f.profile.id,
          date,
          scope,
          blocks: blocks.map(([startTime, endTime]) => ({
            startTime,
            endTime,
          })),
          extendSchedule: true,
        });

      it("saves the Zuweisung and the Stundenplan of the date together (“Nur dieser Tag”)", async () => {
        const f = await fixture();

        expect(
          ok(await extend(f, MONDAY_23, "day", [["09:00", "13:00"]])),
        ).toEqual({ success: true, scheduleExtended: true });

        expect(await f.on(MONDAY_23)).toEqual([["09:00", "13:00"]]);
        expect(await stundenplanOn(f.child.id, MONDAY_23)).toEqual([
          "08:00-13:00",
        ]);
        // Other Mondays keep the weekly Stundenplan.
        expect(await stundenplanOn(f.child.id, MONDAY_30)).toEqual([
          "08:00-12:00",
        ]);
        expect(await f.on(MONDAY_30)).toEqual([["08:00", "12:00"]]);
      });

      it("saves the Zuweisung and the weekly Stundenplan of the weekday from the date on (“Ab diesem Datum”)", async () => {
        const f = await fixture();

        expect(
          ok(await extend(f, MONDAY_23, "from", [["07:30", "12:00"]])),
        ).toEqual({ success: true, scheduleExtended: true });

        expect(await stundenplanOn(f.child.id, MONDAY_16)).toEqual([
          "08:00-12:00",
        ]);
        for (const date of [MONDAY_23, MONDAY_30]) {
          expect(await stundenplanOn(f.child.id, date)).toEqual([
            "07:30-12:00",
          ]);
          expect(await f.on(date)).toEqual([["07:30", "12:00"]]);
        }
        // Wednesday has no school, and keeps none.
        expect(await stundenplanOn(f.child.id, WEDNESDAY_25)).toEqual([]);
      });

      it("replaces a Stundenplan change already planned for a later date of that weekday, as the form warns", async () => {
        const f = await fixture();
        // From MONDAY_30 on, Mondays were to end at 10:00.
        await prisma.schedulePlan.create({
          data: {
            childId: f.child.id,
            weekday: 0,
            validFrom: new Date(`${MONDAY_30}T00:00:00.000Z`),
            blocks: { create: { startTime: "08:00", endTime: "10:00" } },
          },
        });

        ok(await extend(f, MONDAY_23, "from", [["07:30", "12:00"]]));

        expect(await stundenplanOn(f.child.id, MONDAY_30)).toEqual([
          "07:30-12:00",
        ]);
        expect(await f.on(MONDAY_30)).toEqual([["07:30", "12:00"]]);
      });

      it("extends the date's own Stundenplan too (“Ab diesem Datum” on a changed date), so the date gets the time", async () => {
        const f = await fixture();
        // MONDAY_23 has a Stundenplan of its own: 09:00–11:00, and so does
        // MONDAY_30 (a later date, which keeps it).
        for (const date of [MONDAY_23, MONDAY_30]) {
          await prisma.scheduleDay.create({
            data: {
              childId: f.child.id,
              date: dateOnly(date),
              blocks: { create: { startTime: "09:00", endTime: "11:00" } },
            },
          });
        }

        expect(
          ok(await extend(f, MONDAY_23, "from", [["07:30", "12:00"]])),
        ).toEqual({ success: true, scheduleExtended: true });

        expect(await stundenplanOn(f.child.id, MONDAY_23)).toEqual([
          "07:30-12:00",
        ]);
        expect(await f.on(MONDAY_23)).toEqual([["07:30", "12:00"]]);
        expect(await stundenplanOn(f.child.id, MONDAY_30)).toEqual([
          "09:00-11:00",
        ]);
      });

      it("leaves the date's own Stundenplan alone on the child's sick day, and one without lessons", async () => {
        const f = await fixture();
        await createAbsence(f.child.id, { date: MONDAY_23 });
        await prisma.scheduleDay.create({
          data: {
            childId: f.child.id,
            date: dateOnly(MONDAY_23),
            blocks: { create: { startTime: "09:00", endTime: "11:00" } },
          },
        });
        await prisma.scheduleDay.create({
          data: { childId: f.child.id, date: dateOnly(MONDAY_30) },
        });

        ok(await extend(f, MONDAY_23, "from", [["07:30", "12:00"]]));
        ok(await extend(f, MONDAY_30, "from", [["07:00", "12:00"]]));

        expect(await stundenplanOn(f.child.id, MONDAY_23)).toEqual([
          "09:00-11:00",
        ]);
        expect(await stundenplanOn(f.child.id, MONDAY_30)).toEqual([]);
      });

      it("adds a block for a time apart from the lessons, and leaves a Stundenplan that already fits alone", async () => {
        const f = await fixture();

        ok(await extend(f, MONDAY_23, "day", [["14:00", "15:00"]]));
        expect(await stundenplanOn(f.child.id, MONDAY_23)).toEqual([
          "08:00-12:00",
          "14:00-15:00",
        ]);

        const before = await prisma.schedulePlan.count();
        expect(
          ok(await extend(f, MONDAY_30, "from", [["09:00", "11:00"]])),
        ).toEqual({ success: true, scheduleExtended: false });
        expect(await prisma.schedulePlan.count()).toBe(before);
        expect(
          await prisma.scheduleDay.count({
            where: { date: dateOnly(MONDAY_30) },
          }),
        ).toBe(0);
      });

      it("refuses it on a day the child is sick, and stores neither", async () => {
        const f = await fixture();
        await createAbsence(f.child.id, { date: MONDAY_23 });
        const before = await databaseSnapshot();

        const result = await extend(f, MONDAY_23, "day", [["09:00", "13:00"]]);

        expect(result).toEqual({
          ok: false,
          error:
            "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar.",
        });
        expect(await databaseSnapshot()).toEqual(before);
      });

      it("reads the sick day in its own transaction, not on a second connection", async () => {
        const f = await fixture();
        await createAbsence(f.child.id, { date: MONDAY_23 });
        // Whether a transaction was open at each read of a sick day on the
        // app's client, which is not the transaction's.
        let open = 0;
        const readsWhileOpen: boolean[] = [];
        const transaction = prisma.$transaction.bind(prisma) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        const transactions = vi.spyOn(prisma, "$transaction");
        transactions.mockImplementation(((first: unknown, ...rest: unknown[]) =>
          transaction(
            typeof first === "function"
              ? async (tx: unknown) => {
                  open += 1;
                  try {
                    return await (first as (tx: unknown) => unknown)(tx);
                  } finally {
                    open -= 1;
                  }
                }
              : first,
            ...rest,
          )) as never);
        const findUnique = prisma.childAbsence.findUnique.bind(
          prisma.childAbsence,
        ) as (...args: unknown[]) => unknown;
        const reads = vi.spyOn(prisma.childAbsence, "findUnique");
        reads.mockImplementation(((...args: unknown[]) => {
          readsWhileOpen.push(open > 0);
          return findUnique(...args);
        }) as never);

        const result = await extend(f, MONDAY_23, "day", [
          ["09:00", "13:00"],
        ]).finally(() => {
          reads.mockRestore();
          transactions.mockRestore();
        });

        expect(result).toMatchObject({ ok: false, error: /Kind krank/ });
        expect(readsWhileOpen).not.toContain(true);
      });

      it("still refuses a child without any Stundenplan, and stores nothing", async () => {
        const f = await fixture();
        await prisma.schedulePlan.deleteMany({
          where: { childId: f.child.id },
        });
        await prisma.scheduleDay.deleteMany({ where: { childId: f.child.id } });
        const before = await databaseSnapshot();

        const result = await extend(f, MONDAY_23, "day", [["09:00", "13:00"]]);

        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(/noch keinen Stundenplan/);
        expect(await databaseSnapshot()).toEqual(before);
      });

      it("asks before the longer Stundenplan empties a Vertretung, and saves both once confirmed", async () => {
        // A Vertretung for the morning; the regular Schulbegleiter then gets
        // only the new afternoon, so the substitute has nothing left.
        const f = await fixture();
        await createVertretung(f.child.id, f.substitute.profile.id, {
          date: MONDAY_23,
          replacedProfileId: f.profile.id,
          startTime: "08:00",
          endTime: "12:00",
        });
        const before = await databaseSnapshot();

        expect(
          ok(await extend(f, MONDAY_23, "day", [["12:00", "13:00"]])),
        ).toEqual({
          success: false,
          emptied: [
            {
              date: MONDAY_23,
              replacedName: f.profile.name,
              substituteName: f.substitute.profile.name,
            },
          ],
        });
        expect(await databaseSnapshot()).toEqual(before);

        ok(
          await changeAssignmentAction({
            childId: f.child.id,
            profileId: f.profile.id,
            date: MONDAY_23,
            scope: "day",
            blocks: [{ startTime: "12:00", endTime: "13:00" }],
            extendSchedule: true,
            confirmed: true,
          }),
        );
        expect(await stundenplanOn(f.child.id, MONDAY_23)).toEqual([
          "08:00-13:00",
        ]);
        expect(await f.on(MONDAY_23)).toEqual([["12:00", "13:00"]]);
      });
    });

    it.each<[string, string, "day" | "from", [string, string][], RegExp]>([
      [
        "a window outside the Stundenplan of the date",
        MONDAY_23,
        "day",
        [["13:00", "14:00"]],
        /13:00–14:00 liegt außerhalb des Stundenplans an diesem Tag \(Stundenplan 08:00–12:00\)/,
      ],
      [
        "a window on a day without school",
        WEDNESDAY_25,
        "day",
        [["08:00", "12:00"]],
        /laut Stundenplan ist dann kein Unterricht/,
      ],
      [
        "a window outside the weekly Stundenplan of the weekday from a date on",
        MONDAY_30,
        "from",
        [
          ["08:00", "09:00"],
          ["14:00", "15:00"],
        ],
        /14:00–15:00 liegt außerhalb des Stundenplans an diesem Wochentag/,
      ],
    ])(
      "refuses %s, and stores nothing",
      async (_why, date, scope, blocks, message) => {
        const { change } = await fixture();
        const before = await databaseSnapshot();

        const result = await change(date, scope, blocks);

        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(message);
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it.each<["day" | "from"]>([["day"], ["from"]])(
      "refuses any Zuweisung on a holiday (%s), and stores nothing",
      async (scope) => {
        const { change, child } = await fixture();
        const plan = await createHolidayPlan({
          holidays: [
            { name: "Herbstferien", startDate: MONDAY_23, endDate: MONDAY_23 },
          ],
        });
        const school = await createSchool({ holidayPlanId: plan.id });
        await prisma.child.update({
          where: { id: child.id },
          data: { schoolId: school.id },
        });
        const before = await databaseSnapshot();

        const result = await change(MONDAY_23, scope, [[null, null]]);

        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error).toBe(
            "Ferien – an diesem Tag ist keine Zuweisung möglich.",
          );
        }
        expect(await databaseSnapshot()).toEqual(before);
        // The day after the holidays can be changed.
        ok(await change(MONDAY_30, scope, [[null, null]]));
      },
    );

    it.each<["day" | "from"]>([["day"], ["from"]])(
      "refuses a child without any Stundenplan, and “Ganzer Tag” without school (%s), and stores nothing",
      async (scope) => {
        const { change, child, profile } = await fixture();
        await prisma.assignmentPlan.deleteMany({
          where: { childId: child.id, profileId: profile.id },
        });
        const refused = async (
          date: string,
          block: [string, string] | [null, null],
          message: RegExp,
        ) => {
          const before = await databaseSnapshot();
          const result = await change(date, scope, [block]);
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.error).toMatch(message);
          expect(await databaseSnapshot()).toEqual(before);
        };

        // Wednesday has no school.
        await refused(WEDNESDAY_25, [null, null], /keinen Unterricht/);

        await prisma.schedulePlan.deleteMany({ where: { childId: child.id } });
        await prisma.scheduleDay.deleteMany({ where: { childId: child.id } });
        const none = /noch keinen Stundenplan/;
        await refused(MONDAY_23, ["08:00", "12:00"], none);
        await refused(MONDAY_23, [null, null], none);
      },
    );

    it("removes one of two windows stored before the child's Stundenplan was gone", async () => {
      const { change, on, child, profile } = await fixture();
      await assign(child.id, profile.id, 0, {
        startTime: "13:00",
        endTime: "14:00",
      });
      await prisma.schedulePlan.deleteMany({ where: { childId: child.id } });
      await prisma.scheduleDay.deleteMany({ where: { childId: child.id } });

      ok(await change(MONDAY_23, "from", [["13:00", "14:00"]]));

      expect(await on(MONDAY_23)).toEqual([["13:00", "14:00"]]);
      ok(await change(MONDAY_23, "from", []));
      expect(await on(MONDAY_23)).toEqual([]);
    });

    it("brings back the weekly Zuweisung when a date's change is reset", async () => {
      const { change, on, child, profile } = await fixture();
      ok(await change(MONDAY_23, "day", []));

      ok(await resetAssignmentDayAction(child.id, profile.id, MONDAY_23));

      expect(await on(MONDAY_23)).toEqual([["08:00", "12:00"]]);
    });

    it.each<[string, Partial<AssignmentChangeInput>, RegExp?]>([
      [
        "two windows that overlap",
        {
          blocks: [
            { startTime: "08:00", endTime: "10:00" },
            { startTime: "09:00", endTime: "11:00" },
          ],
        },
      ],
      [
        "an end before its start",
        { blocks: [{ startTime: "12:00", endTime: "08:00" }] },
      ],
      [
        "a time that is not HH:MM",
        { blocks: [{ startTime: "8 Uhr", endTime: "12:00" }] },
      ],
      ["a date that is not a date", { date: "23.11.2026" }],
      ["no Schulbegleiter", { profileId: "" }],
      ["another scope", { scope: "week" as AssignmentChangeInput["scope"] }],
    ])("refuses %s, and stores nothing", async (_why, change, message) => {
      const { child, profile } = await fixture();
      const before = await databaseSnapshot();

      const result = await changeAssignmentAction({
        childId: child.id,
        profileId: profile.id,
        date: MONDAY_23,
        scope: "day",
        blocks: [{ startTime: "09:00", endTime: "10:00" }],
        ...change,
      });

      expect(result.ok).toBe(false);
      if (message && !result.ok) expect(result.error).toMatch(message);
      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  describe("Stundenplan", () => {
    // "Today" is Wednesday 18 November 2026. A weekly plan may start today or
    // later; earlier weeks keep the plan they had.
    const TODAY = "2026-11-18";
    const MONDAY_16 = "2026-11-16";
    const MONDAY_23 = "2026-11-23";
    const MONDAY_30 = "2026-11-30";

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-18T11:00:00.000Z"));
    });

    /** The child's Stundenplan on a date, as [start, end]. */
    async function planOn(childId: string, date: string) {
      const blocks = await ChildrenFacade.getDatedSchedule(
        [childId],
        dateOnly(date),
        dateOnly(date),
      );
      return blocks.map((b) => [b.startTime, b.endTime]);
    }

    function weeklyPlan(
      childId: string,
      validFrom: string,
      blocks: [number, string, string][],
    ): WeeklyPlanInput {
      return {
        childId,
        validFrom,
        blocks: blocks.map(([weekday, startTime, endTime]) => ({
          weekday,
          startTime,
          endTime,
        })),
      };
    }

    it("applies a weekly plan from its date on, and leaves earlier weeks and other children alone", async () => {
      const { child } = await planFixture();
      const other = await createChild();
      await createSchedule(other.id);
      actAs(admin);

      ok(
        await saveWeeklyPlanAction(
          weeklyPlan(child.id, MONDAY_23, [
            [0, "09:00", "13:00"],
            [4, "08:00", "11:30"],
          ]),
        ),
      );

      expect(await planOn(child.id, MONDAY_16)).toEqual([["08:00", "12:00"]]);
      expect(await planOn(child.id, MONDAY_23)).toEqual([["09:00", "13:00"]]);
      expect(await planOn(child.id, MONDAY_30)).toEqual([["09:00", "13:00"]]);
      expect(await planOn(child.id, "2026-11-27")).toEqual([
        ["08:00", "11:30"],
      ]);
      expect(await planOn(other.id, MONDAY_23)).toEqual([["08:00", "12:00"]]);
    });

    it("replaces the versions that start on or after its date, and lists them first", async () => {
      const { child } = await planFixture();
      actAs(admin);
      ok(
        await saveWeeklyPlanAction(
          weeklyPlan(child.id, MONDAY_30, [[0, "10:00", "12:00"]]),
        ),
      );

      expect(ok(await listPlanVersionsFromAction(child.id, MONDAY_23))).toEqual(
        [{ weekday: 0, validFrom: MONDAY_30 }],
      );
      expect(ok(await listPlanVersionsFromAction(child.id, MONDAY_30))).toEqual(
        [{ weekday: 0, validFrom: MONDAY_30 }],
      );

      ok(
        await saveWeeklyPlanAction(
          weeklyPlan(child.id, MONDAY_23, [[0, "09:00", "11:00"]]),
        ),
      );

      expect(await planOn(child.id, MONDAY_30)).toEqual([["09:00", "11:00"]]);
      expect(
        (
          await prisma.schedulePlan.findMany({
            where: { childId: child.id },
            orderBy: { validFrom: "asc" },
          })
        ).map((p) => p.validFrom.toISOString().slice(0, 10)),
      ).toEqual(["2000-01-01", MONDAY_23]);
    });

    it("keeps a change planned for another weekday, and writes only the weekdays that change", async () => {
      const { child } = await planFixture();
      const TUESDAY_1 = "2026-12-01";
      actAs(admin);
      // From December the child also has school on Tuesdays.
      ok(
        await saveWeeklyPlanAction(
          weeklyPlan(child.id, TUESDAY_1, [
            [0, "08:00", "12:00"],
            [1, "10:00", "12:00"],
          ]),
        ),
      );

      // From 23 November Mondays start later; Tuesdays are left as they are.
      ok(
        await saveWeeklyPlanAction(
          weeklyPlan(child.id, MONDAY_23, [[0, "09:00", "12:00"]]),
        ),
      );

      expect(await planOn(child.id, MONDAY_30)).toEqual([["09:00", "12:00"]]);
      expect(await planOn(child.id, "2026-11-24")).toEqual([]);
      expect(await planOn(child.id, TUESDAY_1)).toEqual([["10:00", "12:00"]]);
      expect(
        (
          await prisma.schedulePlan.findMany({
            where: { childId: child.id },
            orderBy: [{ validFrom: "asc" }, { weekday: "asc" }],
          })
        ).map((p) => [p.weekday, formatIsoDateUtc(p.validFrom)]),
      ).toEqual([
        [0, "2000-01-01"],
        [0, MONDAY_23],
        [1, TUESDAY_1],
      ]);
    });

    it("leaves the weekdays it does not name as another admin saved them meanwhile", async () => {
      const { child } = await planFixture();
      actAs(admin);
      ok(
        await saveWeeklyPlanAction({
          ...weeklyPlan(child.id, MONDAY_23, [[1, "08:00", "11:00"]]),
          weekdays: [1],
        }),
      );

      ok(
        await saveWeeklyPlanAction({
          ...weeklyPlan(child.id, MONDAY_23, [[0, "09:00", "12:00"]]),
          weekdays: [0],
        }),
      );

      expect(await planOn(child.id, MONDAY_23)).toEqual([["09:00", "12:00"]]);
      expect(await planOn(child.id, "2026-11-24")).toEqual([
        ["08:00", "11:00"],
      ]);
    });

    it("gives a child without a Stundenplan one for every weekday", async () => {
      const child = await createChild();
      actAs(admin);

      ok(
        await saveWeeklyPlanAction(
          weeklyPlan(child.id, MONDAY_23, [[0, "09:00", "12:00"]]),
        ),
      );

      const plans = await prisma.schedulePlan.findMany({
        where: { childId: child.id },
        include: { blocks: true },
        orderBy: { weekday: "asc" },
      });
      expect(plans.map((p) => [p.weekday, p.blocks.length])).toEqual([
        [0, 1],
        [1, 0],
        [2, 0],
        [3, 0],
        [4, 0],
        [5, 0],
        [6, 0],
      ]);
    });

    it.each<[string, Partial<WeeklyPlanInput>]>([
      [
        "weekday 7",
        { blocks: [{ weekday: 7, startTime: "08:00", endTime: "12:00" }] },
      ],
      [
        "a start time that is not HH:MM",
        { blocks: [{ weekday: 0, startTime: "800", endTime: "12:00" }] },
      ],
      [
        "an end before its start",
        { blocks: [{ weekday: 0, startTime: "12:00", endTime: "08:00" }] },
      ],
      [
        "two blocks of a day that overlap",
        {
          blocks: [
            { weekday: 0, startTime: "08:00", endTime: "10:00" },
            { weekday: 0, startTime: "09:30", endTime: "12:00" },
          ],
        },
      ],
      ["no child", { childId: "" }],
    ])(
      "refuses a weekly plan with %s, and stores nothing",
      async (_why, change) => {
        const { child } = await planFixture();
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await saveWeeklyPlanAction({
          ...weeklyPlan(child.id, TODAY, [[0, "08:00", "12:00"]]),
          ...change,
        });

        expect(result.ok).toBe(false);
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("changes the Stundenplan of one date only, and goes back to the weekly plan on reset", async () => {
      const { child } = await planFixture();
      actAs(admin);

      ok(
        await setDayScheduleAction({
          childId: child.id,
          date: MONDAY_23,
          blocks: [
            { startTime: "08:00", endTime: "10:00" },
            { startTime: "11:00", endTime: "13:00" },
          ],
        }),
      );
      expect(await planOn(child.id, MONDAY_23)).toEqual([
        ["08:00", "10:00"],
        ["11:00", "13:00"],
      ]);
      expect(await planOn(child.id, MONDAY_16)).toEqual([["08:00", "12:00"]]);
      expect(await planOn(child.id, MONDAY_30)).toEqual([["08:00", "12:00"]]);

      // No blocks: no school that day.
      ok(
        await setDayScheduleAction({
          childId: child.id,
          date: MONDAY_30,
          blocks: [],
        }),
      );
      expect(await planOn(child.id, MONDAY_30)).toEqual([]);

      ok(await resetDayScheduleAction(child.id, MONDAY_23));
      expect(await planOn(child.id, MONDAY_23)).toEqual([["08:00", "12:00"]]);
    });

    it("keeps a date of its own when the weekly plan changes", async () => {
      const { child } = await planFixture();
      actAs(admin);
      ok(
        await setDayScheduleAction({
          childId: child.id,
          date: MONDAY_30,
          blocks: [{ startTime: "10:00", endTime: "11:00" }],
        }),
      );

      ok(
        await saveWeeklyPlanAction(
          weeklyPlan(child.id, TODAY, [[0, "09:00", "13:00"]]),
        ),
      );

      expect(await planOn(child.id, MONDAY_23)).toEqual([["09:00", "13:00"]]);
      expect(await planOn(child.id, MONDAY_30)).toEqual([["10:00", "11:00"]]);
    });

    it.each([
      [
        "the child is sick",
        "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar.",
      ],
      [
        "it is a school holiday",
        "Ferien – der Stundenplan ist an diesem Tag nicht änderbar.",
      ],
    ])(
      "refuses to change the Stundenplan of a day %s, and stores nothing",
      async (why, message) => {
        const { child } = await planFixture();
        if (why === "the child is sick") {
          await createAbsence(child.id, { date: MONDAY_23 });
        } else {
          const plan = await createHolidayPlan({
            holidays: [
              {
                name: "Herbstferien",
                startDate: MONDAY_23,
                endDate: MONDAY_30,
              },
            ],
          });
          const school = await createSchool({ holidayPlanId: plan.id });
          await prisma.child.update({
            where: { id: child.id },
            data: { schoolId: school.id },
          });
        }
        actAs(admin);
        const before = await databaseSnapshot();

        const result = await setDayScheduleAction({
          childId: child.id,
          date: MONDAY_23,
          blocks: [{ startTime: "09:00", endTime: "11:00" }],
        });

        expect(result).toEqual({ ok: false, error: message });
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("refuses a day's Stundenplan with overlapping blocks, and stores nothing", async () => {
      const { child } = await planFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      const result = await setDayScheduleAction({
        childId: child.id,
        date: MONDAY_23,
        blocks: [
          { startTime: "08:00", endTime: "10:00" },
          { startTime: "09:00", endTime: "11:00" },
        ],
      });

      expect(result.ok).toBe(false);
      expect(await databaseSnapshot()).toEqual(before);
    });

    // A Stundenplan change is copied into the Vertretungen of the dates it
    // changes, so a substitute works the child's new hours. The Vertretungen
    // are on the Mondays after "today".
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
    // Monday 16 November: the child is at school 08:00-12:00 and
    // 13:00-15:00; `profile` is assigned 08:00-12:00, `other` 10:00-14:00.
    const DAY = "2026-11-16";

    async function fixture() {
      const f = await planFixture();
      await createSchedule(f.child.id, {
        weekday: 0,
        startTime: "13:00",
        endTime: "15:00",
      });
      await assign(f.child.id, f.other.profile.id, 0, {
        startTime: "10:00",
        endTime: "14:00",
      });
      const third = await createSchoolAssistant();
      actAs(admin);
      const replace = (
        replacedProfileId: string,
        substituteProfileId: string,
        more: Partial<VertretungInput> = {},
      ) =>
        createVertretungAction({
          childId: f.child.id,
          substituteProfileId,
          replacedProfileId,
          date: DAY,
          ...more,
        });
      return { ...f, third, replace };
    }

    /** What a Schulbegleiter covers as substitute that week, per date. */
    async function covers(profileId: string, monday = DAY) {
      const week = ok(await getSchoolAssistantWeekAction(profileId, monday));
      return week.children.flatMap((c) =>
        c.days.flatMap((d) =>
          d.planned
            .filter((p) => p.vertretung)
            .map((p) => `${d.date} ${p.start}-${p.end}`),
        ),
      );
    }

    it("stores one row without times, covering all of the replaced one's time, and lets the substitute book on that date only", async () => {
      const { child, profile, other, substitute, third, replace } =
        await fixture();

      ok(await replace(profile.id, substitute.profile.id));
      ok(await replace(other.profile.id, third.profile.id));

      expect(await vertretungRows(child.id, DAY)).toEqual(
        [
          [profile.id, substitute.profile.id, null, null],
          [other.profile.id, third.profile.id, null, null],
        ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
      );
      expect(await covers(substitute.profile.id)).toEqual([
        "2026-11-16 08:00-12:00",
      ]);
      expect(await covers(third.profile.id)).toEqual([
        "2026-11-16 10:00-12:00",
        "2026-11-16 13:00-14:00",
      ]);
      expect(await mayBook(third.user.id, child.id, DAY)).toBe(true);
      expect(await mayBook(third.user.id, child.id, "2026-11-17")).toBe(false);
      expect(await mayBook(third.user.id, child.id, "2026-11-23")).toBe(false);
    });

    it("lets two substitutes share one day, and refuses a third for the same time", async () => {
      const { child, profile, substitute, other, third, replace } =
        await fixture();

      ok(
        await replace(profile.id, substitute.profile.id, {
          startTime: "08:00",
          endTime: "10:00",
        }),
      );
      ok(
        await replace(profile.id, other.profile.id, {
          startTime: "10:00",
          endTime: "12:00",
        }),
      );
      const before = await databaseSnapshot();
      for (const times of [
        { startTime: "09:00", endTime: "11:00" },
        { startTime: null, endTime: null },
      ]) {
        expect(await replace(profile.id, third.profile.id, times)).toEqual({
          ok: false,
          error: expect.stringMatching(/schon eine Vertretung/),
        });
      }

      expect(await databaseSnapshot()).toEqual(before);
      expect(await vertretungRows(child.id, DAY)).toEqual([
        [profile.id, substitute.profile.id, "08:00", "10:00"],
        [profile.id, other.profile.id, "10:00", "12:00"],
      ]);
      expect(await covers(substitute.profile.id)).toEqual([
        "2026-11-16 08:00-10:00",
      ]);
    });

    // Review 2026-12-24: "Die ganze Zeit" for someone covered in part sends
    // the times still open in one call. Saved together or not at all: one
    // refused time leaves nothing half saved.
    describe("several times at once", () => {
      it("saves one Vertretung for each time, together", async () => {
        const { child, profile, substitute, other, third, replace } =
          await fixture();
        ok(
          await replace(profile.id, other.profile.id, {
            startTime: "09:00",
            endTime: "10:00",
          }),
        );

        ok(
          await replace(profile.id, third.profile.id, {
            times: [
              { startTime: "08:00", endTime: "09:00" },
              { startTime: "10:00", endTime: "12:00" },
            ],
          }),
        );

        expect(await vertretungRows(child.id, DAY)).toEqual([
          [profile.id, third.profile.id, "08:00", "09:00"],
          [profile.id, other.profile.id, "09:00", "10:00"],
          [profile.id, third.profile.id, "10:00", "12:00"],
        ]);
        expect(await covers(substitute.profile.id)).toEqual([]);
      });

      it.each<[string, { startTime: string; endTime: string }, RegExp]>([
        [
          "the second overlaps a Vertretung stored already",
          { startTime: "09:30", endTime: "11:00" },
          /schon eine Vertretung von 09:00 bis 10:00/,
        ],
        [
          "the second lies outside the replaced one's time",
          { startTime: "10:00", endTime: "13:00" },
          /liegt nicht ganz in der Zeit/,
        ],
        [
          "the second overlaps the first",
          { startTime: "08:30", endTime: "09:00" },
          /überschneidet sich mit einer anderen Zeit/,
        ],
      ])("saves none of them when %s", async (_why, second, error) => {
        const { child, profile, other, third, replace } = await fixture();
        ok(
          await replace(profile.id, other.profile.id, {
            startTime: "09:00",
            endTime: "10:00",
          }),
        );
        const before = await databaseSnapshot();

        expect(
          await replace(profile.id, third.profile.id, {
            times: [{ startTime: "08:00", endTime: "09:00" }, second],
          }),
        ).toEqual({ ok: false, error: expect.stringMatching(error) });

        expect(await databaseSnapshot()).toEqual(before);
        expect(await vertretungRows(child.id, DAY)).toEqual([
          [profile.id, other.profile.id, "09:00", "10:00"],
        ]);
      });

      it("refuses times together with a single time", async () => {
        const { profile, third, replace } = await fixture();
        const before = await databaseSnapshot();

        expect(
          await replace(profile.id, third.profile.id, {
            startTime: "08:00",
            endTime: "09:00",
            times: [{ startTime: "10:00", endTime: "12:00" }],
          }),
        ).toEqual({
          ok: false,
          error: expect.stringMatching(/entweder eine Zeit oder mehrere/),
        });
        expect(await databaseSnapshot()).toEqual(before);
      });
    });

    it("saves only one of two admins' Vertretungen for the same person and time", async () => {
      const { child, profile, substitute, third, replace } = await fixture();

      const results = await Promise.all([
        replace(profile.id, substitute.profile.id),
        replace(profile.id, third.profile.id),
      ]);

      expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
      expect(await vertretungRows(child.id, DAY)).toHaveLength(1);
    });

    it.each<[string, RegExp]>([
      [
        "someone not assigned that date",
        /ist dem Kind an diesem Tag nicht zugewiesen/,
      ],
      ["the substitute themselves", /nicht selbst vertreten/],
      [
        "someone who already has a Vertretung that date",
        /schon eine Vertretung/,
      ],
      ["someone with no Stundenplan time to cover", /nichts zu vertreten/],
      ["someone outside their own time", /./],
    ])("refuses to replace %s, and stores nothing", async (why, message) => {
      const { child, profile, other, substitute, third, replace } =
        await fixture();
      let call: () => ReturnType<typeof replace>;
      switch (why) {
        case "someone not assigned that date":
          call = () =>
            replace(other.profile.id, third.profile.id, { date: TUESDAY });
          break;
        case "the substitute themselves":
          call = () => replace(profile.id, profile.id);
          break;
        case "someone who already has a Vertretung that date":
          ok(await replace(profile.id, substitute.profile.id));
          call = () => replace(profile.id, third.profile.id);
          break;
        case "someone outside their own time":
          // 13:00-14:00 is at school, but not this Schulbegleiter's time.
          call = () =>
            replace(profile.id, third.profile.id, {
              startTime: "11:00",
              endTime: "14:00",
            });
          break;
        default:
          await prisma.assignmentDay.create({
            data: {
              childId: child.id,
              profileId: profile.id,
              date: dateOnly(DAY),
              blocks: { create: { startTime: "16:00", endTime: "17:00" } },
            },
          });
          call = () => replace(profile.id, third.profile.id);
      }
      const before = await databaseSnapshot();

      const result = await call();

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(message);
      expect(await databaseSnapshot()).toEqual(before);
    });

    it("changes and deletes only the Vertretung of the given id", async () => {
      const { child, profile, other, substitute, third, replace } =
        await fixture();
      ok(await replace(profile.id, substitute.profile.id));
      ok(await replace(other.profile.id, third.profile.id));
      const idOf = async (replacedProfileId: string) =>
        (
          await prisma.vertretung.findFirstOrThrow({
            where: {
              childId: child.id,
              date: dateOnly(DAY),
              replacedProfileId,
            },
          })
        ).id;

      ok(
        await updateVertretungAction(await idOf(profile.id), {
          substituteProfileId: third.profile.id,
          startTime: "09:00",
          endTime: "11:00",
        }),
      );
      ok(await deleteVertretungAction(await idOf(other.profile.id)));

      expect(await vertretungRows(child.id, DAY)).toEqual([
        [profile.id, third.profile.id, "09:00", "11:00"],
      ]);
      expect(await mayBook(substitute.user.id, child.id, DAY)).toBe(false);
      expect(await mayBook(third.user.id, child.id, DAY)).toBe(true);
    });

    it("refuses a change that overlaps another Vertretung or makes someone replace themselves, and changes nothing", async () => {
      const { child, profile, substitute, third, replace } = await fixture();
      const morning = { startTime: "08:00", endTime: "10:00" };
      ok(await replace(profile.id, substitute.profile.id, morning));
      ok(
        await replace(profile.id, third.profile.id, {
          startTime: "10:00",
          endTime: "12:00",
        }),
      );
      const { id } = await prisma.vertretung.findFirstOrThrow({
        where: { childId: child.id, date: dateOnly(DAY), startTime: "08:00" },
      });
      const before = await databaseSnapshot();

      const overlapping = await updateVertretungAction(id, {
        substituteProfileId: substitute.profile.id,
        startTime: "08:00",
        endTime: "11:00",
      });
      const themselves = await updateVertretungAction(id, {
        substituteProfileId: profile.id,
        ...morning,
      });

      expect(overlapping).toEqual({
        ok: false,
        error: expect.stringMatching(/schon eine Vertretung/),
      });
      expect(themselves).toEqual({
        ok: false,
        error: expect.stringMatching(/nicht selbst vertreten/),
      });
      expect(await databaseSnapshot()).toEqual(before);
    });

    it("says when the Vertretung to change or delete is gone, and changes nothing", async () => {
      const { substitute } = await fixture();
      const before = await databaseSnapshot();

      expect(
        await updateVertretungAction("gone", {
          substituteProfileId: substitute.profile.id,
          startTime: null,
          endTime: null,
        }),
      ).toEqual({
        ok: false,
        error: "Vertretung nicht gefunden. Bitte die Ansicht neu laden.",
      });
      expect(await deleteVertretungAction("gone")).toEqual({
        ok: false,
        error: "Vertretung nicht gefunden. Bitte die Ansicht neu laden.",
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("follows the Zuweisung and the Stundenplan when they change, each Vertretung on its own", async () => {
      const { child, profile, other, substitute, third, replace } =
        await fixture();
      ok(await replace(profile.id, substitute.profile.id));
      ok(await replace(other.profile.id, third.profile.id));

      ok(
        await changeAssignmentAction({
          childId: child.id,
          profileId: other.profile.id,
          date: DAY,
          scope: "day",
          blocks: [{ startTime: "13:00", endTime: "15:00" }],
        }),
      );
      expect(await covers(third.profile.id)).toEqual([
        "2026-11-16 13:00-15:00",
      ]);
      expect(await covers(substitute.profile.id)).toEqual([
        "2026-11-16 08:00-12:00",
      ]);

      ok(
        await setDayScheduleAction({
          childId: child.id,
          date: DAY,
          blocks: [{ startTime: "11:00", endTime: "14:00" }],
        }),
      );
      expect(await covers(third.profile.id)).toEqual([
        "2026-11-16 13:00-14:00",
      ]);
      expect(await covers(substitute.profile.id)).toEqual([
        "2026-11-16 11:00-12:00",
      ]);
    });

    describe.each(TIME_ZONES)("with the process set to %s", (timeZone) => {
      runInTimeZone(timeZone);

      it("covers the Stundenplan of its date, Sunday included: a version, or a date's own", async () => {
        const { child, profile, other } = await planFixture();
        await assign(child.id, profile.id, 6, {
          startTime: null,
          endTime: null,
        });
        await createSchedule(child.id, {
          weekday: 6,
          startTime: "10:00",
          endTime: "11:00",
        });
        await prisma.schedulePlan.create({
          data: {
            childId: child.id,
            weekday: 0,
            validFrom: dateOnly("2026-11-23"),
            blocks: { create: { startTime: "09:00", endTime: "13:00" } },
          },
        });
        await prisma.scheduleDay.create({
          data: {
            childId: child.id,
            date: dateOnly("2026-11-30"),
            blocks: { create: [{ startTime: "10:00", endTime: "11:00" }] },
          },
        });
        actAs(admin);

        const covered: string[] = [];
        for (const [date, monday] of [
          ["2026-11-08", "2026-11-02"],
          ["2026-11-16", "2026-11-16"],
          ["2026-11-23", "2026-11-23"],
          ["2026-11-30", "2026-11-30"],
        ]) {
          ok(
            await createVertretungAction({
              childId: child.id,
              substituteProfileId: other.profile.id,
              replacedProfileId: profile.id,
              date,
            }),
          );
          covered.push(...(await covers(other.profile.id, monday)));
        }

        // Assigned 08:00-12:00 on Mondays, the whole Stundenplan on Sundays.
        expect(covered).toEqual([
          "2026-11-08 10:00-11:00",
          "2026-11-16 08:00-12:00",
          "2026-11-23 09:00-12:00",
          "2026-11-30 10:00-11:00",
        ]);
      });
    });

    it.each<[string, Partial<VertretungInput>, string | null]>([
      ["a date that is not YYYY-MM-DD", { date: "16.11.2026" }, null],
      [
        "no substitute",
        { substituteProfileId: "" },
        "Bitte den Vertreter wählen.",
      ],
      ["no one to replace", { replacedProfileId: "" }, null],
      ["no child", { childId: "" }, null],
      ["a start without an end", { startTime: "08:00" }, null],
      [
        "an end before its start",
        { startTime: "10:00", endTime: "09:00" },
        null,
      ],
    ])(
      "refuses a Vertretung with %s, and stores nothing",
      async (_why, change, error) => {
        const { profile, other, replace } = await fixture();
        const before = await databaseSnapshot();

        const result = await replace(profile.id, other.profile.id, change);

        expect(result.ok).toBe(false);
        if (!result.ok && error) expect(result.error).toBe(error);
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("refuses to hand a Vertretung to no one, asks for the substitute, and changes nothing", async () => {
      const { vertretung } = await planFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      const result = await updateVertretungAction(vertretung.id, {
        substituteProfileId: "",
        startTime: null,
        endTime: null,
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
