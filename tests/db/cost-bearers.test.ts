import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role, type Prisma } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  createCostBearerAction,
  deleteCostBearerAction,
  updateCostBearerAction,
} from "@/features/cost-bearers/actions";
import { CostBearersFacade } from "@/features/cost-bearers/facade";
import type { CostBearerInput } from "@/features/cost-bearers/schemas";
import { actAs, type TestUser } from "../session";
import {
  createChild,
  createCostBearer,
  createPool,
  createSchool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  whileHeld,
} from "./helpers";

// Cost bearers (Kostenträger, L6): who pays for a child's or a pool's service.
// Only "create" is reachable from the UI; the update and delete actions have
// no caller but can be called by request.

/** A cost bearer with a child, and one that no child and no pool uses. */
async function costBearerFixture() {
  const costBearer = await createCostBearer({
    name: "Kostenträger Nord",
    email: "nord@example.test",
    address: "Musterweg 1, 12345 Musterstadt",
  });
  const child = await createChild({ kostentraegerId: costBearer.id });
  const unused = await createCostBearer({ name: "Kostenträger Mitte" });
  return { costBearer, child, unused };
}

type CostBearerFixture = Awaited<ReturnType<typeof costBearerFixture>>;

const COST_BEARER_ACTIONS: {
  name: string;
  call: (f: CostBearerFixture) => Promise<ActionResult<unknown>>;
  outcome: (f: CostBearerFixture) => Promise<void>;
}[] = [
  {
    name: "createCostBearerAction",
    call: () => createCostBearerAction({ name: "Kostenträger Süd" }),
    outcome: async () => {
      expect(
        await prisma.kostentraeger.count({
          where: { name: "Kostenträger Süd" },
        }),
      ).toBe(1);
    },
  },
  {
    name: "updateCostBearerAction",
    call: (f) =>
      updateCostBearerAction(f.costBearer.id, {
        name: "Kostenträger Nordost",
        email: f.costBearer.email,
        address: f.costBearer.address,
      }),
    outcome: async (f) => {
      const costBearer = await prisma.kostentraeger.findUniqueOrThrow({
        where: { id: f.costBearer.id },
      });
      expect(costBearer.name).toBe("Kostenträger Nordost");
    },
  },
  {
    // The unused cost bearer, so that this checks only who may delete. A cost
    // bearer that children still use is refused (M3, #417).
    name: "deleteCostBearerAction",
    call: (f) => deleteCostBearerAction(f.unused.id),
    outcome: async (f) => {
      expect(
        await prisma.kostentraeger.findUnique({
          where: { id: f.unused.id },
        }),
      ).toBe(null);
    },
  },
];

describeDb("cost bearers", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  describe.each(COST_BEARER_ACTIONS)("$name", ({ call, outcome }) => {
    it.each([Role.ADMIN, Role.OWNER])("succeeds for %s", async (role) => {
      const f = await costBearerFixture();
      actAs(await createUser(role));

      ok(await call(f));

      await outcome(f);
    });

    it.each([
      ["a Schulbegleiter", "not an admin"],
      ["an anonymous caller", "not signed in"],
    ])("refuses %s and changes nothing", async (caller, why) => {
      const f = await costBearerFixture();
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

  it("creates a cost bearer with a lower-case email, and empty fields become null", async () => {
    actAs(admin);

    const { costBearer } = ok(
      await createCostBearerAction({
        name: "  Kostenträger West ",
        email: " West@Example.TEST ",
        address: "Musterweg 4, 12345 Musterstadt",
      }),
    );
    expect(costBearer).toMatchObject({
      name: "Kostenträger West",
      email: "west@example.test",
      address: "Musterweg 4, 12345 Musterstadt",
    });

    const { costBearer: bare } = ok(
      await createCostBearerAction({
        name: "Kostenträger Ost",
        email: "",
        address: " ",
      }),
    );
    expect(
      await prisma.kostentraeger.findUniqueOrThrow({ where: { id: bare.id } }),
    ).toMatchObject({ email: null, address: null });
  });

  it.each<[string, CostBearerInput, string]>([
    ["a blank name", { name: " " }, "Name fehlt."],
    [
      "an invalid email",
      { name: "Kostenträger", email: "keine-adresse" },
      "Ungültige E-Mail-Adresse.",
    ],
  ])(
    "refuses to create a cost bearer with %s",
    async (_why, input, message) => {
      actAs(admin);

      expect(await createCostBearerAction(input)).toEqual({
        ok: false,
        error: message,
      });
      expect(await prisma.kostentraeger.count()).toBe(0);
    },
  );

  it("lists cost bearers by name, as the children and pools pages show them", async () => {
    const zeta = await createCostBearer({ name: "Zeta-Träger" });
    const alpha = await createCostBearer({ name: "Alpha-Träger" });

    const list = await CostBearersFacade.list();

    expect(list.map((k) => k.id)).toEqual([alpha.id, zeta.id]);
    expect((await CostBearersFacade.getById(zeta.id))?.name).toBe(
      "Zeta-Träger",
    );
    expect(await CostBearersFacade.getById("no-such-cost-bearer")).toBe(null);
  });

  // Update takes the full record, so a field it does not send is cleared,
  // not kept. No form calls this action today (only creating a cost bearer
  // is in the app), so nothing in the app can send a partial update. A
  // future edit form has to send the full record.
  it("clears the email and address when an update sends only the name", async () => {
    const { costBearer } = await costBearerFixture();
    actAs(admin);

    ok(
      await updateCostBearerAction(costBearer.id, {
        name: "Kostenträger Nordwest",
      }),
    );

    expect(
      await prisma.kostentraeger.findUniqueOrThrow({
        where: { id: costBearer.id },
      }),
    ).toMatchObject({
      name: "Kostenträger Nordwest",
      email: null,
      address: null,
    });
  });

  it("refuses an update for an unknown cost bearer or with an invalid email, and changes nothing", async () => {
    const { costBearer } = await costBearerFixture();
    actAs(admin);
    const before = await databaseSnapshot();

    expect(
      await updateCostBearerAction("no-such-cost-bearer", { name: "X" }),
    ).toEqual({ ok: false, error: "Kostenträger nicht gefunden." });
    expect(
      await updateCostBearerAction(costBearer.id, {
        name: "Kostenträger Nord",
        email: "keine-adresse",
      }),
    ).toEqual({ ok: false, error: "Ungültige E-Mail-Adresse." });

    expect(await databaseSnapshot()).toEqual(before);
  });

  // M3, decided 2026-12-18: a cost bearer that children still use cannot be
  // deleted, and the message says how many children use it, for example
  // "Dieser Kostenträger ist noch 2 Kindern zugeordnet." (#417). Otherwise
  // the children would silently drop out of its export.
  it("refuses to delete a cost bearer that children still use, says how many, and changes nothing (#417)", async () => {
    const { costBearer } = await costBearerFixture();
    await createChild({ kostentraegerId: costBearer.id });
    actAs(admin);
    const before = await databaseSnapshot();

    expect(await deleteCostBearerAction(costBearer.id)).toEqual({
      ok: false,
      error: expect.stringMatching(/\b2 Kinder/),
    });
    expect(await databaseSnapshot()).toEqual(before);
  });

  // M2 (#417): a cost bearer that a pool still uses cannot be deleted, and
  // the message names the pool. No child uses this cost bearer, so only the
  // pool rule applies (the database would refuse it too, but with a generic
  // error: the pool's kostentraegerId is ON DELETE RESTRICT).
  it("refuses to delete a cost bearer that a pool still uses, names the pool, and changes nothing (#417)", async () => {
    const costBearer = await createCostBearer();
    const pool = await createPool({
      name: "Pool Nord",
      kostentraegerId: costBearer.id,
    });
    actAs(admin);
    const before = await databaseSnapshot();

    expect(await deleteCostBearerAction(costBearer.id)).toEqual({
      ok: false,
      error: expect.stringContaining(`„${pool.name}“`),
    });
    expect(await databaseSnapshot()).toEqual(before);
  });

  it("names both, when children and pools still use the cost bearer (#417)", async () => {
    const { costBearer } = await costBearerFixture();
    await createPool({ name: "Pool Süd", kostentraegerId: costBearer.id });
    await createPool({ name: "Pool Nord", kostentraegerId: costBearer.id });
    actAs(admin);

    expect(await deleteCostBearerAction(costBearer.id)).toEqual({
      ok: false,
      error:
        "Dieser Kostenträger ist noch 1 Kind zugeordnet. Außerdem wird er noch von den Pools „Pool Nord“ und „Pool Süd“ verwendet. Bitte zuerst dem Kind einen anderen Kostenträger zuweisen und die Pools ändern oder löschen.",
    });
  });

  // #417: a cost bearer is deleted twice, for example from two out-of-date
  // pages. The second delete says "Kostenträger nicht gefunden.", as an
  // update does in the same situation. No child uses this cost bearer, so
  // the first delete goes through.
  it("tells the admin that a cost bearer deleted elsewhere is already gone (#417)", async () => {
    const costBearer = await createCostBearer();
    actAs(admin);
    ok(await deleteCostBearerAction(costBearer.id));

    expect(await deleteCostBearerAction(costBearer.id)).toEqual({
      ok: false,
      error: "Kostenträger nicht gefunden.",
    });
  });

  // #417: the delete locks the cost bearer's row before it looks at what
  // uses it. Here another admin is saving a child or a pool for the unused
  // cost bearer at this moment (its foreign-key check holds the row). The
  // delete waits for that save, then sees the child or pool and refuses. One
  // that looked first would see nothing, then delete the cost bearer once
  // the save is done: the child would drop out of its export.
  it.each<
    [
      string,
      (
        tx: Prisma.TransactionClient,
        kostentraegerId: string,
      ) => Promise<unknown>,
      string,
    ]
  >([
    [
      "a child",
      (tx, kostentraegerId) =>
        tx.child.create({
          data: { firstName: "Mia", lastName: "Muster", kostentraegerId },
        }),
      "Dieser Kostenträger ist noch 1 Kind zugeordnet.",
    ],
    [
      "a pool",
      async (tx, kostentraegerId) =>
        tx.pool.create({
          data: {
            name: "Pool Nord",
            kostentraegerId,
            schoolId: (await createSchool()).id,
          },
        }),
      "Dieser Kostenträger wird noch vom Pool „Pool Nord“ verwendet.",
    ],
  ])(
    "waits for %s saved for the cost bearer at that moment, then refuses the delete (#417)",
    async (_, save, refusal) => {
      const { unused } = await costBearerFixture();
      actAs(admin);

      const { outcome, result } = await whileHeld(
        (tx) => save(tx, unused.id),
        () => deleteCostBearerAction(unused.id),
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({
        ok: false,
        error: expect.stringContaining(refusal),
      });
      expect(
        await prisma.kostentraeger.count({ where: { id: unused.id } }),
      ).toBe(1);
    },
  );

  // AU1 (#81): cost bearers write no audit record today. The tests for it
  // come with #81.
});
