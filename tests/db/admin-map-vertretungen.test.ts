import { beforeEach, expect, it } from "vitest";
import { Role } from "@/generated/prisma";
import { getMapDataForDate } from "@/app/admin/map/actions";
import { actAs } from "../session";
import { describeInEachTimeZone } from "../time-zone";
import {
  assign,
  createAbsence,
  createChild,
  createSchool,
  createSchoolAssistant,
  createUser,
  createVertretung,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// The admin map and the Vertretungen (#440): on a day with a Vertretung for
// the child, the map shows its substitute instead of the Schulbegleiter it
// replaces entirely, as the child's calendar does. A child covered only
// by a Vertretung that day is on the map too. On every other day the
// Zuweisungen of the weekday count, as before.

const MON = "2026-11-02";
const NEXT_MON = "2026-11-09";

function park() {
  return createSchool({ name: "Schule am Park", lat: 53.55, lng: 10.01 });
}

/** The Schulbegleiter the map shows with each child on `date`. */
async function assistantsOn(date: string) {
  const { schools } = ok(await getMapDataForDate(date));
  return schools.flatMap((s) =>
    s.children.map((c) => [c.firstName, c.assistants.map((a) => a.name)]),
  );
}

describeDb("admin map and Vertretungen", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describeInEachTimeZone("the plan of the day", () => {
    it("shows a child covered only by a Vertretung that day, with the substitute", async () => {
      const school = await park();
      const substitute = await createSchoolAssistant();
      const mia = await createChild({ firstName: "Mia", schoolId: school.id });
      await createVertretung(mia.id, substitute.profile.id, {
        date: MON,
        startTime: null,
        endTime: null,
      });
      actAs(await createUser(Role.ADMIN));

      const { schools } = ok(await getMapDataForDate(MON));

      expect(schools).toMatchObject([
        {
          name: "Schule am Park",
          children: [
            {
              id: mia.id,
              assistants: [
                {
                  profileId: substitute.profile.id,
                  name: substitute.profile.name,
                },
              ],
            },
          ],
        },
      ]);
      // Only what the map had for a Zuweisung: no account, no email.
      expect(Object.keys(schools[0].children[0].assistants[0]).sort()).toEqual([
        "name",
        "profileId",
      ]);
      expect(await assistantsOn(NEXT_MON)).toEqual([]);
    });

    it("shows the substitute instead of the regular Schulbegleiter, on the day of the Vertretung only", async () => {
      const school = await park();
      const regular = await createSchoolAssistant();
      const substitute = await createSchoolAssistant();
      const mia = await createChild({ firstName: "Mia", schoolId: school.id });
      await assign(mia.id, regular.profile.id, 0);
      await createVertretung(mia.id, substitute.profile.id, {
        date: MON,
        replacedProfileId: regular.profile.id,
      });
      actAs(await createUser(Role.ADMIN));

      const [{ children }] = ok(await getMapDataForDate(MON)).schools;

      expect(children[0].assistants.map((a) => a.profileId)).toEqual([
        substitute.profile.id,
      ]);
      expect(await assistantsOn(NEXT_MON)).toEqual([
        ["Mia", [regular.profile.name]],
      ]);
    });

    it("replaces only the person a Vertretung is for, and keeps one who is covered for a part of their time", async () => {
      const school = await park();
      const morning = await createSchoolAssistant();
      const afternoon = await createSchoolAssistant();
      const first = await createSchoolAssistant();
      const second = await createSchoolAssistant();
      const mia = await createChild({ firstName: "Mia", schoolId: school.id });
      const ben = await createChild({ firstName: "Ben", schoolId: school.id });
      await assign(mia.id, morning.profile.id, 0, {
        startTime: "08:00",
        endTime: "10:00",
      });
      await assign(mia.id, afternoon.profile.id, 0, {
        startTime: "11:00",
        endTime: "13:00",
      });
      // All of the morning, and one of the afternoon's two hours.
      await createVertretung(mia.id, first.profile.id, {
        date: MON,
        replacedProfileId: morning.profile.id,
        startTime: null,
        endTime: null,
      });
      await createVertretung(mia.id, second.profile.id, {
        date: MON,
        replacedProfileId: afternoon.profile.id,
        startTime: "12:00",
        endTime: "13:00",
      });
      // Ben keeps his Zuweisung: the Vertretung is Mia's.
      await assign(ben.id, morning.profile.id, 0);
      actAs(await createUser(Role.ADMIN));

      const [{ children }] = ok(await getMapDataForDate(MON)).schools;
      const byName = Object.fromEntries(
        children.map((c) => [
          c.firstName,
          c.assistants.map((a) => a.profileId).sort(),
        ]),
      );

      expect(byName).toEqual({
        Mia: [first.profile.id, afternoon.profile.id, second.profile.id].sort(),
        Ben: [morning.profile.id],
      });
    });

    it("leaves out an absent child, also with a Vertretung that day", async () => {
      const school = await park();
      const substitute = await createSchoolAssistant();
      const mia = await createChild({ firstName: "Mia", schoolId: school.id });
      await createVertretung(mia.id, substitute.profile.id, { date: MON });
      await createAbsence(mia.id, { date: MON });
      actAs(await createUser(Role.ADMIN));

      expect(await assistantsOn(MON)).toEqual([]);
    });
  });
});
