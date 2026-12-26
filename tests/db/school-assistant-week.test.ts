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
    startTime: null,
    endTime: null,
  });
  await assign(lena.id, sb.profile.id, 1);
  await assign(lena.id, sb.profile.id, 3, { startTime: null, endTime: null });
  await assign(unrelated.id, colleague.profile.id, 0);
  await createSchedule(lena.id, {
    weekday: 0,
    startTime: "08:00",
    endTime: "12:00",
  });
  await createSchedule(lena.id, {
    weekday: 1,
    startTime: "09:00",
    endTime: "13:00",
  });
  await createSchedule(lena.id, { weekday: 3 });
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
        // The Zuweisung within the Stundenplan of each date. On Thursday
        // someone else covers all of it; Friday's Vertretung is for another
        // Schulbegleiter, so it says nothing here.
        days: [
          {
            date: MONDAY,
            planned: [{ start: "08:00", end: "12:00", vertretung: false }],
            replaced: false,
            timeUnknown: false,
          },
          {
            date: "2026-11-17",
            planned: [{ start: "09:00", end: "12:00", vertretung: false }],
            replaced: false,
            timeUnknown: false,
          },
          {
            date: "2026-11-19",
            planned: [],
            replaced: true,
            timeUnknown: false,
          },
        ],
        absenceDates: ["2026-11-17"],
      });
      expect(byName["Tom Berg"]).toMatchObject({
        days: [
          {
            date: "2026-11-18",
            planned: [{ start: "09:00", end: "13:00", vertretung: true }],
            replaced: false,
            timeUnknown: false,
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
          indirect: false,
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
    for (const weekday of [0, 1, 2, 3, 4]) {
      await prisma.assignmentPlan.create({
        data: {
          childId: lena.id,
          profileId: sb.profile.id,
          weekday,
          validFrom: new Date("2026-11-18T00:00:00.000Z"),
          blocks: { create: { startTime: "10:00", endTime: "12:00" } },
        },
      });
    }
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
        weekday: 0,
        validFrom: new Date("2026-11-09T00:00:00.000Z"),
      },
    });
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(sb.profile.id, MONDAY));

    expect(week.children.map((c) => c.name)).toEqual(["Lena Fischer"]);
    expect(
      week.children[0].days.flatMap((d) =>
        d.planned.map((p) => `${d.date} ${p.start}-${p.end}`),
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

  it("sends the child of an entry they are not planned with, without days", async () => {
    const { user, profile } = await createSchoolAssistant();
    const child = await createChild({ firstName: "Nora", lastName: "Neu" });
    const entry = await createEntry({
      userId: user.id,
      childId: child.id,
      date: MONDAY,
    });
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(profile.id, MONDAY));

    expect(week.children.map((c) => [c.name, c.days])).toEqual([
      ["Nora Neu", []],
    ]);
    expect(week.entries.map((e) => e.id)).toEqual([entry.id]);
  });

  it("sends indirect services for a child with their kind", async () => {
    const { user, profile } = await createSchoolAssistant();
    const child = await createChild();
    const talk = await createEntry({
      userId: user.id,
      childId: child.id,
      date: MONDAY,
      type: "INDIRECT",
    });
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(profile.id, MONDAY));

    expect(week.children.map((c) => c.id)).toEqual([child.id]);
    expect(week.entries).toMatchObject([
      { id: talk.id, childId: child.id, indirect: true },
    ]);
  });

  // Time someone else reported a Vertretung for is not missing from the
  // planned person; their own report is one of their entries instead.
  it("sends with each child when others reported a Vertretung for it, never the Schulbegleiter's own", async () => {
    const f = await weekFixture();
    const report = async (
      userId: string,
      child: { id: string; firstName: string; lastName: string },
      date: string,
      startTime: string,
      endTime: string,
      deleted = false,
    ) => {
      const request = await prisma.pendingVertretungRequest.create({
        data: {
          substituteUserId: userId,
          childNameText: `${child.firstName} ${child.lastName}`,
          date: new Date(`${date}T00:00:00.000Z`),
          startTime,
          endTime,
          signatureKey: "signatures/events/test/report.png",
          status: "RESOLVED",
          resolvedChildId: child.id,
        },
      });
      return createEntry({
        userId,
        childId: child.id,
        date,
        startTime,
        endTime,
        requestId: request.id,
        deleted,
      });
    };
    const colleague = f.colleague.user.id;
    await report(colleague, f.lena, MONDAY, "08:00", "09:30");
    await report(colleague, f.tom, "2026-11-18", "10:00", "11:00");
    const own = await report(f.sb.user.id, f.tom, MONDAY, "14:00", "15:00");
    // Deleted, or in the next week: not sent.
    await report(colleague, f.lena, MONDAY, "10:00", "11:00", true);
    await report(colleague, f.lena, "2026-11-23", "08:00", "09:00");
    actAs(admin);

    const week = ok(
      await getSchoolAssistantWeekAction(f.sb.profile.id, MONDAY),
    );

    const reported = Object.fromEntries(
      week.children.map((c) => [c.name, c.reported]),
    );
    // Only the time: nothing says who reported it.
    expect(reported).toEqual({
      "Lena Fischer": [{ date: MONDAY, startTime: "08:00", endTime: "09:30" }],
      "Tom Berg": [
        { date: "2026-11-18", startTime: "10:00", endTime: "11:00" },
      ],
    });
    expect(week.entries.map((e) => e.id).sort()).toEqual(
      [f.work.id, own.id].sort(),
    );
  });

  it("plans someone who covers two people of a child at the same time once", async () => {
    const { profile } = await createSchoolAssistant();
    const child = await createChild();
    await createSchedule(child.id, { weekday: 0 });
    const whole = { date: MONDAY, startTime: null, endTime: null };
    await createVertretung(child.id, profile.id, whole);
    await createVertretung(child.id, profile.id, whole);
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(profile.id, MONDAY));

    expect(week.children[0].days[0].planned).toEqual([
      { start: "08:00", end: "12:00", vertretung: true },
    ]);
  });

  // Decided 2026-12-24: a Vertretung that a plan change left with nothing to
  // cover counts nowhere, so it plans the substitute no time ("Geplant",
  // Minusstunden), also when its own times still lie in the Stundenplan.
  it("plans no time for a Vertretung left with nothing to cover, even with times in the Stundenplan", async () => {
    const anna = await createSchoolAssistant();
    const ben = await createSchoolAssistant();
    const lena = await createChild({ firstName: "Lena", lastName: "Fischer" });
    await createSchedule(lena.id, {
      weekday: 0,
      startTime: "08:00",
      endTime: "12:00",
    });
    await assign(lena.id, anna.profile.id, 0);
    await createVertretung(lena.id, ben.profile.id, {
      date: MONDAY,
      replacedProfileId: anna.profile.id,
      startTime: "08:00",
      endTime: "10:00",
    });
    // Anna is changed to 10–12 for that Monday: nothing of 08–10 is hers.
    await prisma.assignmentDay.create({
      data: {
        childId: lena.id,
        profileId: anna.profile.id,
        date: new Date(`${MONDAY}T00:00:00.000Z`),
        blocks: { create: { startTime: "10:00", endTime: "12:00" } },
      },
    });
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(ben.profile.id, MONDAY));

    expect(week.children.flatMap((c) => c.days)).toEqual([]);
  });

  it("sends no day for a Zuweisung that lies outside the Stundenplan, also in the holidays", async () => {
    // Ida has lessons 08:00–11:30 on Thursdays and Fridays; the Zuweisung is
    // 13:00–14:00, so it covers nothing. Friday is a holiday at her school.
    const { profile } = await createSchoolAssistant();
    const holidays = await createHolidayPlan({
      holidays: [
        { name: "Brückentag", startDate: "2026-11-20", endDate: "2026-11-20" },
      ],
    });
    const school = await createSchool({ holidayPlanId: holidays.id });
    const ida = await createChild({ firstName: "Ida", schoolId: school.id });
    for (const weekday of [3, 4]) {
      await createSchedule(ida.id, {
        weekday,
        startTime: "08:00",
        endTime: "11:30",
      });
      await assign(ida.id, profile.id, weekday, {
        startTime: "13:00",
        endTime: "14:00",
      });
    }
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(profile.id, MONDAY));

    expect(week.children.flatMap((c) => c.days)).toEqual([]);
  });

  // Decided 2026-12-24: the Schulbegleiter's calendar shows their weekly
  // Zuweisung where a change for that day took it away, to add back. The
  // child's lessons are not sent (2026-12-25).
  it("sends the weekly time a change for the day took away, also for a day taken away entirely", async () => {
    const { profile } = await createSchoolAssistant();
    const lena = await createChild({ firstName: "Lena", lastName: "Fischer" });
    for (const weekday of [0, 1, 3]) {
      await createSchedule(lena.id, {
        weekday,
        startTime: "08:00",
        endTime: "12:00",
      });
      await assign(lena.id, profile.id, weekday);
    }
    // Tuesday 09–10 for that day only; Thursday taken away for that day.
    await prisma.assignmentDay.create({
      data: {
        childId: lena.id,
        profileId: profile.id,
        date: new Date("2026-11-17T00:00:00.000Z"),
        blocks: { create: { startTime: "09:00", endTime: "10:00" } },
      },
    });
    await prisma.assignmentDay.create({
      data: {
        childId: lena.id,
        profileId: profile.id,
        date: new Date("2026-11-19T00:00:00.000Z"),
      },
    });
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(profile.id, MONDAY));

    expect(week.children[0].days).toEqual([
      {
        date: MONDAY,
        planned: [{ start: "08:00", end: "12:00", vertretung: false }],
        replaced: false,
        timeUnknown: false,
        regular: [],
      },
      {
        date: "2026-11-17",
        planned: [{ start: "09:00", end: "10:00", vertretung: false }],
        replaced: false,
        timeUnknown: false,
        regular: [
          { start: "08:00", end: "09:00" },
          { start: "10:00", end: "12:00" },
        ],
      },
      {
        date: "2026-11-19",
        planned: [],
        replaced: false,
        timeUnknown: false,
        regular: [{ start: "08:00", end: "12:00" }],
      },
    ]);
  });

  // "teilweise außerhalb" is gone (decided by the developer 2026-12-24): a
  // Zuweisung reaching beyond a Stundenplan shortened later sends only its
  // time inside, with nothing of its own about the rest.
  it("sends only the time inside a Stundenplan shortened later", async () => {
    const { profile } = await createSchoolAssistant();
    const lena = await createChild({ firstName: "Lena", lastName: "Fischer" });
    await createSchedule(lena.id, {
      weekday: 1,
      startTime: "08:00",
      endTime: "12:00",
    });
    await assign(lena.id, profile.id, 1);
    // Tuesday's Stundenplan shortened to 08–10 for that day only.
    await prisma.scheduleDay.create({
      data: {
        childId: lena.id,
        date: new Date("2026-11-17T00:00:00.000Z"),
        blocks: { create: { startTime: "08:00", endTime: "10:00" } },
      },
    });
    actAs(admin);

    const week = ok(await getSchoolAssistantWeekAction(profile.id, MONDAY));

    expect(week.children[0].days).toEqual([
      {
        date: "2026-11-17",
        planned: [{ start: "08:00", end: "10:00", vertretung: false }],
        replaced: false,
        timeUnknown: false,
        regular: [],
      },
    ]);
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
