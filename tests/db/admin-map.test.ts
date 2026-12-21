import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role, type Prisma } from "@/generated/prisma";
import { getMapDataForDate } from "@/app/admin/map/actions";
import { actAs, type TestUser } from "../session";
import { describeInEachTimeZone } from "../time-zone";
import {
  asText,
  assign,
  createAbsence,
  createChild,
  createSchool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// The admin map (L11): for one day, the children who have an assignment on
// that weekday and are not absent, grouped by their school. Only schools with
// coordinates can be placed. The action reads only.
//
// Left out here: a date that does not exist ("2026-02-30") or is not a date.
// #362 makes the action check the date strictly (parseValidIsoDate); until
// then it rolls over to another day.

const MON = "2026-11-02";
const TUE = "2026-11-03";
const SUN = "2026-11-08";

/** A geocoded school. Coordinates are stored as decimals. */
function school(
  name: string,
  data: Partial<Prisma.SchoolUncheckedCreateInput> = {},
) {
  return createSchool({
    name,
    address: `${name}weg 1, 20000 Musterstadt`,
    lat: 53.55,
    lng: 10.01,
    ...data,
  });
}

function child(
  firstName: string,
  lastName: string,
  data: Partial<Prisma.ChildUncheckedCreateInput> = {},
) {
  return createChild({ firstName, lastName, ...data });
}

/**
 * An assistant of the map without its Tandem label. #453 removes the Tandem
 * checkbox and this label. Until then the payload still has it, so these
 * tests leave out only that field and compare every other one exactly.
 */
function withoutTandemLabel(assistant: object): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...assistant };
  delete rest.tandem;
  return rest;
}

/** The map's data, each assistant without its Tandem label (#453). */
function withoutTandemLabels<
  T extends { schools: { children: { assistants: object[] }[] }[] },
>(data: T) {
  return {
    ...data,
    schools: data.schools.map((s) => ({
      ...s,
      children: s.children.map((c) => ({
        ...c,
        assistants: c.assistants.map(withoutTandemLabel),
      })),
    })),
  };
}

describeDb("admin map: getMapDataForDate", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  it.each([Role.ADMIN, Role.OWNER])(
    "shows %s the assigned children of the day at their school",
    async (role) => {
      const park = await school("Schule am Park");
      const { profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel", { schoolId: park.id });
      await assign(mia.id, profile.id, 0);
      actAs(await createUser(role));

      expect(withoutTandemLabels(ok(await getMapDataForDate(MON)))).toEqual({
        date: MON,
        weekday: 0,
        schools: [
          {
            key: `school:${park.id}`,
            name: "Schule am Park",
            address: "Schule am Parkweg 1, 20000 Musterstadt",
            lat: 53.55,
            lng: 10.01,
            children: [
              {
                id: mia.id,
                firstName: "Mia",
                lastName: "Beispiel",
                assistants: [
                  {
                    profileId: profile.id,
                    name: profile.name,
                    startTime: "08:00",
                    endTime: "12:00",
                  },
                ],
              },
            ],
          },
        ],
      });
    },
  );

  it.each([
    ["a Schulbegleiter", "not an admin"],
    ["an anonymous caller", "not signed in"],
  ])("refuses %s and changes nothing", async (caller, why) => {
    const park = await school("Schule am Park");
    const assistant = await createSchoolAssistant();
    const mia = await child("Mia", "Beispiel", { schoolId: park.id });
    await assign(mia.id, assistant.profile.id, 0);
    actAs(caller === "a Schulbegleiter" ? assistant.user : null);
    const before = await databaseSnapshot();

    await expect(getMapDataForDate(MON)).rejects.toThrow(why);

    expect(await databaseSnapshot()).toEqual(before);
  });

  it("lists every Schulbegleiter of the child on that weekday, two at once included", async () => {
    const park = await school("Schule am Park");
    const first = await createSchoolAssistant();
    const second = await createSchoolAssistant();
    const other = await createSchoolAssistant();
    const mia = await child("Mia", "Beispiel", { schoolId: park.id });
    await assign(mia.id, first.profile.id, 0);
    await assign(mia.id, second.profile.id, 0, {
      startTime: "09:00",
      endTime: "13:00",
    });
    await assign(mia.id, other.profile.id, 1); // Tuesdays
    actAs(admin);

    const [{ children }] = ok(await getMapDataForDate(MON)).schools;

    expect(children).toHaveLength(1);
    expect(
      children[0].assistants
        .sort((a, b) => a.startTime.localeCompare(b.startTime))
        .map(withoutTandemLabel),
    ).toEqual([
      {
        profileId: first.profile.id,
        name: first.profile.name,
        startTime: "08:00",
        endTime: "12:00",
      },
      {
        profileId: second.profile.id,
        name: second.profile.name,
        startTime: "09:00",
        endTime: "13:00",
      },
    ]);
  });

  it("shows the Zuweisung of the date: the version in effect and one-day changes", async () => {
    const park = await school("Schule am Park");
    const first = await createSchoolAssistant();
    const second = await createSchoolAssistant();
    const mia = await child("Mia", "Beispiel", { schoolId: park.id });
    await assign(mia.id, first.profile.id, 0);
    await assign(mia.id, second.profile.id, 0);
    // The first one's Zuweisung ends before that Monday; the second one is
    // there only 10–11 on it.
    await prisma.assignmentPlan.create({
      data: {
        childId: mia.id,
        profileId: first.profile.id,
        validFrom: new Date(`${MON}T00:00:00.000Z`),
      },
    });
    await prisma.assignmentDay.create({
      data: {
        childId: mia.id,
        profileId: second.profile.id,
        date: new Date(`${MON}T00:00:00.000Z`),
        blocks: { create: { startTime: "10:00", endTime: "11:00" } },
      },
    });
    actAs(admin);

    const [{ children }] = ok(await getMapDataForDate(MON)).schools;

    expect(children[0].assistants.map(withoutTandemLabel)).toEqual([
      {
        profileId: second.profile.id,
        name: second.profile.name,
        startTime: "10:00",
        endTime: "11:00",
      },
    ]);
  });

  it("leaves out absent children, children without a placeable school and children not assigned that weekday", async () => {
    const park = await school("Schule am Park");
    const noLat = await school("Schule ohne Breite", { lat: null });
    const noLng = await school("Schule ohne Länge", { lng: null });
    const { profile } = await createSchoolAssistant();
    const shown = await child("Mia", "Beispiel", { schoolId: park.id });
    const absentOtherDay = await child("Ben", "Muster", { schoolId: park.id });
    const absent = await child("Lea", "Probe", { schoolId: park.id });
    const tuesdaysOnly = await child("Emil", "Test", { schoolId: park.id });
    const atNoLat = await child("Anna", "Zett", { schoolId: noLat.id });
    const atNoLng = await child("Zoe", "Albrecht", { schoolId: noLng.id });
    const noSchool = await child("Tom", "Ohneschule");
    for (const c of [
      shown,
      absentOtherDay,
      absent,
      atNoLat,
      atNoLng,
      noSchool,
    ]) {
      await assign(c.id, profile.id, 0);
    }
    await assign(tuesdaysOnly.id, profile.id, 1);
    await createAbsence(absent.id, { date: MON });
    await createAbsence(absentOtherDay.id, { date: TUE });
    actAs(admin);

    const { schools } = ok(await getMapDataForDate(MON));

    expect(
      schools.map((s) => [s.name, s.children.map((c) => c.firstName)]),
    ).toEqual([["Schule am Park", ["Mia", "Ben"]]]);
  });

  it("shows a school without an address with an empty address", async () => {
    const park = await school("Schule am Park", { address: null });
    const { profile } = await createSchoolAssistant();
    const mia = await child("Mia", "Beispiel", { schoolId: park.id });
    await assign(mia.id, profile.id, 0);
    actAs(admin);

    expect(ok(await getMapDataForDate(MON)).schools).toMatchObject([
      { name: "Schule am Park", address: "" },
    ]);
  });

  it("sorts schools and children in German order", async () => {
    const { profile } = await createSchoolAssistant();
    const schools = {
      zentral: await school("Zentralschule"),
      aehren: await school("Ährenfeldschule"),
      birken: await school("Birkenhainschule"),
    };
    for (const [first, last] of [
      ["Tom", "Schmidt"],
      ["Ida", "Öztürk"],
      ["Mia", "Müller"],
      ["Ben", "Müller"],
    ]) {
      const c = await child(first, last, { schoolId: schools.birken.id });
      await assign(c.id, profile.id, 0);
    }
    for (const s of [schools.zentral, schools.aehren]) {
      const c = await child("Lea", "Probe", { schoolId: s.id });
      await assign(c.id, profile.id, 0);
    }
    actAs(admin);

    const result = ok(await getMapDataForDate(MON)).schools;

    // German order puts Ä with A and Ö with O; code-point order would put
    // them after Z.
    expect(result.map((s) => s.name)).toEqual([
      "Ährenfeldschule",
      "Birkenhainschule",
      "Zentralschule",
    ]);
    expect(
      result[1].children.map((c) => `${c.lastName} ${c.firstName}`),
    ).toEqual(["Müller Ben", "Müller Mia", "Öztürk Ida", "Schmidt Tom"]);
  });

  it("sends no notes or absence reasons to the browser", async () => {
    const park = await school("Schule am Park");
    const { profile } = await createSchoolAssistant();
    const mia = await child("Mia", "Beispiel", {
      schoolId: park.id,
      bemerkung: "Bemerkung-Geheim",
      bescheid: "Bescheid-Geheim",
    });
    await assign(mia.id, profile.id, 0);
    await createAbsence(mia.id, { date: TUE, note: "Abwesenheit-Geheim" });
    actAs(admin);

    const payload = ok(await getMapDataForDate(MON));

    expect(payload.schools[0].children[0].id).toBe(mia.id);
    expect(asText(payload)).not.toMatch(/Geheim/);
  });

  it("returns an empty map when there are no children", async () => {
    actAs(admin);

    expect(ok(await getMapDataForDate(MON))).toEqual({
      date: MON,
      weekday: 0,
      schools: [],
    });
  });

  describeInEachTimeZone("weekdays", () => {
    it.each([
      [MON, 0, "Montag"],
      [SUN, 6, "Sonntag"],
      ["2027-01-01", 4, "Freitag"],
    ])("reads %s as weekday %i (%s)", async (date, weekday, name) => {
      const park = await school("Schule am Park");
      const { profile } = await createSchoolAssistant();
      for (let day = 0; day < 7; day++) {
        const c = await child(`Kind${day}`, "Beispiel", { schoolId: park.id });
        await assign(c.id, profile.id, day);
      }
      actAs(admin);

      const payload = ok(await getMapDataForDate(date));

      expect(payload.weekday).toBe(weekday);
      expect(
        payload.schools.flatMap((s) => s.children.map((c) => c.firstName)),
        name,
      ).toEqual([`Kind${weekday}`]);
    });

    it("hides a child only on the day of its absence", async () => {
      const park = await school("Schule am Park");
      const { profile } = await createSchoolAssistant();
      const mia = await child("Mia", "Beispiel", { schoolId: park.id });
      await assign(mia.id, profile.id, 6);
      await createAbsence(mia.id, { date: SUN });
      actAs(admin);

      expect(ok(await getMapDataForDate(SUN)).schools).toEqual([]);
      expect(
        ok(await getMapDataForDate("2026-11-15")).schools[0].children,
      ).toMatchObject([{ id: mia.id }]);
    });
  });
});
