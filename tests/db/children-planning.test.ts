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
import { resolveDay } from "@/lib/schedule";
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
// - Vertretungen: a substitute covers the child on one date. A Vertretung
//   copies the Stundenplan blocks of its date, and a Stundenplan change is
//   copied into the Vertretungen of the dates it changes.
//
// Not here:
// - the Schulbegleiter's own sick reports (L5), and a second sick day for
//   the same child and date, which is refused (#416): both in
//   child-view-sick-reports.test.ts;
// - undoing a Vertretung the Schulbegleiter entered themselves (#387);
// - which Vertretungen a Stundenplan change rewrites, and that it commits
//   with the change (#432): children-stundenplan-vertretungen.test.ts;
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
  const day = resolveDay(
    plans.map((p) => ({
      id: p.id,
      weekday: p.weekday,
      validFrom: formatIsoDateUtc(p.validFrom),
      blocks: p.blocks,
    })),
    days.map((d) => ({ date: formatIsoDateUtc(d.date), blocks: d.blocks })),
    date,
  );
  return day.blocks.map((b) => [b.startTime, b.endTime]);
}

/**
 * The Vertretung rows of a child on a date, as [replaced, substitute, start,
 * end] (replaced null = everyone).
 */
async function vertretungRows(childId: string, date: string) {
  const rows = await prisma.childVertretung.findMany({
    where: { childId, date: dateOnly(date) },
    orderBy: [{ replacedProfileId: "asc" }, { startTime: "asc" }],
  });
  return rows.map((r) => [
    r.replacedProfileId,
    r.substituteProfileId,
    r.startTime,
    r.endTime,
  ]);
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
  // Thursday 5 November has a Stundenplan of its own.
  await prisma.scheduleDay.create({
    data: {
      childId: child.id,
      date: dateOnly(THURSDAY),
      blocks: { create: [{ startTime: "09:00", endTime: "11:00" }] },
    },
  });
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

    async function fixture() {
      const f = await planFixture();
      await assign(f.child.id, f.profile.id, 2);
      actAs(admin);
      const change = (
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
          ["10:00", "13:00"],
        ]),
      );

      expect(await on(MONDAY_16)).toEqual([["08:00", "12:00"]]);
      expect(await on(MONDAY_23)).toEqual([
        ["08:00", "09:00"],
        ["10:00", "13:00"],
      ]);
      expect(await on(MONDAY_30)).toEqual([
        ["08:00", "09:00"],
        ["10:00", "13:00"],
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
          blocks: [{ startTime: "00:00", endTime: "23:59" }],
        }),
      );

      const on = (date: string) =>
        zuweisungOn(child.id, other.profile.id, date);
      expect(await on(MONDAY_16)).toEqual([]);
      expect(await on(MONDAY_23)).toEqual([["00:00", "23:59"]]);
      expect(await on(MONDAY_30)).toEqual([["00:00", "23:59"]]);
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

    it("saves a window reaching beyond the Stundenplan, and says what counts", async () => {
      const { child, profile } = await fixture();
      actAs(admin);

      const result = ok(
        await changeAssignmentAction({
          childId: child.id,
          profileId: profile.id,
          date: MONDAY_23,
          scope: "day",
          blocks: [{ startTime: "07:00", endTime: "09:00" }],
        }),
      );

      expect(result).toEqual({
        success: true,
        trimmed: true,
        effective: [{ start: "08:00", end: "09:00" }],
      });
      expect(await zuweisungOn(child.id, profile.id, MONDAY_23)).toEqual([
        ["07:00", "09:00"],
      ]);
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

        const result = await change(MONDAY_23, scope, [["00:00", "23:59"]]);

        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error).toBe(
            "Ferien – an diesem Tag ist keine Zuweisung möglich.",
          );
        }
        expect(await databaseSnapshot()).toEqual(before);
        // The day after the holidays can be changed.
        ok(await change(MONDAY_30, scope, [["00:00", "23:59"]]));
      },
    );

    it("lets every window through for a child without any Stundenplan, and the whole day always", async () => {
      const { change, on, child } = await fixture();

      // „Ganzer Tag“ fits even a day without school.
      ok(await change(WEDNESDAY_25, "day", [["00:00", "23:59"]]));
      expect(await on(WEDNESDAY_25)).toEqual([["00:00", "23:59"]]);

      await prisma.schedulePlan.deleteMany({ where: { childId: child.id } });
      await prisma.scheduleDay.deleteMany({ where: { childId: child.id } });

      expect(
        ok(await change(MONDAY_23, "day", [["14:00", "15:00"]])),
      ).toMatchObject({ trimmed: false });
      expect(await on(MONDAY_23)).toEqual([["14:00", "15:00"]]);
    });

    it("brings back the weekly Zuweisung when a date's change is reset", async () => {
      const { change, on, child, profile } = await fixture();
      ok(await change(MONDAY_23, "day", []));

      ok(await resetAssignmentDayAction(child.id, profile.id, MONDAY_23));

      expect(await on(MONDAY_23)).toEqual([["08:00", "12:00"]]);
    });

    it.each<[string, Partial<AssignmentChangeInput>, RegExp?]>([
      [
        "“Ab diesem Datum” in the past",
        { date: MONDAY_16, scope: "from" },
        /darf nicht in der Vergangenheit liegen/,
      ],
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
      ["a date in the past", { validFrom: "2026-11-17" }],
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
    describe.each(TIME_ZONES)(
      "copied into the Vertretungen, with the process set to %s",
      (timeZone) => {
        runInTimeZone(timeZone);

        const TUESDAY_24 = "2026-11-24";
        const MONDAY_DEC_7 = "2026-12-07";

        /**
         * The plan fixture with Vertretungen on two Mondays and a Tuesday (and
         * one last Monday), and a neighbouring child with Monday Vertretungen
         * of its own.
         */
        async function upcomingFixture() {
          const f = await planFixture();
          const sub = f.substitute.profile.id;
          await createVertretung(f.child.id, sub, { date: MONDAY_16 });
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

        it("adds a new Monday block to every Monday Vertretung from the plan's date on, and nothing else", async () => {
          const { child, sub, neighbour, other } = await upcomingFixture();
          actAs(admin);

          ok(
            await saveWeeklyPlanAction(
              weeklyPlan(child.id, TODAY, [
                [0, "08:00", "12:00"],
                [0, "13:00", "15:00"],
                [1, "08:00", "13:00"],
              ]),
            ),
          );

          for (const date of [MONDAY_23, MONDAY_30]) {
            expect(await vertretungBlocks(child.id, date)).toEqual([
              [sub, "08:00", "12:00"],
              [sub, "13:00", "15:00"],
            ]);
          }
          // Last Monday keeps the plan it had.
          expect(await vertretungBlocks(child.id, MONDAY_16)).toEqual([
            [sub, "08:00", "12:00"],
          ]);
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

        it("moves the times of the Monday Vertretungen with the Monday block", async () => {
          const { child, sub } = await upcomingFixture();
          actAs(admin);

          ok(
            await saveWeeklyPlanAction(
              weeklyPlan(child.id, TODAY, [
                [0, "09:00", "13:30"],
                [1, "08:00", "13:00"],
              ]),
            ),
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

        it("takes a removed block out of a Vertretung that keeps another block", async () => {
          const { child, sub } = await upcomingFixture();
          actAs(admin);

          ok(
            await saveWeeklyPlanAction(
              weeklyPlan(child.id, TODAY, [
                [0, "13:00", "15:00"],
                [1, "08:00", "13:00"],
              ]),
            ),
          );

          for (const date of [MONDAY_23, MONDAY_30]) {
            expect(await vertretungBlocks(child.id, date)).toEqual([
              [sub, "13:00", "15:00"],
            ]);
          }
        });

        it("rewrites only the Vertretung of a date changed on its own", async () => {
          const { child, sub } = await upcomingFixture();
          actAs(admin);

          ok(
            await setDayScheduleAction({
              childId: child.id,
              date: MONDAY_23,
              blocks: [{ startTime: "10:00", endTime: "12:00" }],
            }),
          );

          expect(await vertretungBlocks(child.id, MONDAY_23)).toEqual([
            [sub, "10:00", "12:00"],
          ]);
          expect(await vertretungBlocks(child.id, MONDAY_30)).toEqual([
            [sub, "08:00", "12:00"],
          ]);

          ok(await resetDayScheduleAction(child.id, MONDAY_23));
          expect(await vertretungBlocks(child.id, MONDAY_23)).toEqual([
            [sub, "08:00", "12:00"],
          ]);
        });

        // As decided for #432: the substitute keeps the day, with the
        // whole-day block a new Vertretung gets on a day without school.
        it("keeps the Vertretung of a date that now has no school, for the whole day", async () => {
          const { child, sub } = await upcomingFixture();
          actAs(admin);

          ok(
            await setDayScheduleAction({
              childId: child.id,
              date: MONDAY_23,
              blocks: [],
            }),
          );

          expect(await vertretungBlocks(child.id, MONDAY_23)).toEqual([
            [sub, "00:00", "23:59"],
          ]);
        });

        it("leaves the Vertretungen alone when a weekday without one changes", async () => {
          const { child } = await upcomingFixture();
          actAs(admin);
          const vertretungen = () =>
            prisma.childVertretung.findMany({ orderBy: { id: "asc" } });
          const before = await vertretungen();

          ok(
            await saveWeeklyPlanAction(
              weeklyPlan(child.id, TODAY, [
                [0, "08:00", "12:00"],
                [1, "08:00", "13:00"],
                [3, "08:00", "12:00"],
              ]),
            ),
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

      it("copies the Stundenplan of its date: a date's own Stundenplan, or the version in effect then", async () => {
        const { child, other } = await planFixture();
        // From Monday 23 November a new weekly plan: Monday 09:00–13:00.
        await prisma.schedulePlan.create({
          data: {
            childId: child.id,
            weekday: 0,
            validFrom: dateOnly("2026-11-23"),
            blocks: { create: { startTime: "09:00", endTime: "13:00" } },
          },
        });
        // Monday 30 November has a Stundenplan of its own.
        await prisma.scheduleDay.create({
          data: {
            childId: child.id,
            date: dateOnly("2026-11-30"),
            blocks: { create: [{ startTime: "10:00", endTime: "11:00" }] },
          },
        });
        actAs(admin);

        for (const date of ["2026-11-16", "2026-11-23", "2026-11-30"]) {
          ok(
            await createVertretungAction({
              childId: child.id,
              substituteProfileId: other.profile.id,
              date,
            }),
          );
        }

        expect(await vertretungBlocks(child.id, "2026-11-16")).toEqual([
          [other.profile.id, "08:00", "12:00"],
        ]);
        expect(await vertretungBlocks(child.id, "2026-11-23")).toEqual([
          [other.profile.id, "09:00", "13:00"],
        ]);
        expect(await vertretungBlocks(child.id, "2026-11-30")).toEqual([
          [other.profile.id, "10:00", "11:00"],
        ]);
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

  describe("Vertretung for one Schulbegleiter", () => {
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
        date = DAY,
      ) =>
        createVertretungAction({
          childId: f.child.id,
          substituteProfileId,
          replacedProfileId,
          date,
        });
      return { ...f, third, replace };
    }

    it("covers the replaced Schulbegleiter's Zuweisung within the Stundenplan, one Vertretung each", async () => {
      const { child, profile, other, substitute, third, replace } =
        await fixture();

      ok(await replace(profile.id, substitute.profile.id));
      ok(await replace(other.profile.id, third.profile.id));

      expect(await vertretungRows(child.id, DAY)).toEqual(
        [
          [profile.id, substitute.profile.id, "08:00", "12:00"],
          [other.profile.id, third.profile.id, "10:00", "12:00"],
          [other.profile.id, third.profile.id, "13:00", "14:00"],
        ].sort((a, b) => a[0].localeCompare(b[0])),
      );
      expect(await mayBook(third.user.id, child.id, DAY)).toBe(true);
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
      [
        "someone on a date whose Vertretung replaces everyone",
        /schon eine Vertretung/,
      ],
      ["someone with no Stundenplan time to cover", /nichts zu vertreten/],
    ])("refuses to replace %s, and stores nothing", async (why, message) => {
      const { child, profile, other, substitute, third, replace } =
        await fixture();
      let call: () => ReturnType<typeof replace>;
      switch (why) {
        case "someone not assigned that date":
          call = () => replace(other.profile.id, third.profile.id, TUESDAY);
          break;
        case "the substitute themselves":
          call = () => replace(profile.id, profile.id);
          break;
        case "someone who already has a Vertretung that date":
          ok(await replace(profile.id, substitute.profile.id));
          call = () => replace(profile.id, third.profile.id);
          break;
        case "someone on a date whose Vertretung replaces everyone":
          // The fixture's Vertretung on 9 November replaces everyone.
          call = () => replace(profile.id, third.profile.id, NEXT_MONDAY);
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

    it("changes and deletes only the Vertretung of the given replaced Schulbegleiter", async () => {
      const { child, profile, other, substitute, third, replace } =
        await fixture();
      ok(await replace(profile.id, substitute.profile.id));
      ok(await replace(other.profile.id, third.profile.id));

      ok(
        await updateVertretungAction(
          child.id,
          DAY,
          { substituteProfileId: third.profile.id },
          profile.id,
        ),
      );
      ok(await deleteVertretungAction(child.id, DAY, other.profile.id));

      expect(await vertretungRows(child.id, DAY)).toEqual([
        [profile.id, third.profile.id, "08:00", "12:00"],
      ]);
    });

    it("follows the Zuweisung and the Stundenplan when they change, each Vertretung on its own", async () => {
      const { child, profile, other, substitute, third, replace } =
        await fixture();
      ok(await replace(profile.id, substitute.profile.id));
      ok(await replace(other.profile.id, third.profile.id));
      const rowsOf = async (replaced: string) =>
        (await vertretungRows(child.id, DAY))
          .filter((r) => r[0] === replaced)
          .map((r) => r.slice(1));

      ok(
        await changeAssignmentAction({
          childId: child.id,
          profileId: other.profile.id,
          date: DAY,
          scope: "day",
          blocks: [{ startTime: "12:00", endTime: "15:00" }],
        }),
      );

      expect(await rowsOf(other.profile.id)).toEqual([
        [third.profile.id, "13:00", "15:00"],
      ]);
      expect(await rowsOf(profile.id)).toEqual([
        [substitute.profile.id, "08:00", "12:00"],
      ]);

      ok(
        await setDayScheduleAction({
          childId: child.id,
          date: DAY,
          blocks: [{ startTime: "09:00", endTime: "11:00" }],
        }),
      );

      expect(await rowsOf(profile.id)).toEqual([
        [substitute.profile.id, "09:00", "11:00"],
      ]);
      // Nothing of the other one's Zuweisung is left to cover: their
      // Vertretung keeps its times and stays recorded.
      expect(await rowsOf(other.profile.id)).toEqual([
        [third.profile.id, "13:00", "15:00"],
      ]);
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
