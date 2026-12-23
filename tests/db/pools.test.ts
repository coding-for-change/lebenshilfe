import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { EventType, Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  createPoolAction,
  deletePoolAction,
  setPoolAssistantsAction,
  setPoolChildrenAction,
  updatePoolAction,
} from "@/features/pools/actions";
import { CostBearerExportFacade } from "@/features/kostentraeger-export/facade";
import { PoolsFacade } from "@/features/pools/facade";
import {
  POOL_DELETION_CONFIRMATION_MISMATCH,
  POOL_DELETION_CONFIRMATION_PHRASE,
  type CreatePoolInput,
  type UpdatePoolInput,
} from "@/features/pools/schemas";
import { DELETION_CONFIRMATION_PHRASE } from "@/features/school-assistants/schemas";
import { serializePool } from "@/features/pools/serialize";
import { actAs, type TestUser } from "../session";
import {
  createChild,
  createCostBearer,
  createEntry,
  createPool,
  createSchool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
  whileHeld,
} from "./helpers";

// Pools (L6): admins group the children and Schulbegleiter of one school into
// a pool that is billed to one cost bearer. Schulbegleiter book pool work
// (an entry with a pool and no child), and the pool export bills it.

/** A pool with a school and a cost bearer, plus a child and a Schulbegleiter outside it. */
async function poolFixture() {
  const school = await createSchool({ name: "Schule am Park" });
  const costBearer = await createCostBearer({ name: "Kostenträger Nord" });
  const pool = await createPool({
    name: "Pool Nord",
    schoolId: school.id,
    kostentraegerId: costBearer.id,
  });
  const child = await createChild({ schoolId: school.id });
  const { user: assistant, profile } = await createSchoolAssistant();
  return { school, costBearer, pool, child, assistant, profile };
}

type PoolFixture = Awaited<ReturnType<typeof poolFixture>>;

/**
 * Every column of the event table in the migrated database, with the table
 * its foreign key points at (null if it has none).
 */
async function eventColumns() {
  return prisma.$queryRaw<{ name: string; references: string | null }[]>`
    SELECT c.COLUMN_NAME AS name, k.REFERENCED_TABLE_NAME AS \`references\`
    FROM information_schema.COLUMNS c
    LEFT JOIN information_schema.KEY_COLUMN_USAGE k
      ON k.TABLE_SCHEMA = c.TABLE_SCHEMA
      AND k.TABLE_NAME = c.TABLE_NAME
      AND k.COLUMN_NAME = c.COLUMN_NAME
      AND k.REFERENCED_TABLE_NAME IS NOT NULL
    WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME = 'event'`;
}

const POOL_ACTIONS: {
  name: string;
  call: (f: PoolFixture) => Promise<ActionResult<unknown>>;
  outcome: (f: PoolFixture) => Promise<void>;
}[] = [
  {
    name: "createPoolAction",
    call: (f) =>
      createPoolAction({
        name: "Pool Süd",
        schoolId: f.school.id,
        kostentraegerId: f.costBearer.id,
      }),
    outcome: async (f) => {
      const created = await prisma.pool.findFirstOrThrow({
        where: { name: "Pool Süd" },
      });
      expect(created).toMatchObject({
        schoolId: f.school.id,
        kostentraegerId: f.costBearer.id,
      });
    },
  },
  {
    name: "updatePoolAction",
    call: (f) => updatePoolAction(f.pool.id, { name: "Pool Nordost" }),
    outcome: async (f) => {
      const pool = await prisma.pool.findUniqueOrThrow({
        where: { id: f.pool.id },
      });
      expect(pool.name).toBe("Pool Nordost");
    },
  },
  {
    name: "deletePoolAction",
    call: (f) => deletePoolAction(f.pool.id),
    outcome: async (f) => {
      expect(await prisma.pool.findUnique({ where: { id: f.pool.id } })).toBe(
        null,
      );
    },
  },
  {
    name: "setPoolChildrenAction",
    call: (f) =>
      setPoolChildrenAction({ poolId: f.pool.id, childIds: [f.child.id] }),
    outcome: async (f) => {
      const child = await prisma.child.findUniqueOrThrow({
        where: { id: f.child.id },
      });
      expect(child.poolId).toBe(f.pool.id);
    },
  },
  {
    name: "setPoolAssistantsAction",
    call: (f) =>
      setPoolAssistantsAction({
        poolId: f.pool.id,
        profileIds: [f.profile.id],
      }),
    outcome: async (f) => {
      const profile = await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { id: f.profile.id },
      });
      expect(profile.poolId).toBe(f.pool.id);
    },
  },
];

describeDb("pools", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  describe.each(POOL_ACTIONS)("$name", ({ call, outcome }) => {
    it.each([Role.ADMIN, Role.OWNER])("succeeds for %s", async (role) => {
      const f = await poolFixture();
      actAs(await createUser(role));

      ok(await call(f));

      await outcome(f);
    });

    it.each([
      ["a Schulbegleiter", "not an admin"],
      ["an anonymous caller", "not signed in"],
    ])("refuses %s and changes nothing", async (caller, why) => {
      const f = await poolFixture();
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

  it("creates a pool with a trimmed name and returns it", async () => {
    const school = await createSchool();
    const costBearer = await createCostBearer();
    actAs(admin);

    const { pool } = ok(
      await createPoolAction({
        name: "  Pool Ost  ",
        schoolId: school.id,
        kostentraegerId: costBearer.id,
      }),
    );

    expect(pool).toMatchObject({
      name: "Pool Ost",
      schoolId: school.id,
      kostentraegerId: costBearer.id,
    });
    expect(
      await prisma.pool.findUniqueOrThrow({ where: { id: pool.id } }),
    ).toMatchObject({ name: "Pool Ost" });
  });

  it.each<[string, Partial<CreatePoolInput>, string]>([
    ["a name", { name: "   " }, "Name fehlt."],
    ["a school", { schoolId: "" }, "Schule fehlt."],
    ["a cost bearer", { kostentraegerId: "" }, "Kostenträger fehlt."],
  ])(
    "refuses to create a pool without %s",
    async (_missing, override, message) => {
      const school = await createSchool();
      const costBearer = await createCostBearer();
      actAs(admin);

      const result = await createPoolAction({
        name: "Pool West",
        schoolId: school.id,
        kostentraegerId: costBearer.id,
        ...override,
      });

      expect(result).toEqual({ ok: false, error: message });
      expect(await prisma.pool.count()).toBe(0);
    },
  );

  it("lists pools by name with their school, cost bearer and members, as the pools page shows them", async () => {
    const school = await createSchool({ name: "Schule am See" });
    const costBearer = await createCostBearer({ name: "Kostenträger Süd" });
    const zora = await createChild({ firstName: "Zora", lastName: "Berg" });
    const anna = await createChild({ firstName: "Anna", lastName: "Berg" });
    const ben = await createChild({ firstName: "Ben", lastName: "Adler" });
    const { profile } = await createSchoolAssistant();
    await createPool({
      name: "Pool B",
      schoolId: school.id,
      kostentraegerId: costBearer.id,
      childIds: [zora.id, anna.id, ben.id],
      profileIds: [profile.id],
    });
    await createPool({ name: "Pool A" });

    const pools = await PoolsFacade.list();

    expect(pools.map((p) => p.name)).toEqual(["Pool A", "Pool B"]);
    // signedMinutes: see "counts the signed hours of each pool" below.
    expect(serializePool(pools[1])).toEqual({
      id: pools[1].id,
      name: "Pool B",
      school: { id: school.id, name: "Schule am See" },
      costBearer: { id: costBearer.id, name: "Kostenträger Süd" },
      // By last name, then first name.
      children: [ben, anna, zora].map((c) => ({
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        schoolId: null,
      })),
      assistants: [
        { id: profile.id, name: profile.name, email: profile.email },
      ],
      childCount: 3,
      assistantCount: 1,
      signedMinutes: 0,
    });
    expect((await PoolsFacade.getById(pools[1].id))?.name).toBe("Pool B");
    expect(await PoolsFacade.getById("no-such-pool")).toBe(null);
  });

  it("changes only the fields an update sends", async () => {
    const { pool, school, costBearer } = await poolFixture();
    actAs(admin);

    ok(await updatePoolAction(pool.id, { name: "  Pool Mitte " }));

    expect(
      await prisma.pool.findUniqueOrThrow({ where: { id: pool.id } }),
    ).toMatchObject({
      name: "Pool Mitte",
      schoolId: school.id,
      kostentraegerId: costBearer.id,
    });
  });

  it("refuses an update with a blank name, an empty school or an unknown pool, and changes nothing", async () => {
    const { pool } = await poolFixture();
    actAs(admin);
    const before = await databaseSnapshot();

    expect(await updatePoolAction(pool.id, { name: " " })).toEqual({
      ok: false,
      error: "Name fehlt.",
    });
    expect(await updatePoolAction(pool.id, { schoolId: "" })).toEqual({
      ok: false,
      error: "Schule fehlt.",
    });
    expect(await updatePoolAction("no-such-pool", { name: "X" })).toEqual({
      ok: false,
      error: "Pool nicht gefunden.",
    });

    expect(await databaseSnapshot()).toEqual(before);
  });

  // M4, decided 2026-12-18: keep. An entry stores only its pool, and the
  // event table has no school or cost-bearer column of its own. So a pool
  // update rewrites no entry, and the pool's past hours count under its new
  // school and cost bearer from then on. No export prints a pool's school or
  // cost bearer today; the pool export names only the pool.
  it("leaves a pool's past entries pointing at the pool, so they count under its new school and cost bearer, and no entry keeps the old ones (M4)", async () => {
    const { pool } = await poolFixture();
    const { user } = await createSchoolAssistant();
    const entry = await signedEntry({ userId: user.id, poolId: pool.id });
    const newSchool = await createSchool({ name: "Neue Schule" });
    const newCostBearer = await createCostBearer({ name: "Neuer Träger" });
    actAs(admin);

    ok(
      await updatePoolAction(pool.id, {
        schoolId: newSchool.id,
        kostentraegerId: newCostBearer.id,
      }),
    );

    // The November entry's row is unchanged: it still points at the pool...
    const { pool: entryPool, ...row } = await prisma.event.findUniqueOrThrow({
      where: { id: entry.id },
      include: { pool: true },
    });
    expect(row).toEqual(entry);
    // ...which now has the new school and cost bearer.
    expect(entryPool).toMatchObject({
      id: pool.id,
      schoolId: newSchool.id,
      kostentraegerId: newCostBearer.id,
    });
    // Nothing on the entry records the school or cost bearer it was booked
    // under: the event table links to its pool, but no column names or
    // points at a school or cost bearer.
    const columns = await eventColumns();
    expect(columns).toContainEqual({ name: "poolId", references: "pool" });
    expect(
      columns.filter(
        ({ name, references }) =>
          /school|kostentraeger|costbearer/i.test(name) ||
          references === "school" ||
          references === "kostentraeger",
      ),
    ).toEqual([]);
  });

  it("removes the members of a deleted pool from it but keeps them, the school and the cost bearer", async () => {
    const { pool, child, profile, school, costBearer } = await poolFixture();
    await prisma.child.update({
      where: { id: child.id },
      data: { poolId: pool.id },
    });
    await prisma.schoolAssistantProfile.update({
      where: { id: profile.id },
      data: { poolId: pool.id },
    });
    actAs(admin);

    ok(await deletePoolAction(pool.id));

    expect(
      await prisma.child.findUniqueOrThrow({ where: { id: child.id } }),
    ).toMatchObject({ poolId: null, schoolId: school.id });
    expect(
      await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { id: profile.id },
      }),
    ).toMatchObject({ poolId: null });
    expect(await prisma.school.count({ where: { id: school.id } })).toBe(1);
    expect(
      await prisma.kostentraeger.count({ where: { id: costBearer.id } }),
    ).toBe(1);
  });

  // M1, decided 2026-12-18 (#397): a pool with signed hours is deleted only
  // after the admin has seen how many hours become unbillable and typed a
  // confirmation sentence. The hours stay in the database, without a pool, so
  // no export bills them any more. The dialog: pools-table.test.tsx.
  describe("deleting a pool with signed hours (M1, #397)", () => {
    /** A pool with 4 h of signed pool work on Monday, 2 November 2026. */
    async function poolWithSignedHours() {
      const f = await poolFixture();
      const entry = await signedEntry({
        userId: f.assistant.id,
        poolId: f.pool.id,
        startTime: "08:00",
        endTime: "12:00",
      });
      return { ...f, entry };
    }

    it("counts the signed hours of each pool, as the pool export bills them", async () => {
      const { pool, assistant, child } = await poolFixture();
      const other = await createPool({ name: "Pool Süd" });
      const userId = assistant.id;
      // Billed: signed, live pool work. 4 h + 1.5 h + 0.25 h.
      await signedEntry({ userId, poolId: pool.id });
      await signedEntry({
        userId,
        poolId: pool.id,
        date: "2026-11-03",
        startTime: "13:00",
        endTime: "14:30",
      });
      await signedEntry({
        userId: (await createSchoolAssistant()).user.id,
        poolId: pool.id,
        startTime: "12:00",
        endTime: "12:15",
      });
      // Not billed: unsigned, deleted, or a child's work.
      await createEntry({ userId, poolId: pool.id, date: "2026-11-04" });
      await signedEntry({
        userId,
        poolId: pool.id,
        date: "2026-11-05",
        deleted: true,
      });
      await signedEntry({ userId, childId: child.id, date: "2026-11-06" });
      // Another pool's hours are its own.
      await signedEntry({ userId, poolId: other.id, date: "2026-11-09" });

      const pools = await PoolsFacade.list();

      expect(
        pools.map((p) => [p.name, serializePool(p).signedMinutes]),
      ).toEqual([
        ["Pool Nord", 240 + 90 + 15],
        ["Pool Süd", 240],
      ]);
    });

    it("counts one Schulbegleiter's overlapping entries of a day once, as the pool export bills them, over all months", async () => {
      const { pool, assistant } = await poolFixture();
      const second = (await createSchoolAssistant()).user;
      const work = (
        userId: string,
        date: string,
        startTime: string,
        endTime: string,
      ) => signedEntry({ userId, poolId: pool.id, date, startTime, endTime });
      // 5 October: blocks that only touch are not merged. 4 h.
      await work(assistant.id, "2026-10-05", "08:00", "10:00");
      await work(assistant.id, "2026-10-05", "10:00", "12:00");
      // 2 November: the same form sent twice. Billed once: 4 h.
      await work(assistant.id, "2026-11-02", "08:00", "12:00");
      await work(assistant.id, "2026-11-02", "08:00", "12:00");
      // 3 November: two overlapping entries, billed as 08:00–13:00 (5 h), and
      // another Schulbegleiter at the same time, billed on their own (1 h).
      await work(assistant.id, "2026-11-03", "08:00", "12:00");
      await work(assistant.id, "2026-11-03", "10:00", "13:00");
      await work(second.id, "2026-11-03", "09:00", "10:00");

      const [listed] = await PoolsFacade.list();
      const { documents } = await CostBearerExportFacade.buildForPool({
        poolId: pool.id,
        format: "csv",
        scope: "combined",
        from: { year: 2026, month: 10 },
        to: { year: 2026, month: 11 },
        embedSignatures: false,
        exportWithoutUnsigned: false,
      });
      const exportedMinutes = documents
        .flatMap((document) => document.months)
        .reduce((sum, month) => sum + month.directHours * 60, 0);

      expect(listed.signedMinutes).toBe((4 + 4 + 5 + 1) * 60);
      expect(exportedMinutes).toBeCloseTo(listed.signedMinutes, 6);
    });

    it.each([
      ["no sentence", undefined],
      ["a part of the sentence", "Ich bestätige, dass diese Stunden"],
      [
        "the sentence for deleting a Schulbegleiter",
        DELETION_CONFIRMATION_PHRASE,
      ],
    ])(
      "refuses the delete with %s and changes nothing",
      async (_what, confirmation) => {
        const { pool } = await poolWithSignedHours();
        actAs(admin);
        const before = await databaseSnapshot();

        expect(await deletePoolAction(pool.id, { confirmation })).toEqual({
          ok: false,
          error: POOL_DELETION_CONFIRMATION_MISMATCH,
        });

        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it.each([
      ["as shown", POOL_DELETION_CONFIRMATION_PHRASE],
      [
        "without umlauts, commas and capitals",
        "ich bestaetige dass diese stunden danach nicht mehr abgerechnet werden koennen",
      ],
    ])(
      "deletes it with the sentence typed %s, and keeps its hours signed but without a pool",
      async (_how, confirmation) => {
        const { pool, entry } = await poolWithSignedHours();
        actAs(admin);

        ok(await deletePoolAction(pool.id, { confirmation }));

        expect(await prisma.pool.count({ where: { id: pool.id } })).toBe(0);
        // The entry is still there and signed, but belongs to no pool and no
        // child, so no export reaches it any more.
        expect(
          await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
        ).toEqual({
          ...entry,
          poolId: null,
          updatedAt: expect.any(Date),
        });
        expect(entry).toMatchObject({
          type: EventType.WORK,
          childId: null,
          deleted: false,
          signatureKey: expect.any(String),
        });
      },
    );

    it("deletes a pool with only unsigned or deleted entries without the sentence, as before", async () => {
      const { pool, assistant } = await poolFixture();
      const unsigned = await createEntry({
        userId: assistant.id,
        poolId: pool.id,
      });
      const withdrawn = await signedEntry({
        userId: assistant.id,
        poolId: pool.id,
        date: "2026-11-03",
        deleted: true,
      });
      actAs(admin);

      ok(await deletePoolAction(pool.id));

      expect(await prisma.pool.count({ where: { id: pool.id } })).toBe(0);
      expect(
        await prisma.event.findMany({
          where: { id: { in: [unsigned.id, withdrawn.id] } },
          select: { poolId: true },
        }),
      ).toEqual([{ poolId: null }, { poolId: null }]);
    });

    it("refuses to delete a pool that does not exist", async () => {
      actAs(admin);

      expect(
        await deletePoolAction("no-such-pool", {
          confirmation: POOL_DELETION_CONFIRMATION_PHRASE,
        }),
      ).toEqual({ ok: false, error: "Pool nicht gefunden." });
    });
  });

  // M5, decided 2026-12-18: warn (#425). One pool per member, so joining a
  // pool takes the child out of its old pool, and the server keeps doing so.
  // The forms name them, and the pool they leave, before saving: the detail
  // sheet asks first, the wizard names them in its summary
  // (pools-table.test.tsx). The same goes for Schulbegleiter.
  it("replaces a pool's children and moves a child out of its other pool (#425)", async () => {
    const [stays, leaves, joins, moves] = await Promise.all(
      [1, 2, 3, 4].map(() => createChild()),
    );
    const pool = await createPool({ childIds: [stays.id, leaves.id] });
    const otherPool = await createPool({ childIds: [moves.id] });
    actAs(admin);

    ok(
      await setPoolChildrenAction({
        poolId: pool.id,
        childIds: [stays.id, joins.id, moves.id],
      }),
    );

    const poolOf = async (id: string) =>
      (await prisma.child.findUniqueOrThrow({ where: { id } })).poolId;
    expect(await poolOf(stays.id)).toBe(pool.id);
    expect(await poolOf(joins.id)).toBe(pool.id);
    expect(await poolOf(moves.id)).toBe(pool.id);
    expect(await poolOf(leaves.id)).toBe(null);
    expect(await prisma.child.count({ where: { poolId: otherPool.id } })).toBe(
      0,
    );
  });

  it("moves a Schulbegleiter out of their other pool, which keeps its other Schulbegleiter (#425)", async () => {
    const [stays, moves, staysThere] = await Promise.all(
      [1, 2, 3].map(async () => (await createSchoolAssistant()).profile),
    );
    const pool = await createPool({ profileIds: [stays.id] });
    const otherPool = await createPool({
      profileIds: [moves.id, staysThere.id],
    });
    actAs(admin);

    ok(
      await setPoolAssistantsAction({
        poolId: pool.id,
        profileIds: [stays.id, moves.id],
      }),
    );

    const membersOf = async (poolId: string) =>
      (
        await prisma.schoolAssistantProfile.findMany({
          where: { poolId },
          select: { id: true },
        })
      )
        .map((p) => p.id)
        .sort();
    expect(await membersOf(pool.id)).toEqual([stays.id, moves.id].sort());
    expect(await membersOf(otherPool.id)).toEqual([staysThere.id]);
  });

  it("refuses an unknown child or Schulbegleiter, also the id of the other kind, and changes nothing (#425)", async () => {
    const child = await createChild();
    const { profile } = await createSchoolAssistant();
    const pool = await createPool({
      childIds: [child.id],
      profileIds: [profile.id],
    });
    const newChild = await createChild();
    const { profile: newProfile } = await createSchoolAssistant();
    actAs(admin);
    const before = await databaseSnapshot();
    const unknownChild = {
      ok: false,
      error:
        "Ein ausgewähltes Kind wurde nicht gefunden. Bitte die Ansicht neu laden.",
    };
    const unknownAssistant = {
      ok: false,
      error:
        "Ein ausgewählter Schulbegleiter wurde nicht gefunden. Bitte die Ansicht neu laden.",
    };

    // One unknown id among known ones is enough.
    expect(
      await setPoolChildrenAction({
        poolId: pool.id,
        childIds: [newChild.id, "no-such-child"],
      }),
    ).toEqual(unknownChild);
    expect(
      await setPoolAssistantsAction({
        poolId: pool.id,
        profileIds: [newProfile.id, "no-such-profile"],
      }),
    ).toEqual(unknownAssistant);
    // A Schulbegleiter is no child, and a child no Schulbegleiter.
    expect(
      await setPoolChildrenAction({
        poolId: pool.id,
        childIds: [newProfile.id],
      }),
    ).toEqual(unknownChild);
    expect(
      await setPoolAssistantsAction({
        poolId: pool.id,
        profileIds: [newChild.id],
      }),
    ).toEqual(unknownAssistant);

    expect(await databaseSnapshot()).toEqual(before);
  });

  it("replaces a pool's Schulbegleiter, and an empty list removes them all", async () => {
    const [stays, leaves, joins] = await Promise.all(
      [1, 2, 3].map(async () => (await createSchoolAssistant()).profile),
    );
    const pool = await createPool({ profileIds: [stays.id, leaves.id] });
    actAs(admin);
    const membersOf = async () =>
      (
        await prisma.schoolAssistantProfile.findMany({
          where: { poolId: pool.id },
          select: { id: true },
        })
      )
        .map((p) => p.id)
        .sort();

    ok(
      await setPoolAssistantsAction({
        poolId: pool.id,
        profileIds: [stays.id, joins.id],
      }),
    );
    expect(await membersOf()).toEqual([stays.id, joins.id].sort());

    ok(await setPoolAssistantsAction({ poolId: pool.id, profileIds: [] }));
    expect(await membersOf()).toEqual([]);
    expect(await prisma.schoolAssistantProfile.count()).toBe(3);
  });

  it("refuses member changes for an unknown pool or without a pool id, and changes nothing", async () => {
    const child = await createChild();
    const { profile } = await createSchoolAssistant();
    actAs(admin);
    const before = await databaseSnapshot();

    expect(
      await setPoolChildrenAction({
        poolId: "no-such-pool",
        childIds: [child.id],
      }),
    ).toEqual({ ok: false, error: "Pool nicht gefunden." });
    expect(
      await setPoolAssistantsAction({
        poolId: "no-such-pool",
        profileIds: [profile.id],
      }),
    ).toEqual({ ok: false, error: "Pool nicht gefunden." });
    expect(
      await setPoolChildrenAction({ poolId: "", childIds: [child.id] }),
    ).toMatchObject({ ok: false });
    expect(
      await setPoolAssistantsAction({ poolId: "", profileIds: [profile.id] }),
    ).toMatchObject({ ok: false });

    expect(await databaseSnapshot()).toEqual(before);
  });

  // M5, decided 2026-12-18: warn (#425). A child of another school may join
  // the pool; the server accepts it, and the form warns about the other
  // school (pools-table.test.tsx).
  it("accepts a child of another school (#425)", async () => {
    const { pool } = await poolFixture();
    const elsewhere = await createChild({
      schoolId: (await createSchool()).id,
    });
    actAs(admin);

    ok(
      await setPoolChildrenAction({
        poolId: pool.id,
        childIds: [elsewhere.id],
      }),
    );

    const members = await prisma.child.findMany({
      where: { poolId: pool.id },
    });
    expect(members.map((c) => c.id)).toEqual([elsewhere.id]);
    expect(members[0].schoolId).not.toBe(pool.schoolId);
  });

  // #417: an admin creates a pool for a school that another admin has just
  // deleted. The create says "Schule nicht gefunden." instead of failing on
  // the pool's foreign key (P2003). The same for a cost bearer.
  it("tells the admin that the school of a new pool was just deleted (#417)", async () => {
    const school = await createSchool();
    const costBearer = await createCostBearer();
    await prisma.school.delete({ where: { id: school.id } });
    actAs(admin);

    expect(
      await createPoolAction({
        name: "Pool Süd",
        schoolId: school.id,
        kostentraegerId: costBearer.id,
      }),
    ).toEqual({ ok: false, error: "Schule nicht gefunden." });
    expect(await prisma.pool.count()).toBe(0);
  });

  it("tells the admin that the cost bearer of a new pool was just deleted (#417)", async () => {
    const school = await createSchool();
    const costBearer = await createCostBearer();
    await prisma.kostentraeger.delete({ where: { id: costBearer.id } });
    actAs(admin);

    expect(
      await createPoolAction({
        name: "Pool Süd",
        schoolId: school.id,
        kostentraegerId: costBearer.id,
      }),
    ).toEqual({ ok: false, error: "Kostenträger nicht gefunden." });
    expect(await prisma.pool.count()).toBe(0);
  });

  // #417: a new pool locks its school and cost bearer before it is saved.
  // Here another admin is deleting the school or cost bearer at this moment
  // (holding its row). The create waits, then finds it gone and says so,
  // instead of failing on the pool's foreign key.
  it.each([
    ["school", "school", "Schule nicht gefunden."],
    ["cost bearer", "kostentraeger", "Kostenträger nicht gefunden."],
  ] as const)(
    "waits for its %s being deleted at that moment, then refuses the new pool (#417)",
    async (_, table, message) => {
      const school = await createSchool();
      const costBearer = await createCostBearer();
      actAs(admin);

      const { outcome, result } = await whileHeld(
        (tx) =>
          table === "school"
            ? tx.school.delete({ where: { id: school.id } })
            : tx.kostentraeger.delete({ where: { id: costBearer.id } }),
        () =>
          createPoolAction({
            name: "Pool Süd",
            schoolId: school.id,
            kostentraegerId: costBearer.id,
          }),
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error: message });
      expect(await prisma.pool.count()).toBe(0);
    },
  );

  // #417: the same when a pool is moved to a school or cost bearer that was
  // deleted meanwhile; the pool stays as it was.
  it.each<[string, () => Promise<UpdatePoolInput>, string]>([
    [
      "school",
      async () => {
        const { id } = await createSchool();
        await prisma.school.delete({ where: { id } });
        return { schoolId: id };
      },
      "Schule nicht gefunden.",
    ],
    [
      "cost bearer",
      async () => {
        const { id } = await createCostBearer();
        await prisma.kostentraeger.delete({ where: { id } });
        return { kostentraegerId: id };
      },
      "Kostenträger nicht gefunden.",
    ],
  ])(
    "tells the admin that the new %s of a pool was just deleted, and changes nothing (#417)",
    async (_, deleted, message) => {
      const { pool } = await poolFixture();
      const change = await deleted();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await updatePoolAction(pool.id, { name: "Pool Ost", ...change }),
      ).toEqual({ ok: false, error: message });
      expect(await databaseSnapshot()).toEqual(before);
    },
  );

  // AU1 (#81): pools and pool membership write no audit record today. The
  // tests for it come with #81.
});
