import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@/generated/prisma";
import {
  changeAssignmentAction,
  getPlanningChildrenAction,
  saveSchoolAssistantWeeklyPlanAction,
} from "@/features/children/actions";
import type { SchoolAssistantWeeklyPlanInput } from "@/features/children/schemas";
import { prisma } from "@/lib/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import { actAs, type TestUser } from "../session";
import { runInTimeZone } from "../time-zone";
import { TIME_ZONES, describeAdminOnly } from "./fixtures/children-admin";
import {
  assign,
  createChild,
  createHolidayPlan,
  createMonthlyReport,
  createPool,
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

// The Schulbegleiter's own calendar, where an admin plans them: the weekly
// schedule with several children at once, saved completely or not at all, and
// the list of children they can be planned with. Both calendars change the
// same Zuweisungen; the rules of a single one are in children-planning.test.ts.

// "Today" is Wednesday 18 November 2026.
const MONDAY = "2026-11-23";
const TUESDAY = "2026-11-24";
const WEDNESDAY = "2026-11-25";
const WHOLE = { startTime: null, endTime: null };
const time = (startTime: string, endTime: string) => ({ startTime, endTime });

/**
 * Lena at school on Monday and Wednesday 08:00–12:00, accompanied on Monday;
 * Tom at school on Monday 08:00–14:00, not accompanied yet.
 */
async function fixture() {
  const { user, profile } = await createSchoolAssistant();
  const lena = await createChild({ firstName: "Lena", lastName: "Adler" });
  const tom = await createChild({ firstName: "Tom", lastName: "Berg" });
  await createSchedule(lena.id);
  await createSchedule(lena.id, { weekday: 2 });
  await createSchedule(tom.id, { endTime: "14:00" });
  await assign(lena.id, profile.id, 0);
  return { user, profile, lena, tom };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** The Zuweisung versions of a person: "Lena 0 2000-01-01 08:00-12:00". */
async function versions(profileId: string) {
  const rows = await prisma.assignmentPlan.findMany({
    where: { profileId },
    include: {
      blocks: { orderBy: { startTime: "asc" } },
      child: { select: { firstName: true } },
    },
    orderBy: [
      { child: { firstName: "asc" } },
      { weekday: "asc" },
      { validFrom: "asc" },
    ],
  });
  return rows.map((r) =>
    [
      r.child.firstName,
      r.weekday,
      formatIsoDateUtc(r.validFrom),
      r.blocks
        .map((b) => (b.startTime ? `${b.startTime}-${b.endTime}` : "ganz"))
        .join("+") || "nichts",
    ].join(" "),
  );
}

describeDb("children: the weekly schedule of a Schulbegleiter", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-18T11:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  const save = (
    f: Fixture,
    changes: SchoolAssistantWeeklyPlanInput["changes"],
    more: Partial<SchoolAssistantWeeklyPlanInput> = {},
  ) =>
    saveSchoolAssistantWeeklyPlanAction({
      profileId: f.profile.id,
      validFrom: WEDNESDAY,
      changes,
      ...more,
    });

  async function refused(call: () => ReturnType<typeof save>, message: RegExp) {
    const before = await databaseSnapshot();
    const result = await call();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(message);
    expect(await databaseSnapshot()).toEqual(before);
  }

  describeAdminOnly<Fixture>(fixture, (f) => f.user, [
    {
      name: "saveSchoolAssistantWeeklyPlanAction",
      call: (f) =>
        save(f, [{ childId: f.tom.id, weekday: 0, blocks: [WHOLE] }]),
      outcome: async (f) => {
        expect(await versions(f.profile.id)).toContain(
          `Tom 0 ${WEDNESDAY} ganz`,
        );
      },
    },
    {
      name: "getPlanningChildrenAction",
      readOnly: true,
      call: (f) => getPlanningChildrenAction(f.profile.id, MONDAY),
      outcome: async (_f, data) => {
        expect(
          (data as { children: { name: string }[] }).children.map(
            (c) => c.name,
          ),
        ).toEqual(["Lena Adler", "Tom Berg"]);
      },
    },
  ]);

  describe("saving", () => {
    beforeEach(() => actAs(admin));

    it("saves several children and weekdays from the date on, and only those named", async () => {
      const f = await fixture();

      ok(
        await save(f, [
          { childId: f.lena.id, weekday: 0, blocks: [] },
          { childId: f.lena.id, weekday: 2, blocks: [WHOLE] },
          {
            childId: f.tom.id,
            weekday: 0,
            blocks: [time("08:00", "10:00"), time("12:00", "14:00")],
          },
        ]),
      );

      expect(await versions(f.profile.id)).toEqual([
        "Lena 0 2000-01-01 08:00-12:00",
        `Lena 0 ${WEDNESDAY} nichts`,
        `Lena 2 ${WEDNESDAY} ganz`,
        `Tom 0 ${WEDNESDAY} 08:00-10:00+12:00-14:00`,
      ]);
    });

    it("replaces a change planned for later on that weekday only, and lists it first", async () => {
      const f = await fixture();
      for (const [weekday, validFrom] of [
        [0, "2026-12-07"],
        [2, "2026-12-09"],
      ] as const) {
        await prisma.assignmentPlan.create({
          data: {
            childId: f.lena.id,
            profileId: f.profile.id,
            weekday,
            validFrom: dateOnly(validFrom),
            blocks: { create: [WHOLE] },
          },
        });
      }

      const { later } = ok(
        await getPlanningChildrenAction(f.profile.id, WEDNESDAY),
      );
      expect(later).toEqual([
        { childId: f.lena.id, weekday: 0, validFrom: "2026-12-07" },
        { childId: f.lena.id, weekday: 2, validFrom: "2026-12-09" },
      ]);

      ok(
        await save(f, [
          { childId: f.lena.id, weekday: 0, blocks: [time("09:00", "11:00")] },
        ]),
      );
      expect(await versions(f.profile.id)).toEqual([
        "Lena 0 2000-01-01 08:00-12:00",
        `Lena 0 ${WEDNESDAY} 09:00-11:00`,
        "Lena 2 2026-12-09 ganz",
      ]);
    });

    it("keeps dates changed for one day, the start date included", async () => {
      const f = await fixture();
      for (const date of [MONDAY, WEDNESDAY]) {
        ok(
          await changeAssignmentAction({
            childId: f.lena.id,
            profileId: f.profile.id,
            date,
            scope: "day",
            blocks: [time("09:00", "10:00")],
          }),
        );
      }

      ok(
        await save(f, [
          { childId: f.lena.id, weekday: 0, blocks: [WHOLE] },
          { childId: f.lena.id, weekday: 2, blocks: [WHOLE] },
        ]),
      );

      const days = await prisma.assignmentDay.findMany({
        orderBy: { date: "asc" },
      });
      expect(days.map((d) => formatIsoDateUtc(d.date))).toEqual([
        MONDAY,
        WEDNESDAY,
      ]);
    });

    it("saves nothing when one of two children doesn't fit, and says which", async () => {
      const f = await fixture();
      await refused(
        () =>
          save(f, [
            { childId: f.lena.id, weekday: 2, blocks: [WHOLE] },
            {
              childId: f.tom.id,
              weekday: 0,
              blocks: [time("15:00", "16:00")],
            },
          ]),
        /^Tom Berg, Montag: Die Zeit 15:00–16:00 liegt außerhalb des Stundenplans/,
      );
      await refused(
        () => save(f, [{ childId: f.tom.id, weekday: 1, blocks: [WHOLE] }]),
        /^Tom Berg, Dienstag: .*keinen Unterricht/,
      );
    });

    it("refuses a time past the Stundenplan, and saves it with the weekly Stundenplan extended once asked", async () => {
      const f = await fixture();
      actAs(admin);
      const change = {
        childId: f.lena.id,
        weekday: 0,
        blocks: [time("08:00", "13:00")],
      };

      await refused(
        () => save(f, [change]),
        /^Lena Adler, Montag: Die Zeit 12:00–13:00 liegt außerhalb des Stundenplans an diesem Wochentag/,
      );

      ok(await save(f, [{ ...change, extendSchedule: true }]));
      expect(await versions(f.profile.id)).toContain(
        `Lena 0 ${WEDNESDAY} 08:00-13:00`,
      );
      const plan = await prisma.schedulePlan.findMany({
        where: { childId: f.lena.id, weekday: 0 },
        include: { blocks: true },
        orderBy: { validFrom: "asc" },
      });
      expect(
        plan.map((p) => [
          formatIsoDateUtc(p.validFrom),
          p.blocks.map((b) => `${b.startTime}-${b.endTime}`),
        ]),
      ).toEqual([
        ["2000-01-01", ["08:00-12:00"]],
        [WEDNESDAY, ["08:00-13:00"]],
      ]);
      // Tom's Stundenplan stays as it was.
      expect(
        await prisma.schedulePlan.count({ where: { childId: f.tom.id } }),
      ).toBe(1);
    });

    it("may start in the holidays", async () => {
      const f = await fixture();
      const plan = await createHolidayPlan({
        holidays: [
          { name: "Herbstferien", startDate: WEDNESDAY, endDate: WEDNESDAY },
        ],
      });
      const school = await createSchool({ holidayPlanId: plan.id });
      await prisma.child.update({
        where: { id: f.lena.id },
        data: { schoolId: school.id },
      });

      ok(await save(f, [{ childId: f.lena.id, weekday: 2, blocks: [WHOLE] }]));
    });

    it("refuses a change of a month they handed over, for all children", async () => {
      const f = await fixture();
      await createMonthlyReport(f.user.id, { year: 2026, month: 10 });
      const changes = [
        { childId: f.tom.id, weekday: 0, blocks: [WHOLE] },
        { childId: f.lena.id, weekday: 2, blocks: [WHOLE] },
      ];
      await refused(
        () => save(f, changes, { validFrom: "2026-10-01" }),
        /Oktober 2026/,
      );
      ok(await save(f, changes, { validFrom: "2026-11-01" }));
    });

    it("asks before it empties a Vertretung, and saves once confirmed", async () => {
      const f = await fixture();
      const substitute = await createSchoolAssistant();
      await createVertretung(f.lena.id, substitute.profile.id, {
        replacedProfileId: f.profile.id,
        date: "2026-11-30",
      });
      const changes = [
        { childId: f.lena.id, weekday: 0, blocks: [] },
        { childId: f.tom.id, weekday: 0, blocks: [WHOLE] },
      ];
      const before = await versions(f.profile.id);

      expect(ok(await save(f, changes))).toMatchObject({
        success: false,
        emptied: [{ date: "2026-11-30" }],
      });
      expect(await versions(f.profile.id)).toEqual(before);

      expect(ok(await save(f, changes, { confirmed: true }))).toEqual({
        success: true,
      });
      expect(await versions(f.profile.id)).toContain(
        `Lena 0 ${WEDNESDAY} nichts`,
      );
    });

    it("lets two admins save the same children at once, in opposite order", async () => {
      const f = await fixture();
      const other = await createSchoolAssistant();
      const lena = { childId: f.lena.id, weekday: 0, blocks: [WHOLE] };
      const tom = { childId: f.tom.id, weekday: 0, blocks: [WHOLE] };

      const results = await Promise.all([
        save(f, [lena, tom]),
        save(f, [tom, lena], { profileId: other.profile.id }),
        save(f, [tom, lena]),
      ]);

      for (const r of results) ok(r);
      expect(await versions(other.profile.id)).toEqual([
        `Lena 0 ${WEDNESDAY} ganz`,
        `Tom 0 ${WEDNESDAY} ganz`,
      ]);
    });

    it("refuses a child or Schulbegleiter deleted meanwhile", async () => {
      const f = await fixture();
      const lena = { childId: f.lena.id, weekday: 2, blocks: [WHOLE] };
      await refused(
        () => save(f, [lena, { childId: "gone", weekday: 0, blocks: [] }]),
        /Kind nicht gefunden/,
      );
      await refused(
        () => save(f, [lena], { profileId: "gone" }),
        /Schulbegleiter wurde nicht gefunden/,
      );
    });

    it("refuses input that is not a schedule", async () => {
      const f = await fixture();
      const day = (
        blocks: SchoolAssistantWeeklyPlanInput["changes"][0]["blocks"],
      ) => ({ childId: f.lena.id, weekday: 0, blocks });
      await refused(() => save(f, []), /nichts geändert/);
      await refused(() => save(f, [day([]), day([WHOLE])]), /doppelt/);
      await refused(
        () => save(f, [day([time("08:00", "10:00"), time("09:00", "11:00")])]),
        /überschneiden/,
      );
      await refused(
        () => save(f, [day([WHOLE, time("09:00", "11:00")])]),
        /Ganzer Tag/,
      );
    });
  });

  describe("the children to plan with", () => {
    beforeEach(() => actAs(admin));

    const children = async (f: Fixture, date: string) =>
      ok(await getPlanningChildrenAction(f.profile.id, date)).children;

    it("are those with a Stundenplan, or with a Zuweisung of theirs; no other pool children", async () => {
      const f = await fixture();
      const noPlan = await createChild({ firstName: "Ohne", lastName: "Plan" });
      const old = await createChild({ firstName: "Alt", lastName: "Fall" });
      await assign(old.id, f.profile.id, 0);
      const inPool = await createChild({ firstName: "Im", lastName: "Pool" });
      await createSchedule(inPool.id);
      await createPool({ childIds: [inPool.id] });

      const result = ok(await getPlanningChildrenAction(f.profile.id, MONDAY));
      const listed = result.children;
      const names = listed.map((c) => c.name);

      expect(names).toEqual(["Lena Adler", "Tom Berg", "Alt Fall"]);
      expect(names).not.toContain(`${noPlan.firstName} ${noPlan.lastName}`);
      // Whether a Stundenplan says when: the form asks about extending it
      // only then.
      expect(listed.map((c) => c.hasSchedule)).toEqual([true, true, false]);
      // The child without a Stundenplan by name only, for "+" → Zuweisung to
      // say a Stundenplan comes first (decided by the developer
      // 2026-12-24); still no other pool's child.
      expect(result.withoutStundenplan).toEqual([
        { id: noPlan.id, name: "Ohne Plan" },
      ]);
    });

    it("carry only names, times and whether there is a Stundenplan", async () => {
      const f = await fixture();
      const [lena] = await children(f, MONDAY);
      expect(Object.keys(lena).sort()).toEqual([
        "day",
        "hasSchedule",
        "id",
        "name",
        "week",
      ]);
    });

    describe.each(TIME_ZONES)("with the process set to %s", (timeZone) => {
      runInTimeZone(timeZone);

      it("show the weekly plan, and the date's own changes", async () => {
        const f = await fixture();
        ok(
          await changeAssignmentAction({
            childId: f.lena.id,
            profileId: f.profile.id,
            date: MONDAY,
            scope: "day",
            blocks: [],
          }),
        );

        const [lena, tom] = await children(f, MONDAY);
        const lessons = [{ start: "08:00", end: "12:00" }];
        expect(lena.week[0]).toEqual({ lessons, windows: lessons });
        expect(lena.week[2]).toEqual({ lessons, windows: [] });
        expect(lena.day).toEqual({
          lessons,
          windows: [],
          changed: true,
          holiday: false,
        });
        expect(tom.day).toMatchObject({ changed: false, windows: [] });
        const [, tomTuesday] = await children(f, TUESDAY);
        expect(tomTuesday.day.lessons).toEqual([]);
      });
    });
  });
});
