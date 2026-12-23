import { beforeEach, expect, it } from "vitest";
import { Role } from "@/generated/prisma";
import { getMapDataForDate } from "@/app/admin/map/actions";
import { actAs } from "../session";
import { describeInEachTimeZone } from "../time-zone";
import {
  assign,
  createChild,
  createHolidayPlan,
  createSchool,
  createSchoolAssistant,
  createUser,
  createVertretung,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// The admin map on a public or school holiday (#439): a child whose school is
// off that day, by the holiday plan of the school, is not on the map, the
// first and the last day of the holidays included. Children of other schools
// are shown as on any day. A Vertretung planned for such a day doesn't bring
// the child back: direct work is refused on a holiday (#424).

const MON = "2026-11-02";
const NEXT_MON = "2026-11-09";
const MON_BEFORE = "2026-10-26";
const MON_AFTER = "2026-11-16";

/** Names of the schools on the map, and the first names of their children. */
async function mapOf(date: string) {
  const { schools } = ok(await getMapDataForDate(date));
  return schools.map((s) => [s.name, s.children.map((c) => c.firstName)]);
}

describeDb("admin map on a school holiday", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describeInEachTimeZone("holidays of the child's school", () => {
    it("leaves out the children of a school that is on holiday that day", async () => {
      const plan = await createHolidayPlan({
        holidays: [{ name: "Herbstferien", startDate: MON, endDate: MON }],
      });
      const onHoliday = await createSchool({
        name: "Schule in den Ferien",
        lat: 53.55,
        lng: 10.01,
        holidayPlanId: plan.id,
      });
      const open = await createSchool({
        name: "Schule mit Unterricht",
        lat: 53.56,
        lng: 10.02,
      });
      const { profile } = await createSchoolAssistant();
      const mia = await createChild({
        firstName: "Mia",
        schoolId: onHoliday.id,
      });
      const ben = await createChild({ firstName: "Ben", schoolId: open.id });
      await assign(mia.id, profile.id, 0);
      await assign(ben.id, profile.id, 0);
      actAs(await createUser(Role.ADMIN));

      const { schools } = ok(await getMapDataForDate(MON));

      expect(schools.map((s) => s.name)).toEqual(["Schule mit Unterricht"]);
    });

    it("leaves a child out from the first to the last day of the holidays, and shows it the days before and after", async () => {
      // Holidays from one Monday to the next, both Mondays included.
      const plan = await createHolidayPlan({
        holidays: [{ name: "Herbstferien", startDate: MON, endDate: NEXT_MON }],
      });
      const school = await createSchool({
        name: "Schule am Park",
        lat: 53.55,
        lng: 10.01,
        holidayPlanId: plan.id,
      });
      const { profile } = await createSchoolAssistant();
      const mia = await createChild({ firstName: "Mia", schoolId: school.id });
      await assign(mia.id, profile.id, 0);
      actAs(await createUser(Role.ADMIN));

      expect(await mapOf(MON_BEFORE)).toEqual([["Schule am Park", ["Mia"]]]);
      expect(await mapOf(MON)).toEqual([]);
      expect(await mapOf(NEXT_MON)).toEqual([]);
      expect(await mapOf(MON_AFTER)).toEqual([["Schule am Park", ["Mia"]]]);
    });

    it("leaves out a child on a holiday also when a Vertretung is planned for that day", async () => {
      const plan = await createHolidayPlan({
        holidays: [{ name: null, startDate: MON, endDate: MON }],
      });
      const school = await createSchool({
        name: "Schule am Park",
        lat: 53.55,
        lng: 10.01,
        holidayPlanId: plan.id,
      });
      const regular = await createSchoolAssistant();
      const substitute = await createSchoolAssistant();
      const mia = await createChild({ firstName: "Mia", schoolId: school.id });
      await assign(mia.id, regular.profile.id, 0);
      await createVertretung(mia.id, substitute.profile.id, { date: MON });
      actAs(await createUser(Role.ADMIN));

      expect(await mapOf(MON)).toEqual([]);
    });
  });
});
