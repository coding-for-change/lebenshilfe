import { describe, expect, it } from "vitest";
import {
  eachIsoDate,
  hasStundenplan,
  planForDate,
  resolveDay,
  resolveRange,
  resolveRangeDays,
  weekdayOfIso,
  type DayOverride,
  type PlanVersion,
} from "./schedule";

// The Stundenplan of a date: the date's own Stundenplan if it was changed,
// else the weekly plan version in effect (latest "gültig ab" on or before the
// date), else none.

const block = (id: string, weekday: number, start: string, end: string) => ({
  id,
  weekday,
  startTime: start,
  endTime: end,
});

// From 1 Sep 2026: Monday 08–12. From 1 Feb 2027: Monday 09–13 and Tuesday 08–10.
const SEPTEMBER: PlanVersion = {
  id: "sep",
  validFrom: "2026-09-01",
  blocks: [block("sep-mo", 0, "08:00", "12:00")],
};
const FEBRUARY: PlanVersion = {
  id: "feb",
  validFrom: "2027-02-01",
  blocks: [
    block("feb-di", 1, "08:00", "10:00"),
    block("feb-mo", 0, "09:00", "13:00"),
  ],
};
const VERSIONS = [FEBRUARY, SEPTEMBER];

const times = (blocks: { startTime: string; endTime: string }[]) =>
  blocks.map((b) => [b.startTime, b.endTime]);

describe("weekdayOfIso and eachIsoDate", () => {
  it("numbers the weekdays Monday = 0 … Sunday = 6", () => {
    expect(weekdayOfIso("2026-11-30")).toBe(0);
    expect(weekdayOfIso("2026-12-06")).toBe(6);
  });

  it("lists every date of a range, across a change of month and summer time", () => {
    expect(eachIsoDate("2026-10-24", "2026-10-26")).toEqual([
      "2026-10-24",
      "2026-10-25",
      "2026-10-26",
    ]);
    expect(eachIsoDate("2026-11-30", "2026-12-01")).toEqual([
      "2026-11-30",
      "2026-12-01",
    ]);
    expect(eachIsoDate("2026-12-02", "2026-12-01")).toEqual([]);
  });
});

describe("planForDate", () => {
  it("takes the version with the latest start on or before the date", () => {
    expect(planForDate(VERSIONS, "2026-09-01")?.id).toBe("sep");
    expect(planForDate(VERSIONS, "2027-01-31")?.id).toBe("sep");
    expect(planForDate(VERSIONS, "2027-02-01")?.id).toBe("feb");
  });

  it("has none before the first version", () => {
    expect(planForDate(VERSIONS, "2026-08-31")).toBeNull();
  });
});

describe("resolveDay", () => {
  it("takes the weekday's blocks of the version in effect, by start time", () => {
    const monday = resolveDay(VERSIONS, [], "2027-02-01");
    expect(times(monday.blocks)).toEqual([["09:00", "13:00"]]);
    expect(monday.source).toBe("plan");
    expect(monday.plan?.id).toBe("feb");

    expect(times(resolveDay(VERSIONS, [], "2026-11-30").blocks)).toEqual([
      ["08:00", "12:00"],
    ]);
    expect(resolveDay(VERSIONS, [], "2026-12-01").blocks).toEqual([]);
  });

  it("takes a changed date's own Stundenplan instead, also as a map", () => {
    const day: DayOverride = {
      date: "2026-11-30",
      blocks: [
        { id: "d2", startTime: "11:00", endTime: "12:00" },
        { id: "d1", startTime: "08:00", endTime: "09:00" },
      ],
    };
    for (const days of [[day], new Map([[day.date, day]])]) {
      const r = resolveDay(VERSIONS, days, "2026-11-30");
      expect(times(r.blocks)).toEqual([
        ["08:00", "09:00"],
        ["11:00", "12:00"],
      ]);
      expect(r.source).toBe("day");
      expect(r.plan?.id).toBe("sep");
    }
  });

  it("tells a day without school from a day without any Stundenplan", () => {
    const noSchool = resolveDay(
      VERSIONS,
      [{ date: "2026-11-30", blocks: [] }],
      "2026-11-30",
    );
    expect(noSchool.blocks).toEqual([]);
    expect(hasStundenplan(noSchool)).toBe(true);

    // A Tuesday of the September version: a plan, but no blocks that day.
    expect(hasStundenplan(resolveDay(VERSIONS, [], "2026-12-01"))).toBe(true);
    // Before the first version: no Stundenplan at all.
    expect(hasStundenplan(resolveDay(VERSIONS, [], "2026-08-31"))).toBe(false);
  });
});

describe("resolveRange and resolveRangeDays", () => {
  const children = [
    {
      childId: "a",
      versions: VERSIONS,
      days: [{ date: "2027-02-02", blocks: [] }],
    },
    { childId: "b", versions: [], days: [] },
  ];

  it("lists the blocks of every child on every date, with the date and source", () => {
    expect(
      resolveRange(children, "2027-01-31", "2027-02-02").map((b) => [
        b.childId,
        b.date,
        b.weekday,
        b.startTime,
        b.endTime,
        b.source,
      ]),
    ).toEqual([["a", "2027-02-01", 0, "09:00", "13:00", "plan"]]);
  });

  it("lists every date that has a Stundenplan, also with no blocks", () => {
    expect(
      resolveRangeDays(children, "2027-01-31", "2027-02-02").map((d) => [
        d.childId,
        d.date,
        times(d.blocks),
      ]),
    ).toEqual([
      ["a", "2027-01-31", []],
      ["a", "2027-02-01", [["09:00", "13:00"]]],
      ["a", "2027-02-02", []],
    ]);
  });
});
