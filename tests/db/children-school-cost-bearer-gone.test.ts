import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma, type Db } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  createChildAction,
  updateChildAction,
} from "@/features/children/actions";
import type { CreateChildInput } from "@/features/children/schemas";
import { actAs, type TestUser } from "../session";
import {
  createChild,
  createCostBearer,
  createSchool,
  createUser,
  databaseSnapshot,
  describeDb,
  resetDatabase,
  whileHeld,
} from "./helpers";

// #589: an admin saves a child (the wizard "Neues Kind anlegen", or the
// "Allgemeines" tab) with a school or cost bearer that another admin deleted
// meanwhile, or deletes at that moment; or changes a child that is being
// deleted. Before, the save failed on the database's foreign key, and the
// admin read the app's generic error. Now it answers with a message and
// saves nothing, as a pool does (#417, pools.test.ts).
//
// Each case runs twice: deleted before the save, and deleted at the same
// moment (the deletion holds its locks until the save waits for them, and
// then commits). A check that reads without waiting would still see the row
// in the second case, and the write would fail on the foreign key.

const SCHOOL_GONE = "Schule nicht gefunden.";
const COST_BEARER_GONE = "Kostenträger nicht gefunden.";
const CHILD_GONE = "Kind nicht gefunden.";

/** A school and a cost bearer to pick, and a child with neither. */
async function saveFixture() {
  const school = await createSchool();
  const costBearer = await createCostBearer();
  const child = await createChild({ firstName: "Ben" });
  return { school, costBearer, child };
}

type SaveFixture = Awaited<ReturnType<typeof saveFixture>>;

const newChild = (f: SaveFixture) =>
  ({
    firstName: "Lena",
    lastName: "Muster",
    schoolId: f.school.id,
    kostentraegerId: f.costBearer.id,
  }) as CreateChildInput;

const removeSchool = (f: SaveFixture, db: Db) =>
  db.school.delete({ where: { id: f.school.id } });
const removeCostBearer = (f: SaveFixture, db: Db) =>
  db.kostentraeger.delete({ where: { id: f.costBearer.id } });

const GONE: {
  what: string;
  remove: (f: SaveFixture, db: Db) => Promise<unknown>;
  call: (f: SaveFixture) => Promise<ActionResult<unknown>>;
  error: string;
}[] = [
  {
    what: "a new child at a school that is gone",
    remove: removeSchool,
    call: (f) => createChildAction(newChild(f)),
    error: SCHOOL_GONE,
  },
  {
    what: "a new child with a cost bearer that is gone",
    remove: removeCostBearer,
    call: (f) => createChildAction(newChild(f)),
    error: COST_BEARER_GONE,
  },
  {
    what: "moving a child to a school that is gone",
    remove: removeSchool,
    call: (f) => updateChildAction(f.child.id, { schoolId: f.school.id }),
    error: SCHOOL_GONE,
  },
  {
    what: "giving a child a cost bearer that is gone",
    remove: removeCostBearer,
    call: (f) =>
      updateChildAction(f.child.id, { kostentraegerId: f.costBearer.id }),
    error: COST_BEARER_GONE,
  },
  {
    what: "changing a child that is gone",
    remove: (f, db) => db.child.delete({ where: { id: f.child.id } }),
    call: (f) => updateChildAction(f.child.id, { firstName: "Benno" }),
    error: CHILD_GONE,
  },
];

/** Every child as stored, with its name, school and cost bearer. */
function storedChildren() {
  return prisma.child.findMany({
    select: {
      id: true,
      firstName: true,
      schoolId: true,
      kostentraegerId: true,
    },
    orderBy: { id: "asc" },
  });
}

describeDb("children: a school or cost bearer deleted elsewhere (#589)", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    actAs(null);
  });

  describe("deleted before", () => {
    it.each(GONE)(
      "answers $what with a message, and saves nothing",
      async ({ remove, call, error }) => {
        const f = await saveFixture();
        await remove(f, prisma);
        actAs(admin);
        const before = await databaseSnapshot();

        expect(await call(f)).toEqual({ ok: false, error });

        expect(await databaseSnapshot()).toEqual(before);
      },
    );
  });

  describe("deleted at the same moment", () => {
    it.each(GONE)(
      "answers $what with a message, once the deletion is done",
      async ({ remove, call, error }) => {
        const f = await saveFixture();
        actAs(admin);
        const children = await storedChildren();

        const { outcome, result } = await whileHeld(
          (tx) => remove(f, tx),
          () => call(f),
        );

        expect(outcome).toBe("waiting");
        expect(result).toEqual({ ok: false, error });
        // No new child, and the child is as it was, unless it was the one
        // deleted.
        expect(await storedChildren()).toEqual(
          error === CHILD_GONE
            ? children.filter((child) => child.id !== f.child.id)
            : children,
        );
      },
    );
  });

  // The save locks the child's row first, then the school (ARCHITECTURE.md):
  // the order of the rest of the app, where the school and cost bearer come
  // after the pool or child that names them.
  it("locks the child before the school", async () => {
    const f = await saveFixture();
    actAs(admin);
    let childFree: boolean | undefined;

    const { outcome, result } = await whileHeld(
      (tx) =>
        tx.$queryRaw`SELECT id FROM school WHERE id = ${f.school.id} FOR UPDATE`,
      () => updateChildAction(f.child.id, { schoolId: f.school.id }),
      {
        whileWaiting: async () => {
          childFree = await prisma
            .$transaction(
              (tx) =>
                tx.$queryRaw`SELECT id FROM child WHERE id = ${f.child.id} FOR UPDATE NOWAIT`,
            )
            .then(
              () => true,
              (e: Error) => {
                if (/could not be acquired immediately/.test(e.message)) {
                  return false;
                }
                throw e;
              },
            );
        },
      },
    );

    expect(outcome).toBe("waiting");
    expect(childFree).toBe(false);
    expect(result).toEqual({ ok: true, data: { success: true } });
  });
});
