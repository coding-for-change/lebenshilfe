import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventType, Role, type Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/prisma";
import {
  restoreWorkEventAsAdminAction,
  takeBackCorrectionAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { parsePeriodParams } from "@/features/handlungsbedarf";
import { HandlungsbedarfFacade } from "@/features/handlungsbedarf/facade";
import type { ProblemFlag } from "@/features/handlungsbedarf/schemas";
import {
  confirmWorkEventsAction,
  createEventAction,
  deleteEventAction,
} from "@/features/timesheet/actions";
import { actAs } from "../session";
import { describeInEachTimeZone } from "../time-zone";
import {
  SIGNATURE,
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
  createUser,
  createVertretung,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  shownEntries,
  shownVersion,
  signedEntry,
} from "./helpers";

// Handlungsbedarf (L11): the admin's list of problems in a period of days.
// The page passes the period it reads from its URL; most tests pass a window
// directly, so no clock is mocked. How the URL becomes a period (by default
// the last and the next 7 days around today in Berlin) is tested in
// src/features/handlungsbedarf/period.test.ts; "the period" below checks that
// the lists follow it, and "Gesamter Zeitraum", which needs the data.
//
// Krankheitsfälle (listKrankheitFlags):
// - SB_SICK_NO_SUBSTITUTE: a Schulbegleiter is sick and a child they are
//   assigned to that date (Zuweisung version in effect, or the date's own
//   change) has no Vertretung for them that day (one replacing them, or an
//   older one replacing everyone), unless the child's Stundenplan of the
//   date lies outside the Zuweisung, or the child needs nobody: on a holiday
//   of its school, or absent itself (handlungsbedarf-sick-false-alarms.test.ts);
// - SUBSTITUTE_ALSO_SICK: the Vertretung's substitute is sick that day, and
//   the child needs someone (handlungsbedarf-sick-false-alarms.test.ts);
// - CHILD_ABSENT_BUT_WORK_BOOKED: a child is absent, but work is booked;
// - CHILD_ABSENT_INFO: a child is absent, nothing booked.
// Weitere Fälle (listOtherFlags):
// - SCHEDULE_BLOCK_UNASSIGNED: a Stundenplan block with nobody assigned that
//   date and no Vertretung that day, school holidays excluded;
// - WORK_OUTSIDE_SCHEDULE: a live entry of direct work for a child with time
//   outside the Stundenplan blocks of its date, one minute counting; a day
//   without a block or a holiday of the child's school is outside in full
//   (decided 2026-12-21; it replaced BOOKED_HOURS_OVER_SCHEDULE, which
//   compared the day's total with a tolerance of 30 minutes);
// - TWO_SCHULBEGLEITER_AT_ONCE: two Schulbegleiter with live direct work for
//   the same child at the same time, one flag per pair and day;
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
 * "Now" for the tests of Stundenplan blocks without a Schulbegleiter, which
 * are checked from today on (never on a past day) and up to 365 days ahead:
 * Sunday 1 March 2026, 11:00 in Berlin, before every window of these tests.
 */
const BEFORE_WINDOWS = new Date("2026-03-01T10:00:00.000Z");

/** A Stundenplan block: Mondays 08:00-12:00 unless given (createSchedule). */
function scheduleBlock(
  childId: string,
  overrides: Parameters<typeof createSchedule>[1] = {},
) {
  return createSchedule(childId, overrides);
}

/**
 * Each Stundenplan block without a Schulbegleiter: child, weekday and its
 * open dates, in the order the facade returns them.
 */
function openBlocks(flags: ProblemFlag[]) {
  return ofKind(flags, "SCHEDULE_BLOCK_UNASSIGNED").map((f) => [
    f.childName,
    f.weekday,
    f.dates,
  ]);
}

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

/** Versions without windows for every weekday: no longer assigned from `date`. */
function endAssignment(childId: string, profileId: string, date: string) {
  return prisma.assignmentPlan.createMany({
    data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      childId,
      profileId,
      weekday,
      validFrom: dateOnly(date),
    })),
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

/** A Schulbegleiter with an account, a profile and the given name. */
async function namedAssistant(name: string) {
  const user = await createUser(Role.SCHOOL_ASSISTANT, { name });
  const profile = await prisma.schoolAssistantProfile.create({
    data: { email: user.email, name, userId: user.id, status: "ACCEPTED" },
  });
  return { user, profile };
}

/** Kind, date and child of each flag, in the order the facade returns them. */
function summary(flags: ProblemFlag[]) {
  return flags.map((f) => [f.kind, "date" in f ? f.date : null, f.childName]);
}

/** The kinds of flags that listOtherFlags returns today. */
const TODAYS_OTHER_KINDS: readonly ProblemFlag["kind"][] = [
  "SCHEDULE_BLOCK_UNASSIGNED",
  "WORK_OUTSIDE_SCHEDULE",
  "TWO_SCHULBEGLEITER_AT_ONCE",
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
          sbProfileId: profile.id,
          childId: ben.id,
          childName: "Ben Muster",
          open: null,
        },
        {
          kind: "SB_SICK_NO_SUBSTITUTE",
          date: MON,
          sbUserId: user.id,
          sbName: user.name,
          sbProfileId: profile.id,
          childId: mia.id,
          childName: "Mia Beispiel",
          open: null,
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
      await createVertretung(mia.id, substitute.profile.id, {
        date: MON,
        replacedProfileId: profile.id,
      });
      await createVertretung(ben.id, substitute.profile.id, {
        date: TUE,
        replacedProfileId: profile.id,
      });

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
      ).toEqual([["SB_SICK_NO_SUBSTITUTE", MON, "Ben Muster"]]);
    });

    it("stays while a Vertretung covers only a part, until the rest is covered too", async () => {
      const { user, profile } = await createSchoolAssistant();
      const clara = await createSchoolAssistant();
      const dan = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await assign(mia.id, profile.id, 0); // 08:00-12:00
      await sickDay(user.id, MON);
      const flagged = async () =>
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK));

      await createVertretung(mia.id, clara.profile.id, {
        date: MON,
        replacedProfileId: profile.id,
        endTime: "10:00",
      });
      expect(await flagged()).toEqual([
        ["SB_SICK_NO_SUBSTITUTE", MON, "Mia Beispiel"],
      ]);
      // What "Vertretung eintragen" then has to cover.
      expect(
        (await HandlungsbedarfFacade.listKrankheitFlags(WEEK))[0],
      ).toMatchObject({ open: [{ start: "10:00", end: "12:00" }] });

      await createVertretung(mia.id, dan.profile.id, {
        date: MON,
        replacedProfileId: profile.id,
        startTime: "10:00",
      });
      expect(await flagged()).toEqual([]);
    });

    it("is cleared by a Vertretung someone reported for all of the time, not by one for a part or an ordinary entry", async () => {
      const { user, profile } = await createSchoolAssistant();
      const substitute = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      const lea = await child("Lea", "Probe");
      for (const c of [mia, ben, lea]) await assign(c.id, profile.id, 0);
      await sickDay(user.id, MON);
      const reported = async (childId: string, endTime: string) => {
        const request = await prisma.pendingVertretungRequest.create({
          data: {
            substituteUserId: substitute.user.id,
            childNameText: "Freitext Name",
            date: dateOnly(MON),
            startTime: "08:00",
            endTime,
            signatureKey: "signatures/vertretung-requests/stored.png",
            status: "RESOLVED",
            matchedChildId: childId,
          },
        });
        const entry = await work(
          substitute.user.id,
          childId,
          MON,
          "08:00",
          endTime,
        );
        await prisma.event.update({
          where: { id: entry.id },
          data: { requestId: request.id },
        });
      };
      await reported(mia.id, "12:00");
      await reported(ben.id, "10:00");
      await work(substitute.user.id, lea.id, MON, "08:00", "12:00");

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
      ).toEqual([
        ["SB_SICK_NO_SUBSTITUTE", MON, "Ben Muster"],
        ["SB_SICK_NO_SUBSTITUTE", MON, "Lea Probe"],
      ]);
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

    it("flags the child of a sick Schulbegleiter once, though another Schulbegleiter is with the child at the same time", async () => {
      // Two Schulbegleiter with one child at the same time (#453 removed the
      // Tandem label of such assignments). Only a Vertretung counts as cover,
      // so the healthy one does not clear the flag, and has none of their own.
      const sick = await createSchoolAssistant();
      const healthy = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await assign(mia.id, sick.profile.id, 0);
      await assign(mia.id, healthy.profile.id, 0);
      await sickDay(sick.user.id, MON);

      expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual([
        {
          kind: "SB_SICK_NO_SUBSTITUTE",
          date: MON,
          sbUserId: sick.user.id,
          sbName: sick.user.name,
          sbProfileId: sick.profile.id,
          childId: mia.id,
          childName: "Mia Beispiel",
          open: null,
        },
      ]);
    });

    it("counts a Vertretung by an invited Schulbegleiter without an account as cover", async () => {
      const { user, profile } = await createSchoolAssistant();
      const { profile: invited } = await createInvitedSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await assign(mia.id, profile.id, 0);
      await sickDay(user.id, MON);
      await createVertretung(mia.id, invited.id, {
        date: MON,
        replacedProfileId: profile.id,
      });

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
      const vertretung = await createVertretung(mia.id, substitute.profile.id, {
        date: MON,
        replacedProfileId: regular.profile.id,
      });
      await sickDay(substitute.user.id, MON);

      expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual([
        {
          kind: "SUBSTITUTE_ALSO_SICK",
          date: MON,
          childId: mia.id,
          childName: "Mia Beispiel",
          substituteUserId: substitute.user.id,
          substituteName: substitute.profile.name,
          vertretungId: vertretung.id,
          replacedProfileId: regular.profile.id,
          replacedName: regular.profile.name,
          startTime: "08:00",
          endTime: "12:00",
        },
      ]);
    });

    it("leaves out a Vertretung with nothing to cover, as on a day without lessons", async () => {
      const regular = await createSchoolAssistant();
      const substitute = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await createSchedule(mia.id, { weekday: 0 });
      await createSchedule(mia.id, { weekday: 1 });
      await assign(mia.id, regular.profile.id, 0);
      await assign(mia.id, regular.profile.id, 1);
      for (const date of [MON, TUE]) {
        await createVertretung(mia.id, substitute.profile.id, {
          date,
          replacedProfileId: regular.profile.id,
          startTime: null,
          endTime: null,
        });
        await sickDay(substitute.user.id, date);
      }
      // No lessons on the Monday any more.
      await prisma.scheduleDay.create({
        data: { childId: mia.id, date: dateOnly(MON) },
      });

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
      ).toEqual([["SUBSTITUTE_ALSO_SICK", TUE, "Mia Beispiel"]]);
    });

    it("flags each Vertretung once, and only when the sick day is live and on that day", async () => {
      const substitute = await createSchoolAssistant();
      const other = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      const lea = await child("Lea", "Probe");
      // Mia: two Vertretungen of the same substitute on Monday.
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
      ).toEqual([
        ["SUBSTITUTE_ALSO_SICK", MON, "Mia Beispiel"],
        ["SUBSTITUTE_ALSO_SICK", MON, "Mia Beispiel"],
      ]);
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

  // Work on a child's sick day is one item per live entry, so "Arbeitszeit
  // löschen" deletes exactly that entry. None of the other rows an entry or a
  // sick day can come with makes a second item: earlier versions of the
  // entry, a second sick report, several Zuweisungen, a Vertretung, or the
  // way the period is given. Two items for the same Schulbegleiter, child,
  // day and time are two entries stored, which the app refuses since the
  // overlap rule (#412).
  describe("CHILD_ABSENT_BUT_WORK_BOOKED: each live entry once", () => {
    afterEach(() => {
      actAs(null);
    });

    /** Each item of work on a sick day: day, entry, person and times. */
    async function workOnSickDays(
      period: Parameters<typeof HandlungsbedarfFacade.listKrankheitFlags>[0],
    ) {
      return ofKind(
        await HandlungsbedarfFacade.listKrankheitFlags(period),
        "CHILD_ABSENT_BUT_WORK_BOOKED",
      ).map((f) => [
        f.date,
        f.workEventId,
        f.workUserName,
        f.workStart,
        f.workEnd,
      ]);
    }

    /** The Schulbegleiter records and signs Mia's Monday, 08:00–13:00. */
    function recordMonday(childId: string) {
      return createEventAction({
        type: "WORK",
        date: MON,
        childIds: [childId],
        startTime: "08:00",
        endTime: "13:00",
        signaturePngBase64: SIGNATURE,
      });
    }

    it("lists an entry once through its versions: corrected, taken back, restored, confirmed, withdrawn", async () => {
      const admin = await createUser(Role.ADMIN);
      const sb = await namedAssistant("Cem Demir");
      const mia = await child("Mia", "Beispiel");
      await assign(mia.id, sb.profile.id, 0);
      await createAbsence(mia.id, { date: MON });

      actAs(sb.user);
      ok(await recordMonday(mia.id));
      const original = await prisma.event.findFirstOrThrow({
        where: { userId: sb.user.id },
      });
      expect(await workOnSickDays(WEEK)).toEqual([
        [MON, original.id, "Cem Demir", "08:00", "13:00"],
      ]);

      // The admin corrects the signed entry: an unsigned correction
      // replaces it.
      actAs(admin);
      ok(
        await updateWorkEventAsAdminAction(original.id, {
          version: await shownVersion(original.id),
          endTime: "12:00",
        }),
      );
      const correction = await prisma.event.findFirstOrThrow({
        where: { replacesEventId: original.id },
      });
      expect(await workOnSickDays(WEEK)).toEqual([
        [MON, correction.id, "Cem Demir", "08:00", "12:00"],
      ]);

      // "Korrektur zurücknehmen": the signed original is back, alone.
      ok(await takeBackCorrectionAsAdminAction(correction.id));
      expect(await workOnSickDays(WEEK)).toEqual([
        [MON, original.id, "Cem Demir", "08:00", "13:00"],
      ]);

      // Another correction, then the admin restores the original from the
      // history, which withdraws the correction.
      ok(
        await updateWorkEventAsAdminAction(original.id, {
          version: await shownVersion(original.id),
          startTime: "09:00",
        }),
      );
      const second = await prisma.event.findFirstOrThrow({
        where: { replacesEventId: original.id, deleted: false },
      });
      expect(await workOnSickDays(WEEK)).toEqual([
        [MON, second.id, "Cem Demir", "09:00", "13:00"],
      ]);
      ok(await restoreWorkEventAsAdminAction(original.id));
      expect(await workOnSickDays(WEEK)).toEqual([
        [MON, original.id, "Cem Demir", "08:00", "13:00"],
      ]);

      // The Schulbegleiter signs the restored entry again; its old
      // signature stays on the row as the previous one.
      actAs(sb.user);
      ok(
        await confirmWorkEventsAction({
          entries: await shownEntries([original.id]),
          signaturePngBase64: SIGNATURE,
        }),
      );
      expect(
        await prisma.event.findUniqueOrThrow({
          where: { id: original.id },
          select: { previousSignatureKey: true },
        }),
      ).toEqual({ previousSignatureKey: original.signatureKey });
      expect(await workOnSickDays(WEEK)).toEqual([
        [MON, original.id, "Cem Demir", "08:00", "13:00"],
      ]);

      // Withdrawn: nothing is booked, the sick day is only an information.
      ok(await deleteEventAction(original.id));
      expect(await workOnSickDays(WEEK)).toEqual([]);
      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
      ).toEqual([["CHILD_ABSENT_INFO", MON, "Mia Beispiel"]]);
    });

    it("stores a form sent twice once, so its work shows once", async () => {
      const sb = await namedAssistant("Cem Demir");
      const mia = await child("Mia", "Beispiel");
      await assign(mia.id, sb.profile.id, 0);
      await createAbsence(mia.id, { date: MON });

      actAs(sb.user);
      ok(await recordMonday(mia.id));
      expect(await recordMonday(mia.id)).toEqual({
        ok: false,
        error:
          "Für diese Zeit haben Sie bei diesem Kind bereits einen Eintrag (08:00–13:00).",
      });

      expect(await workOnSickDays(WEEK)).toEqual([
        [MON, expect.any(String), "Cem Demir", "08:00", "13:00"],
      ]);
    });

    it("lists an entry once with several Zuweisungen, a Vertretung and a refused second sick report, however the period is given", async () => {
      const sb = await namedAssistant("Cem Demir");
      const other = await namedAssistant("Dana Engel");
      const mia = await child("Mia", "Beispiel");
      // Cem is with Mia twice on Mondays, morning and late morning; Dana
      // once, and she is planned as a Vertretung for Mia that Monday too.
      await assign(mia.id, sb.profile.id, 0, {
        startTime: "08:00",
        endTime: "10:00",
      });
      await assign(mia.id, sb.profile.id, 0, {
        startTime: "10:00",
        endTime: "13:00",
      });
      await assign(mia.id, other.profile.id, 0);
      await createVertretung(mia.id, other.profile.id, { date: MON });
      await createAbsence(mia.id, { date: MON, note: "Fieber" });
      // A child has one sick report per day: the database refuses a second.
      await expect(createAbsence(mia.id, { date: MON })).rejects.toThrow(
        /Unique constraint/,
      );
      const entry = await work(sb.user.id, mia.id, MON, "08:00", "13:00");

      const oneDay = { from: MON, to: MON } as const;
      for (const period of [
        WEEK,
        TWO_WEEKS,
        oneDay,
        {
          from: new Date("2026-11-02T23:30:00.000Z"),
          to: new Date("2026-11-02T00:30:00.000Z"),
        },
        await HandlungsbedarfFacade.resolvePeriod(
          parsePeriodParams({ period: "all" }),
          new Date("2026-11-03T10:00:00.000Z"),
        ),
      ]) {
        expect(await workOnSickDays(period)).toEqual([
          [MON, entry.id, "Cem Demir", "08:00", "13:00"],
        ]);
      }
    });

    it("lists two stored entries of the same time as two items, each with its own entry, as data from before the overlap rule can have", async () => {
      const sb = await namedAssistant("Cem Demir");
      const mia = await child("Mia", "Beispiel");
      await createAbsence(mia.id, { date: MON });
      // A form sent twice before #412 stored the same work twice.
      const first = await work(sb.user.id, mia.id, MON, "08:00", "13:00");
      const second = await work(sb.user.id, mia.id, MON, "08:00", "13:00");

      expect(
        (await workOnSickDays(WEEK)).sort((a, b) =>
          String(a[1]).localeCompare(String(b[1])),
        ),
      ).toEqual(
        [first.id, second.id]
          .sort()
          .map((id) => [MON, id, "Cem Demir", "08:00", "13:00"]),
      );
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
      await scheduleBlock(mia.id, { weekday: 0 }); // 28 Dec: holidays
      await scheduleBlock(mia.id, { weekday: 5 }); // 2 Jan: school again
      await createEntry({
        userId: (await createSchoolAssistant()).user.id,
        childId: ben.id,
        date: "2027-01-03",
        startTime: "08:00",
        endTime: "08:31",
      });

      expect(
        summary(
          await HandlungsbedarfFacade.listOtherFlags(YEAR_END, BEFORE_WINDOWS),
        ),
      ).toEqual([
        ["SCHEDULE_BLOCK_UNASSIGNED", "2027-01-02", "Mia Beispiel"],
        ["WORK_OUTSIDE_SCHEDULE", "2027-01-03", "Ben Muster"],
      ]);
    });

    it("lists a block once, with its date in every week of the window, Sunday included", async () => {
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id, {
        weekday: 0,
        startTime: "08:00",
        endTime: "12:00",
      });
      await scheduleBlock(mia.id, {
        weekday: 6,
        startTime: "09:00",
        endTime: "11:00",
      });

      const block = (
        weekday: number,
        dates: string[],
        startTime: string,
        endTime: string,
      ) => ({
        kind: "SCHEDULE_BLOCK_UNASSIGNED",
        date: dates[0],
        dates,
        weekday,
        childId: mia.id,
        childName: "Mia Beispiel",
        startTime,
        endTime,
      });
      expect(
        await HandlungsbedarfFacade.listOtherFlags(TWO_WEEKS, BEFORE_WINDOWS),
      ).toEqual([
        block(0, [MON, NEXT_MON], "08:00", "12:00"),
        block(6, [SUN, NEXT_SUN], "09:00", "11:00"),
      ]);
    });

    // A local day is 23 or 25 hours long when the clocks change; stepping
    // through the window in local days would drop or repeat a day there.
    it("finds every Sunday block when the clocks change within the window", async () => {
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id, { weekday: 6 });
      const sundays = (dates: string[]) => [["Mia Beispiel", 6, dates]];

      // The clocks go back on 25 October (Berlin) and 1 November 2026
      // (New York).
      expect(
        openBlocks(
          await HandlungsbedarfFacade.listOtherFlags(
            { from: dateOnly("2026-10-19"), to: dateOnly("2026-11-08") },
            BEFORE_WINDOWS,
          ),
        ),
      ).toEqual(sundays(["2026-10-25", "2026-11-01", "2026-11-08"]));
      // They go forward on 8 March (New York) and 29 March 2026 (Berlin).
      expect(
        openBlocks(
          await HandlungsbedarfFacade.listOtherFlags(
            { from: dateOnly("2026-03-02"), to: dateOnly("2026-04-05") },
            BEFORE_WINDOWS,
          ),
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
      for (const c of [mia, ben, lea]) await scheduleBlock(c.id);
      await assign(mia.id, profile.id, 0);
      await assign(ben.id, profile.id, 1); // Tuesdays only
      await assign(lea.id, invited.id, 0); // invited, no account yet

      expect(
        summary(
          await HandlungsbedarfFacade.listOtherFlags(WEEK, BEFORE_WINDOWS),
        ),
      ).toEqual([["SCHEDULE_BLOCK_UNASSIGNED", MON, "Ben Muster"]]);
    });

    it("names only the part of a block nobody covers, and nothing once a Vertretung or a second Schulbegleiter fills it", async () => {
      const anna = await createSchoolAssistant();
      const sam = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await createSchedule(mia.id); // Mondays 08:00-12:00
      await assign(mia.id, anna.profile.id, 0, {
        startTime: "08:00",
        endTime: "10:00",
      });
      const open = async () =>
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK, BEFORE_WINDOWS),
          "SCHEDULE_BLOCK_UNASSIGNED",
        ).map((f) => `${f.startTime}-${f.endTime}`);

      expect(await open()).toEqual(["10:00-12:00"]);

      await assign(mia.id, sam.profile.id, 0, {
        startTime: "10:00",
        endTime: "12:00",
      });
      expect(await open()).toEqual([]);
    });

    it("follows the Zuweisung of the date: flagged once it ends or on a day the Schulbegleiter is not there", async () => {
      const { profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await createSchedule(mia.id); // Mondays
      await assign(mia.id, profile.id, 0);
      await assignmentDay(mia.id, profile.id, MON);
      await endAssignment(mia.id, profile.id, NEXT_MON);

      // One item for the block, with both open dates (#535).
      expect(
        openBlocks(
          await HandlungsbedarfFacade.listOtherFlags(TWO_WEEKS, BEFORE_WINDOWS),
        ),
      ).toEqual([["Mia Beispiel", 0, [MON, NEXT_MON]]]);
    });

    it("is cleared by a Vertretung on that date only, on the first and the last day of the window too", async () => {
      const substitute = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id); // Mondays
      await scheduleBlock(mia.id, { weekday: 6 }); // Sundays
      await createVertretung(mia.id, substitute.profile.id, { date: MON });
      await createVertretung(mia.id, substitute.profile.id, {
        date: NEXT_SUN,
      });

      expect(
        openBlocks(
          await HandlungsbedarfFacade.listOtherFlags(TWO_WEEKS, BEFORE_WINDOWS),
        ),
      ).toEqual([
        ["Mia Beispiel", 6, [SUN]],
        ["Mia Beispiel", 0, [NEXT_MON]],
      ]);
    });

    // Decided 2026-12-24: a Vertretung a plan change left with nothing to
    // cover counts nowhere; its substitute is no longer sent there.
    it("names the time of a Vertretung left with nothing to cover, even with its times in the Stundenplan", async () => {
      const anna = await createSchoolAssistant();
      const ben = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await createSchedule(mia.id); // Mondays 08:00-12:00
      await assign(mia.id, anna.profile.id, 0);
      await createVertretung(mia.id, ben.profile.id, {
        date: MON,
        replacedProfileId: anna.profile.id,
        startTime: "08:00",
        endTime: "10:00",
      });
      const open = async () =>
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK, BEFORE_WINDOWS),
          "SCHEDULE_BLOCK_UNASSIGNED",
        ).map((f) => `${f.date} ${f.startTime}-${f.endTime}`);
      expect(await open()).toEqual([]);

      // Anna is changed to 10–12 that Monday: nobody comes 08–10.
      await assignmentDay(mia.id, anna.profile.id, MON, [
        { startTime: "10:00", endTime: "12:00" },
      ]);
      expect(await open()).toEqual([`${MON} 08:00-10:00`]);
    });

    it("decides who is there for the whole day, not block by block", async () => {
      // Anna is there 10:00–12:00, in the second of two blocks; Ben stands
      // in for her 08:00–12:00, so he is there in both blocks.
      const anna = await createSchoolAssistant();
      const ben = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await createSchedule(mia.id, { startTime: "08:00", endTime: "09:30" });
      await createSchedule(mia.id, { startTime: "10:00", endTime: "12:00" });
      await assign(mia.id, anna.profile.id, 0, {
        startTime: "10:00",
        endTime: "12:00",
      });
      await createVertretung(mia.id, ben.profile.id, {
        date: MON,
        replacedProfileId: anna.profile.id,
        startTime: "08:00",
        endTime: "12:00",
      });

      expect(
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK, BEFORE_WINDOWS),
          "SCHEDULE_BLOCK_UNASSIGNED",
        ).flatMap((f) => f.dates),
      ).not.toContain(MON);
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
      await scheduleBlock(mia.id, { weekday: 0 });
      await scheduleBlock(mia.id, { weekday: 2 }); // 11 Nov: holidays
      await scheduleBlock(ben.id, { weekday: 0 });
      await scheduleBlock(lea.id, { weekday: 0 });

      // Ben's school has no holiday plan. #424 decided that the admin is
      // warned about that, so this test checks only the kinds of flags that
      // exist today and leaves the warning to the #424 fix.
      // Mia's Monday block is on holidays on both Mondays: no item.
      expect(
        openBlocks(
          todaysKinds(
            await HandlungsbedarfFacade.listOtherFlags(
              TWO_WEEKS,
              BEFORE_WINDOWS,
            ),
          ),
        ),
      ).toEqual([
        ["Ben Muster", 0, [MON, NEXT_MON]],
        ["Lea Probe", 0, [MON, NEXT_MON]],
        ["Mia Beispiel", 2, [WED]],
      ]);
    });
  });

  // Replaces BOOKED_HOURS_OVER_SCHEDULE (decided 2026-12-21): the day's
  // total against the Stundenplan's, with 30 minutes of tolerance, missed
  // work at the wrong time of day and let half an hour a day go unseen.
  describe("WORK_OUTSIDE_SCHEDULE", () => {
    it("flags each entry with a minute or more outside the Stundenplan, with the plan of its day", async () => {
      const anna = await namedAssistant("Anna Schmidt");
      const ben = await namedAssistant("Ben Kurz");
      const mia = await child("Mia", "Testkind");
      await scheduleBlock(mia.id); // Mondays 08:00-12:00
      const early = await work(anna.user.id, mia.id, MON, "07:45", "10:00");
      await work(ben.user.id, mia.id, MON, "08:00", "12:00"); // inside
      const late = await work(ben.user.id, mia.id, MON, "12:00", "12:01");

      const plan = {
        kind: "blocks",
        blocks: [{ startTime: "08:00", endTime: "12:00" }],
      };
      expect(
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK),
          "WORK_OUTSIDE_SCHEDULE",
        ),
      ).toEqual([
        {
          kind: "WORK_OUTSIDE_SCHEDULE",
          date: MON,
          childId: mia.id,
          childName: "Mia Testkind",
          workEventId: early.id,
          sbUserId: anna.user.id,
          sbName: "Anna Schmidt",
          startTime: "07:45",
          endTime: "10:00",
          minutesOutside: 15,
          plan,
        },
        {
          kind: "WORK_OUTSIDE_SCHEDULE",
          date: MON,
          childId: mia.id,
          childName: "Mia Testkind",
          workEventId: late.id,
          sbUserId: ben.user.id,
          sbName: "Ben Kurz",
          startTime: "12:00",
          endTime: "12:01",
          minutesOutside: 1,
          plan,
        },
      ]);
    });

    it("counts the break between two blocks as outside", async () => {
      const { user } = await createSchoolAssistant();
      const lea = await child("Lea", "Probe");
      await scheduleBlock(lea.id, { startTime: "13:00", endTime: "15:00" });
      await scheduleBlock(lea.id, { startTime: "08:00", endTime: "12:00" });
      await work(user.id, lea.id, MON, "08:00", "15:00");

      expect(
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK),
          "WORK_OUTSIDE_SCHEDULE",
        ),
      ).toMatchObject([
        {
          kind: "WORK_OUTSIDE_SCHEDULE",
          childId: lea.id,
          minutesOutside: 60,
          plan: {
            kind: "blocks",
            blocks: [
              { startTime: "08:00", endTime: "12:00" },
              { startTime: "13:00", endTime: "15:00" },
            ],
          },
        },
      ]);
    });

    it("counts a day without a block in full, also for a child without any Stundenplan", async () => {
      const { user } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const emil = await child("Emil", "Test");
      await scheduleBlock(mia.id); // Mondays only
      await work(user.id, mia.id, TUE, "08:00", "12:00");
      await work(user.id, emil.id, TUE, "10:00", "10:01");

      expect(
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK),
          "WORK_OUTSIDE_SCHEDULE",
        ).map((f) => [f.childName, f.minutesOutside, f.plan]),
      ).toEqual([
        ["Emil Test", 1, { kind: "none" }],
        ["Mia Beispiel", 240, { kind: "none" }],
      ]);
    });

    it("counts a holiday of the child's school in full and names it, whatever the Stundenplan", async () => {
      const plan = await createHolidayPlan({
        holidays: [
          { name: "Herbstferien", startDate: "2026-10-26", endDate: MON },
          { name: "Buß- und Bettag", startDate: WED, endDate: WED },
          { name: null, startDate: TUE, endDate: TUE },
        ],
      });
      const school = await createSchool({ holidayPlanId: plan.id });
      const otherSchool = await createSchool();
      const { user } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel", { schoolId: school.id });
      const ben = await child("Ben", "Muster", { schoolId: otherSchool.id });
      for (const weekday of [0, 1, 2, 3]) {
        await scheduleBlock(mia.id, { weekday });
        await scheduleBlock(ben.id, { weekday });
      }
      for (const date of [MON, TUE, WED, "2026-11-05"]) {
        await work(user.id, mia.id, date, "08:00", "12:00");
        await work(user.id, ben.id, date, "08:00", "12:00");
      }

      expect(
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK),
          "WORK_OUTSIDE_SCHEDULE",
        ).map((f) => [f.date, f.childName, f.minutesOutside, f.plan]),
      ).toEqual([
        [MON, "Mia Beispiel", 240, { kind: "holiday", name: "Herbstferien" }],
        [TUE, "Mia Beispiel", 240, { kind: "holiday", name: null }],
        [
          WED,
          "Mia Beispiel",
          240,
          { kind: "holiday", name: "Buß- und Bettag" },
        ],
      ]);
    });

    it("counts each live version once, signed or not, Vertretungen included", async () => {
      const regular = await createSchoolAssistant();
      const substitute = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id);
      // An admin's correction: the signed original is deleted, the unsigned
      // correction is the live version.
      const original = await work(
        regular.user.id,
        mia.id,
        MON,
        "07:00",
        "12:00",
        {
          deleted: true,
        },
      );
      const correction = await createEntry({
        userId: regular.user.id,
        childId: mia.id,
        date: MON,
        startTime: "07:30",
        endTime: "12:00",
        replacesEventId: original.id,
      });
      // A Vertretung entered by the substitute, from a request.
      const vertretung = await signedEntry({
        userId: substitute.user.id,
        childId: mia.id,
        date: NEXT_MON,
        startTime: "08:00",
        endTime: "13:00",
        requestId: "request-1",
      });

      expect(
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(TWO_WEEKS),
          "WORK_OUTSIDE_SCHEDULE",
        ).map((f) => [f.workEventId, f.minutesOutside]),
      ).toEqual([
        [correction.id, 30],
        [vertretung.id, 60],
      ]);
    });

    it("leaves out indirect hours, pool work, deleted entries, entries without real times and days outside the period", async () => {
      const { user, profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id);
      await assign(mia.id, profile.id, 0);
      const pool = await createPool({ profileIds: [profile.id] });
      await work(user.id, mia.id, MON, "12:00", "13:00", { deleted: true });
      await work(user.id, mia.id, MON, "12:00", "13:00", {
        type: EventType.INDIRECT,
      });
      await signedEntry({
        userId: user.id,
        poolId: pool.id,
        date: MON,
        startTime: "14:00",
        endTime: "16:00",
      });
      await work(user.id, mia.id, MON, null, null);
      await work(user.id, mia.id, MON, "13:00", null);
      await work(user.id, mia.id, MON, "13:00", "07:00");
      await work(user.id, mia.id, MON, "13:00", "25:00");
      await work(user.id, mia.id, "2026-11-01", "13:00", "14:00");
      await work(user.id, mia.id, NEXT_MON, "13:00", "14:00");

      expect(await HandlungsbedarfFacade.listOtherFlags(WEEK)).toEqual([]);
    });

    it("compares with today's Stundenplan, also on a day before a block was entered", async () => {
      const { user } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      // Entered in December, after the work of 2 November.
      await scheduleBlock(mia.id, {
        createdAt: new Date("2026-12-01T09:00:00.000Z"),
      });
      await work(user.id, mia.id, MON, "08:00", "12:00");

      expect(
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK),
          "WORK_OUTSIDE_SCHEDULE",
        ),
      ).toEqual([]);
    });
  });

  describe("TWO_SCHULBEGLEITER_AT_ONCE", () => {
    it("flags two Schulbegleiter with the child at the same time, once per pair and day, with the time they shared", async () => {
      const ben = await namedAssistant("Ben Kurz");
      const anna = await namedAssistant("Anna Schmidt");
      const mia = await child("Mia", "Testkind");
      await scheduleBlock(mia.id);
      await assign(mia.id, ben.profile.id, 0);
      await work(ben.user.id, mia.id, MON, "08:00", "10:00");
      await work(ben.user.id, mia.id, MON, "11:00", "12:00");
      // A Vertretung, unsigned after an admin's correction.
      await createEntry({
        userId: anna.user.id,
        childId: mia.id,
        date: MON,
        startTime: "09:00",
        endTime: "12:00",
        requestId: "request-1",
      });

      expect(await HandlungsbedarfFacade.listOtherFlags(WEEK)).toEqual([
        {
          kind: "TWO_SCHULBEGLEITER_AT_ONCE",
          date: MON,
          childId: mia.id,
          childName: "Mia Testkind",
          schulbegleiter: [
            { userId: anna.user.id, name: "Anna Schmidt" },
            { userId: ben.user.id, name: "Ben Kurz" },
          ],
          sharedTime: [
            { startTime: "09:00", endTime: "10:00" },
            { startTime: "11:00", endTime: "12:00" },
          ],
        },
      ]);
    });

    it("lists each pair of three Schulbegleiter at once", async () => {
      const anna = await namedAssistant("Anna Schmidt");
      const ben = await namedAssistant("Ben Kurz");
      const cem = await namedAssistant("Cem Demir");
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id);
      await work(cem.user.id, mia.id, MON, "08:00", "12:00");
      await work(anna.user.id, mia.id, MON, "09:00", "11:00");
      await work(ben.user.id, mia.id, MON, "10:00", "12:00");

      expect(
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK),
          "TWO_SCHULBEGLEITER_AT_ONCE",
        ).map((f) => [f.schulbegleiter.map((sb) => sb.name), f.sharedTime]),
      ).toEqual([
        [
          ["Anna Schmidt", "Cem Demir"],
          [{ startTime: "09:00", endTime: "11:00" }],
        ],
        [
          ["Anna Schmidt", "Ben Kurz"],
          [{ startTime: "10:00", endTime: "11:00" }],
        ],
        [["Ben Kurz", "Cem Demir"], [{ startTime: "10:00", endTime: "12:00" }]],
      ]);
    });

    it("leaves out touching entries, one Schulbegleiter's own entries, other children and days, and entries that are not live direct work", async () => {
      const first = await createSchoolAssistant();
      const second = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      const pool = await createPool({
        profileIds: [first.profile.id, second.profile.id],
      });
      for (const c of [mia, ben]) await scheduleBlock(c.id);
      await work(first.user.id, mia.id, MON, "08:00", "10:00");
      await work(second.user.id, mia.id, MON, "10:00", "12:00"); // touches
      await work(first.user.id, mia.id, MON, "09:00", "10:00"); // own
      await work(second.user.id, ben.id, MON, "08:00", "10:00"); // other child
      await work(second.user.id, mia.id, TUE, "08:00", "10:00"); // other day
      await work(second.user.id, mia.id, MON, "08:00", "10:00", {
        deleted: true,
      });
      await work(second.user.id, mia.id, MON, "08:00", "10:00", {
        type: EventType.INDIRECT,
      });
      await work(second.user.id, mia.id, MON, null, null);
      await work(second.user.id, mia.id, MON, "10:00", "08:00");
      await signedEntry({
        userId: second.user.id,
        poolId: pool.id,
        date: MON,
        startTime: "08:00",
        endTime: "10:00",
      });

      expect(
        ofKind(
          await HandlungsbedarfFacade.listOtherFlags(WEEK),
          "TWO_SCHULBEGLEITER_AT_ONCE",
        ),
      ).toEqual([]);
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
    const other = await createSchoolAssistant();
    const mia = await child("Mia", "Beispiel", {
      schweigepflichtsentbindung: false,
    });
    const ben = await child("Ben", "Muster");
    const anna = await child("Anna", "Zett");
    const lea = await child("Lea", "Probe");
    const emil = await child("Emil", "Test");
    await scheduleBlock(mia.id, { weekday: 1 });
    await scheduleBlock(ben.id, { weekday: 0 });
    await scheduleBlock(anna.id, { weekday: 0 });
    await work(user.id, emil.id, TUE, "08:00", "09:00");
    await work(user.id, lea.id, MON, "08:00", "09:00");
    await work(user.id, emil.id, MON, "10:00", "11:00");
    // Inside Ben's and Anna's Mondays: only two at once.
    await work(user.id, ben.id, MON, "08:00", "09:00");
    await work(other.user.id, ben.id, MON, "08:30", "09:30");
    await work(user.id, anna.id, MON, "09:00", "10:00");
    await work(other.user.id, anna.id, MON, "09:30", "10:30");

    expect(
      summary(await HandlungsbedarfFacade.listOtherFlags(WEEK, BEFORE_WINDOWS)),
    ).toEqual([
      ["SCHEDULE_BLOCK_UNASSIGNED", MON, "Anna Zett"],
      ["SCHEDULE_BLOCK_UNASSIGNED", MON, "Ben Muster"],
      ["SCHEDULE_BLOCK_UNASSIGNED", TUE, "Mia Beispiel"],
      ["WORK_OUTSIDE_SCHEDULE", MON, "Emil Test"],
      ["WORK_OUTSIDE_SCHEDULE", MON, "Lea Probe"],
      ["WORK_OUTSIDE_SCHEDULE", TUE, "Emil Test"],
      ["TWO_SCHULBEGLEITER_AT_ONCE", MON, "Anna Zett"],
      ["TWO_SCHULBEGLEITER_AT_ONCE", MON, "Ben Muster"],
      ["MISSING_SCHWEIGEPFLICHT", null, "Mia Beispiel"],
    ]);
  });

  // Ids are random and say nothing about when a row was made, so these give
  // the rows ids in the opposite order to the one the list shows them in.
  describe("items that are equal in date and child name", () => {
    /** An id that sorts before every `late(n)`, and by `n`. */
    const early = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    /** An id that sorts after every `early(n)`, and by `n`. */
    const late = (n: number) => `ffffffff-ffff-4fff-bfff-fffffffffff${n}`;

    it("lists the Krankheitsfälle of one child and day, and of two children of the same name, in a fixed order", async () => {
      const anton = await namedAssistant("Anton Ast");
      const berta = await namedAssistant("Berta Bach");
      const lina = await child("Lina", "Kind");
      const emil = await child("Emil", "Test");
      const lea = await child("Lea", "Probe");
      const mia = await child("Mia", "Beispiel", { id: early(1) });
      const otherMia = await child("Mia", "Beispiel", { id: late(1) });
      // Lina's two Schulbegleiter are sick on Monday.
      await assign(lina.id, anton.profile.id, 0);
      await assign(lina.id, berta.profile.id, 0);
      for (const [person, id] of [
        [berta, early(2)],
        [anton, late(2)],
      ] as const) {
        await signedEntry({
          id,
          userId: person.user.id,
          type: EventType.SICK,
          date: MON,
          startTime: null,
          endTime: null,
        });
      }
      // Both substitutes of Emil's Vertretung are sick on Tuesday.
      await createVertretung(emil.id, berta.profile.id, {
        id: early(3),
        date: TUE,
      });
      await createVertretung(emil.id, anton.profile.id, {
        id: late(3),
        date: TUE,
      });
      for (const person of [anton, berta]) {
        await signedEntry({
          userId: person.user.id,
          type: EventType.SICK,
          date: TUE,
          startTime: null,
          endTime: null,
        });
      }
      // Lea is sick on Wednesday, with work booked at two times.
      await createAbsence(lea.id, { date: WED });
      await signedEntry({
        id: early(4),
        userId: anton.user.id,
        childId: lea.id,
        date: WED,
        startTime: "10:00",
        endTime: "11:00",
      });
      await signedEntry({
        id: late(4),
        userId: berta.user.id,
        childId: lea.id,
        date: WED,
        startTime: "08:00",
        endTime: "09:00",
      });
      // Both Mias are sick on Thursday.
      await createAbsence(otherMia.id, { id: early(5), date: "2026-11-05" });
      await createAbsence(mia.id, { id: late(5), date: "2026-11-05" });

      const flags = await HandlungsbedarfFacade.listKrankheitFlags(WEEK);

      expect(
        flags.map((f) => {
          switch (f.kind) {
            case "SB_SICK_NO_SUBSTITUTE":
              return [f.kind, f.date, f.childName, f.sbName];
            case "SUBSTITUTE_ALSO_SICK":
              return [f.kind, f.date, f.childName, f.substituteName];
            case "CHILD_ABSENT_BUT_WORK_BOOKED":
              return [f.kind, f.date, f.childName, f.workStart];
            case "CHILD_ABSENT_INFO":
              return [f.kind, f.date, f.childId];
            default:
              return [f.kind];
          }
        }),
      ).toEqual([
        ["SB_SICK_NO_SUBSTITUTE", MON, "Lina Kind", "Anton Ast"],
        ["SB_SICK_NO_SUBSTITUTE", MON, "Lina Kind", "Berta Bach"],
        ["SUBSTITUTE_ALSO_SICK", TUE, "Emil Test", "Anton Ast"],
        ["SUBSTITUTE_ALSO_SICK", TUE, "Emil Test", "Berta Bach"],
        ["CHILD_ABSENT_BUT_WORK_BOOKED", WED, "Lea Probe", "08:00"],
        ["CHILD_ABSENT_BUT_WORK_BOOKED", WED, "Lea Probe", "10:00"],
        ["CHILD_ABSENT_INFO", "2026-11-05", mia.id],
        ["CHILD_ABSENT_INFO", "2026-11-05", otherMia.id],
      ]);
    });

    it("lists the other items of one child and day, and of two children of the same name, in a fixed order", async () => {
      const { user } = await createSchoolAssistant();
      const other = await createSchoolAssistant();
      const anna = await child("Anna", "Zett");
      const ben = await child("Ben", "Muster", { id: early(1) });
      const otherBen = await child("Ben", "Muster", { id: late(1) });
      // Two Zoes without a Schweigepflichtsentbindung, the first made first.
      const zoe = await child("Zoe", "Albrecht", {
        id: late(2),
        schweigepflichtsentbindung: false,
        createdAt: new Date("2026-10-01T08:00:00.000Z"),
      });
      const otherZoe = await child("Zoe", "Albrecht", {
        id: early(2),
        schweigepflichtsentbindung: false,
        createdAt: new Date("2026-10-01T09:00:00.000Z"),
      });
      // Anna's two Monday blocks have nobody.
      await scheduleBlock(anna.id, {
        id: early(3),
        startTime: "13:00",
        endTime: "15:00",
      });
      await scheduleBlock(anna.id, {
        id: late(3),
        startTime: "08:00",
        endTime: "10:00",
      });
      // Two Schulbegleiter at once with each Ben, at the same time.
      for (const [boy, n] of [
        [otherBen, 4],
        [ben, 6],
      ] as const) {
        for (const [person, offset] of [
          [user, 0],
          [other.user, 1],
        ] as const) {
          await signedEntry({
            id: early(n + offset),
            userId: person.id,
            childId: boy.id,
            date: MON,
            startTime: "08:00",
            endTime: "09:00",
          });
        }
      }

      const flags = await HandlungsbedarfFacade.listOtherFlags(
        WEEK,
        BEFORE_WINDOWS,
      );

      expect(
        ofKind(flags, "SCHEDULE_BLOCK_UNASSIGNED").map((f) => [
          f.childName,
          f.startTime,
        ]),
      ).toEqual([
        ["Anna Zett", "08:00"],
        ["Anna Zett", "13:00"],
      ]);
      expect(
        ofKind(flags, "TWO_SCHULBEGLEITER_AT_ONCE").map((f) => f.childId),
      ).toEqual([ben.id, otherBen.id]);
      expect(
        ofKind(flags, "MISSING_SCHWEIGEPFLICHT").map((f) => f.childId),
      ).toEqual([zoe.id, otherZoe.id]);
    });

    it("keeps the work outside the Stundenplan and the two at once of each of two children of the same name together, whatever their times", async () => {
      const [anton, berta, carl, dora] = await Promise.all(
        ["Anton Ast", "Berta Bach", "Carl Cem", "Dora Dorn"].map(
          async (name) => (await namedAssistant(name)).user,
        ),
      );
      // Neither Ben has a Stundenplan, so all their work is outside it. The
      // Ben whose id sorts last has work before and after the other's.
      const ben = await child("Ben", "Muster", { id: early(1) });
      const otherBen = await child("Ben", "Muster", { id: late(1) });
      for (const [boy, start, end, people] of [
        [otherBen, "08:00", "09:00", [anton, berta]],
        [ben, "09:00", "10:00", [anton, berta]],
        [otherBen, "10:00", "11:00", [carl, dora]],
      ] as const) {
        for (const person of people) {
          await work(person.id, boy.id, MON, start, end);
        }
      }

      const flags = await HandlungsbedarfFacade.listOtherFlags(
        WEEK,
        BEFORE_WINDOWS,
      );

      expect(
        ofKind(flags, "WORK_OUTSIDE_SCHEDULE").map((f) => [
          f.childId,
          f.startTime,
          f.sbName,
        ]),
      ).toEqual([
        [ben.id, "09:00", "Anton Ast"],
        [ben.id, "09:00", "Berta Bach"],
        [otherBen.id, "08:00", "Anton Ast"],
        [otherBen.id, "08:00", "Berta Bach"],
        [otherBen.id, "10:00", "Carl Cem"],
        [otherBen.id, "10:00", "Dora Dorn"],
      ]);
      expect(
        ofKind(flags, "TWO_SCHULBEGLEITER_AT_ONCE").map((f) => [
          f.childId,
          f.sharedTime[0].startTime,
        ]),
      ).toEqual([
        [ben.id, "09:00"],
        [otherBen.id, "08:00"],
        [otherBen.id, "10:00"],
      ]);
    });
  });

  it("returns nothing for an empty organisation", async () => {
    expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual([]);
    expect(await HandlungsbedarfFacade.listOtherFlags(WEEK)).toEqual([]);
  });

  // The page reads its period from the URL (parsePeriodParams), works it out
  // (resolvePeriod) and passes it to both lists, as these tests do. "Now" is
  // Monday 21 December 2026, 11:00 in Berlin.
  describe("the period", () => {
    const NOW = new Date("2026-12-21T10:00:00.000Z");

    async function periodFor(
      params: Record<string, string | string[] | undefined>,
    ) {
      return HandlungsbedarfFacade.resolvePeriod(
        parsePeriodParams(params),
        NOW,
      );
    }

    it("shows the last and the next 7 days by default, past problems included", async () => {
      const period = await periodFor({});
      expect(period).toEqual({
        preset: "around-7",
        from: "2026-12-14",
        to: "2026-12-28",
        today: "2026-12-21",
      });

      const { user, profile } = await createSchoolAssistant();
      const booker = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      // Tuesdays and Wednesdays, 08:00-12:00. A sick Schulbegleiter counts
      // only on a day with a Stundenplan block they are assigned to.
      await scheduleBlock(ben.id, { weekday: 1 });
      await assign(ben.id, profile.id, 1);
      await scheduleBlock(ben.id, { weekday: 2 });
      await assign(ben.id, profile.id, 2);
      // Last week: a sick Schulbegleiter without a Vertretung, and work
      // outside the Stundenplan. The 7-day view of today's page never showed
      // these.
      await sickDay(user.id, "2026-12-15");
      await work(booker.user.id, ben.id, "2026-12-16", "08:00", "13:00");
      // Mia's sick days on both ends, inside and just outside.
      for (const date of [
        "2026-12-13",
        "2026-12-14",
        "2026-12-21",
        "2026-12-28",
        "2026-12-29",
      ]) {
        await createAbsence(mia.id, { date });
      }

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(period)),
      ).toEqual([
        ["SB_SICK_NO_SUBSTITUTE", "2026-12-15", "Ben Muster"],
        ["CHILD_ABSENT_INFO", "2026-12-14", "Mia Beispiel"],
        ["CHILD_ABSENT_INFO", "2026-12-21", "Mia Beispiel"],
        ["CHILD_ABSENT_INFO", "2026-12-28", "Mia Beispiel"],
      ]);
      expect(
        summary(await HandlungsbedarfFacade.listOtherFlags(period, NOW)),
      ).toEqual([["WORK_OUTSIDE_SCHEDULE", "2026-12-16", "Ben Muster"]]);
    });

    it("filters a period of its own, both ends included, also given back to front", async () => {
      const period = await periodFor({ from: "2026-12-31", to: "2026-12-01" });
      expect(period).toMatchObject({
        preset: null,
        from: "2026-12-01",
        to: "2026-12-31",
      });

      const { user } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      for (const date of [
        "2026-11-30",
        "2026-12-01",
        "2026-12-31",
        "2027-01-01",
      ]) {
        await createAbsence(mia.id, { date });
        await work(user.id, ben.id, date, "08:00", "09:00");
      }

      expect(
        summary(await HandlungsbedarfFacade.listKrankheitFlags(period)),
      ).toEqual([
        ["CHILD_ABSENT_INFO", "2026-12-01", "Mia Beispiel"],
        ["CHILD_ABSENT_INFO", "2026-12-31", "Mia Beispiel"],
      ]);
      expect(
        summary(await HandlungsbedarfFacade.listOtherFlags(period, NOW)),
      ).toEqual([
        ["WORK_OUTSIDE_SCHEDULE", "2026-12-01", "Ben Muster"],
        ["WORK_OUTSIDE_SCHEDULE", "2026-12-31", "Ben Muster"],
      ]);
    });

    it("shows work outside the Stundenplan and two at once in the default period and in a past period of its own", async () => {
      const plan = await createHolidayPlan({
        holidays: [
          {
            name: "Herbstferien",
            startDate: "2026-10-19",
            endDate: "2026-10-30",
          },
        ],
      });
      const school = await createSchool({ holidayPlanId: plan.id });
      const anna = await namedAssistant("Anna Schmidt");
      const ben = await namedAssistant("Ben Kurz");
      const mia = await child("Mia", "Beispiel", { schoolId: school.id });
      await scheduleBlock(mia.id); // Mondays 08:00-12:00
      await assign(mia.id, anna.profile.id, 0);
      // Monday 14 December, the first day of the default period.
      await work(anna.user.id, mia.id, "2026-12-14", "07:45", "10:00");
      await work(ben.user.id, mia.id, "2026-12-14", "09:00", "11:00");
      // Sunday 13 December, a day before it.
      await work(anna.user.id, mia.id, "2026-12-13", "08:00", "09:00");
      await work(ben.user.id, mia.id, "2026-12-13", "08:00", "09:00");
      // October: two at once on Monday 12, and work in the autumn holidays.
      await work(ben.user.id, mia.id, "2026-10-12", "08:00", "12:00");
      await work(anna.user.id, mia.id, "2026-10-12", "08:00", "09:00");
      await work(anna.user.id, mia.id, "2026-10-19", "08:00", "12:00");

      const byDefault = await HandlungsbedarfFacade.listOtherFlags(
        await periodFor({}),
        NOW,
      );
      expect(summary(byDefault)).toEqual([
        ["WORK_OUTSIDE_SCHEDULE", "2026-12-14", "Mia Beispiel"],
        ["TWO_SCHULBEGLEITER_AT_ONCE", "2026-12-14", "Mia Beispiel"],
      ]);
      expect(byDefault).toMatchObject([
        { sbName: "Anna Schmidt", minutesOutside: 15 },
        { sharedTime: [{ startTime: "09:00", endTime: "10:00" }] },
      ]);

      const october = await HandlungsbedarfFacade.listOtherFlags(
        await periodFor({ from: "2026-10-01", to: "2026-10-31" }),
        NOW,
      );
      expect(summary(october)).toEqual([
        ["WORK_OUTSIDE_SCHEDULE", "2026-10-19", "Mia Beispiel"],
        ["TWO_SCHULBEGLEITER_AT_ONCE", "2026-10-12", "Mia Beispiel"],
      ]);
      expect(october).toMatchObject([
        {
          minutesOutside: 240,
          plan: { kind: "holiday", name: "Herbstferien" },
        },
        {
          schulbegleiter: [{ name: "Anna Schmidt" }, { name: "Ben Kurz" }],
          sharedTime: [{ startTime: "08:00", endTime: "09:00" }],
        },
      ]);
    });

    it("finds the work booked on each of many sick days", async () => {
      // More (child, day) pairs than one query asks for (100).
      const { user } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const days = Array.from({ length: 250 }, (_, i) =>
        dateOnly(new Date(Date.UTC(2026, 0, 1 + i))),
      );
      await prisma.childAbsence.createMany({
        data: days.map((date) => ({ childId: mia.id, date })),
      });
      await prisma.event.createMany({
        data: days
          .filter((_, i) => i % 2 === 0)
          .map((date) => ({
            userId: user.id,
            childId: mia.id,
            type: EventType.WORK,
            date,
            startTime: "08:00",
            endTime: "09:00",
          })),
      });

      const flags = await HandlungsbedarfFacade.listKrankheitFlags(
        await periodFor({ from: "2026-01-01", to: "2026-12-31" }),
      );

      expect(ofKind(flags, "CHILD_ABSENT_BUT_WORK_BOOKED")).toHaveLength(125);
      expect(ofKind(flags, "CHILD_ABSENT_INFO")).toHaveLength(125);
      expect(
        ofKind(flags, "CHILD_ABSENT_BUT_WORK_BOOKED").map((f) => f.date),
      ).toEqual(
        days
          .filter((_, i) => i % 2 === 0)
          .map((d) => d.toISOString().slice(0, 10)),
      );
    });

    describe("Gesamter Zeitraum", () => {
      it("runs from the first to the last day in the data that can become an item", async () => {
        const { user } = await createSchoolAssistant();
        const substitute = await createSchoolAssistant();
        const mia = await child("Mia", "Beispiel");
        const pool = await createPool({ profileIds: [] });
        await createAbsence(mia.id, { date: "2025-03-03" });
        await sickDay(user.id, "2025-05-05");
        await work(user.id, mia.id, "2026-01-07", "08:00", "12:00");
        await createVertretung(mia.id, substitute.profile.id, {
          date: "2027-06-01",
        });
        // None of these can become an item, so none moves the bounds.
        await sickDay(user.id, "2024-01-01", { deleted: true });
        await work(user.id, mia.id, "2024-02-02", "08:00", "12:00", {
          type: EventType.INDIRECT,
        });
        await signedEntry({
          userId: user.id,
          poolId: pool.id,
          date: "2028-01-03",
        });

        const period = await periodFor({ period: "all" });

        expect(period).toEqual({
          preset: "all",
          from: "2025-03-03",
          to: "2027-06-01",
          today: "2026-12-21",
        });
        expect(
          summary(await HandlungsbedarfFacade.listKrankheitFlags(period)),
        ).toEqual([["CHILD_ABSENT_INFO", "2025-03-03", "Mia Beispiel"]]);
      });

      it("covers at least the last and the next 7 days", async () => {
        expect(await periodFor({ period: "all" })).toMatchObject({
          from: "2026-12-14",
          to: "2026-12-28",
        });

        const mia = await child("Mia", "Beispiel");
        await createAbsence(mia.id, { date: "2026-12-20" });
        expect(await periodFor({ period: "all" })).toMatchObject({
          from: "2026-12-14",
          to: "2026-12-28",
        });
      });

      it("reaches 365 days ahead when there is a Stundenplan block, as far as 'Nächste 365 Tage'", async () => {
        // An unstaffed Monday block and no other future data.
        const mia = await child("Mia", "Beispiel");
        await scheduleBlock(mia.id);
        await createAbsence(mia.id, { date: "2026-12-01" });

        const all = await periodFor({ period: "all" });
        expect(all).toMatchObject({ from: "2026-12-01", to: "2027-12-21" });

        const next365 = await periodFor({ period: "next-365" });
        const allBlocks = openBlocks(
          await HandlungsbedarfFacade.listOtherFlags(all, NOW),
        );
        expect(allBlocks).toEqual(
          openBlocks(await HandlungsbedarfFacade.listOtherFlags(next365, NOW)),
        );
        // Every Monday from today, 21 December 2026, to 20 December 2027.
        expect(allBlocks).toEqual([
          [
            "Mia Beispiel",
            0,
            Array.from({ length: 53 }, (_, i) =>
              dateOnly(new Date(Date.UTC(2026, 11, 21 + 7 * i)))
                .toISOString()
                .slice(0, 10),
            ),
          ],
        ]);
      });

      it("lists an unstaffed block once, from today to a year ahead, however wide the data", async () => {
        // Rows far apart: 1950 and 2090.
        const mia = await child("Mia", "Beispiel");
        await createAbsence(mia.id, { date: "1950-06-05" });
        await createAbsence(mia.id, { date: "2090-06-05" });
        const ben = await child("Ben", "Muster");
        await scheduleBlock(ben.id); // Mondays, nobody assigned

        const period = await periodFor({ period: "all" });
        expect(period).toMatchObject({ from: "1950-06-05", to: "2090-06-05" });
        const flags = ofKind(
          await HandlungsbedarfFacade.listOtherFlags(period, NOW),
          "SCHEDULE_BLOCK_UNASSIGNED",
        );

        // One item: every Monday from today, 21 December 2026, to 20 December
        // 2027, the last Monday before 21 December 2027 (365 days ahead).
        expect(flags).toHaveLength(1);
        expect(flags[0]).toMatchObject({
          date: "2026-12-21",
          weekday: 0,
          childName: "Ben Muster",
          startTime: "08:00",
          endTime: "12:00",
        });
        expect(flags[0].dates).toHaveLength(53);
        expect(flags[0].dates.at(-1)).toBe("2027-12-20");
      });
    });

    it("checks a Stundenplan block up to 365 days after today", async () => {
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id); // Mondays
      const window = { from: "2027-12-13", to: "2028-01-10" } as const;

      expect(
        openBlocks(await HandlungsbedarfFacade.listOtherFlags(window, NOW)),
      ).toEqual([["Mia Beispiel", 0, ["2027-12-13", "2027-12-20"]]]);
      // A week later the horizon has moved on by a week.
      expect(
        openBlocks(
          await HandlungsbedarfFacade.listOtherFlags(
            window,
            new Date("2026-12-28T10:00:00.000Z"),
          ),
        ),
      ).toEqual([
        ["Mia Beispiel", 0, ["2027-12-13", "2027-12-20", "2027-12-27"]],
      ]);
    });

    it("leaves out the dates a Vertretung covers, and a block with none left", async () => {
      const substitute = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel");
      const ben = await child("Ben", "Muster");
      await scheduleBlock(mia.id); // Mondays
      await scheduleBlock(ben.id); // Mondays
      // Today and next Monday: Mia has a Vertretung on 28 December, Ben on
      // both days.
      await createVertretung(mia.id, substitute.profile.id, {
        date: "2026-12-28",
      });
      for (const date of ["2026-12-21", "2026-12-28"]) {
        await createVertretung(ben.id, substitute.profile.id, { date });
      }

      expect(
        openBlocks(
          await HandlungsbedarfFacade.listOtherFlags(
            { from: "2026-12-14", to: "2026-12-28" },
            NOW,
          ),
        ),
      ).toEqual([["Mia Beispiel", 0, ["2026-12-21"]]]);
    });
  });

  // A Stundenplan block without a Schulbegleiter is judged with today's
  // Zuweisungen, which say nothing about a past day: it is shown for today
  // and later only (decided 2026-12-21).
  describeInEachTimeZone("Stundenplan blocks from today on", () => {
    it("never shows a past day, counting today by the Berlin date", async () => {
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id); // Mondays

      // Monday 2 November, 23:30 UTC: already Tuesday 3 November in Berlin,
      // so Monday 2 November is past.
      expect(
        openBlocks(
          await HandlungsbedarfFacade.listOtherFlags(
            TWO_WEEKS,
            new Date("2026-11-02T23:30:00.000Z"),
          ),
        ),
      ).toEqual([["Mia Beispiel", 0, [NEXT_MON]]]);
    });

    it("includes today", async () => {
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id); // Mondays

      // Sunday 1 November, 23:30 UTC: Monday 2 November in Berlin.
      expect(
        openBlocks(
          await HandlungsbedarfFacade.listOtherFlags(
            TWO_WEEKS,
            new Date("2026-11-01T23:30:00.000Z"),
          ),
        ),
      ).toEqual([["Mia Beispiel", 0, [MON, NEXT_MON]]]);
    });

    it("shows nothing for a period that lies wholly in the past", async () => {
      const mia = await child("Mia", "Beispiel");
      await scheduleBlock(mia.id); // Mondays

      expect(
        await HandlungsbedarfFacade.listOtherFlags(
          TWO_WEEKS,
          new Date("2026-11-16T10:00:00.000Z"),
        ),
      ).toEqual([]);
    });
  });
});
