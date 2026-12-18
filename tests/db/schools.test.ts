import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  assignHolidayPlanAction,
  createSchoolAction,
  deleteSchoolAction,
  updateSchoolAction,
} from "@/features/schools/actions";
import { SchoolsFacade } from "@/features/schools/facade";
import type { SchoolInput } from "@/features/schools/schemas";
import { serializeSchool } from "@/features/schools/serialize";
import { actAs, type TestUser } from "../session";
import {
  createChild,
  createHolidayPlan,
  createPool,
  createSchool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// Schools (L6): name, Google Places address with coordinates, and the holiday
// plan the school follows. The map, the "Schulferien" banner and the holiday
// checks in Handlungsbedarf read them.

/** A school with a child, and a holiday plan it does not follow yet. */
async function schoolFixture() {
  const school = await createSchool({ name: "Schule am Park" });
  const child = await createChild({ schoolId: school.id });
  const plan = await createHolidayPlan({ name: "Ferienplan Nord" });
  return { school, child, plan };
}

type SchoolFixture = Awaited<ReturnType<typeof schoolFixture>>;

const SCHOOL_ACTIONS: {
  name: string;
  call: (f: SchoolFixture) => Promise<ActionResult<unknown>>;
  outcome: (f: SchoolFixture) => Promise<void>;
}[] = [
  {
    name: "createSchoolAction",
    call: () => createSchoolAction({ name: "Schule am Hang" }),
    outcome: async () => {
      expect(
        await prisma.school.count({ where: { name: "Schule am Hang" } }),
      ).toBe(1);
    },
  },
  {
    name: "updateSchoolAction",
    call: (f) => updateSchoolAction(f.school.id, { name: "Schule am Wald" }),
    outcome: async (f) => {
      const school = await prisma.school.findUniqueOrThrow({
        where: { id: f.school.id },
      });
      expect(school.name).toBe("Schule am Wald");
    },
  },
  {
    name: "deleteSchoolAction",
    call: (f) => deleteSchoolAction(f.school.id),
    outcome: async (f) => {
      expect(
        await prisma.school.findUnique({ where: { id: f.school.id } }),
      ).toBe(null);
    },
  },
  {
    name: "assignHolidayPlanAction",
    call: (f) =>
      assignHolidayPlanAction({
        schoolIds: [f.school.id],
        holidayPlanId: f.plan.id,
      }),
    outcome: async (f) => {
      const school = await prisma.school.findUniqueOrThrow({
        where: { id: f.school.id },
      });
      expect(school.holidayPlanId).toBe(f.plan.id);
    },
  },
];

describeDb("schools", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  describe.each(SCHOOL_ACTIONS)("$name", ({ call, outcome }) => {
    it.each([Role.ADMIN, Role.OWNER])("succeeds for %s", async (role) => {
      const f = await schoolFixture();
      actAs(await createUser(role));

      ok(await call(f));

      await outcome(f);
    });

    it.each([
      ["a Schulbegleiter", "not an admin"],
      ["an anonymous caller", "not signed in"],
    ])("refuses %s and changes nothing", async (caller, why) => {
      const f = await schoolFixture();
      actAs(
        caller === "a Schulbegleiter"
          ? (await createSchoolAssistant()).user
          : null,
      );
      const before = await databaseSnapshot();

      await expect(call(f)).rejects.toThrow(why);

      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  it("creates a school with its address and coordinates and returns only its id and name", async () => {
    const plan = await createHolidayPlan();
    actAs(admin);

    const { school } = ok(
      await createSchoolAction({
        name: "  Grundschule Musterweg ",
        address: "Musterweg 1, 12345 Musterstadt",
        placeId: "place-musterweg",
        lat: 53.5511,
        lng: 9.9937,
        holidayPlanId: plan.id,
      }),
    );
    // Only plain values cross the action boundary (lat/lng are Decimals).
    expect(school).toEqual({ id: school.id, name: "Grundschule Musterweg" });
    const row = await prisma.school.findUniqueOrThrow({
      where: { id: school.id },
    });
    expect(row).toMatchObject({
      address: "Musterweg 1, 12345 Musterstadt",
      placeId: "place-musterweg",
      holidayPlanId: plan.id,
    });
    expect([Number(row.lat), Number(row.lng)]).toEqual([53.5511, 9.9937]);

    // With only a name, and an empty address, every other column is null.
    const { school: bare } = ok(
      await createSchoolAction({ name: "Schule ohne Adresse", address: "" }),
    );
    expect(
      await prisma.school.findUniqueOrThrow({ where: { id: bare.id } }),
    ).toMatchObject({
      address: null,
      placeId: null,
      lat: null,
      lng: null,
      holidayPlanId: null,
    });
  });

  // The address input allows 2,000 characters, but the column holds only
  // 191, so addresses between the two fail in the database (#401, pinned
  // below). This case checks only the input limit.
  it.each<[string, SchoolInput, string]>([
    ["a blank name", { name: "  " }, "Schulname fehlt."],
    [
      "a 2,001-character address, over the input limit",
      { name: "Schule", address: "x".repeat(2001) },
      "Eingabe ist zu lang.",
    ],
  ])("refuses to create a school with %s", async (_why, input, message) => {
    actAs(admin);

    expect(await createSchoolAction(input)).toEqual({
      ok: false,
      error: message,
    });
    expect(await prisma.school.count()).toBe(0);
  });

  // Known bug L1/L2 (#401): the name and address columns hold 191
  // characters, but the input allows 200 for the name and 2,000 for the
  // address. Longer values pass validation, the database refuses them
  // (P2000), and the admin sees only the generic error. Fixed when the value
  // is either refused with a message or saved in full. Remove .fails when
  // fixed.
  it.fails.each<[string, SchoolInput]>([
    [
      "a 500-character address",
      { name: "Schule am Park", address: "x".repeat(500) },
    ],
    ["a 195-character name", { name: "S".repeat(195) }],
  ])(
    "refuses a school with %s with a message, or saves it in full (#401)",
    async (_what, input) => {
      actAs(admin);

      const result = await createSchoolAction(input);

      const stored = await prisma.school.findMany({
        select: { name: true, address: true },
      });
      expect([
        { refused: true, stored: [] },
        {
          refused: false,
          stored: [{ name: input.name, address: input.address ?? null }],
        },
      ]).toContainEqual({ refused: !result.ok, stored });
    },
  );

  it("lists schools by name with their child count and holiday plan, as the schools page shows them", async () => {
    const plan = await createHolidayPlan({
      name: "Ferienplan Süd",
      holidays: [
        {
          name: "Sommerferien",
          startDate: "2027-07-01",
          endDate: "2027-08-11",
        },
        {
          name: "Herbstferien",
          startDate: "2026-10-19",
          endDate: "2026-10-30",
        },
      ],
    });
    const zeppelin = await createSchool({
      name: "Zeppelin-Schule",
      address: "Musterweg 2, 12345 Musterstadt",
      placeId: "place-zeppelin",
      lat: 53.55,
      lng: 10.01,
      holidayPlanId: plan.id,
    });
    await createChild({ schoolId: zeppelin.id });
    await createChild({ schoolId: zeppelin.id });
    const astrid = await createSchool({ name: "Astrid-Schule" });

    const schools = await SchoolsFacade.list();

    expect(schools.map(serializeSchool)).toEqual([
      {
        id: astrid.id,
        name: "Astrid-Schule",
        address: null,
        placeId: null,
        lat: null,
        lng: null,
        childrenCount: 0,
        holidayPlan: null,
      },
      {
        id: zeppelin.id,
        name: "Zeppelin-Schule",
        address: "Musterweg 2, 12345 Musterstadt",
        placeId: "place-zeppelin",
        lat: 53.55,
        lng: 10.01,
        childrenCount: 2,
        holidayPlan: {
          id: plan.id,
          name: "Ferienplan Süd",
          // By start date, as YYYY-MM-DD.
          holidays: [
            {
              id: plan.holidays[0].id,
              name: "Herbstferien",
              startDate: "2026-10-19",
              endDate: "2026-10-30",
            },
            {
              id: plan.holidays[1].id,
              name: "Sommerferien",
              startDate: "2027-07-01",
              endDate: "2027-08-11",
            },
          ],
        },
      },
    ]);
    expect((await SchoolsFacade.getById(zeppelin.id))?.name).toBe(
      "Zeppelin-Schule",
    );
    expect(await SchoolsFacade.getById("no-such-school")).toBe(null);
  });

  it("writes only the keys an update sends, and an empty or null value clears its column", async () => {
    const plan = await createHolidayPlan();
    const school = await createSchool({
      name: "Schule am Park",
      address: "Musterweg 3, 12345 Musterstadt",
      placeId: "place-park",
      lat: 53.5,
      lng: 10,
      holidayPlanId: plan.id,
    });
    actAs(admin);

    ok(await updateSchoolAction(school.id, { name: " Schule im Park " }));
    expect(
      await prisma.school.findUniqueOrThrow({ where: { id: school.id } }),
    ).toMatchObject({
      name: "Schule im Park",
      address: "Musterweg 3, 12345 Musterstadt",
      placeId: "place-park",
      holidayPlanId: plan.id,
    });

    ok(
      await updateSchoolAction(school.id, {
        address: "",
        placeId: null,
        lat: null,
        lng: null,
        holidayPlanId: null,
      }),
    );
    expect(
      await prisma.school.findUniqueOrThrow({ where: { id: school.id } }),
    ).toMatchObject({
      name: "Schule im Park",
      address: null,
      placeId: null,
      lat: null,
      lng: null,
      holidayPlanId: null,
    });
  });

  it("refuses an update with a blank name or for an unknown school, and changes nothing", async () => {
    const { school } = await schoolFixture();
    actAs(admin);
    const before = await databaseSnapshot();

    expect(await updateSchoolAction(school.id, { name: "" })).toEqual({
      ok: false,
      error: "Schulname fehlt.",
    });
    expect(await updateSchoolAction("no-such-school", { name: "X" })).toEqual({
      ok: false,
      error: "Schule nicht gefunden.",
    });

    expect(await databaseSnapshot()).toEqual(before);
  });

  it("keeps the children and the holiday plan of a deleted school, without the school", async () => {
    const { school, child, plan } = await schoolFixture();
    await prisma.school.update({
      where: { id: school.id },
      data: { holidayPlanId: plan.id },
    });
    const sibling = await createChild({ schoolId: school.id });
    actAs(admin);

    ok(await deleteSchoolAction(school.id));

    const children = await prisma.child.findMany({
      where: { id: { in: [child.id, sibling.id] } },
    });
    expect(children.map((c) => c.schoolId)).toEqual([null, null]);
    expect(await prisma.holidayPlan.count({ where: { id: plan.id } })).toBe(1);
  });

  // M2 (#417): the pool's schoolId is ON DELETE RESTRICT, so the database
  // refuses the delete. Today the facade does not catch that error, so the
  // action throws and the admin sees only the generic error.
  it("keeps a school that a pool still uses, with its pool and children (M2)", async () => {
    const { school, child } = await schoolFixture();
    await createPool({ schoolId: school.id, childIds: [child.id] });
    actAs(admin);
    const before = await databaseSnapshot();

    await deleteSchoolAction(school.id).catch(() => undefined);

    expect(await databaseSnapshot()).toEqual(before);
  });

  // Known bug M2 (#417): deleting a school that a pool still uses throws a
  // database error instead of a message that names the pool. Remove .fails
  // when fixed.
  it.fails(
    "tells the admin which pool still uses the school (M2)",
    async () => {
      const { school } = await schoolFixture();
      const pool = await createPool({
        name: "Pool Nord",
        schoolId: school.id,
      });
      actAs(admin);

      expect(await deleteSchoolAction(school.id)).toEqual({
        ok: false,
        error: expect.stringContaining(pool.name),
      });
    },
  );

  // Known bug (#417, same family as M2): two admins have the schools page
  // open. One deletes a school; the other, whose page is out of date,
  // deletes it too. The second delete throws a database error (P2025), so
  // that admin sees only the generic error. An update says "Schule nicht
  // gefunden." in the same situation. Remove .fails when fixed.
  it.fails(
    "tells the admin that a school deleted in another tab is already gone (#417)",
    async () => {
      const { school } = await schoolFixture();
      actAs(admin);
      ok(await deleteSchoolAction(school.id));

      expect(await deleteSchoolAction(school.id)).toEqual({
        ok: false,
        error: "Schule nicht gefunden.",
      });
    },
  );

  it("assigns a holiday plan to several schools at once, removes it with null, and needs a school", async () => {
    const plan = await createHolidayPlan();
    const [first, second, untouched] = await Promise.all(
      [1, 2, 3].map(() => createSchool()),
    );
    actAs(admin);
    const planOf = async (id: string) =>
      (await prisma.school.findUniqueOrThrow({ where: { id } })).holidayPlanId;

    ok(
      await assignHolidayPlanAction({
        schoolIds: [first.id, second.id],
        holidayPlanId: plan.id,
      }),
    );
    expect(await planOf(first.id)).toBe(plan.id);
    expect(await planOf(second.id)).toBe(plan.id);
    expect(await planOf(untouched.id)).toBe(null);

    ok(
      await assignHolidayPlanAction({
        schoolIds: [second.id],
        holidayPlanId: null,
      }),
    );
    expect(await planOf(first.id)).toBe(plan.id);
    expect(await planOf(second.id)).toBe(null);

    expect(
      await assignHolidayPlanAction({ schoolIds: [], holidayPlanId: plan.id }),
    ).toEqual({ ok: false, error: "Keine Schule ausgewählt." });
  });

  // AU1: schools write no audit record today.
  it.todo("records who deleted a school, and when");
});
