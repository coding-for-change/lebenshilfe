import { describe, expect, it } from "vitest";
import { assignmentsOn } from "./assignments-on";
import type { SerializedAssignmentSource } from "./serialize";

// The Zuweisung windows of a child on a date, as the child calendar and the
// map show them.

const block = (id: string, weekday: number, start: string, end: string) => ({
  id,
  weekday,
  startTime: start,
  endTime: end,
});

/**
 * Anna: Mondays 08–12 since 2000, Mondays 09–11 from 23 November; on
 * Monday 30 November not there. Ben (no account yet): Mondays 11–13.
 */
const sources: SerializedAssignmentSource[] = [
  {
    childId: "lena",
    profileId: "p-anna",
    userId: "u-anna",
    userName: "Anna",
    versions: [
      {
        id: "v1",
        validFrom: "2000-01-01",
        blocks: [block("a1", 0, "08:00", "12:00")],
      },
      {
        id: "v2",
        validFrom: "2026-11-23",
        blocks: [block("a2", 0, "09:00", "11:00")],
      },
    ],
    days: [{ date: "2026-11-30", blocks: [] }],
  },
  {
    childId: "lena",
    profileId: "p-ben",
    userId: null,
    userName: "Ben",
    versions: [
      {
        id: "v3",
        validFrom: "2000-01-01",
        blocks: [block("b1", 0, "11:00", "13:00")],
      },
    ],
    days: [],
  },
];

const on = (date: string) =>
  assignmentsOn(sources, date).map(
    (a) => `${a.userName} ${a.startTime}-${a.endTime}`,
  );

describe("assignmentsOn", () => {
  it("takes each Schulbegleiter's version in effect on the date", () => {
    expect(on("2026-11-16")).toEqual(["Anna 08:00-12:00", "Ben 11:00-13:00"]);
    expect(on("2026-11-23")).toEqual(["Anna 09:00-11:00", "Ben 11:00-13:00"]);
  });

  it("lets a changed date replace that Schulbegleiter's windows only", () => {
    expect(on("2026-11-30")).toEqual(["Ben 11:00-13:00"]);
  });

  it("has nothing on a weekday without windows", () => {
    expect(on("2026-11-17")).toEqual([]);
  });

  it("gives each window its Schulbegleiter, the date's weekday and no Tandem", () => {
    expect(assignmentsOn(sources, "2026-11-16")).toEqual([
      {
        id: "a1",
        profileId: "p-anna",
        userId: "u-anna",
        userName: "Anna",
        weekday: 0,
        startTime: "08:00",
        endTime: "12:00",
        tandem: false,
      },
      {
        id: "b1",
        profileId: "p-ben",
        userId: null,
        userName: "Ben",
        weekday: 0,
        startTime: "11:00",
        endTime: "13:00",
        tandem: false,
      },
    ]);
  });
});
