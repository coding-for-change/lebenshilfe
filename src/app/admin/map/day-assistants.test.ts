import { expect, it } from "vitest";
import type { SerializedChild } from "@/features/children";
import { describeInEachTimeZone } from "../../../../tests/time-zone";
import { weekVersions } from "../../../../tests/plan-versions";
import { assistantsOnDay } from "./day-assistants";

// Who the admin map shows with a child on a day: nobody on a holiday of the
// child's school (#439), otherwise who is planned that day, a substitute in
// place of whom they replace (#440). Who is planned:
// planned-assistant.test.ts.

const MON = "2026-11-02";
const NEXT_MON = "2026-11-09";
const AFTER_MON = "2026-11-16";

const SAM = [{ profileId: "profile-sam", name: "Sam Beispiel" }];
const ALEX = [{ profileId: "profile-alex", name: "Alex Probe" }];

/** A child with Sam every Monday, and Alex for Sam on MON. */
const CHILD = {
  school: {
    holidays: [
      { name: "Herbstferien", startDate: NEXT_MON, endDate: AFTER_MON },
    ],
  },
  schedulePlans: [],
  scheduleDays: [],
  assignmentSources: [
    {
      childId: "child-1",
      profileId: "profile-sam",
      userName: "Sam Beispiel",
      versions: weekVersions("sam", "2026-09-01", [
        { id: "sam-monday", weekday: 0, startTime: "08:00", endTime: "12:00" },
      ]),
      days: [],
    },
  ],
  vertretungen: [
    {
      id: "vertretung-1",
      date: MON,
      replacedProfileId: "profile-sam",
      substituteProfileId: "profile-alex",
      substituteUserName: "Alex Probe",
      startTime: null,
      endTime: null,
    },
  ],
} as unknown as SerializedChild;

describeInEachTimeZone("assistantsOnDay", () => {
  it("names who is planned that day, the substitute in place of whom they replace", () => {
    expect(assistantsOnDay(CHILD, "2026-10-26")).toEqual(SAM);
    expect(assistantsOnDay(CHILD, MON)).toEqual(ALEX);
    expect(assistantsOnDay(CHILD, "2026-11-03")).toEqual([]);
  });

  it("leaves out a substitute whose Vertretung has nothing left to cover", () => {
    // On MON the Stundenplan ends at 10:00, so Sam works 08:00–10:00 and
    // Alex's Vertretung 10:00–12:00 covers nothing: Sam is there, Alex not.
    const shortened = {
      ...CHILD,
      scheduleDays: [
        {
          date: MON,
          blocks: [{ id: "mon-short", startTime: "08:00", endTime: "10:00" }],
        },
      ],
      vertretungen: [
        { ...CHILD.vertretungen[0], startTime: "10:00", endTime: "12:00" },
      ],
    } as SerializedChild;
    expect(assistantsOnDay(shortened, MON)).toEqual(SAM);
  });

  it("names nobody on a day without lessons, and only who is there at the time of the lessons", () => {
    const withLessons = (blocks: object[]) =>
      ({ ...CHILD, scheduleDays: [{ date: MON, blocks }] }) as SerializedChild;
    expect(assistantsOnDay(withLessons([]), MON)).toEqual([]);

    const early = [{ id: "mon", startTime: "08:00", endTime: "10:00" }];
    expect(assistantsOnDay(withLessons(early), MON)).toEqual(ALEX);
    // Sam's Zuweisung is 08:00–12:00.
    const late = [{ id: "mon", startTime: "13:00", endTime: "15:00" }];
    const samOnly = { ...withLessons(late), vertretungen: [] };
    expect(assistantsOnDay(samOnly, MON)).toEqual([]);
  });

  it("names nobody on a holiday of the child's school, both ends included, a Vertretung's day too", () => {
    expect(assistantsOnDay(CHILD, NEXT_MON)).toEqual([]);
    expect(assistantsOnDay(CHILD, AFTER_MON)).toEqual([]);
    expect(assistantsOnDay(CHILD, "2026-11-23")).toEqual(SAM);

    const holidays = [{ name: null, startDate: MON, endDate: MON }];
    const off = { ...CHILD, school: { holidays } } as SerializedChild;
    expect(assistantsOnDay(off, MON)).toEqual([]);
  });
});
