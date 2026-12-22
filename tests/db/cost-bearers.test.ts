import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/client";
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
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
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
    // bearer that children still use is to be refused (M3, #417).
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

  // M2 (#417): the pool's kostentraegerId is ON DELETE RESTRICT, so the
  // database refuses the delete. Today the facade does not catch that error,
  // so the action throws and the admin sees only the generic error. No child
  // uses this cost bearer, so only the pool keeps it (a cost bearer that
  // children use is to be refused as well, M3, #417).
  it("keeps a cost bearer that a pool still uses, and its pool (#417)", async () => {
    const costBearer = await createCostBearer();
    await createPool({ kostentraegerId: costBearer.id });
    actAs(admin);
    const before = await databaseSnapshot();

    await deleteCostBearerAction(costBearer.id).catch(() => undefined);

    expect(await databaseSnapshot()).toEqual(before);
  });

  // AU1 (#81): cost bearers write no audit record today. The tests for it
  // come with #81.
});
