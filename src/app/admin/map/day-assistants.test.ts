import { expect, it } from "vitest";
import { describeInEachTimeZone } from "../../../../tests/time-zone";
import { assistantsOnDay, type ChildDayPlan } from "./day-assistants";

// Who the admin map shows with a child on a day: nobody on a holiday of the
// child's school (#439), the substitutes of a Vertretung that day instead of
// the Zuweisungen (#440), otherwise the Zuweisungen of the weekday.

const MON = "2026-11-02";
const SUN = "2026-11-08";
const NEXT_MON = "2026-11-09";

const sam = {
  profileId: "profile-sam",
  userName: "Sam Beispiel",
  weekday: 0,
  startTime: "08:00",
  endTime: "12:00",
};
const sunday = {
  profileId: "profile-kim",
  userName: "Kim Muster",
  weekday: 6,
  startTime: "09:00",
  endTime: "11:00",
};

function vertretung(date: string, startTime = "08:00", endTime = "12:00") {
  return {
    substituteProfileId: "profile-alex",
    substituteUserName: "Alex Probe",
    date,
    startTime,
    endTime,
  };
}

function plan(data: Partial<ChildDayPlan> = {}): ChildDayPlan {
  return { school: null, assignments: [], vertretungen: [], ...data };
}

describeInEachTimeZone("assistantsOnDay", () => {
  it("names the Zuweisungen of the date's weekday, Sunday included", () => {
    const child = plan({ assignments: [sam, sunday] });

    expect(assistantsOnDay(child, MON)).toEqual([
      {
        profileId: "profile-sam",
        name: "Sam Beispiel",
        startTime: "08:00",
        endTime: "12:00",
      },
    ]);
    expect(assistantsOnDay(child, SUN).map((a) => a.name)).toEqual([
      "Kim Muster",
    ]);
    expect(assistantsOnDay(child, "2026-11-03")).toEqual([]);
  });

  it("names the substitute of each block of a Vertretung that day, instead of the Zuweisungen", () => {
    const child = plan({
      assignments: [sam],
      vertretungen: [
        vertretung(MON, "08:00", "10:00"),
        vertretung(MON, "11:00", "13:00"),
      ],
    });

    expect(assistantsOnDay(child, MON)).toEqual([
      {
        profileId: "profile-alex",
        name: "Alex Probe",
        startTime: "08:00",
        endTime: "10:00",
      },
      {
        profileId: "profile-alex",
        name: "Alex Probe",
        startTime: "11:00",
        endTime: "13:00",
      },
    ]);
    // The next Monday has no Vertretung: the Zuweisung again.
    expect(assistantsOnDay(child, NEXT_MON).map((a) => a.name)).toEqual([
      "Sam Beispiel",
    ]);
  });

  it("names a substitute on a day without a Zuweisung", () => {
    const child = plan({ vertretungen: [vertretung("2026-11-03")] });

    expect(assistantsOnDay(child, "2026-11-03").map((a) => a.name)).toEqual([
      "Alex Probe",
    ]);
  });

  it("names nobody on a holiday of the child's school, both ends included, a Vertretung's day too", () => {
    const child = plan({
      school: {
        holidays: [
          { name: "Herbstferien", startDate: MON, endDate: NEXT_MON },
          { name: null, startDate: "2026-11-16", endDate: "2026-11-16" },
        ],
      },
      assignments: [sam],
      vertretungen: [vertretung(MON)],
    });

    expect(assistantsOnDay(child, "2026-10-26")).toHaveLength(1);
    expect(assistantsOnDay(child, MON)).toEqual([]);
    expect(assistantsOnDay(child, NEXT_MON)).toEqual([]);
    expect(assistantsOnDay(child, "2026-11-16")).toEqual([]);
    expect(assistantsOnDay(child, "2026-11-23")).toHaveLength(1);
  });
});
