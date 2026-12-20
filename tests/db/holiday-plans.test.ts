import { beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  addHolidayEntryAction,
  createHolidayPlanAction,
  deleteHolidayEntryAction,
  deleteHolidayPlanAction,
  updateHolidayEntryAction,
  updateHolidayPlanAction,
} from "@/features/holiday-plans/actions";
import { HolidayPlansFacade } from "@/features/holiday-plans/facade";
import { serializeHolidayPlan } from "@/features/holiday-plans/serialize";
import { actAs, type TestUser } from "../session";
import {
  createHolidayPlan,
  createSchool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// Holiday plans (L13): reusable calendars of school holidays that admins
// assign to schools. A holiday is a range of days with both ends included.
// The Schulbegleiter's "Heute sind Schulferien" banner and the holiday checks
// in Handlungsbedarf read them. Holiday plan changes are not audited yet;
// #424 adds that.
//
// Left to other PRs: impossible days ("2026-02-30") and days before 1900 are
// refused by #362 (tests/db/impossible-dates.test.ts), and the dates the
// create dialog shows are #408's. The dates here are real days from 2026 on.
//
// Run this file also with TZ=UTC and TZ=America/New_York: the dates must not
// move with the server's time zone.

const END_BEFORE_START = "Enddatum darf nicht vor dem Startdatum liegen.";

/**
 * The pages each change refreshes: the holiday plans, the schools and the
 * Schulbegleiter start page with its holiday banner. Handlungsbedarf and the
 * child calendar also show holidays; they are not refreshed today.
 */
const ROUTES = ["/admin/holiday-plans", "/admin/schools", "/"];

/** A row's day as YYYY-MM-DD (date columns are stored at UTC midnight). */
const iso = (date: Date) => date.toISOString().slice(0, 10);

/** A plan's holidays as [name, start, end], in start order. */
async function holidaysOf(planId: string) {
  const rows = await prisma.holidayPlanEntry.findMany({
    where: { planId },
    orderBy: { startDate: "asc" },
  });
  return rows.map((h) => [h.name, iso(h.startDate), iso(h.endDate)]);
}

/**
 * Two plans, each followed by a school, and a third plan that no school uses.
 * "Ferienplan Nord" has autumn and Christmas holidays; the Christmas holidays
 * run into the next year. Only the unused plan can be deleted: deleting a
 * plan that schools still use is to be refused (#424).
 */
async function plansFixture() {
  const nord = await createHolidayPlan({
    name: "Ferienplan Nord",
    holidays: [
      {
        name: "Herbstferien",
        startDate: "2026-10-19",
        endDate: "2026-10-30",
      },
      {
        name: "Weihnachtsferien",
        startDate: "2026-12-21",
        endDate: "2027-01-02",
      },
    ],
  });
  const sued = await createHolidayPlan({
    name: "Ferienplan Süd",
    holidays: [
      { name: "Herbstferien", startDate: "2026-11-02", endDate: "2026-11-06" },
    ],
  });
  const nordSchool = await createSchool({
    name: "Schule am Deich",
    holidayPlanId: nord.id,
  });
  const suedSchool = await createSchool({
    name: "Schule am Berg",
    holidayPlanId: sued.id,
  });
  const unused = await createHolidayPlan({
    name: "Ferienplan Alt",
    holidays: [
      { name: "Sommerferien", startDate: "2026-07-09", endDate: "2026-08-19" },
    ],
  });
  const [autumn, christmas] = nord.holidays;
  return { nord, sued, unused, nordSchool, suedSchool, autumn, christmas };
}

type PlansFixture = Awaited<ReturnType<typeof plansFixture>>;

const HOLIDAY_PLAN_ACTIONS: {
  name: string;
  call: (f: PlansFixture) => Promise<ActionResult<unknown>>;
  outcome: (f: PlansFixture) => Promise<void>;
}[] = [
  {
    name: "createHolidayPlanAction",
    call: () =>
      createHolidayPlanAction({
        name: "Ferienplan West",
        entries: [{ startDate: "2027-07-01", endDate: "2027-08-11" }],
      }),
    outcome: async () => {
      const plan = await prisma.holidayPlan.findFirstOrThrow({
        where: { name: "Ferienplan West" },
      });
      expect(await holidaysOf(plan.id)).toEqual([
        [null, "2027-07-01", "2027-08-11"],
      ]);
    },
  },
  {
    name: "updateHolidayPlanAction",
    call: (f) => updateHolidayPlanAction(f.nord.id, { name: "Ferienplan Ost" }),
    outcome: async (f) => {
      const plan = await prisma.holidayPlan.findUniqueOrThrow({
        where: { id: f.nord.id },
      });
      expect(plan.name).toBe("Ferienplan Ost");
    },
  },
  {
    name: "deleteHolidayPlanAction",
    call: (f) => deleteHolidayPlanAction(f.unused.id),
    outcome: async (f) => {
      expect(
        await prisma.holidayPlan.findUnique({ where: { id: f.unused.id } }),
      ).toBe(null);
    },
  },
  {
    name: "addHolidayEntryAction",
    call: (f) =>
      addHolidayEntryAction({
        planId: f.nord.id,
        name: "Osterferien",
        startDate: "2027-03-22",
        endDate: "2027-04-02",
      }),
    outcome: async (f) => {
      expect(await holidaysOf(f.nord.id)).toContainEqual([
        "Osterferien",
        "2027-03-22",
        "2027-04-02",
      ]);
    },
  },
  {
    name: "updateHolidayEntryAction",
    call: (f) =>
      updateHolidayEntryAction(f.autumn.id, {
        name: "Herbstferien",
        startDate: "2026-10-12",
        endDate: "2026-10-23",
      }),
    outcome: async (f) => {
      expect((await holidaysOf(f.nord.id))[0]).toEqual([
        "Herbstferien",
        "2026-10-12",
        "2026-10-23",
      ]);
    },
  },
  {
    name: "deleteHolidayEntryAction",
    call: (f) => deleteHolidayEntryAction(f.autumn.id),
    outcome: async (f) => {
      expect(await holidaysOf(f.nord.id)).toEqual([
        ["Weihnachtsferien", "2026-12-21", "2027-01-02"],
      ]);
    },
  },
];

describeDb("holiday plans", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
  });

  describe.each(HOLIDAY_PLAN_ACTIONS)("$name", ({ call, outcome }) => {
    it.each([Role.ADMIN, Role.OWNER])(
      "succeeds for %s and refreshes the plan list, school list and Schulbegleiter start page",
      async (role) => {
        const f = await plansFixture();
        actAs(await createUser(role));

        ok(await call(f));

        await outcome(f);
        expect(vi.mocked(revalidatePath).mock.calls).toEqual(
          ROUTES.map((route) => [route]),
        );
      },
    );

    it.each([
      ["a Schulbegleiter", "not an admin"],
      ["an anonymous caller", "not signed in"],
    ])("refuses %s and changes nothing", async (caller, why) => {
      const f = await plansFixture();
      actAs(
        caller === "a Schulbegleiter"
          ? (await createSchoolAssistant()).user
          : null,
      );
      const before = await databaseSnapshot();

      await expect(call(f)).rejects.toThrow(why);

      expect(await databaseSnapshot()).toEqual(before);
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  });

  describe("creating a plan", () => {
    it("stores the plan with its holidays as whole days and returns only its id and name", async () => {
      actAs(admin);

      const { plan } = ok(
        await createHolidayPlanAction({
          name: "  Ferienplan West ",
          entries: [
            {
              name: " Sommerferien ",
              startDate: "2027-07-01",
              endDate: "2027-08-11",
            },
            { name: "", startDate: "2026-12-21", endDate: "2027-01-02" },
            // A single day off.
            { startDate: "2026-11-18", endDate: "2026-11-18" },
          ],
        }),
      );

      const stored = await prisma.holidayPlan.findUniqueOrThrow({
        where: { id: plan.id },
        include: { holidays: { orderBy: { startDate: "asc" } } },
      });
      expect(plan).toEqual({ id: stored.id, name: "Ferienplan West" });
      expect(stored.name).toBe("Ferienplan West");
      expect(
        stored.holidays.map((h) => [h.name, h.startDate, h.endDate]),
      ).toEqual([
        [null, dateOnly("2026-11-18"), dateOnly("2026-11-18")],
        [null, dateOnly("2026-12-21"), dateOnly("2027-01-02")],
        ["Sommerferien", dateOnly("2027-07-01"), dateOnly("2027-08-11")],
      ]);
    });

    it("stores a plan without holidays", async () => {
      actAs(admin);

      const { plan } = ok(await createHolidayPlanAction({ name: "Leer" }));

      expect(await holidaysOf(plan.id)).toEqual([]);
      expect(await prisma.holidayPlan.count()).toBe(1);
    });

    it.each([
      ["a blank name", { name: "   ", entries: [] }, "Name fehlt."],
      [
        "a holiday that ends before it starts",
        {
          name: "Ferienplan West",
          entries: [
            { startDate: "2027-07-01", endDate: "2027-08-11" },
            { startDate: "2027-01-04", endDate: "2026-12-21" },
          ],
        },
        END_BEFORE_START,
      ],
    ])(
      "refuses a plan with %s and stores nothing",
      async (_what, input, error) => {
        actAs(admin);

        expect(await createHolidayPlanAction(input)).toEqual({
          ok: false,
          error,
        });

        expect(await prisma.holidayPlan.count()).toBe(0);
        expect(await prisma.holidayPlanEntry.count()).toBe(0);
        expect(revalidatePath).not.toHaveBeenCalled();
      },
    );
  });

  describe("renaming a plan", () => {
    it("trims the new name and leaves the holidays and schools alone", async () => {
      const f = await plansFixture();
      actAs(admin);

      ok(
        await updateHolidayPlanAction(f.nord.id, { name: " Ferienplan Ost " }),
      );

      const plan = await prisma.holidayPlan.findUniqueOrThrow({
        where: { id: f.nord.id },
        include: { schools: true },
      });
      expect(plan.name).toBe("Ferienplan Ost");
      expect(plan.schools.map((s) => s.id)).toEqual([f.nordSchool.id]);
      expect(await holidaysOf(f.nord.id)).toEqual([
        ["Herbstferien", "2026-10-19", "2026-10-30"],
        ["Weihnachtsferien", "2026-12-21", "2027-01-02"],
      ]);
      // The other plan is not touched.
      expect(
        await prisma.holidayPlan.findUniqueOrThrow({
          where: { id: f.sued.id },
          include: { holidays: { orderBy: { startDate: "asc" } } },
        }),
      ).toEqual(f.sued);
    });

    it("writes nothing for an empty change", async () => {
      const f = await plansFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      ok(await updateHolidayPlanAction(f.nord.id, {}));

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("refuses a blank name and keeps the old one", async () => {
      const f = await plansFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(await updateHolidayPlanAction(f.nord.id, { name: " " })).toEqual({
        ok: false,
        error: "Name fehlt.",
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("says so when the plan no longer exists", async () => {
      const f = await plansFixture();
      // Deleted in another tab. Only a plan that no school uses can be
      // deleted (#424).
      await prisma.holidayPlan.delete({ where: { id: f.unused.id } });
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await updateHolidayPlanAction(f.unused.id, { name: "Ferienplan Ost" }),
      ).toEqual({ ok: false, error: "Ferienplan nicht gefunden." });

      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  it("deletes a plan that no school uses, with its holidays, and leaves the other plans and their schools alone", async () => {
    const f = await plansFixture();
    actAs(admin);

    ok(await deleteHolidayPlanAction(f.unused.id));

    expect(
      await prisma.holidayPlan.findUnique({ where: { id: f.unused.id } }),
    ).toBe(null);
    expect(
      await prisma.holidayPlanEntry.count({ where: { planId: f.unused.id } }),
    ).toBe(0);
    const schools = await prisma.school.findMany({ orderBy: { name: "asc" } });
    expect(schools.map((s) => [s.name, s.holidayPlanId])).toEqual([
      ["Schule am Berg", f.sued.id],
      ["Schule am Deich", f.nord.id],
    ]);
    // The other plans keep their holidays.
    expect(await holidaysOf(f.nord.id)).toEqual([
      ["Herbstferien", "2026-10-19", "2026-10-30"],
      ["Weihnachtsferien", "2026-12-21", "2027-01-02"],
    ]);
    expect(await holidaysOf(f.sued.id)).toEqual([
      ["Herbstferien", "2026-11-02", "2026-11-06"],
    ]);
  });

  describe("adding a holiday", () => {
    it("adds it to its plan only, without a name when none is given", async () => {
      const f = await plansFixture();
      actAs(admin);

      ok(
        await addHolidayEntryAction({
          planId: f.sued.id,
          startDate: "2026-12-23",
          endDate: "2027-01-06",
        }),
      );

      expect(await holidaysOf(f.sued.id)).toEqual([
        ["Herbstferien", "2026-11-02", "2026-11-06"],
        [null, "2026-12-23", "2027-01-06"],
      ]);
      expect(await holidaysOf(f.nord.id)).toHaveLength(2);
    });

    it("adds a single day off", async () => {
      const f = await plansFixture();
      actAs(admin);

      ok(
        await addHolidayEntryAction({
          planId: f.sued.id,
          name: "Brückentag",
          startDate: "2027-05-14",
          endDate: "2027-05-14",
        }),
      );

      expect(await holidaysOf(f.sued.id)).toContainEqual([
        "Brückentag",
        "2027-05-14",
        "2027-05-14",
      ]);
    });

    it("refuses a holiday that ends before it starts, and stores nothing", async () => {
      const f = await plansFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await addHolidayEntryAction({
          planId: f.sued.id,
          name: "Weihnachtsferien",
          startDate: "2027-01-06",
          endDate: "2026-12-23",
        }),
      ).toEqual({ ok: false, error: END_BEFORE_START });

      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  describe("changing a holiday", () => {
    it("changes only that holiday", async () => {
      const f = await plansFixture();
      actAs(admin);

      ok(
        await updateHolidayEntryAction(f.christmas.id, {
          name: "Winterferien",
          startDate: "2026-12-23",
          endDate: "2027-01-06",
        }),
      );

      expect(await holidaysOf(f.nord.id)).toEqual([
        ["Herbstferien", "2026-10-19", "2026-10-30"],
        ["Winterferien", "2026-12-23", "2027-01-06"],
      ]);
      expect(await holidaysOf(f.sued.id)).toEqual([
        ["Herbstferien", "2026-11-02", "2026-11-06"],
      ]);
    });

    // A change touches only the fields it sends, as for workshops (#456).
    it.each([
      [
        "only a start",
        { startDate: "2026-10-12" },
        ["Herbstferien", "2026-10-12", "2026-10-30"],
      ],
      [
        "only an end",
        { endDate: "2026-11-06" },
        ["Herbstferien", "2026-10-19", "2026-11-06"],
      ],
      [
        "only a start on the stored end, for a single day",
        { startDate: "2026-10-30" },
        ["Herbstferien", "2026-10-30", "2026-10-30"],
      ],
      [
        "only a name",
        { name: " Herbstpause " },
        ["Herbstpause", "2026-10-19", "2026-10-30"],
      ],
      [
        "a start and an end but no name",
        { startDate: "2026-10-12", endDate: "2026-10-23" },
        ["Herbstferien", "2026-10-12", "2026-10-23"],
      ],
    ])(
      "changes %s and keeps the other fields",
      async (_what, change, changed) => {
        const f = await plansFixture();
        actAs(admin);

        ok(await updateHolidayEntryAction(f.autumn.id, change));

        expect(await holidaysOf(f.nord.id)).toEqual([
          changed,
          ["Weihnachtsferien", "2026-12-21", "2027-01-02"],
        ]);
      },
    );

    it.each([
      ["an empty name", ""],
      ["a blank name", "   "],
      ["no name (null)", null],
    ])("clears the name for %s and keeps the days", async (_what, name) => {
      const f = await plansFixture();
      actAs(admin);

      ok(await updateHolidayEntryAction(f.autumn.id, { name }));

      expect(await holidaysOf(f.nord.id)).toEqual([
        [null, "2026-10-19", "2026-10-30"],
        ["Weihnachtsferien", "2026-12-21", "2027-01-02"],
      ]);
    });

    it.each([
      ["a start after the stored end", { startDate: "2026-10-31" }],
      ["an end before the stored start", { endDate: "2026-10-18" }],
    ])("refuses %s and keeps the holiday as it was", async (_what, change) => {
      const f = await plansFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(await updateHolidayEntryAction(f.autumn.id, change)).toEqual({
        ok: false,
        error: END_BEFORE_START,
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("writes nothing for an empty change", async () => {
      const f = await plansFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      ok(await updateHolidayEntryAction(f.autumn.id, {}));

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("says so when the holiday no longer exists", async () => {
      const f = await plansFixture();
      // Deleted in another tab.
      await prisma.holidayPlanEntry.delete({ where: { id: f.autumn.id } });
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await updateHolidayEntryAction(f.autumn.id, { name: "Herbstpause" }),
      ).toEqual({ ok: false, error: "Ferien nicht gefunden." });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("refuses an end before the start and keeps the holiday as it was", async () => {
      const f = await plansFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await updateHolidayEntryAction(f.autumn.id, {
          name: "Herbstferien",
          startDate: "2026-10-30",
          endDate: "2026-10-19",
        }),
      ).toEqual({ ok: false, error: END_BEFORE_START });

      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  it("deletes one holiday and leaves its plan's other holidays", async () => {
    const f = await plansFixture();
    actAs(admin);

    ok(await deleteHolidayEntryAction(f.christmas.id));

    expect(await holidaysOf(f.nord.id)).toEqual([
      ["Herbstferien", "2026-10-19", "2026-10-30"],
    ]);
    expect(await holidaysOf(f.sued.id)).toHaveLength(1);
  });

  describe("reading plans", () => {
    it("lists the plans by name with their holidays in date order and their school count, as the pages show them", async () => {
      const f = await plansFixture();
      await createSchool({ name: "Schule am Hafen", holidayPlanId: f.nord.id });
      const empty = await createHolidayPlan({ name: "Ferienplan Leer" });

      const plans = await HolidayPlansFacade.list();

      expect(plans.map(serializeHolidayPlan)).toEqual([
        {
          id: f.unused.id,
          name: "Ferienplan Alt",
          schoolCount: 0,
          holidays: [
            {
              id: f.unused.holidays[0].id,
              name: "Sommerferien",
              startDate: "2026-07-09",
              endDate: "2026-08-19",
            },
          ],
        },
        { id: empty.id, name: "Ferienplan Leer", schoolCount: 0, holidays: [] },
        {
          id: f.nord.id,
          name: "Ferienplan Nord",
          schoolCount: 2,
          holidays: [
            {
              id: f.autumn.id,
              name: "Herbstferien",
              startDate: "2026-10-19",
              endDate: "2026-10-30",
            },
            {
              id: f.christmas.id,
              name: "Weihnachtsferien",
              startDate: "2026-12-21",
              endDate: "2027-01-02",
            },
          ],
        },
        {
          id: f.sued.id,
          name: "Ferienplan Süd",
          schoolCount: 1,
          holidays: [
            {
              id: f.sued.holidays[0].id,
              name: "Herbstferien",
              startDate: "2026-11-02",
              endDate: "2026-11-06",
            },
          ],
        },
      ]);
    });

    it("reads one plan by id, and null for an unknown id", async () => {
      const f = await plansFixture();

      const plan = await HolidayPlansFacade.getById(f.sued.id);

      expect(plan && serializeHolidayPlan(plan)).toEqual({
        id: f.sued.id,
        name: "Ferienplan Süd",
        schoolCount: 1,
        holidays: [
          {
            id: f.sued.holidays[0].id,
            name: "Herbstferien",
            startDate: "2026-11-02",
            endDate: "2026-11-06",
          },
        ],
      });
      expect(await HolidayPlansFacade.getById("no-such-plan")).toBe(null);
    });
  });

  // The holidays of some plans that touch a window of days: both ends of a
  // holiday and of the window count, so a window that shares a single day
  // with a holiday finds it.
  describe("holidays in a window of days", () => {
    /** The names of the holidays the window finds, in start order. */
    async function found(planIds: string[], from: string, to: string) {
      const ranges = await HolidayPlansFacade.listEntriesForPlanIds(
        planIds,
        dateOnly(from),
        dateOnly(to),
      );
      return ranges.map((r) => `${r.name} ${r.startDate}…${r.endDate}`);
    }

    const CHRISTMAS = "Weihnachtsferien 2026-12-21…2027-01-02";

    it.each([
      ["ends on the holiday's first day", "2026-12-14", "2026-12-21"],
      ["starts on the holiday's last day", "2027-01-02", "2027-01-08"],
      ["is one day inside the holiday", "2026-12-24", "2026-12-24"],
      ["lies inside the holiday, across New Year", "2026-12-28", "2027-01-01"],
      ["covers the whole holiday and more", "2026-12-01", "2027-01-31"],
    ])("finds a holiday when the window %s", async (_what, from, to) => {
      const f = await plansFixture();

      expect(await found([f.nord.id], from, to)).toEqual([CHRISTMAS]);
    });

    it.each([
      ["ends the day before the holiday", "2026-12-14", "2026-12-20"],
      ["starts the day after the holiday", "2027-01-03", "2027-01-08"],
      ["lies between two holidays", "2026-10-31", "2026-12-20"],
    ])("finds nothing when the window %s", async (_what, from, to) => {
      const f = await plansFixture();

      expect(await found([f.nord.id], from, to)).toEqual([]);
    });

    it("finds the holidays of the plans asked for only, each with its plan, in date order", async () => {
      const f = await plansFixture();
      const other = await createHolidayPlan({
        holidays: [{ startDate: "2026-11-02", endDate: "2026-11-02" }],
      });

      const ranges = await HolidayPlansFacade.listEntriesForPlanIds(
        [f.sued.id, f.nord.id],
        dateOnly("2026-10-01"),
        dateOnly("2026-12-31"),
      );

      expect(ranges).toEqual([
        {
          id: f.autumn.id,
          planId: f.nord.id,
          name: "Herbstferien",
          startDate: "2026-10-19",
          endDate: "2026-10-30",
        },
        {
          id: f.sued.holidays[0].id,
          planId: f.sued.id,
          name: "Herbstferien",
          startDate: "2026-11-02",
          endDate: "2026-11-06",
        },
        {
          id: f.christmas.id,
          planId: f.nord.id,
          name: "Weihnachtsferien",
          startDate: "2026-12-21",
          endDate: "2027-01-02",
        },
      ]);
      expect(ranges.map((r) => r.planId)).not.toContain(other.id);
    });

    it("finds nothing without plans", async () => {
      await plansFixture();

      expect(await found([], "2026-01-01", "2027-12-31")).toEqual([]);
    });
  });
});
