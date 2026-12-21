import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { EventType, type Prisma } from "@/generated/prisma";
import { HandlungsbedarfFacade } from "@/features/handlungsbedarf/facade";
import type { ProblemFlag } from "@/features/handlungsbedarf/schemas";
import { describeInEachTimeZone } from "../time-zone";
import {
  assign,
  createAbsence,
  createChild,
  createEntry,
  createHolidayPlan,
  createInvitedSchoolAssistant,
  createPool,
  createSchedule,
  createSchool,
  createSchoolAssistant,
  createVertretung,
  dateOnly,
  describeDb,
  resetDatabase,
  signedEntry,
} from "./helpers";

// Handlungsbedarf (L11): the admin's list of problems in a window of days.
// The page passes the window; these tests pass it directly, so no clock is
// mocked. The page's own window (today in Berlin and the 6 days after it) is
// tested in src/features/handlungsbedarf/window.test.ts.
//
// Krankheitsfälle (listKrankheitFlags):
// - SB_SICK_NO_SUBSTITUTE: a Schulbegleiter is sick and a child they are
//   assigned to that date (Zuweisung version in effect, or the date's own
//   change) has no Vertretung for them that day (one replacing them, or an
//   older one replacing everyone), unless the child's Stundenplan of the
//   date lies outside the Zuweisung;
// - SUBSTITUTE_ALSO_SICK: the Vertretung's substitute is sick that day;
// - CHILD_ABSENT_BUT_WORK_BOOKED: a child is absent, but work is booked;
// - CHILD_ABSENT_INFO: a child is absent, nothing booked.
// Weitere Fälle (listOtherFlags):
// - SCHEDULE_BLOCK_UNASSIGNED: a Stundenplan block with nobody assigned that
//   date and no Vertretung that day, school holidays excluded;
// - BOOKED_HOURS_OVER_SCHEDULE: work booked for a child that day exceeds the
//   Stundenplan by more than 30 minutes;
// - MISSING_SCHWEIGEPFLICHT: a child without Schweigepflichtsentbindung, not
//   tied to a date.

const MON = "2026-11-02";
const TUE = "2026-11-03";
const WED = "2026-11-04";
const SUN = "2026-11-08";
const NEXT_MON = "2026-11-09";
const NEXT_SUN = "2026-11-15";

/** Monday 2 to Sunday 8 November 2026, both ends included. */
const WEEK = { from: dateOnly(MON), to: dateOnly(SUN) };
/** Monday 2 to Sunday 15 November 2026. */
const TWO_WEEKS = { from: dateOnly(MON), to: dateOnly(NEXT_SUN) };
/** Monday 28 December 2026 to Sunday 3 January 2027. */
const YEAR_END = { from: dateOnly("2026-12-28"), to: dateOnly("2027-01-03") };

/**
 * A child with a name, so flags can be checked by name. Defaults to a signed
 * Schweigepflichtsentbindung, so only the tests about it see that flag.
 */
function child(
  firstName: string,
  lastName: string,
  data: Partial<Prisma.ChildUncheckedCreateInput> = {},
) {
  return createChild({
    firstName,
    lastName,
    schweigepflichtsentbindung: true,
    ...data,
  });
}

/** A Schulbegleiter's sick day, as the app stores it: all day, no child. */
function sickDay(
  userId: string,
  date: string,
  data: { deleted?: boolean } = {},
) {
  return signedEntry({
    userId,
    type: EventType.SICK,
    date,
    startTime: null,
    endTime: null,
    ...data,
  });
}

/** Signed work for one child. */
function work(
  userId: string,
  childId: string,
  date: string,
  startTime: string | null,
  endTime: string | null,
  data: { deleted?: boolean; type?: EventType } = {},
) {
  return signedEntry({ userId, childId, date, startTime, endTime, ...data });
}

/** A Zuweisung version without windows: no longer assigned from `date`. */
function endAssignment(childId: string, profileId: string, date: string) {
  return prisma.assignmentPlan.create({
    data: { childId, profileId, validFrom: dateOnly(date) },
  });
}

/** One date's own Zuweisung of a Schulbegleiter (no times = not there). */
function assignmentDay(
  childId: string,
  profileId: string,
  date: string,
  blocks: { startTime: string; endTime: string }[] = [],
) {
  return prisma.assignmentDay.create({
    data: {
      childId,
      profileId,
      date: dateOnly(date),
      blocks: { create: blocks },
    },
  });
}

/** Kind, date and child of each flag, in the order the facade returns them. */
function summary(flags: ProblemFlag[]) {
  return flags.map((f) => [f.kind, "date" in f ? f.date : null, f.childName]);
}

/** The kinds of flags that listOtherFlags returns today. */
const TODAYS_OTHER_KINDS: readonly ProblemFlag["kind"][] = [
  "SCHEDULE_BLOCK_UNASSIGNED",
  "BOOKED_HOURS_OVER_SCHEDULE",
  "MISSING_SCHWEIGEPFLICHT",
];

/**
 * The flags of today's kinds only, in their order. A new kind of flag, such
 * as the warning for a school without a holiday plan (#424), is left out.
 */
function todaysKinds(flags: ProblemFlag[]) {
  return flags.filter((f) => TODAYS_OTHER_KINDS.includes(f.kind));
}

function ofKind<K extends ProblemFlag["kind"]>(flags: ProblemFlag[], kind: K) {
  return flags.filter(
    (f): f is Extract<ProblemFlag, { kind: K }> => f.kind === kind,
  );
}

describeDb("Handlungsbedarf", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describe("SB_SICK_NO_SUBSTITUTE", () => {
    it("flags each child the sick Schulbegleiter is assigned to on that weekday", async () => {
      const { user, profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      const lea = await child("Lea", "Probe");
      await assign(mia.id, profile.id, 0);
      await assign(ben.id, profile.id, 0);
      await assign(lea.id, profile.id, 1); // Tuesdays only
      await sickDay(user.id, MON);

      expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual([
        {
          kind: "SB_SICK_NO_SUBSTITUTE",
          date: MON,
          sbUserId: user.id,
          sbName: user.name,
          childId: ben.id,
          childName: "Ben Muster",
        },
        {
          kind: "SB_SICK_NO_SUBSTITUTE",
          date: MON,
          sbUserId: user.id,
          sbName: user.name,
          childId: mia.id,
          childName: "Mia Beispiel",
        },
      ]);
    });

    it("is cleared for a child with a Vertretung that day, not by one on another day", async () => {
      const { user, profile } = await createSchoolAssistant();
      const substitute = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      await assign(mia.id, profile.id, 0);
      await assign(ben.id, profile.id, 0);
      await sickDay(user.id, MON);
      await createVertretung(mia.id, substitute.profile.id, { date: MON });
      await createVertretung(ben.id, substitute.profile.id, { date: TUE });

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
      ).toEqual([["SB_SICK_NO_SUBSTITUTE", MON, "Ben Muster"]]);
    });

    it("is cleared only by a Vertretung for the sick Schulbegleiter, not by one for another", async () => {
      const sick = await createSchoolAssistant();
      const colleague = await createSchoolAssistant();
      const substitute = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      for (const c of [mia, ben]) {
        await assign(c.id, sick.profile.id, 0);
        await assign(c.id, colleague.profile.id, 0);
      }
      await sickDay(sick.user.id, MON);
      // Mia's Vertretung replaces the sick one, Ben's their colleague.
      await createVertretung(mia.id, substitute.profile.id, {
        date: MON,
        replacedProfileId: sick.profile.id,
      });
      await createVertretung(ben.id, substitute.profile.id, {
        date: MON,
        replacedProfileId: colleague.profile.id,
      });

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
      ).toEqual([["SB_SICK_NO_SUBSTITUTE", MON, "Ben Muster"]]);
    });

    it("ignores a withdrawn sick day, one outside the window and one on a day without assignment", async () => {
      const { user, profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await assign(mia.id, profile.id, 0);
      await sickDay(user.id, MON, { deleted: true });
      await sickDay(user.id, TUE); // no assignment on Tuesdays
      await sickDay(user.id, NEXT_MON); // the Monday after the window

      expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual([]);
    });

    it("flags a child once per sick Schulbegleiter, even with two blocks that day", async () => {
      const first = await createSchoolAssistant();
      const second = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      // Two blocks of the first Schulbegleiter, and a second Schulbegleiter
      // at the same time.
      await assign(mia.id, first.profile.id, 0, {
        startTime: "08:00",
        endTime: "10:00",
      });
      await assign(mia.id, first.profile.id, 0, {
        startTime: "11:00",
        endTime: "13:00",
      });
      await assign(mia.id, second.profile.id, 0);
      await sickDay(first.user.id, MON);
      await sickDay(second.user.id, MON);

      const flags = ofKind(
        await HandlungsbedarfFacade.listKrankheitFlags(WEEK),
        "SB_SICK_NO_SUBSTITUTE",
      );

      expect(flags.map((f) => [f.sbUserId, f.childId]).sort()).toEqual(
        [
          [first.user.id, mia.id],
          [second.user.id, mia.id],
        ].sort(),
      );
    });

    it("follows the Zuweisung of the date: a version that ends, and a day changed on its own", async () => {
      const { user, profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await assign(mia.id, profile.id, 0); // Mondays
      // Not there on Monday 2 November; there on Wednesday 4 November for
      // that day only; no longer assigned from Monday 9 November.
      await assignmentDay(mia.id, profile.id, MON);
      await assignmentDay(mia.id, profile.id, WED, [
        { startTime: "08:00", endTime: "12:00" },
      ]);
      await endAssignment(mia.id, profile.id, NEXT_MON);
      for (const date of [MON, WED, NEXT_MON]) await sickDay(user.id, date);

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(TWO_WEEKS)),
      ).toEqual([["SB_SICK_NO_SUBSTITUTE", WED, "Mia Beispiel"]]);
    });

    it("leaves out a child whose Stundenplan that date lies outside the Zuweisung, but not one without any Stundenplan", async () => {
      const { user, profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      const lea = await child("Lea", "Probe");
      // Mia: school 08–12, the Zuweisung only in the afternoon.
      await createSchedule(mia.id, { startTime: "08:00", endTime: "12:00" });
      await assign(mia.id, profile.id, 0, {
        startTime: "13:00",
        endTime: "15:00",
      });
      // Ben: no school on Mondays (a Stundenplan without a Monday block).
      await createSchedule(ben.id, { weekday: 1 });
      await assign(ben.id, profile.id, 0);
      // Lea: no Stundenplan at all; the Zuweisung counts.
      await assign(lea.id, profile.id, 0);
      await sickDay(user.id, MON);

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
      ).toEqual([["SB_SICK_NO_SUBSTITUTE", MON, "Lea Probe"]]);
    });

    it("counts a Vertretung by an invited Schulbegleiter without an account as cover", async () => {
      const { user, profile } = await createSchoolAssistant();
      const { profile: invited } = await createInvitedSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await assign(mia.id, profile.id, 0);
      await sickDay(user.id, MON);
      await createVertretung(mia.id, invited.id, { date: MON });

      // No "no substitute" flag, and no "substitute also sick" either: an
      // invited Schulbegleiter has no account, so no sick day.
      expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual([]);
    });
  });

  describe("SUBSTITUTE_ALSO_SICK", () => {
    it("flags a Vertretung whose substitute is sick that day, instead of the regular Schulbegleiter", async () => {
      const regular = await createSchoolAssistant();
      const substitute = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await assign(mia.id, regular.profile.id, 0);
      await sickDay(regular.user.id, MON);
      await createVertretung(mia.id, substitute.profile.id, { date: MON });
      await sickDay(substitute.user.id, MON);

      expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual([
        {
          kind: "SUBSTITUTE_ALSO_SICK",
          date: MON,
          childId: mia.id,
          childName: "Mia Beispiel",
          substituteUserId: substitute.user.id,
          substituteName: substitute.profile.name,
        },
      ]);
    });

    it("flags a child, day and substitute once, and only when the sick day is live and on that day", async () => {
      const substitute = await createSchoolAssistant();
      const other = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      const lea = await child("Lea", "Probe");
      // Mia: two Vertretung blocks of the same substitute on Monday.
      await createVertretung(mia.id, substitute.profile.id, {
        date: MON,
        startTime: "08:00",
        endTime: "10:00",
      });
      await createVertretung(mia.id, substitute.profile.id, {
        date: MON,
        startTime: "11:00",
        endTime: "13:00",
      });
      await sickDay(substitute.user.id, MON);
      // Ben: the same substitute, but on Tuesday, when they are well.
      await createVertretung(ben.id, substitute.profile.id, { date: TUE });
      // Lea: another substitute whose sick day was withdrawn.
      await createVertretung(lea.id, other.profile.id, { date: MON });
      await sickDay(other.user.id, MON, { deleted: true });

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
      ).toEqual([["SUBSTITUTE_ALSO_SICK", MON, "Mia Beispiel"]]);
    });
  });

  describe("CHILD_ABSENT_BUT_WORK_BOOKED and CHILD_ABSENT_INFO", () => {
    it("flags each work entry booked for an absent child that day, with the absence note", async () => {
      const first = await createSchoolAssistant();
      const second = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await createAbsence(mia.id, { date: MON, note: "Fieber" });
      const early = await work(first.user.id, mia.id, MON, "08:00", "10:00");
      const late = await work(second.user.id, mia.id, MON, "10:00", "12:00");

      const flags = await HandlungsbedarfFacade.listKrankheitFlags(WEEK);

      expect(
        ofKind(flags, "CHILD_ABSENT_BUT_WORK_BOOKED").sort((a, b) =>
          (a.workStart ?? "").localeCompare(b.workStart ?? ""),
        ),
      ).toEqual([
        {
          kind: "CHILD_ABSENT_BUT_WORK_BOOKED",
          date: MON,
          childId: mia.id,
          childName: "Mia Beispiel",
          workEventId: early.id,
          workUserId: first.user.id,
          workUserName: first.user.name,
          workStart: "08:00",
          workEnd: "10:00",
          absenceNote: "Fieber",
        },
        {
          kind: "CHILD_ABSENT_BUT_WORK_BOOKED",
          date: MON,
          childId: mia.id,
          childName: "Mia Beispiel",
          workEventId: late.id,
          workUserId: second.user.id,
          workUserName: second.user.name,
          workStart: "10:00",
          workEnd: "12:00",
          absenceNote: "Fieber",
        },
      ]);
      // A conflict replaces the information flag.
      expect(flags).toHaveLength(2);
    });

    it("flags work without times as booked, shown without times", async () => {
      const { user } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await createAbsence(mia.id, { date: MON });
      const entry = await work(user.id, mia.id, MON, null, null);

      expect(
        await HandlungsbedarfFacade.listKrankheitFlags(WEEK),
      ).toMatchObject([
        {
          kind: "CHILD_ABSENT_BUT_WORK_BOOKED",
          workEventId: entry.id,
          workStart: null,
          workEnd: null,
          absenceNote: null,
        },
      ]);
    });

    it("only informs when nothing live is booked as work for the child that day", async () => {
      const { user, profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      // Mia's own Schulbegleiter on Mondays: indirect hours for a child they
      // don't support are a separate item (#423), not tested here.
      await assign(mia.id, profile.id, 0);
      await createAbsence(mia.id, { date: MON });
      // None of these is live work for Mia on Monday.
      await work(user.id, mia.id, MON, "08:00", "12:00", { deleted: true });
      await signedEntry({
        userId: user.id,
        childId: mia.id,
        type: EventType.INDIRECT,
        date: MON,
        startTime: "13:00",
        endTime: "14:00",
        note: "Elterngespräch",
      });
      await work(user.id, mia.id, TUE, "08:00", "12:00");
      const pool = await createPool({ profileIds: [profile.id] });
      await signedEntry({ userId: user.id, poolId: pool.id, date: MON });

      expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual([
        {
          kind: "CHILD_ABSENT_INFO",
          date: MON,
          childId: mia.id,
          childName: "Mia Beispiel",
          absenceNote: null,
        },
      ]);
    });
  });

  describeInEachTimeZone("dates and order of the Krankheitsfälle", () => {
    it("includes both ends of the window and ignores their time of day", async () => {
      const mia = await child("Mia", "Beispiel");
      for (const date of ["2026-11-01", MON, SUN, NEXT_MON]) {
        await createAbsence(mia.id, { date });
      }

      const flags = await HandlungsbedarfFacade.listKrankheitFlags({
        from: new Date("2026-11-02T13:45:00.000Z"),
        to: new Date("2026-11-08T22:30:00.000Z"),
      });

      expect(summary(flags)).toEqual([
        ["CHILD_ABSENT_INFO", MON, "Mia Beispiel"],
        ["CHILD_ABSENT_INFO", SUN, "Mia Beispiel"],
      ]);
    });

    it("lists the kinds in a fixed order, each by date and then by child name", async () => {
      const regular = await createSchoolAssistant();
      const substitute = await createSchoolAssistant();
      const booker = await createSchoolAssistant();
      // Created out of order on purpose.
      const anna = await child("Anna", "Zett");
      const mia = await child("Mia", "Beispiel");
      const emil = await child("Emil", "Test");
      const lea = await child("Lea", "Probe");
      const ben = await child("Ben", "Muster");
      await createAbsence(mia.id, { date: WED });
      await createAbsence(anna.id, { date: MON });
      await createAbsence(emil.id, { date: TUE });
      await work(booker.user.id, emil.id, TUE, "08:00", "12:00");
      await createVertretung(lea.id, substitute.profile.id, { date: TUE });
      await sickDay(substitute.user.id, TUE);
      await assign(ben.id, regular.profile.id, 2);
      await assign(mia.id, regular.profile.id, 0);
      await assign(ben.id, regular.profile.id, 0);
      await sickDay(regular.user.id, WED);
      await sickDay(regular.user.id, MON);

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
      ).toEqual([
        ["SB_SICK_NO_SUBSTITUTE", MON, "Ben Muster"],
        ["SB_SICK_NO_SUBSTITUTE", MON, "Mia Beispiel"],
        ["SB_SICK_NO_SUBSTITUTE", WED, "Ben Muster"],
        ["SUBSTITUTE_ALSO_SICK", TUE, "Lea Probe"],
        ["CHILD_ABSENT_BUT_WORK_BOOKED", TUE, "Emil Test"],
        ["CHILD_ABSENT_INFO", MON, "Anna Zett"],
        ["CHILD_ABSENT_INFO", WED, "Mia Beispiel"],
      ]);
    });

    it("finds the weekday across the year end, Sunday included", async () => {
      const { user, profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      await assign(mia.id, profile.id, 4); // Fridays
      await assign(ben.id, profile.id, 6); // Sundays
      await sickDay(user.id, "2026-12-31"); // a Thursday
      await sickDay(user.id, "2027-01-01"); // a Friday
      await sickDay(user.id, "2027-01-03"); // a Sunday

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(YEAR_END)),
      ).toEqual([
        ["SB_SICK_NO_SUBSTITUTE", "2027-01-01", "Mia Beispiel"],
        ["SB_SICK_NO_SUBSTITUTE", "2027-01-03", "Ben Muster"],
      ]);
    });

    it("finds Stundenplan days and holidays across the year end", async () => {
      const plan = await createHolidayPlan({
        holidays: [
          {
            name: "Weihnachtsferien",
            startDate: "2026-12-21",
            endDate: "2027-01-01",
          },
        ],
      });
      const school = await createSchool({ holidayPlanId: plan.id });
      const mia = await child("Mia", "Beispiel", { schoolId: school.id });
      const ben = await child("Ben", "Muster");
      await createSchedule(mia.id, { weekday: 0 }); // 28 Dec: holidays
      await createSchedule(mia.id, { weekday: 5 }); // 2 Jan: school again
      await createEntry({
        userId: (await createSchoolAssistant()).user.id,
        childId: ben.id,
        date: "2027-01-03",
        startTime: "08:00",
        endTime: "08:31",
      });

      expect(
        summary(await HandlungsbedarfFacade.listOtherFlags(YEAR_END)),
      ).toEqual([
        ["SCHEDULE_BLOCK_UNASSIGNED", "2027-01-02", "Mia Beispiel"],
        ["BOOKED_HOURS_OVER_SCHEDULE", "2027-01-03", "Ben Muster"],
      ]);
    });

    it("finds a Sunday block in every week of the window", async () => {
      const mia = await child("Mia", "Beispiel");
      await createSchedule(mia.id, {
        weekday: 0,
        startTime: "08:00",
        endTime: "12:00",
      });
      await createSchedule(mia.id, {
        weekday: 6,
        startTime: "09:00",
        endTime: "11:00",
      });

      const block = (date: string, startTime: string, endTime: string) => ({
        kind: "SCHEDULE_BLOCK_UNASSIGNED",
        date,
        childId: mia.id,
        childName: "Mia Beispiel",
        startTime,
        endTime,
      });
      expect(await HandlungsbedarfFacade.listOtherFlags(TWO_WEEKS)).toEqual([
        block(MON, "08:00", "12:00"),
        block(SUN, "09:00", "11:00"),
        block(NEXT_MON, "08:00", "12:00"),
        block(NEXT_SUN, "09:00", "11:00"),
      ]);
    });

    // A local day is 23 or 25 hours long when the clocks change; stepping
    // through the window in local days would drop or repeat a day there.
    it("finds every Sunday block when the clocks change within the window", async () => {
      const mia = await child("Mia", "Beispiel");
      await createSchedule(mia.id, { weekday: 6 });
      const sundays = (dates: string[]) =>
        dates.map((date) => [
          "SCHEDULE_BLOCK_UNASSIGNED",
          date,
          "Mia Beispiel",
        ]);

      // The clocks go back on 25 October (Berlin) and 1 November 2026
      // (New York).
      expect(
        summary(
          await HandlungsbedarfFacade.listOtherFlags({
            from: dateOnly("2026-10-19"),
            to: dateOnly("2026-11-08"),
          }),
        ),
      ).toEqual(sundays(["2026-10-25", "2026-11-01", "2026-11-08"]));
      // They go forward on 8 March (New York) and 29 March 2026 (Berlin).
      expect(
        summary(
          await HandlungsbedarfFacade.listOtherFlags({
            from: dateOnly("2026-03-02"),
            to: dateOnly("2026-04-05"),
          }),
        ),
      ).toEqual(
        sundays([
          "2026-03-08",
          "2026-03-15",
          "2026-03-22",
          "2026-03-29",
          "2026-04-05",
        ]),
      );
    });
  });

  // An assignment (Zuweisung) says who works with the child on a weekday; the
  // Stundenplan says when. The app creates assignments for the whole day
  // (day-quick-add.tsx) and copies every block of the day into a Vertretung
  // (ChildrenFacade.createVertretung), so one of them covers every block of
  // that day.
  describe("SCHEDULE_BLOCK_UNASSIGNED", () => {
    it("is cleared by an assignment on that weekday, held by anyone, not by one on another weekday", async () => {
      const { profile } = await createSchoolAssistant();
      const { profile: invited } = await createInvitedSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      const lea = await child("Lea", "Probe");
      for (const c of [mia, ben, lea]) await createSchedule(c.id);
      await assign(mia.id, profile.id, 0);
      await assign(ben.id, profile.id, 1); // Tuesdays only
      await assign(lea.id, invited.id, 0); // invited, no account yet

      expect(summary(await HandlungsbedarfFacade.listOtherFlags(WEEK))).toEqual(
        [["SCHEDULE_BLOCK_UNASSIGNED", MON, "Ben Muster"]],
      );
    });

    it("follows the Zuweisung of the date: flagged once it ends or on a day the Schulbegleiter is not there", async () => {
      const { profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await createSchedule(mia.id); // Mondays
      await assign(mia.id, profile.id, 0);
      await assignmentDay(mia.id, profile.id, MON);
      await endAssignment(mia.id, profile.id, NEXT_MON);

      expect(
        summary(await HandlungsbedarfFacade.listOtherFlags(TWO_WEEKS)),
      ).toEqual([
        ["SCHEDULE_BLOCK_UNASSIGNED", MON, "Mia Beispiel"],
        ["SCHEDULE_BLOCK_UNASSIGNED", NEXT_MON, "Mia Beispiel"],
      ]);
    });

    it("is cleared by a Vertretung on that date only, on the first and the last day of the window too", async () => {
      const substitute = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await createSchedule(mia.id); // Mondays
      await createSchedule(mia.id, { weekday: 6 }); // Sundays
      await createVertretung(mia.id, substitute.profile.id, { date: MON });
      await createVertretung(mia.id, substitute.profile.id, {
        date: NEXT_SUN,
      });

      expect(
        summary(await HandlungsbedarfFacade.listOtherFlags(TWO_WEEKS)),
      ).toEqual([
        ["SCHEDULE_BLOCK_UNASSIGNED", SUN, "Mia Beispiel"],
        ["SCHEDULE_BLOCK_UNASSIGNED", NEXT_MON, "Mia Beispiel"],
      ]);
    });

    it("skips the holidays of the child's school, both ends included", async () => {
      const plan = await createHolidayPlan({
        holidays: [
          { startDate: "2026-10-26", endDate: MON },
          { startDate: NEXT_MON, endDate: "2026-11-20" },
        ],
      });
      const onHolidays = await createSchool({ holidayPlanId: plan.id });
      const withoutPlan = await createSchool();
      const mia = await child("Mia", "Beispiel", { schoolId: onHolidays.id });
      const ben = await child("Ben", "Muster", { schoolId: withoutPlan.id });
      const lea = await child("Lea", "Probe"); // no school
      await createSchedule(mia.id, { weekday: 0 });
      await createSchedule(mia.id, { weekday: 2 }); // 11 Nov: holidays
      await createSchedule(ben.id, { weekday: 0 });
      await createSchedule(lea.id, { weekday: 0 });

      // Ben's school has no holiday plan. #424 decided that the admin is
      // warned about that, so this test checks only the kinds of flags that
      // exist today and leaves the warning to the #424 fix.
      expect(
        summary(
          todaysKinds(await HandlungsbedarfFacade.listOtherFlags(TWO_WEEKS)),
        ),
      ).toEqual([
        ["SCHEDULE_BLOCK_UNASSIGNED", MON, "Ben Muster"],
        ["SCHEDULE_BLOCK_UNASSIGNED", MON, "Lea Probe"],
        ["SCHEDULE_BLOCK_UNASSIGNED", WED, "Mia Beispiel"],
        ["SCHEDULE_BLOCK_UNASSIGNED", NEXT_MON, "Ben Muster"],
        ["SCHEDULE_BLOCK_UNASSIGNED", NEXT_MON, "Lea Probe"],
      ]);
    });
  });

  describe("BOOKED_HOURS_OVER_SCHEDULE", () => {
    /** A child with a Monday Stundenplan block of 08:00-12:00 and an assistant. */
    async function scheduledChild(firstName: string, lastName: string) {
      const c = await child(firstName, lastName);
      await createSchedule(c.id);
      const { profile } = await createSchoolAssistant();
      await assign(c.id, profile.id, 0);
      return c;
    }

    it("tolerates 30 minutes over the Stundenplan and flags 31", async () => {
      const { user } = await createSchoolAssistant();
      const mia = await scheduledChild("Mia", "Beispiel");
      const ben = await scheduledChild("Ben", "Muster");
      await work(user.id, mia.id, MON, "08:00", "12:30");
      await work(user.id, ben.id, MON, "08:00", "12:31");

      expect(await HandlungsbedarfFacade.listOtherFlags(WEEK)).toEqual([
        {
          kind: "BOOKED_HOURS_OVER_SCHEDULE",
          date: MON,
          childId: ben.id,
          childName: "Ben Muster",
          bookedMinutes: 271,
          scheduledMinutes: 240,
        },
      ]);
    });

    it("adds up every entry of the day and every Stundenplan block of the weekday", async () => {
      const first = await createSchoolAssistant();
      const second = await createSchoolAssistant();
      const lea = await child("Lea", "Probe");
      await createSchedule(lea.id, { startTime: "08:00", endTime: "10:00" });
      await createSchedule(lea.id, { startTime: "11:00", endTime: "13:00" });
      await assign(lea.id, first.profile.id, 0);
      await work(first.user.id, lea.id, MON, "08:00", "10:00");
      await work(second.user.id, lea.id, MON, "10:00", "12:31");

      expect(await HandlungsbedarfFacade.listOtherFlags(WEEK)).toMatchObject([
        {
          kind: "BOOKED_HOURS_OVER_SCHEDULE",
          childId: lea.id,
          bookedMinutes: 271,
          scheduledMinutes: 240,
        },
      ]);
    });

    it("counts a day without Stundenplan as 0 scheduled minutes and names the child", async () => {
      const { user } = await createSchoolAssistant();
      const emil = await child("Emil", "Test");
      const anna = await child("Anna", "Zett");
      await work(user.id, emil.id, TUE, "10:00", "10:31");
      await work(user.id, anna.id, TUE, "10:00", "10:30");

      expect(await HandlungsbedarfFacade.listOtherFlags(WEEK)).toEqual([
        {
          kind: "BOOKED_HOURS_OVER_SCHEDULE",
          date: TUE,
          childId: emil.id,
          childName: "Emil Test",
          bookedMinutes: 31,
          scheduledMinutes: 0,
        },
      ]);
    });

    it("leaves out entries without times, withdrawn and indirect entries, and days outside the window", async () => {
      const { user, profile } = await createSchoolAssistant();
      const mia = await scheduledChild("Mia", "Beispiel");
      // Mia's Schulbegleiter on Mondays too: indirect hours for a child they
      // don't support are a separate item (#423), not tested here.
      await assign(mia.id, profile.id, 0);
      await work(user.id, mia.id, MON, "08:00", "12:00");
      // Each of these would push Monday over the tolerance if counted.
      await work(user.id, mia.id, MON, "12:00", "13:00", { deleted: true });
      await work(user.id, mia.id, MON, "12:00", "13:00", {
        type: EventType.INDIRECT,
      });
      await work(user.id, mia.id, MON, null, null);
      await work(user.id, mia.id, MON, "12:00", null);
      await work(user.id, mia.id, MON, null, "13:00");
      // Outside the window, and over the tolerance on its own.
      await work(user.id, mia.id, NEXT_MON, "07:00", "13:00");

      expect(await HandlungsbedarfFacade.listOtherFlags(WEEK)).toEqual([]);
    });
  });

  describe("MISSING_SCHWEIGEPFLICHT", () => {
    it("flags every child without it once, by displayed name, whatever the window", async () => {
      const zoe = await child("Zoe", "Albrecht", {
        schweigepflichtsentbindung: false,
      });
      const anna = await child("Anna", "Zett", {
        schweigepflichtsentbindung: false,
      });
      await child("Mia", "Beispiel"); // signed

      const farAway = {
        from: dateOnly("2030-03-04"),
        to: dateOnly("2030-03-10"),
      };
      expect(await HandlungsbedarfFacade.listOtherFlags(farAway)).toEqual([
        {
          kind: "MISSING_SCHWEIGEPFLICHT",
          childId: anna.id,
          childName: "Anna Zett",
        },
        {
          kind: "MISSING_SCHWEIGEPFLICHT",
          childId: zoe.id,
          childName: "Zoe Albrecht",
        },
      ]);
    });
  });

  it("lists the other kinds in a fixed order, each by date and then by child name", async () => {
    const { user } = await createSchoolAssistant();
    const mia = await child("Mia", "Beispiel", {
      schweigepflichtsentbindung: false,
    });
    const ben = await child("Ben", "Muster");
    const anna = await child("Anna", "Zett");
    const lea = await child("Lea", "Probe");
    const emil = await child("Emil", "Test");
    await createSchedule(mia.id, { weekday: 1 });
    await createSchedule(ben.id, { weekday: 0 });
    await createSchedule(anna.id, { weekday: 0 });
    await work(user.id, emil.id, TUE, "08:00", "09:00");
    await work(user.id, lea.id, MON, "08:00", "09:00");
    await work(user.id, emil.id, MON, "10:00", "11:00");

    expect(summary(await HandlungsbedarfFacade.listOtherFlags(WEEK))).toEqual([
      ["SCHEDULE_BLOCK_UNASSIGNED", MON, "Anna Zett"],
      ["SCHEDULE_BLOCK_UNASSIGNED", MON, "Ben Muster"],
      ["SCHEDULE_BLOCK_UNASSIGNED", TUE, "Mia Beispiel"],
      ["BOOKED_HOURS_OVER_SCHEDULE", MON, "Emil Test"],
      ["BOOKED_HOURS_OVER_SCHEDULE", MON, "Lea Probe"],
      ["BOOKED_HOURS_OVER_SCHEDULE", TUE, "Emil Test"],
      ["MISSING_SCHWEIGEPFLICHT", null, "Mia Beispiel"],
    ]);
  });

  it("returns nothing for an empty organisation", async () => {
    expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual([]);
    expect(await HandlungsbedarfFacade.listOtherFlags(WEEK)).toEqual([]);
  });
});
