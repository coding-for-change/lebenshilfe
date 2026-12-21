import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { ChildrenFacade } from "@/features/children/facade";
import { serializeChild } from "@/features/children/serialize";
import { HolidayPlansFacade } from "@/features/holiday-plans/facade";
import { serializeHolidayPlan } from "@/features/holiday-plans/serialize";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { serializeProfile } from "@/features/school-assistants/serialize";
import { describeInEachTimeZone } from "../time-zone";
import {
  assign,
  createAbsence,
  createChild,
  createCostBearer,
  createHolidayPlan,
  createInvitedSchoolAssistant,
  createPool,
  createSchedule,
  createSchool,
  createSchoolAssistant,
  createVertretung,
  createWorkshop,
  describeDb,
  resetDatabase,
} from "./helpers";

// The serializers turn the rows the admin pages load into the plain data
// that a Client Component receives: Prisma's Decimal becomes a number, a date
// column (UTC midnight) becomes "YYYY-MM-DD", and only the listed fields go
// out. Each test loads through the facade the page uses and checks the whole
// result, in several device time zones, since a date column that came out a
// day early in New York would put a sick day or a holiday on the wrong day.
// The pool and school serializers are covered with their pages in
// pools.test.ts and schools.test.ts.

/** What a Client Component receives: the value after a JSON round trip. */
function asSentToTheBrowser<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** A child with every relation the children page shows. */
async function childWithEverything() {
  const plan = await createHolidayPlan({
    name: "Ferienplan Nord",
    holidays: [
      { name: null, startDate: "2026-12-21", endDate: "2027-01-01" },
      { name: "Herbstferien", startDate: "2026-10-19", endDate: "2026-10-30" },
    ],
  });
  const school = await createSchool({
    name: "Schule am Park",
    address: "Musterweg 1, 12345 Musterstadt",
    placeId: "place-park",
    lat: 53.5511,
    lng: 9.9937,
    holidayPlanId: plan.id,
  });
  const costBearer = await createCostBearer({
    name: "Kostenträger Nord",
    email: "abrechnung@example.test",
    address: "Amtsweg 2, 12345 Musterstadt",
  });
  const child = await createChild({
    firstName: "Mia",
    lastName: "Beispiel",
    leosOne: true,
    bescheid: "Bescheid vom 01.09.2026",
    sbIb: "SB-IB 7",
    approvedDirectHours: 80.5,
    approvedIndirectHours: 4.25,
    vorviertelstunde: true,
    nachviertelstunde: false,
    ausflugSchullandheim: true,
    schweigepflichtsentbindung: true,
    bemerkung: "Bemerkung",
    schoolId: school.id,
    kostentraegerId: costBearer.id,
  });
  const pool = await createPool({
    name: "Pool Nord",
    schoolId: school.id,
    kostentraegerId: costBearer.id,
    childIds: [child.id],
  });
  const regular = await createSchoolAssistant();
  const assignment = await assign(child.id, regular.profile.id, 0);
  const schedule = await createSchedule(child.id, {
    weekday: 0,
    startTime: "07:45",
    endTime: "13:00",
  });
  // The Monday after summer time ends. Without a note: the page is to load
  // a note only when it is opened (#420).
  const absence = await createAbsence(child.id, { date: "2026-10-26" });
  const substitute = await createSchoolAssistant();
  const vertretung = await createVertretung(child.id, substitute.profile.id, {
    date: "2026-10-27",
  });
  // A substitute whose invitation is still open has no account yet.
  const { profile: pending } = await createInvitedSchoolAssistant();
  const pendingVertretung = await createVertretung(child.id, pending.id, {
    date: "2026-10-28",
    startTime: "09:00",
    endTime: "11:30",
  });

  return {
    plan,
    school,
    costBearer,
    child,
    pool,
    regular,
    assignment,
    schedule,
    absence,
    substitute,
    vertretung,
    pending,
    pendingVertretung,
  };
}

describeDb("serializers of the admin pages", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describeInEachTimeZone("serializeChild", () => {
    it("sends a child with every relation as plain data, dates as YYYY-MM-DD", async () => {
      const f = await childWithEverything();

      const [serialized] = (await ChildrenFacade.list()).map(serializeChild);
      const { absences, ...rest } = serialized;

      expect({
        ...rest,
        // Vertretungen are loaded without an order.
        vertretungen: [...rest.vertretungen].sort((a, b) =>
          a.date.localeCompare(b.date),
        ),
      }).toEqual({
        id: f.child.id,
        firstName: "Mia",
        lastName: "Beispiel",
        leosOne: true,
        bescheid: "Bescheid vom 01.09.2026",
        sbIb: "SB-IB 7",
        approvedDirectHours: 80.5,
        approvedIndirectHours: 4.25,
        vorviertelstunde: true,
        nachviertelstunde: false,
        ausflugSchullandheim: true,
        schweigepflichtsentbindung: true,
        bemerkung: "Bemerkung",
        school: {
          id: f.school.id,
          name: "Schule am Park",
          address: "Musterweg 1, 12345 Musterstadt",
          placeId: "place-park",
          lat: 53.5511,
          lng: 9.9937,
          // By start date.
          holidays: [
            {
              id: f.plan.holidays[0].id,
              name: "Herbstferien",
              startDate: "2026-10-19",
              endDate: "2026-10-30",
            },
            {
              id: f.plan.holidays[1].id,
              name: null,
              startDate: "2026-12-21",
              endDate: "2027-01-01",
            },
          ],
        },
        costBearer: {
          id: f.costBearer.id,
          name: "Kostenträger Nord",
          email: "abrechnung@example.test",
          address: "Amtsweg 2, 12345 Musterstadt",
        },
        pool: { id: f.pool.id, name: "Pool Nord" },
        assignments: [
          {
            id: f.assignment.id,
            profileId: f.regular.profile.id,
            userName: f.regular.profile.name,
            weekday: 0,
            startTime: "08:00",
            endTime: "12:00",
          },
        ],
        schedules: [
          {
            id: f.schedule.id,
            weekday: 0,
            startTime: "07:45",
            endTime: "13:00",
          },
        ],
        vertretungen: [
          {
            id: f.vertretung.id,
            substituteProfileId: f.substitute.profile.id,
            substituteUserId: f.substitute.user.id,
            substituteUserName: f.substitute.profile.name,
            date: "2026-10-27",
            startTime: "08:00",
            endTime: "12:00",
          },
          {
            id: f.pendingVertretung.id,
            substituteProfileId: f.pending.id,
            substituteUserId: null,
            substituteUserName: f.pending.name,
            date: "2026-10-28",
            startTime: "09:00",
            endTime: "11:30",
          },
        ],
        // The same week as Stundenplan blocks (#516), as the migration maps
        // it: the Monday block with the regular Schulbegleiter, and each
        // Vertretung on a day without a block as a block of that date only.
        plan: {
          blocks: [
            {
              id: f.schedule.id,
              childId: f.child.id,
              weekday: 0,
              versions: [
                {
                  validFrom: null,
                  validUntil: null,
                  startTime: "07:45",
                  endTime: "13:00",
                },
              ],
              covers: [
                {
                  profileId: f.regular.profile.id,
                  validFrom: null,
                  validUntil: null,
                },
              ],
              exceptions: [],
            },
            ...[
              [f.vertretung, f.substitute.profile.id, 1, "2026-10-27"],
              [f.pendingVertretung, f.pending.id, 2, "2026-10-28"],
            ].map(([row, profileId, weekday, date]) => {
              const v = row as typeof f.vertretung;
              return {
                id: v.id,
                childId: f.child.id,
                weekday,
                versions: [
                  {
                    validFrom: date,
                    validUntil: date,
                    startTime: v.startTime,
                    endTime: v.endTime,
                  },
                ],
                covers: [],
                exceptions: [
                  {
                    id: expect.any(String),
                    date,
                    startTime: null,
                    endTime: null,
                    cancelled: false,
                    coverOverride: true,
                    profileIds: [profileId],
                  },
                ],
              };
            }),
          ],
          people: {
            [f.regular.profile.id]: {
              name: f.regular.profile.name,
              userId: f.regular.user.id,
            },
            [f.substitute.profile.id]: {
              name: f.substitute.profile.name,
              userId: f.substitute.user.id,
            },
            [f.pending.id]: { name: f.pending.name, userId: null },
          },
        },
      });
      // The day of each sick day, in every time zone. Which sick days the
      // page sends, and whether with their notes, changes with #420: it is to
      // load only the period it shows, and a note only when it is opened.
      expect(absences.map((a) => [a.id, a.date])).toEqual([
        [f.absence.id, "2026-10-26"],
      ]);
      expect(asSentToTheBrowser(serialized)).toEqual(serialized);
    });

    it("sends a child without relations with nulls and empty lists", async () => {
      const school = await createSchool({ name: "Schule ohne Plan" });
      const bare = await createChild({ firstName: "Ben", lastName: "Adler" });
      const atSchool = await createChild({
        firstName: "Lea",
        lastName: "Adler",
        schoolId: school.id,
      });

      const list = (await ChildrenFacade.list()).map(serializeChild);

      // By last name, then first name.
      expect(list.map((c) => c.firstName)).toEqual(["Ben", "Lea"]);
      expect(list[0]).toEqual({
        id: bare.id,
        firstName: "Ben",
        lastName: "Adler",
        leosOne: false,
        bescheid: null,
        sbIb: null,
        approvedDirectHours: null,
        approvedIndirectHours: null,
        vorviertelstunde: false,
        nachviertelstunde: false,
        ausflugSchullandheim: false,
        schweigepflichtsentbindung: false,
        bemerkung: null,
        school: null,
        costBearer: null,
        pool: null,
        assignments: [],
        schedules: [],
        absences: [],
        vertretungen: [],
        plan: { blocks: [], people: {} },
      });
      // A school without coordinates or a holiday plan.
      expect(list[1]).toMatchObject({
        id: atSchool.id,
        school: {
          id: school.id,
          name: "Schule ohne Plan",
          address: null,
          placeId: null,
          lat: null,
          lng: null,
          holidays: [],
        },
      });
      expect(asSentToTheBrowser(list)).toEqual(list);
    });

    it("sends approved hours of zero as 0, not as none", async () => {
      const child = await createChild({
        approvedDirectHours: 0,
        approvedIndirectHours: 0,
      });

      const loaded = await ChildrenFacade.getById(child.id);

      expect(serializeChild(loaded!)).toMatchObject({
        approvedDirectHours: 0,
        approvedIndirectHours: 0,
      });
    });
  });

  describeInEachTimeZone("serializeHolidayPlan", () => {
    it("sends each plan with its holidays by start date and its school count", async () => {
      const nord = await createHolidayPlan({
        name: "Ferienplan Nord",
        holidays: [
          {
            name: "Sommerferien",
            startDate: "2027-07-01",
            endDate: "2027-08-11",
          },
          // Starts on the Sunday summer time ends.
          {
            name: "Herbstferien",
            startDate: "2026-10-25",
            endDate: "2026-11-01",
          },
          { name: null, startDate: "2026-12-24", endDate: "2026-12-24" },
        ],
      });
      await createSchool({ holidayPlanId: nord.id });
      await createSchool({ holidayPlanId: nord.id });
      await createSchool();
      const empty = await createHolidayPlan({ name: "Ferienplan Ausland" });

      const plans = (await HolidayPlansFacade.list()).map(serializeHolidayPlan);

      // By name.
      expect(plans).toEqual([
        {
          id: empty.id,
          name: "Ferienplan Ausland",
          schoolCount: 0,
          holidays: [],
        },
        {
          id: nord.id,
          name: "Ferienplan Nord",
          schoolCount: 2,
          holidays: [
            {
              id: nord.holidays[0].id,
              name: "Herbstferien",
              startDate: "2026-10-25",
              endDate: "2026-11-01",
            },
            {
              id: nord.holidays[1].id,
              name: null,
              startDate: "2026-12-24",
              endDate: "2026-12-24",
            },
            {
              id: nord.holidays[2].id,
              name: "Sommerferien",
              startDate: "2027-07-01",
              endDate: "2027-08-11",
            },
          ],
        },
      ]);
      expect(asSentToTheBrowser(plans)).toEqual(plans);
    });
  });

  describeInEachTimeZone("serializeProfile", () => {
    it("sends a Schulbegleiter in a pool with weekly hours, introduction day and workshops", async () => {
      const { user, profile } = await createSchoolAssistant();
      const pool = await createPool({
        name: "Pool Süd",
        profileIds: [profile.id],
      });
      const workshop = await createWorkshop({ name: "Erste Hilfe" });
      await prisma.schoolAssistantProfile.update({
        where: { id: profile.id },
        data: {
          weeklyHours: 19.75,
          introductionDay: new Date("2026-10-26T00:00:00.000Z"),
          attendances: {
            create: {
              workshopId: workshop.id,
              attendedOn: new Date("2026-03-29T00:00:00.000Z"),
            },
          },
        },
      });

      const [serialized] = (await SchoolAssistantsFacade.list()).map(
        serializeProfile,
      );

      expect(serialized).toEqual({
        id: profile.id,
        userId: user.id,
        email: profile.email,
        name: profile.name,
        status: "ACCEPTED",
        leosOne: false,
        outlook: false,
        weeklyHours: 19.75,
        zvNeuNachBescheid: false,
        zvNeuNote: null,
        introductionDay: "2026-10-26",
        pool: { id: pool.id, name: "Pool Süd" },
        // The day summer time starts in 2026.
        attendances: [{ workshopId: workshop.id, attendedOn: "2026-03-29" }],
      });
      expect(asSentToTheBrowser(serialized)).toEqual(serialized);
    });

    it("sends an invited Schulbegleiter without account, pool, hours or workshops with nulls", async () => {
      const { profile } = await createInvitedSchoolAssistant();

      const [serialized] = (await SchoolAssistantsFacade.list()).map(
        serializeProfile,
      );

      expect(serialized).toEqual({
        id: profile.id,
        userId: null,
        email: profile.email,
        name: profile.name,
        status: "INVITATION_PENDING",
        leosOne: false,
        outlook: false,
        weeklyHours: null,
        zvNeuNachBescheid: false,
        zvNeuNote: null,
        introductionDay: null,
        pool: null,
        attendances: [],
      });
    });
  });
});
