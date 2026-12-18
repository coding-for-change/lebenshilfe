import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  createPoolAction,
  deletePoolAction,
  setPoolAssistantsAction,
  setPoolChildrenAction,
  updatePoolAction,
} from "@/features/pools/actions";
import { PoolsFacade } from "@/features/pools/facade";
import type { CreatePoolInput } from "@/features/pools/schemas";
import { serializePool } from "@/features/pools/serialize";
import { generatePoolExportAction } from "@/features/kostentraeger-export/actions";
import { actAs, type TestUser } from "../session";
import {
  createChild,
  createCostBearer,
  createPool,
  createSchool,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
} from "./helpers";

// Pools (L6): admins group the children and Schulbegleiter of one school into
// a pool that is billed to one cost bearer. Schulbegleiter book pool work
// (an entry with a pool and no child), and the pool export bills it.

const NOVEMBER = { year: 2026, month: 11 };

/** Everything a pool action can touch, to check that a refusal changed nothing. */
async function snapshot() {
  return {
    pools: await prisma.pool.findMany({ orderBy: { id: "asc" } }),
    children: await prisma.child.findMany({
      select: { id: true, poolId: true },
      orderBy: { id: "asc" },
    }),
    profiles: await prisma.schoolAssistantProfile.findMany({
      select: { id: true, poolId: true },
      orderBy: { id: "asc" },
    }),
    entries: await prisma.event.findMany({
      select: { id: true, poolId: true },
      orderBy: { id: "asc" },
    }),
  };
}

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

/** The pool export of November, one file per Schulbegleiter. */
function novemberPoolExport(poolId: string) {
  return generatePoolExportAction({
    poolId,
    format: "csv",
    scope: "per-assistant",
    from: NOVEMBER,
    to: NOVEMBER,
    embedSignatures: false,
    exportWithoutUnsigned: false,
  });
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
      const before = await snapshot();

      await expect(call(f)).rejects.toThrow(why);

      expect(await snapshot()).toEqual(before);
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
    const before = await snapshot();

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

    expect(await snapshot()).toEqual(before);
  });

  // M4, current behaviour. Undecided whether past entries should keep the
  // school and cost bearer they were booked under: an entry stores only its
  // pool, so a pool update re-labels all of its history.
  it("moves the pool's past entries to the new school and cost bearer as well (M4)", async () => {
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

    // The November entry now belongs to the new school and cost bearer; no
    // row keeps the ones it was booked under.
    const after = await prisma.event.findUniqueOrThrow({
      where: { id: entry.id },
      include: { pool: true },
    });
    expect(after.pool).toMatchObject({
      schoolId: newSchool.id,
      kostentraegerId: newCostBearer.id,
    });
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

  // M1, current behaviour. The delete dialog (pool-row-actions.tsx) promises
  // "Bereits erfasste Einsätze bleiben erhalten." The rows do stay, but pool
  // work has no child, so once the pool is gone nothing can bill it. Whether a
  // pool with recorded hours may be deleted at all is not decided yet.
  it("keeps a deleted pool's signed hours, but with no pool and no child, so no export bills them (M1)", async () => {
    const { pool, assistant, profile } = await poolFixture();
    await prisma.schoolAssistantProfile.update({
      where: { id: profile.id },
      data: { poolId: pool.id },
    });
    const entry = await signedEntry({ userId: assistant.id, poolId: pool.id });
    actAs(admin);
    // Before the delete, the pool export bills the hours.
    expect(ok(await novemberPoolExport(pool.id)).files).toHaveLength(1);

    ok(await deletePoolAction(pool.id));

    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
    ).toMatchObject({
      deleted: false,
      signatureKey: entry.signatureKey,
      poolId: null,
      childId: null,
    });
    expect(await novemberPoolExport(pool.id)).toEqual({
      ok: false,
      error: "Pool nicht gefunden.",
    });
  });

  // M5, current behaviour: one pool per member, so joining a pool silently
  // takes the child out of its old pool. The form does not say so.
  it("replaces a pool's children and silently moves a child out of its other pool (M5)", async () => {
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
    const before = await snapshot();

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

    expect(await snapshot()).toEqual(before);
  });

  // M5, current behaviour: the server takes any child id. An unknown id (for
  // example a child deleted in another tab) is dropped without a word, and a
  // child of another school joins; only the form warns about the school.
  it("ignores unknown child ids and accepts a child of another school (M5)", async () => {
    const { pool } = await poolFixture();
    const elsewhere = await createChild({
      schoolId: (await createSchool()).id,
    });
    actAs(admin);

    ok(
      await setPoolChildrenAction({
        poolId: pool.id,
        childIds: [elsewhere.id, "no-such-child"],
      }),
    );

    const members = await prisma.child.findMany({
      where: { poolId: pool.id },
    });
    expect(members.map((c) => c.id)).toEqual([elsewhere.id]);
    expect(members[0].schoolId).not.toBe(pool.schoolId);
  });

  // AU1: pools and pool membership write no audit record today.
  it.todo("records who changed a pool's members, and when");
  it.todo("records who deleted a pool, and when");
});
