import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { uploadSignaturePng } from "@/lib/storage";
import { Role } from "@/generated/prisma/client";
import {
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
} from "@/features/timesheet/actions";
import {
  createVertretungRequestAction,
  lookupVertretungPrefillAction,
} from "@/features/vertretung-requests/actions";
import {
  createVertretungAction,
  createWorkEventAsAdminAction,
  deleteVertretungAction,
  listWorkEventsForChildInRangeAction,
  reportChildSickAction,
  saveAbsenceAction,
  updateVertretungAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import {
  addHolidayEntryAction,
  createHolidayPlanAction,
  updateHolidayEntryAction,
} from "@/features/holiday-plans/actions";
import {
  createSchoolAssistantAction,
  updateSchoolAssistantAction,
} from "@/features/school-assistants/actions";
import { getMapDataForDate } from "@/app/admin/map/actions";
import type { ActionResult } from "@/lib/action-result";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  shownVersion,
} from "./helpers";

// Dates that are not on the calendar (finding on #362). The date schemas
// checked only the shape YYYY-MM-DD, and the date was then turned into a Date,
// which rolls an impossible day over into a real one. On 1 December a direct
// call stored a signed Direkt entry for "2026-11-32" on 2 December, a future
// day, and a Vertretung for "2026-11-99" on Sunday 7 February 2027, past the
// weekend rule too. Every date the client sends is now refused unless it is a
// real calendar date, before anything is stored or uploaded.
//
// The same goes for a real day before 1900 (the second finding on #362): a
// year typed as "202" for "2026" stored a signed Direkt entry and an admin's
// work entry for 30 November 202. Every date must now lie in 1900 or later.

const INVALID = { ok: false, error: "Ungültiges Datum." };

// Tuesday 1 December 2026, 10:00 in Berlin.
const NOW = "2026-12-01T09:00:00.000Z";

const IMPOSSIBLE = [
  // Read as 2 December: tomorrow.
  "2026-11-32",
  // Read as Monday 2 March.
  "2026-02-30",
  // Read as Sunday 7 February 2027.
  "2026-11-99",
  // A half-typed date in the form's date field sends "".
  "",
];

// Real days, but before 1900: a year typed with three digits, and the last
// day before the earliest year.
const TOO_EARLY = ["0202-11-30", "1899-12-31"];

const REFUSED = [...IMPOSSIBLE, ...TOO_EARLY];

// The days the impossible dates used to be read as.
const READ_AS = ["2026-12-02", "2026-03-02", "2027-02-07"];

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

type Case = {
  what: string;
  actor: () => TestUser;
  send: (date: string) => Promise<ActionResult<unknown>>;
};

describeDb("dates that are not on the calendar", () => {
  let sb: TestUser;
  let sbProfileId: string;
  let poolSb: TestUser;
  let admin: TestUser;
  let child: Awaited<ReturnType<typeof createChild>>;
  let otherChild: Awaited<ReturnType<typeof createChild>>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);

    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    sbProfileId = assistant.profile.id;
    child = await createChild({ firstName: "Ben", lastName: "Beispiel" });
    // Assigned every day of the week, so no other rule stands in the way of
    // the day an impossible date used to be read as.
    for (const weekday of [0, 1, 2, 3, 4, 5, 6]) {
      await assign(child.id, sbProfileId, weekday);
    }
    otherChild = await createChild({
      firstName: "Lina",
      lastName: "Beispielkind",
    });

    const poolAssistant = await createSchoolAssistant();
    poolSb = poolAssistant.user;
    const school = await prisma.school.create({ data: { name: "Schule" } });
    const kostentraeger = await prisma.kostentraeger.create({
      data: { name: "Kostenträger" },
    });
    const pool = await prisma.pool.create({
      data: {
        name: "Pool Nord",
        schoolId: school.id,
        kostentraegerId: kostentraeger.id,
      },
    });
    await prisma.schoolAssistantProfile.update({
      where: { id: poolAssistant.profile.id },
      data: { poolId: pool.id },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Every way a Schulbegleiter sends a date, through the real Server Actions. */
  const schoolAssistantCases: Case[] = [
    {
      what: "a Direkt entry",
      actor: () => sb,
      send: (date) =>
        createEventAction({
          type: "WORK",
          date,
          childIds: [child.id],
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "an Indirekt entry",
      actor: () => sb,
      send: (date) =>
        createEventAction({
          type: "INDIRECT",
          date,
          childIds: [child.id],
          startTime: "13:00",
          endTime: "14:00",
          note: "Gespräch mit der Klassenlehrerin",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "an Indirekt entry by a known child's name",
      actor: () => sb,
      send: (date) =>
        createIndirectEventByNameAction({
          childNameText: "Ben Beispiel",
          date,
          startTime: "13:00",
          endTime: "14:00",
          note: "Gespräch mit der Klassenlehrerin",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "an Indirekt entry by an unknown name (admin queue)",
      actor: () => sb,
      send: (date) =>
        createIndirectEventByNameAction({
          childNameText: "Niemand Bekannt",
          date,
          startTime: "13:00",
          endTime: "14:00",
          note: "Gespräch mit der Klassenlehrerin",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "a Vertretung for a known child",
      actor: () => sb,
      send: (date) =>
        createVertretungRequestAction({
          childNameText: "Lina Beispielkind",
          date,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "a Vertretung by an unknown name (admin queue)",
      actor: () => sb,
      send: (date) =>
        createVertretungRequestAction({
          childNameText: "Niemand Bekannt",
          date,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "pool work",
      actor: () => poolSb,
      send: (date) =>
        createPoolWorkEventAction({
          date,
          startTime: "08:00",
          endTime: "11:30",
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "an own sick report",
      actor: () => sb,
      send: (date) =>
        createEventAction({
          type: "SICK",
          date,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        }),
    },
    {
      what: "a child's sick report",
      actor: () => sb,
      send: (date) => reportChildSickAction({ childId: child.id, date }),
    },
    {
      what: "the Vertretung times lookup",
      actor: () => sb,
      send: (date) =>
        lookupVertretungPrefillAction({ name: "Ben Beispiel", date }),
    },
  ];

  describe.each(schoolAssistantCases)("$what", ({ actor, send }) => {
    it.each(REFUSED)(
      "is refused for %j, and nothing is stored or uploaded",
      async (date) => {
        actAs(actor());
        const before = await databaseSnapshot();

        expect(await send(date)).toEqual(INVALID);

        expect(await databaseSnapshot()).toEqual(before);
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      },
    );
  });

  it("still stores a Direkt entry on the first day of 2020", async () => {
    actAs(sb);

    ok(
      await createEventAction({
        type: "WORK",
        date: "2020-01-01",
        childIds: [child.id],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      }),
    );

    const stored = await prisma.event.findMany();
    expect(stored.map((e) => e.date.toISOString().slice(0, 10))).toEqual([
      "2020-01-01",
    ]);
  });

  describe("an admin", () => {
    let entryId: string;
    let holidayEntryId: string;
    let workshopId: string;

    beforeEach(async () => {
      entryId = (
        await createEntry({
          userId: sb.id,
          childId: child.id,
          date: day("2026-11-30"),
        })
      ).id;
      const plan = await prisma.holidayPlan.create({
        data: { name: "Ferien 2026" },
      });
      holidayEntryId = (
        await prisma.holidayPlanEntry.create({
          data: {
            planId: plan.id,
            startDate: day("2026-12-21"),
            endDate: day("2027-01-01"),
          },
        })
      ).id;
      workshopId = (
        await prisma.workshop.create({ data: { name: "Erste Hilfe" } })
      ).id;
      // A Vertretung on each day an impossible date used to be read as, which
      // an update or delete for that date would have changed.
      for (const iso of READ_AS) {
        await prisma.childVertretung.create({
          data: {
            childId: otherChild.id,
            substituteProfileId: sbProfileId,
            date: day(iso),
            startTime: "08:00",
            endTime: "12:00",
          },
        });
      }
    });

    const adminCases: Omit<Case, "actor">[] = [
      {
        what: "entering work",
        send: (date) =>
          createWorkEventAsAdminAction({
            childId: child.id,
            profileId: sbProfileId,
            date,
            startTime: "08:00",
            endTime: "12:00",
          }),
      },
      {
        what: "moving an entry to another day",
        send: async (date) =>
          updateWorkEventAsAdminAction(entryId, {
            version: await shownVersion(entryId),
            date,
          }),
      },
      {
        what: "entering a child's sick day",
        send: (date) => saveAbsenceAction({ childId: child.id, date }),
      },
      {
        what: "planning a Vertretung",
        send: (date) =>
          createVertretungAction({
            childId: otherChild.id,
            substituteProfileId: sbProfileId,
            date,
          }),
      },
      {
        what: "changing a Vertretung's substitute",
        send: (date) =>
          updateVertretungAction(otherChild.id, date, {
            substituteProfileId: sbProfileId,
          }),
      },
      {
        what: "deleting a Vertretung",
        send: (date) => deleteVertretungAction(otherChild.id, date),
      },
      {
        what: "creating a holiday plan with holidays",
        send: (date) =>
          createHolidayPlanAction({
            name: "Ferien 2027",
            entries: [{ startDate: date, endDate: date }],
          }),
      },
      {
        what: "adding holidays to a plan",
        send: async (date) => {
          const { planId } = await prisma.holidayPlanEntry.findUniqueOrThrow({
            where: { id: holidayEntryId },
          });
          return addHolidayEntryAction({
            planId,
            startDate: date,
            endDate: date,
          });
        },
      },
      {
        what: "changing holidays",
        send: (date) =>
          updateHolidayEntryAction(holidayEntryId, {
            startDate: date,
            endDate: date,
          }),
      },
      {
        what: "creating a Schulbegleiter with an introduction day",
        send: (date) =>
          createSchoolAssistantAction({
            name: "Neue Begleitung",
            email: "neu@example.test",
            leosOne: false,
            outlook: false,
            zvNeuNachBescheid: false,
            introductionDay: date,
            workshops: [],
          }),
      },
      {
        what: "creating a Schulbegleiter with a workshop",
        send: (date) =>
          createSchoolAssistantAction({
            name: "Neue Begleitung",
            email: "neu@example.test",
            leosOne: false,
            outlook: false,
            zvNeuNachBescheid: false,
            workshops: [{ workshopId, attendedOn: date }],
          }),
      },
      {
        what: "changing a Schulbegleiter's introduction day",
        send: (date) =>
          updateSchoolAssistantAction(sbProfileId, { introductionDay: date }),
      },
      {
        what: "changing a Schulbegleiter's workshops",
        send: (date) =>
          updateSchoolAssistantAction(sbProfileId, {
            workshops: [{ workshopId, attendedOn: date }],
          }),
      },
      {
        what: "listing a child's entries for a week",
        send: (date) => listWorkEventsForChildInRangeAction(child.id, date),
      },
      {
        what: "opening the map for a day",
        send: (date) => getMapDataForDate(date),
      },
    ];

    describe.each(adminCases)("$what", ({ send }) => {
      it.each(REFUSED)(
        "is refused for %j, and nothing changes",
        async (date) => {
          actAs(admin);
          const before = await databaseSnapshot();

          expect(await send(date)).toEqual(INVALID);

          expect(await databaseSnapshot()).toEqual(before);
        },
      );
    });

    // The dates that do not come through a schema are read by a new parser;
    // a real date still reaches the right day.
    it("still changes and deletes a Vertretung on a real day", async () => {
      actAs(admin);
      const other = await createSchoolAssistant();

      ok(
        await updateVertretungAction(otherChild.id, "2026-03-02", {
          substituteProfileId: other.profile.id,
        }),
      );
      ok(await deleteVertretungAction(otherChild.id, "2026-12-02"));

      const left = await prisma.childVertretung.findMany({
        orderBy: { date: "asc" },
      });
      expect(
        left.map((v) => [
          v.date.toISOString().slice(0, 10),
          v.substituteProfileId,
        ]),
      ).toEqual([
        ["2026-03-02", other.profile.id],
        ["2027-02-07", sbProfileId],
      ]);
    });

    it("still enters work on the first day of 2020", async () => {
      actAs(admin);

      ok(
        await createWorkEventAsAdminAction({
          childId: child.id,
          profileId: sbProfileId,
          date: "2020-01-01",
          startTime: "08:00",
          endTime: "12:00",
        }),
      );

      const stored = await prisma.event.findMany({
        where: { id: { not: entryId } },
      });
      expect(stored.map((e) => e.date.toISOString().slice(0, 10))).toEqual([
        "2020-01-01",
      ]);
    });

    it("still lists a week's entries and opens the map on a real day", async () => {
      actAs(admin);

      const week = ok(
        await listWorkEventsForChildInRangeAction(child.id, "2026-11-30"),
      );
      expect(week.map((e) => [e.id, e.date])).toEqual([
        [entryId, "2026-11-30"],
      ]);

      const map = ok(await getMapDataForDate("2026-12-01"));
      expect(map).toMatchObject({ date: "2026-12-01", weekday: 1 });
    });
  });
});
