import { describe, expect, it } from "vitest";
import { buildChildDay, type ChildDay } from "./child-day";
import { weekChecks, weekMarks, weekTotals } from "./week-check";
import type { SerializedAssignment, SerializedWorkEvent } from "./serialize";

// The details column's week (decided by the developer 2026-12-25): its hours,
// and what to check, with the same thing on several days as one line.

const anna: SerializedAssignment = {
  id: "a-anna",
  profileId: "p-anna",
  userId: "u-anna",
  userName: "Anna",
  weekday: 0,
  startTime: "08:00",
  endTime: "10:00",
  source: "plan",
};
const entry = (
  startTime: string,
  endTime: string,
  over: Partial<SerializedWorkEvent> = {},
): SerializedWorkEvent => ({
  id: `${startTime}-${endTime}`,
  date: "2026-10-19",
  startTime,
  endTime,
  userId: "u-anna",
  kind: "work",
  reported: false,
  userName: "Anna",
  signed: true,
  note: null,
  ...over,
});
const day = (over: Partial<Parameters<typeof buildChildDay>[0]> = {}) =>
  buildChildDay({
    blocks: [{ id: "b", startTime: "08:00", endTime: "12:00" }],
    assignments: [anna],
    vertretungen: [],
    entries: [],
    sickUserIds: new Set(),
    absent: false,
    holiday: false,
    pastUntil: 24 * 60,
    ...over,
  });
const brief = (days: ChildDay[]) =>
  weekChecks(days).map((c) => [
    c.kind,
    c.name,
    c.spans.map((s) => `${s.start}-${s.end}`).join(),
    c.places.map((p) => p.weekday).join(),
  ]);

describe("weekChecks", () => {
  it("combines the same gap on several days, and keeps another time apart", () => {
    const days = [
      day(),
      day({ entries: [entry("08:00", "10:00")] }),
      day({ entries: [entry("08:00", "09:00")] }),
    ];
    expect(brief(days)).toEqual([
      ["minus", "Anna", "08:00-10:00", "0"],
      ["unassigned", "", "10:00-12:00", "0,1,2"],
      ["minus", "Anna", "09:00-10:00", "2"],
    ]);
    // Each place opens its block, with the section it is about.
    expect(weekChecks(days)[0].places).toMatchObject([
      { blockId: "b", section: { name: "Anna", kind: "assigned" } },
    ]);
  });

  it("names a sick person nobody stands in for, and an entry made while sick", () => {
    const sickUserIds = new Set(["u-anna"]);
    expect(brief([day({ sickUserIds })])[1]).toEqual([
      "sbSick",
      "Anna",
      "08:00-10:00",
      "0",
    ]);
    expect(
      brief([day({ sickUserIds, entries: [entry("08:00", "10:00")] })]),
    ).toContainEqual(["sickEntry", "Anna", "08:00-10:00", "0"]);
  });

  it("names each of two people who are sick one after the other", () => {
    const ben = {
      ...anna,
      id: "a-ben",
      profileId: "p-ben",
      userId: "u-ben",
      userName: "Ben",
      startTime: "10:00",
      endTime: "12:00",
    };
    const checks = weekChecks([
      day({
        assignments: [anna, ben],
        sickUserIds: new Set(["u-anna", "u-ben"]),
      }),
    ]);
    expect(
      checks.map((c) => [c.kind, c.name, c.spans, c.places[0].section?.name]),
    ).toEqual([
      ["sbSick", "Anna", [{ start: "08:00", end: "10:00" }], "Anna"],
      ["sbSick", "Ben", [{ start: "10:00", end: "12:00" }], "Ben"],
    ]);
  });

  it("names a sick person once for two Zuweisungen that touch", () => {
    const later = { ...anna, id: "a2", startTime: "10:00", endTime: "12:00" };
    expect(
      brief([
        day({
          assignments: [anna, later],
          sickUserIds: new Set(["u-anna"]),
        }),
      ]),
    ).toEqual([["sbSick", "Anna", "08:00-12:00", "0"]]);
  });

  it("has no block to open for an entry outside the Stundenplan", () => {
    const [check] = weekChecks([
      day({
        blocks: [],
        assignments: [],
        sickUserIds: new Set(["u-anna"]),
        entries: [entry("14:00", "15:00")],
      }),
    ]);
    expect(check).toMatchObject({
      kind: "sickEntry",
      places: [{ weekday: 0, blockId: null, section: null }],
    });
  });

  it("finds nothing in a recorded week, on sick days or in the holidays", () => {
    const full = { ...anna, endTime: "12:00" };
    expect(
      weekChecks([
        day({ assignments: [full], entries: [entry("08:00", "12:00")] }),
        day({ absent: true }),
        day({ holiday: true }),
      ]),
    ).toEqual([]);
  });
});

describe("weekTotals", () => {
  it("adds up the Stundenplan, what was recorded, also outside it, and what is missing", () => {
    expect(
      weekTotals([
        day({ entries: [entry("08:00", "10:00"), entry("14:00", "15:00")] }),
        day({ entries: [entry("08:00", "09:00")] }),
        // Nothing is planned on the child's sick day.
        day({ absent: true }),
      ]),
    ).toEqual({ planned: 480, recorded: 240, missing: 60 });
  });
});

describe("weekMarks", () => {
  const all: SerializedAssignment = { ...anna, endTime: "12:00" };

  it("says per day whether something is to check, planned, recorded or only Überstunden", () => {
    expect(
      weekMarks([
        // Over without an entry; and time nobody is assigned to.
        day({ assignments: [all] }),
        day({ entries: [entry("08:00", "10:00")] }),
        // Still ahead, and half recorded with the rest ahead.
        day({ assignments: [all], pastUntil: 0 }),
        day({
          assignments: [all],
          entries: [entry("08:00", "10:00")],
          pastUntil: 10 * 60,
        }),
        day({ assignments: [all], entries: [entry("08:00", "12:00")] }),
        day({
          blocks: [],
          assignments: [],
          entries: [entry("13:00", "14:00")],
        }),
        day({ blocks: [], assignments: [] }),
      ]),
    ).toEqual([
      "check",
      "check",
      "planned",
      "planned",
      "recorded",
      "over",
      null,
    ]);
  });

  it("asks nothing of a child's sick day", () => {
    expect(weekMarks([day({ absent: true })])).toEqual([null]);
  });
});
