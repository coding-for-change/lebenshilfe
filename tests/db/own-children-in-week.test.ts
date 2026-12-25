import { beforeEach, expect, it } from "vitest";
import { getOwnChildrenInWeekOfAction } from "@/features/timesheet/actions";
import { prisma } from "@/lib/prisma";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  asText,
  assign,
  createChild,
  createEntry,
  createHolidayPlan,
  createSchedule,
  createSchool,
  createSchoolAssistant,
  createVertretung,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// The entry form asks for the children of a date the start page has not
// loaded, such as a day recorded more than six months late. It gets the
// caller's own assigned children of that week and what the form needs of them.
// The day and week views show the same week with what the caller recorded.

// Monday 4 and Tuesday 5 May 2026.
const MONDAY = "2026-05-04";
const TUESDAY = "2026-05-05";

describeDb("getOwnChildrenInWeekOfAction", () => {
  let sb: TestUser;
  let profileId: string;
  let child: Awaited<ReturnType<typeof createChild>>;

  beforeEach(async () => {
    await resetDatabase();
    const created = await createSchoolAssistant();
    sb = created.user;
    profileId = created.profile.id;
    const plan = await createHolidayPlan({
      holidays: [
        { name: "Brückentag", startDate: "2026-05-08", endDate: "2026-05-08" },
        { name: "Sommer", startDate: "2026-07-01", endDate: "2026-07-31" },
      ],
    });
    const school = await createSchool({ holidayPlanId: plan.id });
    child = await createChild({
      firstName: "Ben",
      lastName: "Beispiel",
      schoolId: school.id,
      bemerkung: "Nur für die Verwaltung",
    });
    await assign(child.id, profileId, 0);
    await createSchedule(child.id, { weekday: 0 });
    await createSchedule(child.id, { weekday: 1 });
  });

  it("gives a Schulbegleiter their children of the week, with the Stundenplan of their days and the holidays", async () => {
    actAs(sb);

    const week = ok(await getOwnChildrenInWeekOfAction(TUESDAY));

    expect(week.children.map((c) => c.id)).toEqual([child.id]);
    expect(week.assignedChildIdsByDate).toEqual({ [MONDAY]: [child.id] });
    // The Tuesday has lessons too, but they are not there then.
    expect(week.schedules.map((b) => [b.date, b.startTime])).toEqual([
      [MONDAY, "08:00"],
    ]);
    expect(week.holidays).toEqual([
      {
        childId: child.id,
        name: "Brückentag",
        startDate: "2026-05-08",
        endDate: "2026-05-08",
      },
    ]);
    expect(asText(week)).not.toContain("Verwaltung");
  });

  it("follows a change of a single day", async () => {
    await prisma.assignmentDay.create({
      data: { childId: child.id, profileId, date: dateOnly(MONDAY) },
    });
    actAs(sb);

    const week = ok(await getOwnChildrenInWeekOfAction(MONDAY));

    expect(week).toEqual({
      children: [],
      assignedChildIdsByDate: {},
      schedules: [],
      holidays: [],
      events: [],
      childAbsences: [],
      substituteOn: [],
      pendingVertretungRequests: [],
      pendingIndirectRequests: [],
    });
  });

  it("gives another Schulbegleiter nothing of the child, and refuses without a session", async () => {
    actAs((await createSchoolAssistant()).user);
    expect(ok(await getOwnChildrenInWeekOfAction(MONDAY)).children).toEqual([]);

    actAs(null);
    await expect(getOwnChildrenInWeekOfAction(MONDAY)).rejects.toThrow(
      "not signed in",
    );
  });

  it("gives what the Schulbegleiter recorded that week, and nothing of anyone else's", async () => {
    const other = await createSchoolAssistant();
    const covered = await createChild({ firstName: "Cem", lastName: "Muster" });
    await createVertretung(covered.id, profileId, {
      date: "2026-05-06",
      startTime: "09:00",
      endTime: "10:00",
    });
    const mine = await createEntry({
      userId: sb.id,
      childId: child.id,
      date: MONDAY,
    });
    const sick = await createEntry({
      userId: sb.id,
      type: "SICK",
      startTime: null,
      endTime: null,
      date: "2026-05-10",
    });
    // The week before and after, and another Schulbegleiter's.
    for (const date of ["2026-05-03", "2026-05-11"]) {
      await createEntry({ userId: sb.id, childId: child.id, date });
    }
    await createEntry({
      userId: other.user.id,
      childId: child.id,
      date: MONDAY,
    });
    await prisma.childAbsence.createMany({
      data: [
        { childId: child.id, date: dateOnly(TUESDAY), note: "Fieber" },
        { childId: covered.id, date: dateOnly("2026-05-06"), note: "Husten" },
        // Not a day they are with this child.
        { childId: covered.id, date: dateOnly(TUESDAY), note: "Husten" },
      ],
    });
    const request = (
      substituteUserId: string,
      kind: "VERTRETUNG" | "INDIRECT",
    ) => ({
      substituteUserId,
      kind,
      childNameText: "Unbekanntes Kind",
      date: dateOnly("2026-05-07"),
      startTime: "08:00",
      endTime: "09:00",
      signatureKey: SIGNATURE,
    });
    await prisma.pendingVertretungRequest.createMany({
      data: [
        request(sb.id, "VERTRETUNG"),
        request(sb.id, "INDIRECT"),
        request(other.user.id, "VERTRETUNG"),
      ],
    });
    actAs(sb);

    const week = ok(await getOwnChildrenInWeekOfAction(TUESDAY));

    expect(week.events.map((e) => e.id).sort()).toEqual(
      [mine.id, sick.id].sort(),
    );
    // The reason of a child's absence stays with the regular team.
    expect(
      week.childAbsences
        .map((a) => [a.childId, a.date, a.note])
        .sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    ).toEqual([
      [child.id, TUESDAY, "Fieber"],
      [covered.id, "2026-05-06", null],
    ]);
    expect(week.substituteOn).toMatchObject([
      { childName: "Cem Muster", date: "2026-05-06", sbRequestId: null },
    ]);
    expect(week.pendingVertretungRequests).toMatchObject([
      { childNameText: "Unbekanntes Kind", date: "2026-05-07" },
    ]);
    expect(week.pendingIndirectRequests).toHaveLength(1);

    actAs((await createSchoolAssistant()).user);
    expect(ok(await getOwnChildrenInWeekOfAction(TUESDAY))).toEqual({
      children: [],
      assignedChildIdsByDate: {},
      schedules: [],
      holidays: [],
      events: [],
      childAbsences: [],
      substituteOn: [],
      pendingVertretungRequests: [],
      pendingIndirectRequests: [],
    });
  });

  it("refuses a day that does not exist", async () => {
    actAs(sb);
    expect((await getOwnChildrenInWeekOfAction("2026-02-30")).ok).toBe(false);
  });
});
