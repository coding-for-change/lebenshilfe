import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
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
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
} from "./helpers";

// Cost bearers (Kostenträger, L6): who pays for a child's or a pool's service.
// Only "create" is reachable from the UI; the update and delete actions have
// no caller but can be called by request.

/** Everything a cost-bearer action can touch, to check that a refusal changed nothing. */
async function snapshot() {
  return {
    costBearers: await prisma.kostentraeger.findMany({
      orderBy: { id: "asc" },
    }),
    children: await prisma.child.findMany({
      select: { id: true, kostentraegerId: true },
      orderBy: { id: "asc" },
    }),
    pools: await prisma.pool.findMany({ orderBy: { id: "asc" } }),
  };
}

/** A cost bearer with a child. */
async function costBearerFixture() {
  const costBearer = await createCostBearer({
    name: "Kostenträger Nord",
    email: "nord@example.test",
    address: "Musterweg 1, 12345 Musterstadt",
  });
  const child = await createChild({ kostentraegerId: costBearer.id });
  return { costBearer, child };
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
    name: "deleteCostBearerAction",
    call: (f) => deleteCostBearerAction(f.costBearer.id),
    outcome: async (f) => {
      expect(
        await prisma.kostentraeger.findUnique({
          where: { id: f.costBearer.id },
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
      const before = await snapshot();

      await expect(call(f)).rejects.toThrow(why);

      expect(await snapshot()).toEqual(before);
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

  // Current behaviour: update takes the full record, so a field it does not
  // send is cleared, not kept. Today no form calls this action.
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
    const before = await snapshot();

    expect(
      await updateCostBearerAction("no-such-cost-bearer", { name: "X" }),
    ).toEqual({ ok: false, error: "Kostenträger nicht gefunden." });
    expect(
      await updateCostBearerAction(costBearer.id, {
        name: "Kostenträger Nord",
        email: "keine-adresse",
      }),
    ).toEqual({ ok: false, error: "Ungültige E-Mail-Adresse." });

    expect(await snapshot()).toEqual(before);
  });

  // M3, current behaviour. The children stay, with no cost bearer, and
  // nothing records which one they had. There is no confirmation and no
  // audit record; whether the delete should be refused while children use the
  // cost bearer is not decided yet.
  it("silently removes the cost bearer from its children, who keep their entries (M3)", async () => {
    const { costBearer, child } = await costBearerFixture();
    const sibling = await createChild({ kostentraegerId: costBearer.id });
    const { user } = await createSchoolAssistant();
    const entry = await signedEntry({ userId: user.id, childId: child.id });
    actAs(admin);

    ok(await deleteCostBearerAction(costBearer.id));

    const children = await prisma.child.findMany({
      where: { id: { in: [child.id, sibling.id] } },
    });
    expect(children.map((c) => c.kostentraegerId)).toEqual([null, null]);
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }),
    ).toMatchObject({ childId: child.id, deleted: false });
  });

  // M2: the pool's kostentraegerId is ON DELETE RESTRICT, so the database
  // refuses the delete. Today the facade does not catch that error, so the
  // action throws and the admin sees only the generic error.
  it("keeps a cost bearer that a pool still uses, with its pool and children (M2)", async () => {
    const { costBearer } = await costBearerFixture();
    await createPool({ kostentraegerId: costBearer.id });
    actAs(admin);
    const before = await snapshot();

    await deleteCostBearerAction(costBearer.id).catch(() => undefined);

    expect(await snapshot()).toEqual(before);
  });

  // Known bug M2: deleting a cost bearer that a pool still uses throws a database error instead of a user message. Remove .fails when fixed.
  it.fails(
    "tells the admin that a pool still uses the cost bearer (M2)",
    async () => {
      const { costBearer } = await costBearerFixture();
      await createPool({ kostentraegerId: costBearer.id });
      actAs(admin);

      expect(await deleteCostBearerAction(costBearer.id)).toEqual({
        ok: false,
        error: expect.stringContaining("Pool"),
      });
    },
  );

  // AU1: cost bearers write no audit record today.
  it.todo("records who deleted a cost bearer and which children lost it");
});
