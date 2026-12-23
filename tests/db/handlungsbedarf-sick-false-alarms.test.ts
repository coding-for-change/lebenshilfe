import { beforeEach, expect, it } from "vitest";
import { EventType } from "@/generated/prisma";
import { HandlungsbedarfFacade } from "@/features/handlungsbedarf/facade";
import type { ProblemFlag } from "@/features/handlungsbedarf/schemas";
import { describeInEachTimeZone } from "../time-zone";
import {
  assign,
  createAbsence,
  createChild,
  createHolidayPlan,
  createSchool,
  createSchoolAssistant,
  createVertretung,
  dateOnly,
  describeDb,
  resetDatabase,
  signedEntry,
} from "./helpers";

// "Schulbegleiter krank, keine Vertretung" (SB_SICK_NO_SUBSTITUTE) asks the
// admin for a substitute, and "Vertreter krank" (SUBSTITUTE_ALSO_SICK) for
// another one, only for a child who needs someone that day (#437): not on a
// public or school holiday of the child's school (its holiday plan, both ends
// included), and not when the child is reported sick itself. The child's
// absence is still shown, as information (CHILD_ABSENT_INFO).

const MON = "2026-11-02";
const TUE = "2026-11-03";
const NEXT_MON = "2026-11-09";
/** Monday 2 to Sunday 8 November 2026. */
const WEEK = { from: dateOnly(MON), to: dateOnly("2026-11-08") };
/** Monday 2 to Sunday 15 November 2026. */
const TWO_WEEKS = { from: dateOnly(MON), to: dateOnly("2026-11-15") };
/** Tuesday 27 October to Monday 2 November 2026: it ends on MON. */
const WEEK_ENDING_MON = { from: dateOnly("2026-10-27"), to: dateOnly(MON) };

/** A Schulbegleiter's sick day, as the app stores it: all day, no child. */
function sickDay(userId: string, date: string) {
  return signedEntry({
    userId,
    type: EventType.SICK,
    date,
    startTime: null,
    endTime: null,
  });
}

/** A child with a full name, at the given school or none. */
function child(firstName: string, lastName: string, schoolId?: string) {
  return createChild({ firstName, lastName, schoolId });
}

/** A school with one holiday in its plan. */
async function schoolWithHoliday(startDate: string, endDate: string) {
  const plan = await createHolidayPlan({
    holidays: [{ name: "Herbstferien", startDate, endDate }],
  });
  return createSchool({ holidayPlanId: plan.id });
}

/** Kind, date and child of each flag, in the order the facade returns them. */
function summary(flags: ProblemFlag[]) {
  return flags.map((f) => [f.kind, "date" in f ? f.date : null, f.childName]);
}

describeDb(
  "Handlungsbedarf: a sick Schulbegleiter's child that needs no cover",
  () => {
    beforeEach(async () => {
      await resetDatabase();
    });

    describeInEachTimeZone("SB_SICK_NO_SUBSTITUTE", () => {
      it("does not ask for a substitute on a holiday of the child's school", async () => {
        const { user, profile } = await createSchoolAssistant();
        const school = await schoolWithHoliday(MON, MON);
        const mia = await child("Mia", "Beispiel", school.id);
        await assign(mia.id, profile.id, 0);
        await sickDay(user.id, MON);

        expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual(
          [],
        );
      });

      it("skips the first and the last day of the holidays only, and only for the children of that school", async () => {
        const { user, profile } = await createSchoolAssistant();
        // Mia's holidays end on MON, and began before the period does.
        const endsMonday = await schoolWithHoliday("2026-10-26", MON);
        // Lea's holidays begin on MON.
        const beginsMonday = await schoolWithHoliday(MON, "2026-11-06");
        // Ben's school has no holiday plan.
        const noPlan = await createSchool();
        const mia = await child("Mia", "Beispiel", endsMonday.id);
        const lea = await child("Lea", "Probe", beginsMonday.id);
        const ben = await child("Ben", "Muster", noPlan.id);
        for (const c of [mia, lea, ben]) await assign(c.id, profile.id, 0);
        await sickDay(user.id, MON);
        await sickDay(user.id, NEXT_MON);

        expect(
          summary(await HandlungsbedarfFacade.listKrankheitFlags(TWO_WEEKS)),
        ).toEqual([
          ["SB_SICK_NO_SUBSTITUTE", MON, "Ben Muster"],
          ["SB_SICK_NO_SUBSTITUTE", NEXT_MON, "Ben Muster"],
          ["SB_SICK_NO_SUBSTITUTE", NEXT_MON, "Lea Probe"],
          ["SB_SICK_NO_SUBSTITUTE", NEXT_MON, "Mia Beispiel"],
        ]);
      });

      it("does not ask for a substitute for a child who is absent that day", async () => {
        const { user, profile } = await createSchoolAssistant();
        const mia = await child("Mia", "Beispiel");
        await assign(mia.id, profile.id, 0);
        await sickDay(user.id, MON);
        await createAbsence(mia.id, { date: MON });

        // The absence itself is still shown, as information.
        expect(
          (await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).map(
            (f) => f.kind,
          ),
        ).toEqual(["CHILD_ABSENT_INFO"]);
      });

      it("asks for the children who are not absent, and for the absent child on its other days", async () => {
        const { user, profile } = await createSchoolAssistant();
        const mia = await child("Mia", "Beispiel");
        const ben = await child("Ben", "Muster");
        await assign(mia.id, profile.id, 0);
        await assign(ben.id, profile.id, 0);
        await sickDay(user.id, MON);
        await sickDay(user.id, NEXT_MON);
        await createAbsence(mia.id, { date: MON });

        expect(
          summary(await HandlungsbedarfFacade.listKrankheitFlags(TWO_WEEKS)),
        ).toEqual([
          ["SB_SICK_NO_SUBSTITUTE", MON, "Ben Muster"],
          ["SB_SICK_NO_SUBSTITUTE", NEXT_MON, "Ben Muster"],
          ["SB_SICK_NO_SUBSTITUTE", NEXT_MON, "Mia Beispiel"],
          ["CHILD_ABSENT_INFO", MON, "Mia Beispiel"],
        ]);
      });

      it("skips a holiday that begins on the last day of the period", async () => {
        const { user, profile } = await createSchoolAssistant();
        // Mia's holidays begin on MON, the period's last day, and go on after it.
        const beginsMonday = await schoolWithHoliday(MON, "2026-11-06");
        // Ben's school has no holiday plan.
        const noPlan = await createSchool();
        const mia = await child("Mia", "Beispiel", beginsMonday.id);
        const ben = await child("Ben", "Muster", noPlan.id);
        for (const c of [mia, ben]) await assign(c.id, profile.id, 0);
        await sickDay(user.id, MON);

        expect(
          summary(
            await HandlungsbedarfFacade.listKrankheitFlags(WEEK_ENDING_MON),
          ),
        ).toEqual([["SB_SICK_NO_SUBSTITUTE", MON, "Ben Muster"]]);
      });
    });

    describeInEachTimeZone("SUBSTITUTE_ALSO_SICK", () => {
      it("does not flag a sick substitute for a child who is absent that day", async () => {
        const substitute = await createSchoolAssistant();
        const mia = await child("Mia", "Beispiel");
        await createVertretung(mia.id, substitute.profile.id, { date: MON });
        await sickDay(substitute.user.id, MON);
        await createAbsence(mia.id, { date: MON });

        // The absence itself is still shown, as information.
        expect(
          summary(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)),
        ).toEqual([["CHILD_ABSENT_INFO", MON, "Mia Beispiel"]]);
      });

      it("does not flag a sick substitute on a holiday of the child's school", async () => {
        const substitute = await createSchoolAssistant();
        const school = await schoolWithHoliday(MON, MON);
        const mia = await child("Mia", "Beispiel", school.id);
        await createVertretung(mia.id, substitute.profile.id, { date: MON });
        await sickDay(substitute.user.id, MON);

        expect(await HandlungsbedarfFacade.listKrankheitFlags(WEEK)).toEqual(
          [],
        );
      });

      it("still flags a sick substitute on a school day the child is there", async () => {
        const substitute = await createSchoolAssistant();
        // Mia's school is off on NEXT_MON, and Mia is absent on TUE: neither
        // is MON.
        const school = await schoolWithHoliday(NEXT_MON, NEXT_MON);
        const mia = await child("Mia", "Beispiel", school.id);
        const vertretung = await createVertretung(
          mia.id,
          substitute.profile.id,
          { date: MON },
        );
        await sickDay(substitute.user.id, MON);
        await createAbsence(mia.id, { date: TUE });

        expect(
          await HandlungsbedarfFacade.listKrankheitFlags(TWO_WEEKS),
        ).toEqual([
          {
            kind: "SUBSTITUTE_ALSO_SICK",
            date: MON,
            childId: mia.id,
            childName: "Mia Beispiel",
            substituteUserId: substitute.user.id,
            substituteName: substitute.profile.name,
            vertretungId: vertretung.id,
            replacedProfileId: vertretung.replacedProfileId,
            replacedName: expect.any(String),
            startTime: "08:00",
            endTime: "12:00",
          },
          {
            kind: "CHILD_ABSENT_INFO",
            date: TUE,
            childId: mia.id,
            childName: "Mia Beispiel",
            absenceNote: null,
          },
        ]);
      });
    });
  },
);
