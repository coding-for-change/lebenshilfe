import { beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  createWorkshopAction,
  deleteWorkshopAction,
  updateWorkshopAction,
} from "@/features/workshops/actions";
import { WorkshopsFacade } from "@/features/workshops/facade";
import type {
  UpdateWorkshopInput,
  WorkshopInput,
} from "@/features/workshops/schemas";
import { actAs, type TestUser } from "../session";
import {
  createSchoolAssistant,
  createUser,
  createWorkshop,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// Workshops (L13): the catalogue of trainings a Schulbegleiter can attend.
// Who attended which workshop, and when, is saved with the Schulbegleiter's
// profile (L10). The catalogue itself holds no personal data, so it writes
// no audit records.

const STILL_ATTENDED =
  "Workshop kann nicht gelöscht werden, da Teilnahmen existieren.";

/** A workshop someone attended, and one nobody has attended yet. */
async function workshopsFixture() {
  const firstAid = await createWorkshop({
    name: "Erste Hilfe",
    description: "Grundkurs für den Schulalltag",
  });
  const autism = await createWorkshop({ name: "Autismus im Unterricht" });
  const { profile } = await createSchoolAssistant();
  await prisma.workshopAttendance.create({
    data: {
      workshopId: firstAid.id,
      profileId: profile.id,
      attendedOn: dateOnly("2026-09-14"),
    },
  });
  return { firstAid, autism, profile };
}

type WorkshopsFixture = Awaited<ReturnType<typeof workshopsFixture>>;

const WORKSHOP_ACTIONS: {
  name: string;
  call: (f: WorkshopsFixture) => Promise<ActionResult<unknown>>;
  outcome: (f: WorkshopsFixture) => Promise<void>;
  routes: string[];
}[] = [
  {
    name: "createWorkshopAction",
    call: () => createWorkshopAction({ name: "Gebärdensprache" }),
    outcome: async () => {
      expect(
        await prisma.workshop.count({ where: { name: "Gebärdensprache" } }),
      ).toBe(1);
    },
    // The Schulbegleiter editor offers the catalogue to choose from.
    routes: ["/admin/workshops", "/admin/school-assistants"],
  },
  {
    name: "updateWorkshopAction",
    call: (f) => updateWorkshopAction(f.autism.id, { name: "Autismus" }),
    outcome: async (f) => {
      const workshop = await prisma.workshop.findUniqueOrThrow({
        where: { id: f.autism.id },
      });
      expect(workshop.name).toBe("Autismus");
    },
    routes: ["/admin/workshops", "/admin/school-assistants"],
  },
  {
    name: "deleteWorkshopAction",
    call: (f) => deleteWorkshopAction(f.autism.id),
    outcome: async (f) => {
      expect(
        await prisma.workshop.findUnique({ where: { id: f.autism.id } }),
      ).toBe(null);
    },
    // Today a delete refreshes only the workshop list, not the Schulbegleiter
    // editor that create and change also refresh.
    routes: ["/admin/workshops"],
  },
];

describeDb("workshops", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
  });

  describe.each(WORKSHOP_ACTIONS)("$name", ({ call, outcome, routes }) => {
    it.each([Role.ADMIN, Role.OWNER])("succeeds for %s", async (role) => {
      const f = await workshopsFixture();
      actAs(await createUser(role));

      expect(ok(await call(f))).toEqual({ success: true });

      await outcome(f);
      expect(vi.mocked(revalidatePath).mock.calls).toEqual(
        routes.map((route) => [route]),
      );
    });

    it.each([
      ["a Schulbegleiter", "not an admin"],
      ["an anonymous caller", "not signed in"],
    ])("refuses %s and changes nothing", async (caller, why) => {
      const f = await workshopsFixture();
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

  describe("creating a workshop", () => {
    it.each<[string, WorkshopInput, string | null]>([
      [
        "a description with spaces around it, trimmed",
        { name: "Erste Hilfe", description: "  Grundkurs  " },
        "Grundkurs",
      ],
      [
        "a blank description as none",
        { name: "Erste Hilfe", description: "   " },
        null,
      ],
      [
        "no description as none",
        { name: "Erste Hilfe", description: null },
        null,
      ],
      ["a missing description as none", { name: "Erste Hilfe" }, null],
    ])(
      "stores %s, with the name trimmed",
      async (_what, input, description) => {
        actAs(admin);

        ok(await createWorkshopAction({ ...input, name: `  ${input.name} ` }));

        const rows = await prisma.workshop.findMany();
        expect(rows.map((w) => [w.name, w.description])).toEqual([
          ["Erste Hilfe", description],
        ]);
      },
    );

    it("stores a 2,000-character description in full", async () => {
      actAs(admin);
      const description = "Ü".repeat(2000);

      ok(await createWorkshopAction({ name: "Erste Hilfe", description }));

      const [workshop] = await prisma.workshop.findMany();
      expect(workshop.description).toBe(description);
    });

    it.each<[string, WorkshopInput, string]>([
      ["a blank name", { name: "   " }, "Name fehlt."],
      [
        "a 2,001-character description",
        { name: "Erste Hilfe", description: "x".repeat(2001) },
        "Beschreibung ist zu lang.",
      ],
    ])("refuses %s and stores nothing", async (_what, input, error) => {
      actAs(admin);

      expect(await createWorkshopAction(input)).toEqual({ ok: false, error });

      expect(await prisma.workshop.count()).toBe(0);
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    // The column holds 191 characters (#401).
    it("refuses a name longer than 191 characters and stores nothing", async () => {
      actAs(admin);

      const result = await createWorkshopAction({ name: "W".repeat(192) });

      expect(result).toEqual({
        ok: false,
        error: "Der Name ist zu lang (höchstens 191 Zeichen).",
      });
      expect(await prisma.workshop.count()).toBe(0);
    });
  });

  describe("changing a workshop", () => {
    /** The workshop's name and description after the change. */
    async function afterChange(patch: UpdateWorkshopInput) {
      const f = await workshopsFixture();
      actAs(admin);
      ok(await updateWorkshopAction(f.firstAid.id, patch));
      const workshop = await prisma.workshop.findUniqueOrThrow({
        where: { id: f.firstAid.id },
      });
      return [workshop.name, workshop.description];
    }

    it.each<[string, UpdateWorkshopInput, (string | null)[]]>([
      [
        "only the name, and keeps the description",
        { name: " Erste Hilfe am Kind " },
        ["Erste Hilfe am Kind", "Grundkurs für den Schulalltag"],
      ],
      [
        "only the description, and keeps the name",
        { description: " Aufbaukurs " },
        ["Erste Hilfe", "Aufbaukurs"],
      ],
      [
        "a blank description to none",
        { description: "  " },
        ["Erste Hilfe", null],
      ],
      [
        "a removed description to none",
        { description: null },
        ["Erste Hilfe", null],
      ],
    ])("changes %s", async (_what, patch, expected) => {
      expect(await afterChange(patch)).toEqual(expected);
    });

    it("writes nothing for an empty change", async () => {
      const f = await workshopsFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      ok(await updateWorkshopAction(f.firstAid.id, {}));

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("leaves the other workshops and the attendances alone", async () => {
      const f = await workshopsFixture();
      actAs(admin);

      ok(await updateWorkshopAction(f.firstAid.id, { name: "Erste Hilfe II" }));

      expect(
        await prisma.workshop.findUniqueOrThrow({ where: { id: f.autism.id } }),
      ).toEqual(f.autism);
      const attendances = await prisma.workshopAttendance.findMany();
      expect(
        attendances.map((a) => [a.workshopId, a.profileId, a.attendedOn]),
      ).toEqual([[f.firstAid.id, f.profile.id, dateOnly("2026-09-14")]]);
    });

    it.each<[string, UpdateWorkshopInput, string]>([
      ["a blank name", { name: " " }, "Name fehlt."],
      [
        "a 2,001-character description",
        { description: "x".repeat(2001) },
        "Beschreibung ist zu lang.",
      ],
    ])("refuses %s and keeps the workshop", async (_what, patch, error) => {
      const f = await workshopsFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(await updateWorkshopAction(f.firstAid.id, patch)).toEqual({
        ok: false,
        error,
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("says so when the workshop no longer exists", async () => {
      const f = await workshopsFixture();
      await prisma.workshop.delete({ where: { id: f.autism.id } });
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await updateWorkshopAction(f.autism.id, { name: "Autismus" }),
      ).toEqual({ ok: false, error: "Workshop nicht gefunden." });

      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  describe("deleting a workshop", () => {
    it("deletes a workshop nobody attended, and only that one", async () => {
      const f = await workshopsFixture();
      actAs(admin);

      ok(await deleteWorkshopAction(f.autism.id));

      const left = await prisma.workshop.findMany();
      expect(left.map((w) => w.id)).toEqual([f.firstAid.id]);
      expect(await prisma.workshopAttendance.count()).toBe(1);
    });

    it("refuses while someone has attended it, and keeps the attendance", async () => {
      const f = await workshopsFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(await deleteWorkshopAction(f.firstAid.id)).toEqual({
        ok: false,
        error: STILL_ATTENDED,
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    // Another admin, or the same admin in another tab, deleted it while this
    // page was open (#449).
    it("says so when the workshop was deleted meanwhile, and changes nothing", async () => {
      const f = await workshopsFixture();
      await prisma.workshop.delete({ where: { id: f.autism.id } });
      actAs(admin);
      const before = await databaseSnapshot();

      expect(await deleteWorkshopAction(f.autism.id)).toEqual({
        ok: false,
        error: "Workshop nicht gefunden.",
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    // The database itself refuses, whichever way a delete comes (#445): an
    // attendance is never deleted together with its workshop.
    it("is refused by the database too while someone has attended it", async () => {
      const f = await workshopsFixture();
      const before = await databaseSnapshot();

      await expect(
        prisma.workshop.delete({ where: { id: f.firstAid.id } }),
      ).rejects.toMatchObject({ code: "P2003" });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("deletes it once its last attendance is gone", async () => {
      const f = await workshopsFixture();
      // The Schulbegleiter's attendance is removed (in the profile editor).
      await prisma.workshopAttendance.deleteMany({
        where: { profileId: f.profile.id },
      });
      actAs(admin);

      ok(await deleteWorkshopAction(f.firstAid.id));

      expect(
        await prisma.workshop.findUnique({ where: { id: f.firstAid.id } }),
      ).toBe(null);
    });
  });

  it("lists the newest workshop first, and reads one by id", async () => {
    const older = await createWorkshop({
      name: "Erste Hilfe",
      createdAt: new Date("2026-09-01T08:00:00.000Z"),
    });
    const newer = await createWorkshop({
      name: "Autismus im Unterricht",
      createdAt: new Date("2026-11-20T08:00:00.000Z"),
    });

    const list = await WorkshopsFacade.list();

    expect(list.map((w) => w.id)).toEqual([newer.id, older.id]);
    expect(await WorkshopsFacade.getById(older.id)).toEqual(older);
    expect(await WorkshopsFacade.getById("no-such-workshop")).toBe(null);
  });
});
