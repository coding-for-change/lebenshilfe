import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { deleteObjects } from "@/lib/storage";
import {
  createChildAction,
  deleteChildAction,
  updateChildAction,
} from "@/features/children/actions";
import { ChildrenFacade } from "@/features/children/facade";
import {
  CHILD_DELETION_CONFIRMATION_PHRASE,
  type CreateChildInput,
  type UpdateChildInput,
} from "@/features/children/schemas";
import { actAs, type TestUser } from "../session";
import {
  assign,
  createAbsence,
  createChild,
  createCostBearer,
  createPool,
  createSchedule,
  createSchool,
  createSchoolAssistant,
  createUser,
  createVertretung,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";
import { describeAdminOnly } from "./fixtures/children-admin";

// A child's record (L7): master data with the Art. 9 fields (bescheid,
// bemerkung, schweigepflichtsentbindung), approved hours, the ±15 toggles,
// school and cost bearer; deleting a child; and the readers the admin pages
// use. Only admins and the Hauptadmin may touch it.
//
// Not here:
// - What deleting a child does to its entries, the summary and the typed
//   sentence (#422): tests/db/children-delete-entries.test.ts. Here only a
//   child without entries is deleted; its plan needs the sentence too.
// - Audit records: no child action writes one yet (AU1, #81).

const BESCHEID = "Bescheid vom 01.08.2026, 25 Wochenstunden";
const BEMERKUNG = "Braucht Pausen nach jeder Stunde";

/** A child with everything an admin can set, and its Schulbegleiter. */
async function childFixture() {
  const { user: schoolAssistant, profile } = await createSchoolAssistant();
  const school = await createSchool();
  const costBearer = await createCostBearer();
  const child = await createChild({
    firstName: "Ben",
    lastName: "Beispiel",
    leosOne: true,
    bescheid: BESCHEID,
    sbIb: "SB-17",
    approvedDirectHours: 25,
    approvedIndirectHours: 2.5,
    vorviertelstunde: true,
    nachviertelstunde: true,
    ausflugSchullandheim: true,
    schweigepflichtsentbindung: true,
    bemerkung: BEMERKUNG,
    schoolId: school.id,
    kostentraegerId: costBearer.id,
  });
  await assign(child.id, profile.id, 0);
  return { schoolAssistant, profile, school, costBearer, child };
}

type ChildFixture = Awaited<ReturnType<typeof childFixture>>;

/** The stored child, with the hours as numbers. */
async function storedChild(id: string) {
  const child = await prisma.child.findUniqueOrThrow({ where: { id } });
  return {
    ...child,
    approvedDirectHours: child.approvedDirectHours?.toNumber() ?? null,
    approvedIndirectHours: child.approvedIndirectHours?.toNumber() ?? null,
  };
}

describeDb("children: master data", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    actAs(null);
  });

  describeAdminOnly<ChildFixture>(childFixture, (f) => f.schoolAssistant, [
    {
      name: "createChildAction",
      call: () =>
        createChildAction({
          firstName: "Lena",
          lastName: "Muster",
        } as CreateChildInput),
      outcome: async (_f, data) => {
        const { child } = data as { child: { id: string } };
        expect(await storedChild(child.id)).toMatchObject({
          firstName: "Lena",
          lastName: "Muster",
        });
      },
    },
    {
      name: "updateChildAction",
      call: (f) => updateChildAction(f.child.id, { lastName: "Neumann" }),
      outcome: async (f) => {
        expect((await storedChild(f.child.id)).lastName).toBe("Neumann");
      },
    },
    {
      name: "deleteChildAction",
      call: (f) =>
        deleteChildAction(f.child.id, {
          confirmation: CHILD_DELETION_CONFIRMATION_PHRASE,
        }),
      outcome: async (f) => {
        expect(
          await prisma.child.findUnique({ where: { id: f.child.id } }),
        ).toBe(null);
      },
    },
  ]);

  describe("createChildAction", () => {
    it("stores every field, the Art. 9 fields included", async () => {
      const school = await createSchool();
      const costBearer = await createCostBearer();
      actAs(admin);

      const { child } = ok(
        await createChildAction({
          firstName: "  Ben ",
          lastName: " Beispiel  ",
          leosOne: true,
          bescheid: BESCHEID,
          sbIb: "SB-17",
          approvedDirectHours: 25,
          approvedIndirectHours: 2.5,
          vorviertelstunde: true,
          nachviertelstunde: false,
          ausflugSchullandheim: true,
          schweigepflichtsentbindung: true,
          bemerkung: BEMERKUNG,
          schoolId: school.id,
          kostentraegerId: costBearer.id,
        }),
      );

      expect(await storedChild(child.id)).toMatchObject({
        firstName: "Ben",
        lastName: "Beispiel",
        leosOne: true,
        bescheid: BESCHEID,
        sbIb: "SB-17",
        approvedDirectHours: 25,
        approvedIndirectHours: 2.5,
        vorviertelstunde: true,
        nachviertelstunde: false,
        ausflugSchullandheim: true,
        schweigepflichtsentbindung: true,
        bemerkung: BEMERKUNG,
        schoolId: school.id,
        kostentraegerId: costBearer.id,
        poolId: null,
      });
    });

    it("fills what the form leaves out: no flags, no texts, no hours, no school or cost bearer", async () => {
      actAs(admin);

      const { child } = ok(
        await createChildAction({
          firstName: "Lena",
          lastName: "Muster",
          bescheid: "",
          bemerkung: "",
        } as CreateChildInput),
      );

      expect(await storedChild(child.id)).toMatchObject({
        leosOne: false,
        bescheid: null,
        sbIb: null,
        approvedDirectHours: null,
        approvedIndirectHours: null,
        vorviertelstunde: false,
        nachviertelstunde: false,
        ausflugSchullandheim: false,
        schweigepflichtsentbindung: false,
        bemerkung: null,
        schoolId: null,
        kostentraegerId: null,
        poolId: null,
      });
    });

    it.each<[string, Partial<CreateChildInput>, string | null]>([
      ["a blank first name", { firstName: "  " }, "Vorname fehlt."],
      ["a blank last name", { lastName: "" }, "Nachname fehlt."],
      [
        "a first name longer than 100 characters",
        { firstName: "L".repeat(101) },
        "Der Vorname ist zu lang (höchstens 100 Zeichen).",
      ],
      [
        "a last name longer than 100 characters",
        { lastName: "M".repeat(101) },
        "Der Nachname ist zu lang (höchstens 100 Zeichen).",
      ],
      [
        "negative approved hours",
        { approvedDirectHours: -1 },
        "Stunden dürfen nicht negativ sein.",
      ],
      [
        "more than 9999 approved hours",
        { approvedIndirectHours: 10000 },
        "Stundenzahl ist zu groß.",
      ],
      // The column holds two decimals: 6.555 was stored as 6.56 (#577).
      [
        "approved hours with more than two decimals",
        { approvedDirectHours: 6.555 },
        "Stunden dürfen höchstens zwei Nachkommastellen haben.",
      ],
      [
        "a Bescheid longer than 5000 characters",
        { bescheid: "B".repeat(5001) },
        "Eingabe ist zu lang.",
      ],
      ["an empty cost bearer id", { kostentraegerId: "" }, null],
    ])("refuses %s and stores nothing", async (_why, change, message) => {
      actAs(admin);

      const result = await createChildAction({
        firstName: "Lena",
        lastName: "Muster",
        ...change,
      } as CreateChildInput);

      expect(result.ok).toBe(false);
      if (message !== null)
        expect(result).toEqual({ ok: false, error: message });
      expect(await prisma.child.count()).toBe(0);
    });
  });

  describe("updateChildAction", () => {
    // The general tab sends only the fields the admin changed.
    it("changes only the fields it is sent, and keeps every flag, text, hour and link", async () => {
      const { child } = await childFixture();
      const before = await storedChild(child.id);
      actAs(admin);

      ok(await updateChildAction(child.id, { firstName: "Benno" }));

      const after = await storedChild(child.id);
      expect(after).toEqual({
        ...before,
        firstName: "Benno",
        updatedAt: after.updatedAt,
      });
    });

    it("turns flags off, empties texts and hours, and unlinks the school and cost bearer when told to", async () => {
      const { child } = await childFixture();
      actAs(admin);

      ok(
        await updateChildAction(child.id, {
          leosOne: false,
          vorviertelstunde: false,
          schweigepflichtsentbindung: false,
          bescheid: "",
          bemerkung: null,
          sbIb: "",
          approvedDirectHours: null,
          kostentraegerId: null,
          schoolId: null,
        }),
      );

      expect(await storedChild(child.id)).toMatchObject({
        leosOne: false,
        vorviertelstunde: false,
        nachviertelstunde: true,
        ausflugSchullandheim: true,
        schweigepflichtsentbindung: false,
        bescheid: null,
        bemerkung: null,
        sbIb: null,
        approvedDirectHours: null,
        approvedIndirectHours: 2.5,
        kostentraegerId: null,
        schoolId: null,
      });
    });

    it("moves the child to another school and cost bearer, and sets every other field it is sent", async () => {
      const { child } = await childFixture();
      const school = await createSchool();
      const costBearer = await createCostBearer();
      actAs(admin);

      ok(
        await updateChildAction(child.id, {
          lastName: "Neumann",
          schoolId: school.id,
          kostentraegerId: costBearer.id,
          approvedDirectHours: 30,
          approvedIndirectHours: 4.25,
          nachviertelstunde: false,
          ausflugSchullandheim: false,
          bescheid: "Neuer Bescheid",
          bemerkung: "Neue Bemerkung",
          sbIb: "SB-18",
        }),
      );

      expect(await storedChild(child.id)).toMatchObject({
        firstName: "Ben",
        lastName: "Neumann",
        schoolId: school.id,
        kostentraegerId: costBearer.id,
        approvedDirectHours: 30,
        approvedIndirectHours: 4.25,
        leosOne: true,
        vorviertelstunde: true,
        nachviertelstunde: false,
        ausflugSchullandheim: false,
        schweigepflichtsentbindung: true,
        bescheid: "Neuer Bescheid",
        bemerkung: "Neue Bemerkung",
        sbIb: "SB-18",
      });
    });

    // Pool membership is managed on the pool (src/features/pools), so an
    // update that also sends a poolId does not move the child.
    it("ignores fields that are not part of the record, such as the pool", async () => {
      const { child } = await childFixture();
      const pool = await createPool();
      actAs(admin);

      ok(
        await updateChildAction(child.id, {
          firstName: "Benno",
          poolId: pool.id,
        } as UpdateChildInput),
      );

      expect(await storedChild(child.id)).toMatchObject({
        firstName: "Benno",
        poolId: null,
      });
    });

    it("refuses an unknown child, or invalid values, and changes nothing", async () => {
      const { child } = await childFixture();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await updateChildAction("no-such-child", { firstName: "Benno" }),
      ).toEqual({ ok: false, error: "Kind nicht gefunden." });
      expect(await updateChildAction(child.id, { firstName: " " })).toEqual({
        ok: false,
        error: "Vorname fehlt.",
      });
      expect(
        await updateChildAction(child.id, { lastName: "N".repeat(101) }),
      ).toEqual({
        ok: false,
        error: "Der Nachname ist zu lang (höchstens 100 Zeichen).",
      });
      expect(
        await updateChildAction(child.id, { approvedDirectHours: -5 }),
      ).toEqual({ ok: false, error: "Stunden dürfen nicht negativ sein." });
      // The column holds two decimals: 6.555 was stored as 6.56 (#577).
      expect(
        await updateChildAction(child.id, { approvedIndirectHours: 6.555 }),
      ).toEqual({
        ok: false,
        error: "Stunden dürfen höchstens zwei Nachkommastellen haben.",
      });
      expect(
        await updateChildAction(child.id, { bemerkung: "B".repeat(5001) }),
      ).toEqual({ ok: false, error: "Eingabe ist zu lang." });

      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  describe("deleteChildAction", () => {
    // A child without entries: its whole plan goes with it. What happens to
    // a child's entries is #422.
    it("deletes a child without entries together with its assignments, Stundenplan, sick days and Vertretungen, and nothing of other children", async () => {
      const { child, profile } = await childFixture();
      const { profile: substitute } = await createSchoolAssistant();
      await createSchedule(child.id);
      await createAbsence(child.id);
      await createVertretung(child.id, substitute.id, { date: "2026-11-09" });
      const sibling = await createChild();
      const siblingAssignment = await assign(sibling.id, profile.id, 0);
      const siblingSchedule = await createSchedule(sibling.id);
      const siblingAbsence = await createAbsence(sibling.id);
      const siblingVertretung = await createVertretung(
        sibling.id,
        substitute.id,
      );
      actAs(admin);

      ok(
        await deleteChildAction(child.id, {
          confirmation: CHILD_DELETION_CONFIRMATION_PHRASE,
        }),
      );

      const where = { childId: child.id };
      expect(await prisma.child.findUnique({ where: { id: child.id } })).toBe(
        null,
      );
      expect(await prisma.childAssignment.count({ where })).toBe(0);
      expect(await prisma.schedule.count({ where })).toBe(0);
      expect(await prisma.childAbsence.count({ where })).toBe(0);
      expect(await prisma.childVertretung.count({ where })).toBe(0);

      const kept = { childId: sibling.id };
      expect(
        (await prisma.childAssignment.findMany({ where: kept })).map(
          (a) => a.id,
        ),
      ).toEqual([siblingAssignment.id]);
      expect(
        (await prisma.schedule.findMany({ where: kept })).map((s) => s.id),
      ).toEqual([siblingSchedule.id]);
      expect(
        (await prisma.childAbsence.findMany({ where: kept })).map((a) => a.id),
      ).toEqual([siblingAbsence.id]);
      expect(
        (await prisma.childVertretung.findMany({ where: kept })).map(
          (v) => v.id,
        ),
      ).toEqual([siblingVertretung.id]);
    });

    it("keeps the school, the cost bearer, the pool and the Schulbegleiter", async () => {
      const { child, profile, school, costBearer } = await childFixture();
      const pool = await createPool({
        schoolId: school.id,
        kostentraegerId: costBearer.id,
        childIds: [child.id],
      });
      actAs(admin);

      ok(
        await deleteChildAction(child.id, {
          confirmation: CHILD_DELETION_CONFIRMATION_PHRASE,
        }),
      );

      expect(await prisma.school.count({ where: { id: school.id } })).toBe(1);
      expect(
        await prisma.kostentraeger.count({ where: { id: costBearer.id } }),
      ).toBe(1);
      expect(await prisma.pool.count({ where: { id: pool.id } })).toBe(1);
      expect(
        await prisma.schoolAssistantProfile.count({
          where: { id: profile.id },
        }),
      ).toBe(1);
      // No signature file belongs to a child without entries.
      expect(deleteObjects).not.toHaveBeenCalled();
    });
  });

  describe("the readers of the admin pages", () => {
    it("lists every child by last and first name, with school, cost bearer, pool and plan", async () => {
      const { child, profile, school, costBearer } = await childFixture();
      await createSchedule(child.id);
      const absence = await createAbsence(child.id);
      const { profile: substitute } = await createSchoolAssistant();
      await createVertretung(child.id, substitute.id);
      const anna = await createChild({ firstName: "Anna", lastName: "Zeller" });
      const ben = await createChild({ firstName: "Ben", lastName: "Adler" });
      const aaron = await createChild({
        firstName: "Aaron",
        lastName: "Adler",
      });

      const list = await ChildrenFacade.list();

      expect(list.map((c) => c.id)).toEqual([
        aaron.id,
        ben.id,
        child.id,
        anna.id,
      ]);
      const listed = list.find((c) => c.id === child.id)!;
      expect(listed.school?.id).toBe(school.id);
      expect(listed.kostentraeger?.id).toBe(costBearer.id);
      expect(listed.assignments.map((a) => a.profile.id)).toEqual([profile.id]);
      expect(listed.schedules).toHaveLength(1);
      expect(listed.absences.map((a) => a.id)).toEqual([absence.id]);
      expect(listed.vertretungen.map((v) => v.substituteProfile.id)).toEqual([
        substitute.id,
      ]);
      expect((await ChildrenFacade.getById(child.id))?.bescheid).toBe(BESCHEID);
      expect(await ChildrenFacade.getById("no-such-child")).toBe(null);
    });

    it("lists a child's assignments, Stundenplan and sick days in calendar order", async () => {
      const { child, profile, schoolAssistant } = await childFixture();
      const tuesdayLate = await assign(child.id, profile.id, 1, {
        startTime: "13:00",
        endTime: "15:00",
      });
      const tuesdayEarly = await assign(child.id, profile.id, 1, {
        startTime: "08:00",
        endTime: "10:00",
      });
      const friday = await createSchedule(child.id, { weekday: 4 });
      const monday = await createSchedule(child.id, { weekday: 0 });
      const older = await createAbsence(child.id, { date: "2026-11-02" });
      const newer = await createAbsence(child.id, { date: "2026-11-20" });
      const other = await createChild();
      const otherSchedule = await createSchedule(other.id, { weekday: 2 });

      const assignments = await ChildrenFacade.listAssignments(child.id);
      expect(assignments.map((a) => [a.weekday, a.startTime])).toEqual([
        [0, "08:00"],
        [1, "08:00"],
        [1, "13:00"],
      ]);
      expect(assignments.slice(1).map((a) => a.id)).toEqual([
        tuesdayEarly.id,
        tuesdayLate.id,
      ]);
      expect(assignments[0].profile.id).toBe(profile.id);

      const forUser = await ChildrenFacade.listAssignmentsForUser(
        schoolAssistant.id,
      );
      expect(forUser).toHaveLength(3);
      expect(forUser.every((a) => a.child.id === child.id)).toBe(true);

      expect(
        (await ChildrenFacade.listSchedules(child.id)).map((s) => s.id),
      ).toEqual([monday.id, friday.id]);
      expect(
        (
          await ChildrenFacade.listSchedulesForChildren([child.id, other.id])
        ).map((s) => s.id),
      ).toEqual([monday.id, otherSchedule.id, friday.id]);
      expect(await ChildrenFacade.listSchedulesForChildren([])).toEqual([]);

      expect(
        (await ChildrenFacade.listAbsences(child.id)).map((a) => a.id),
      ).toEqual([newer.id, older.id]);
      expect((await ChildrenFacade.getAbsenceById(older.id))?.childId).toBe(
        child.id,
      );
      expect(await ChildrenFacade.getAbsenceById("no-such-absence")).toBe(null);
    });
  });
});
