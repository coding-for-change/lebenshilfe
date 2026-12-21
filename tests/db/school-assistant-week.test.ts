import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { EventType, Role } from "@/generated/prisma";
import { getSchoolAssistantWeekAction } from "@/features/school-assistants/actions";
import type { SerializedSchoolAssistantWeek } from "@/features/school-assistants/serialize";
import { actAs, type TestUser } from "../session";
import {
  asText,
  assign,
  createAbsence,
  createChild,
  createEntry,
  createHolidayPlan,
  createSchedule,
  createSchool,
  createSchoolAssistant,
  createUser,
  createVertretung,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";
import { TIME_ZONES, describeAdminOnly } from "./fixtures/children-admin";
import { runInTimeZone } from "../time-zone";

// The admin's read-only calendar of one Schulbegleiter (Kalender tab of the
// Schulbegleiter detail): the week's children with what the calendar needs
// to plan them, and the Schulbegleiter's own entries and sick days. It reads
// across school-assistants, children and timesheet (use case
// get-school-assistant-week).
//
// The week of Monday 16 November 2026.

const MONDAY = "2026-11-16";
const BESCHEID = "Bescheid vom 01.09.2026, nur für die Verwaltung";
const BEMERKUNG = "Bemerkung nur für die Verwaltung";

/**
 * A Schulbegleiter assigned to Lena on Mondays and Tuesdays, covering Tom by
 * Vertretung on Wednesday 18 November. Lena is sick on Tuesday; her school
 * has holidays on Friday. Someone else covers Lena on Thursday. The
 * Schulbegleiter recorded work on Monday and reported sick on Tuesday; a
 * colleague and an unrelated child are there too, to show nothing of theirs
 * comes back.
 */
async function weekFixture() {
  const sb = await createSchoolAssistant();
  const colleague = await createSchoolAssistant();
  const holidays = await createHolidayPlan({
    holidays: [
      { name: "Brückentag", startDate: "2026-11-20", endDate: "2026-11-20" },
    ],
  });
  const school = await createSchool({
    name: "Grundschule Nord",
    holidayPlanId: holidays.id,
  });
  const lena = await createChild({
    firstName: "Lena",
    lastName: "Fischer",
    schoolId: school.id,
    bescheid: BESCHEID,
    bemerkung: BEMERKUNG,
  });
  const tom = await createChild({ firstName: "Tom", lastName: "Berg" });
  const unrelated = await createChild({ firstName: "Ida", lastName: "Kern" });
  await assign(lena.id, sb.profile.id, 0, {
    startTime: "00:00",
    endTime: "23:59",
  });
  await assign(lena.id, sb.profile.id, 1);
  await assign(unrelated.id, colleague.profile.id, 0);
  await createSchedule(lena.id, {
    weekday: 0,
    startTime: "08:00",
    endTime: "12:00",
  });
  await createSchedule(tom.id, {
    weekday: 2,
    startTime: "09:00",
    endTime: "13:00",
  });
  await createAbsence(lena.id, { date: "2026-11-17" });
  await createVertretung(tom.id, sb.profile.id, {
    date: "2026-11-18",
    startTime: "09:00",
    endTime: "13:00",
  });
  // The colleague stands in for the Schulbegleiter on Thursday; on Friday
  // someone stands in for another Schulbegleiter of Lena, not for them.
  await createVertretung(lena.id, colleague.profile.id, {
    date: "2026-11-19",
    replacedProfileId: sb.profile.id,
  });
  const other = await createSchoolAssistant();
  await createVertretung(lena.id, colleague.profile.id, {
    date: "2026-11-20",
    replacedProfileId: other.profile.id,
  });
  // Outside the week: must not count.
  await createVertretung(unrelated.id, sb.profile.id, { date: "2026-11-30" });
  const work = await createEntry({
    userId: sb.user.id,
    childId: lena.id,
    date: MONDAY,
    startTime: "08:00",
    endTime: "12:30",
    note: "Ausflug",
    signatureKey: "signatures/events/sb/monday.png",
  });
  await createEntry({
    userId: sb.user.id,
    date: "2026-11-17",
    type: EventType.SICK,
    startTime: null,
    endTime: null,
  });
  await createEntry({
    userId: colleague.user.id,
    childId: lena.id,
    date: MONDAY,
  });
  return { sb, colleague, lena, tom, unrelated, work };
}

type WeekFixture = Awaited<ReturnType<typeof weekFixture>>;

describeDb("school assistants: calendar week", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    actAs(null);
  });

  describeAdminOnly<WeekFixture>(weekFixture, (f) => f.sb.user, [
    {
      name: "getSchoolAssistantWeekAction",
      readOnly: true,
      call: (f) => getSchoolAssistantWeekAction(f.sb.profile.id, MONDAY),
      outcome: async (f, data) => {
        expect(
          (data as SerializedSchoolAssistantWeek).children.map((c) => c.id),
        ).toEqual(expect.arrayContaining([f.lena.id, f.tom.id]));
      },
    },
  ]);

  describe.each(TIME_ZONES)("with the process set to %s", (timeZone) => {
    runInTimeZone(timeZone);

    it("sends the week's children with their plan, and the Schulbegleiter's own entries and sick days", async () => {
      const f = await weekFixture();
      actAs(admin);

      const week = ok(
        await getSchoolAssistantWeekAction(f.sb.profile.id, MONDAY),
      );

      expect(week.weekStart).toBe(MONDAY);
      const byName = Object.fromEntries(week.children.map((c) => [c.name, c]));
      expect(Object.keys(byName).sort()).toEqual(["Lena Fischer", "Tom Berg"]);

      expect(byName["Lena Fischer"]).toMatchObject({
        id: f.lena.id,
        schoolName: "Grundschule Nord",
        holidays: [
          {
            name: "Brückentag",
            startDate: "2026-11-20",
            endDate: "2026-11-20",
          },
        ],
        // The Zuweisung windows per date: Mondays and Tuesdays.
        slots: [
          { date: MONDAY, startTime: "00:00", endTime: "23:59" },
          { date: "2026-11-17", startTime: "08:00", endTime: "12:00" },
        ],
        // Someone else covers Lena: for them on Thursday, for another
        // Schulbegleiter on Friday.
        vertretungen: [
          {
            date: "2026-11-19",
            startTime: "08:00",
            endTime: "12:00",
            bySelf: false,
            replacesSelf: true,
          },
          {
            date: "2026-11-20",
            startTime: "08:00",
            endTime: "12:00",
            bySelf: false,
            replacesSelf: false,
          },
        ],
        absenceDates: ["2026-11-17"],
      });
      // Every date of the week has Lena's Stundenplan (a version from
      // 2000-01-01): Monday's block, the other days none.
      expect(byName["Lena Fischer"].scheduleDays).toHaveLength(7);
      expect(byName["Lena Fischer"].scheduleDays[0]).toEqual({
        date: MONDAY,
        blocks: [{ startTime: "08:00", endTime: "12:00" }],
      });
      expect(byName["Tom Berg"]).toMatchObject({
        slots: [],
        vertretungen: [
          {
            date: "2026-11-18",
            startTime: "09:00",
            endTime: "13:00",
            bySelf: true,
            replacesSelf: false,
          },
        ],
      });

      expect(week.entries).toEqual([
        {
          id: f.work.id,
          childId: f.lena.id,
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:30",
          signed: true,
          note: "Ausflug",
        },
      ]);
      expect(week.sickDates).toEqual(["2026-11-17"]);
    });
  });

  it("follows the Zuweisung of each date: a new version mid-week, a one-day change, and a child no longer assigned", async () => {
    const sb = await createSchoolAssistant();
    const lena = await createChild({ firstName: "Lena", lastName: "Fischer" });
    const ida = await createChild({ firstName: "Ida", lastName: "Kern" });
    // Lena: every weekday 08–12, from Wednesday only 10–12; on Tuesday
    // 09–10 for that day only.
    for (const weekday of [0, 1, 2, 3, 4]) {
      await assign(lena.id, sb.profile.id, weekday);
    }
    await prisma.assignmentPlan.create({
      data: {
        childId: lena.id,
        profileId: sb.profile.id,
        validFrom: new Date("2026-11-18T00:00:00.000Z"),
        blocks: {
          create: [0, 1, 2, 3, 4].map((weekday) => ({
            childId: lena.id,
            profileId: sb.profile.id,
            weekday,
            startTime: "10:00",
            endTime: "12:00",
          })),
        },
      },
    });
    await prisma.assignmentDay.create({
      data: {
        childId: lena.id,
        profileId: sb.profile.id,
        date: new Date("2026-11-17T00:00:00.000Z"),
        blocks: { create: { startTime: "09:00", endTime: "10:00" } },
      },
    });
    // Ida: assigned until the week before only.
    await assign(ida.id, sb.profile.id, 0);
    await prisma.assignmentPlan.create({
      data: {
        childId: ida.id,
        profileId: sb.profile.id,
        validFrom: new Date("2026-11-09T00:00:00.000Z"),
      },
    });
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(sb.profile.id, MONDAY));

    expect(week.children.map((c) => c.name)).toEqual(["Lena Fischer"]);
    expect(
      week.children[0].slots.map(
        (s) => `${s.date} ${s.startTime}-${s.endTime}`,
      ),
    ).toEqual([
      "2026-11-16 08:00-12:00",
      "2026-11-17 09:00-10:00",
      "2026-11-18 10:00-12:00",
      "2026-11-19 10:00-12:00",
      "2026-11-20 10:00-12:00",
    ]);
  });

  it("sends no sensitive data of the children (Bescheid, Bemerkung)", async () => {
    const f = await weekFixture();
    actAs(admin);

    const text = asText(
      ok(await getSchoolAssistantWeekAction(f.sb.profile.id, MONDAY)),
    );

    expect(text).not.toContain(BESCHEID);
    expect(text).not.toContain(BEMERKUNG);
  });

  it("sends no entries for a Schulbegleiter whose invitation is still pending", async () => {
    const child = await createChild();
    const pending = await prisma.schoolAssistantProfile.create({
      data: { email: "pending@example.test", name: "Noch eingeladen" },
    });
    await assign(child.id, pending.id, 0);
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(pending.id, MONDAY));

    expect(week.children.map((c) => c.id)).toEqual([child.id]);
    expect(week.entries).toEqual([]);
    expect(week.sickDates).toEqual([]);
  });

  it("refuses an unknown Schulbegleiter and an impossible date", async () => {
    const { profile } = await createSchoolAssistant();
    actAs(admin);

    expect(
      await getSchoolAssistantWeekAction("no-such-profile", MONDAY),
    ).toEqual({ ok: false, error: "Schulbegleiter nicht gefunden." });
    const impossible = await getSchoolAssistantWeekAction(
      profile.id,
      "2026-02-30",
    );
    expect(impossible.ok).toBe(false);
    expect(await prisma.schoolAssistantProfile.count()).toBe(1);
  });
});
