import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, Role } from "@/generated/prisma";
import { prisma } from "@/lib/prisma";
import {
  getChildDayAction,
  listBusyTimesAction,
  listSickSchoolAssistantsAction,
} from "@/features/children/actions";
import type {
  BusyTime,
  SerializedChildDay,
} from "@/features/children/serialize";
import { actAs } from "../session";
import { describeInEachTimeZone } from "../time-zone";
import {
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
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";
import { describeAdminOnly } from "./fixtures/children-admin";

// The two reads behind tap-to-place in the admin's Schulbegleiter calendar:
// - listBusyTimesAction: when each Schulbegleiter is planned with another
//   child on a date, so "Wer springt ein?" can offer the free ones first and
//   mark the busy ones;
// - getChildDayAction: one date of a child's plan (Stundenplan, Zuweisungen,
//   Vertretungen, sick reports), what the calendar needs to place a
//   Zuweisung or Vertretung there.
// - listSickSchoolAssistantsAction: who is reported sick on a date, so "Wer
//   springt ein?" can offer them last and disabled.
// All are admin-only and read only what the screen shows.

const MONDAY = "2026-11-23";
const MONDAY_AFTER = "2026-11-30";
const TUESDAY = "2026-11-24";

const window = (startTime: string | null, endTime: string | null) => ({
  startTime,
  endTime,
});

/**
 * Lea's child (at school on Mondays 08:00-12:00, Lea there all of it), and
 * the other children their Schulbegleiter are planned with on MONDAY.
 */
async function busyFixture() {
  const lea = await createSchoolAssistant();
  const people = {
    jonas: await createSchoolAssistant(),
    paul: await createSchoolAssistant(),
    mia: await createSchoolAssistant(),
    tom: await createSchoolAssistant(),
    ben: await createSchoolAssistant(),
    ida: await createSchoolAssistant(),
    ole: await createSchoolAssistant(),
    uwe: await createSchoolAssistant(),
    vera: await createSchoolAssistant(),
  };
  const child = await createChild({ firstName: "Lina" });
  await createSchedule(child.id);
  await assign(child.id, lea.profile.id);

  const withPlan = async (firstName: string, schoolId?: string) => {
    const c = await createChild({ firstName, schoolId });
    await createSchedule(c.id);
    return c;
  };
  // Jonas with Emil from 08:00 to 10:00, and with Lina herself (left out).
  const emil = await withPlan("Emil");
  await assign(emil.id, people.jonas.profile.id, 0, window("08:00", "10:00"));
  await assign(child.id, people.jonas.profile.id, 0, window("10:00", "12:00"));
  // Mia stands in for Paul with Finn from 10:00.
  const finn = await withPlan("Finn");
  await assign(finn.id, people.paul.profile.id);
  await createVertretung(finn.id, people.mia.profile.id, {
    date: MONDAY,
    replacedProfileId: people.paul.profile.id,
    startTime: "10:00",
    endTime: "12:00",
  });
  // Ben stands in for all of Tom's time with Greta.
  const greta = await withPlan("Greta");
  await assign(greta.id, people.tom.profile.id);
  await createVertretung(greta.id, people.ben.profile.id, {
    date: MONDAY,
    replacedProfileId: people.tom.profile.id,
    startTime: null,
    endTime: null,
  });
  // Hanna has no Stundenplan: Ida is there, at no known time.
  const hanna = await createChild({ firstName: "Hanna" });
  await assign(hanna.id, people.ida.profile.id, 0, window(null, null));
  // Ole's child is on holiday, Uwe's is sick.
  const plan = await createHolidayPlan({
    holidays: [{ startDate: MONDAY, endDate: MONDAY }],
  });
  const school = await createSchool({ holidayPlanId: plan.id });
  const jan = await withPlan("Jan", school.id);
  await assign(jan.id, people.ole.profile.id);
  const karl = await withPlan("Karl");
  await assign(karl.id, people.uwe.profile.id);
  await createAbsence(karl.id, { date: MONDAY });
  // Vera stands in for someone not planned with Lotta: nothing to cover.
  const lotta = await withPlan("Lotta");
  await createVertretung(lotta.id, people.vera.profile.id, {
    date: MONDAY,
    replacedProfileId: people.tom.profile.id,
  });

  return {
    lea,
    child,
    people,
    names: { emil, finn, greta, hanna },
  };
}
type BusyFixture = Awaited<ReturnType<typeof busyFixture>>;

const childName = (c: { firstName: string; lastName: string }) =>
  `${c.firstName} ${c.lastName}`;

/** BusyTimes in a fixed order, to compare without the query's order. */
const sorted = (list: BusyTime[]) =>
  [...list].sort(
    (a, b) =>
      a.profileId.localeCompare(b.profileId) ||
      (a.start ?? "").localeCompare(b.start ?? ""),
  );

/**
 * A child at school on Mondays 08:00-12:00, with its own Stundenplan on
 * MONDAY (08:00-13:00). Lea is assigned all of the weekly time but only
 * 09:00-11:00 on MONDAY, Jonas 10:00-12:00 every Monday, and Mia stands in
 * for Lea from 09:00 to 10:00 on MONDAY and on the Monday after.
 */
async function dayFixture() {
  const lea = await createSchoolAssistant();
  const jonas = await createSchoolAssistant();
  const mia = await createSchoolAssistant();
  const child = await createChild({ firstName: "Lina" });
  await createSchedule(child.id);
  await prisma.scheduleDay.create({
    data: {
      childId: child.id,
      date: dateOnly(MONDAY),
      blocks: { create: { startTime: "08:00", endTime: "13:00" } },
    },
  });
  await assign(child.id, lea.profile.id);
  await assign(child.id, jonas.profile.id, 0, window("10:00", "12:00"));
  await prisma.assignmentDay.create({
    data: {
      childId: child.id,
      profileId: lea.profile.id,
      date: dateOnly(MONDAY),
      blocks: { create: window("09:00", "11:00") },
    },
  });
  for (const date of [MONDAY, MONDAY_AFTER]) {
    await createVertretung(child.id, mia.profile.id, {
      date,
      replacedProfileId: lea.profile.id,
      startTime: "09:00",
      endTime: "10:00",
    });
  }
  return { child, lea, jonas, mia };
}
type DayFixture = Awaited<ReturnType<typeof dayFixture>>;

/** A sick report (a live SICK entry) of `userId` on `date`. */
const reportSick = (userId: string, date: string, deleted = false) =>
  createEntry({
    userId,
    date,
    type: EventType.SICK,
    startTime: null,
    endTime: null,
    deleted,
  });

/**
 * Who is reported sick when: Lea and Jonas on MONDAY, Mia on TUESDAY, Paul
 * withdrew his for MONDAY, Ben worked on MONDAY, and an admin without a
 * Schulbegleiter profile reported sick on MONDAY.
 */
async function sickFixture() {
  const [lea, jonas, mia, paul, ben] = [
    await createSchoolAssistant(),
    await createSchoolAssistant(),
    await createSchoolAssistant(),
    await createSchoolAssistant(),
    await createSchoolAssistant(),
  ];
  const child = await createChild();
  await reportSick(lea.user.id, MONDAY);
  await reportSick(jonas.user.id, MONDAY);
  await reportSick(mia.user.id, TUESDAY);
  await reportSick(paul.user.id, MONDAY, true);
  await createEntry({ userId: ben.user.id, date: MONDAY, childId: child.id });
  const admin = await createUser(Role.ADMIN);
  await reportSick(admin.id, MONDAY);
  return { lea, jonas, mia, paul, ben };
}
type SickFixture = Awaited<ReturnType<typeof sickFixture>>;

/** The Zuweisung windows of a day, as [name, start, end, source]. */
const windows = (list: SerializedChildDay["assignments"]) =>
  list
    .map((a) => [a.userName, a.startTime, a.endTime, a.source])
    .sort((a, b) => String(a[1]).localeCompare(String(b[1])));

describeDb("children: the reads behind tap-to-place", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  afterEach(() => {
    actAs(null);
  });

  describeAdminOnly<BusyFixture>(busyFixture, (f) => f.lea.user, [
    {
      name: "listBusyTimesAction",
      readOnly: true,
      call: (f) => listBusyTimesAction(f.child.id, MONDAY),
      outcome: async (f, data) => {
        expect(data).toContainEqual({
          profileId: f.people.jonas.profile.id,
          childName: childName(f.names.emil),
          start: "08:00",
          end: "10:00",
        });
      },
    },
  ]);

  describeAdminOnly<DayFixture>(dayFixture, (f) => f.lea.user, [
    {
      name: "getChildDayAction",
      readOnly: true,
      call: (f) => getChildDayAction(f.child.id, MONDAY),
      outcome: async (f, data) => {
        expect(data).toMatchObject({
          childId: f.child.id,
          childName: childName(f.child),
        });
      },
    },
  ]);

  describeAdminOnly<SickFixture>(sickFixture, (f) => f.lea.user, [
    {
      name: "listSickSchoolAssistantsAction",
      readOnly: true,
      call: () => listSickSchoolAssistantsAction(MONDAY),
      outcome: async (f, data) => {
        expect(data).toEqual([f.lea.profile.id, f.jonas.profile.id].sort());
      },
    },
  ]);

  describeInEachTimeZone("listSickSchoolAssistantsAction", () => {
    it("gives the profile ids of those with a live sick report that date, the same to every admin", async () => {
      const f = await sickFixture();
      const expected = [f.lea.profile.id, f.jonas.profile.id].sort();

      actAs(await createUser(Role.ADMIN));
      const first = ok(await listSickSchoolAssistantsAction(MONDAY));
      actAs(await createUser(Role.OWNER));
      const second = ok(await listSickSchoolAssistantsAction(MONDAY));

      // Ids only: no reason, no note, no name.
      expect(first).toEqual(expected);
      expect(second).toEqual(expected);
      expect(ok(await listSickSchoolAssistantsAction(TUESDAY))).toEqual([
        f.mia.profile.id,
      ]);
      expect(ok(await listSickSchoolAssistantsAction(MONDAY_AFTER))).toEqual(
        [],
      );
    });

    it("refuses a date that does not exist", async () => {
      actAs(await createUser(Role.ADMIN));

      expect(await listSickSchoolAssistantsAction("2026-02-30")).toEqual({
        ok: false,
        error: "Ungültiges Datum.",
      });
    });
  });

  describeInEachTimeZone("listBusyTimesAction", () => {
    beforeEach(async () => {
      actAs(await createUser(Role.ADMIN));
    });

    it("gives the times each Schulbegleiter is planned with another child, by the calendars' rules", async () => {
      const f = await busyFixture();

      const busy = ok(await listBusyTimesAction(f.child.id, MONDAY));

      const { jonas, paul, mia, ben, ida } = f.people;
      expect(sorted(busy)).toEqual(
        sorted([
          // A Zuweisung with another child; the one with Lina is left out.
          {
            profileId: jonas.profile.id,
            childName: childName(f.names.emil),
            start: "08:00",
            end: "10:00",
          },
          // Paul until Mia takes over, Mia as Vertretung.
          {
            profileId: paul.profile.id,
            childName: childName(f.names.finn),
            start: "08:00",
            end: "10:00",
          },
          {
            profileId: mia.profile.id,
            childName: childName(f.names.finn),
            start: "10:00",
            end: "12:00",
          },
          // Tom is fully replaced: only Ben is there.
          {
            profileId: ben.profile.id,
            childName: childName(f.names.greta),
            start: "08:00",
            end: "12:00",
          },
          // No Stundenplan to say when.
          {
            profileId: ida.profile.id,
            childName: childName(f.names.hanna),
            start: null,
            end: null,
          },
        ]),
      );
      // Only the person, the other child's name and the times.
      for (const item of busy) {
        expect(Object.keys(item).sort()).toEqual([
          "childName",
          "end",
          "profileId",
          "start",
        ]);
      }
    });

    it("gives nothing for the child itself, or on a date nobody else is planned", async () => {
      const f = await busyFixture();

      // On Tuesday nobody has a Zuweisung.
      expect(ok(await listBusyTimesAction(f.child.id, TUESDAY))).toEqual([]);
      // Seen from Emil's day, Jonas is busy with Lina instead.
      expect(
        ok(await listBusyTimesAction(f.names.emil.id, MONDAY)),
      ).toContainEqual({
        profileId: f.people.jonas.profile.id,
        childName: childName(f.child),
        start: "10:00",
        end: "12:00",
      });
      expect(
        ok(await listBusyTimesAction(f.names.emil.id, MONDAY)).filter(
          (b) => b.childName === childName(f.names.emil),
        ),
      ).toEqual([]);
    });

    it("refuses a date that does not exist", async () => {
      const f = await busyFixture();

      expect(await listBusyTimesAction(f.child.id, "2026-02-30")).toEqual({
        ok: false,
        error: "Ungültiges Datum.",
      });
    });
  });

  describeInEachTimeZone("getChildDayAction", () => {
    beforeEach(async () => {
      actAs(await createUser(Role.ADMIN));
    });

    it("gives the date's slice of the child's plan", async () => {
      const f = await dayFixture();
      // Lea reported sick that day, Jonas the Monday after; a stranger's
      // sick day that day is not the child's business.
      await createEntry({
        userId: f.lea.user.id,
        date: MONDAY,
        type: EventType.SICK,
        startTime: null,
        endTime: null,
      });
      await createEntry({
        userId: f.jonas.user.id,
        date: MONDAY_AFTER,
        type: EventType.SICK,
        startTime: null,
        endTime: null,
      });
      const stranger = await createSchoolAssistant();
      await createEntry({
        userId: stranger.user.id,
        date: MONDAY,
        type: EventType.SICK,
        startTime: null,
        endTime: null,
      });

      const day = ok(await getChildDayAction(f.child.id, MONDAY));

      expect(day).toMatchObject({
        childId: f.child.id,
        childName: childName(f.child),
        blocks: [{ startTime: "08:00", endTime: "13:00" }],
        weeklyBlocks: [{ startTime: "08:00", endTime: "12:00" }],
        hasPlan: true,
        lessons: {
          day: [{ start: "08:00", end: "13:00" }],
          weekly: [{ start: "08:00", end: "12:00" }],
        },
        sickUserIds: [f.lea.user.id],
        absent: false,
        holiday: false,
      });
      expect(windows(day.assignments)).toEqual([
        [f.lea.profile.name, "09:00", "11:00", "day"],
        [f.jonas.profile.name, "10:00", "12:00", "plan"],
      ]);
      expect(windows(day.weeklyAssignments)).toEqual([
        [f.lea.profile.name, "08:00", "12:00", "plan"],
        [f.jonas.profile.name, "10:00", "12:00", "plan"],
      ]);
      expect(day.vertretungen).toEqual([
        {
          id: expect.any(String),
          substituteProfileId: f.mia.profile.id,
          substituteUserId: f.mia.user.id,
          substituteUserName: f.mia.profile.name,
          replacedProfileId: f.lea.profile.id,
          replacedUserName: f.lea.profile.name,
          date: MONDAY,
          startTime: "09:00",
          endTime: "10:00",
        },
      ]);
    });

    it("gives the weekly Stundenplan on a date without one of its own, and says when the child is sick or on holiday", async () => {
      const f = await dayFixture();
      const plan = await createHolidayPlan({
        holidays: [{ startDate: MONDAY_AFTER, endDate: MONDAY_AFTER }],
      });
      const school = await createSchool({ holidayPlanId: plan.id });
      await prisma.child.update({
        where: { id: f.child.id },
        data: { schoolId: school.id },
      });
      await createAbsence(f.child.id, { date: MONDAY_AFTER });

      const day = ok(await getChildDayAction(f.child.id, MONDAY_AFTER));

      expect(day).toMatchObject({
        blocks: [{ startTime: "08:00", endTime: "12:00" }],
        weeklyBlocks: null,
        hasPlan: true,
        lessons: {
          day: [{ start: "08:00", end: "12:00" }],
          weekly: [{ start: "08:00", end: "12:00" }],
        },
        sickUserIds: [],
        absent: true,
        holiday: true,
      });
      expect(windows(day.assignments)).toEqual([
        [f.lea.profile.name, "08:00", "12:00", "plan"],
        [f.jonas.profile.name, "10:00", "12:00", "plan"],
      ]);
      expect(day.vertretungen.map((v) => v.date)).toEqual([MONDAY_AFTER]);
    });

    it("says when the child has no Stundenplan", async () => {
      const child = await createChild();

      expect(ok(await getChildDayAction(child.id, MONDAY))).toEqual({
        childId: child.id,
        childName: childName(child),
        blocks: [],
        weeklyBlocks: null,
        hasPlan: false,
        lessons: { day: null, weekly: null },
        assignments: [],
        weeklyAssignments: [],
        vertretungen: [],
        sickUserIds: [],
        absent: false,
        holiday: false,
      });
    });

    describe("refuses", () => {
      it("a child that does not exist", async () => {
        expect(await getChildDayAction("no-such-child", MONDAY)).toEqual({
          ok: false,
          error: "Kind nicht gefunden.",
        });
      });

      it("a date that does not exist", async () => {
        const f = await dayFixture();

        expect(await getChildDayAction(f.child.id, "2026-11-31")).toEqual({
          ok: false,
          error: "Ungültiges Datum.",
        });
      });
    });
  });
});
