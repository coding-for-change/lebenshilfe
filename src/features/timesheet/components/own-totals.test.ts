import { describe, expect, it } from "vitest";
import {
  entryMinutes,
  hasTimesToCheck,
  ownTotals,
  type OwnEntry,
} from "./own-totals";

// The Schulbegleiter's own totals (#483): what the day view and the hand-over
// add up. Time with two children at once counts once for the Schulbegleiter,
// and an entry stored with impossible times counts 0, as the export bills it.

type Entry = OwnEntry;

function entry(
  type: "WORK" | "INDIRECT" | "SICK",
  times: [string, string] | null,
  {
    date = "2026-11-02",
    childId = "mia" as string | null,
  }: { date?: string; childId?: string | null } = {},
): Entry {
  return {
    date: new Date(`${date}T00:00:00.000Z`),
    type,
    startTime: times?.[0] ?? null,
    endTime: times?.[1] ?? null,
    childId,
  };
}

const work = (
  start: string,
  end: string,
  childId: string | null = "mia",
  date?: string,
) => entry("WORK", [start, end], { childId, date });
const indirect = (start: string, end: string, childId = "mia") =>
  entry("INDIRECT", [start, end], { childId });

describe("ownTotals: the Schulbegleiter's own hours", () => {
  it("counts an entry stored as 12:00–08:00 as 0 h, not as minus 4 h", () => {
    const totals = ownTotals([work("08:00", "12:00"), work("12:00", "08:00")]);

    expect(totals.directMinutes).toBe(240);
    expect(totals.totalMinutes).toBe(240);
  });

  it("counts an entry that ends at 25:00 or uses another impossible time as 0 h", () => {
    const totals = ownTotals([
      work("08:00", "12:00"),
      work("13:00", "25:00", "ben"),
      // Not read as 00:00–09:00.
      work("07:75", "09:00", "lea"),
      indirect("07:75", "09:00"),
    ]);

    expect(totals.directMinutes).toBe(240);
    expect(totals.indirectMinutes).toBe(0);
    expect(totals.totalMinutes).toBe(240);
  });

  it("counts the same 08:00–12:00 for two children once", () => {
    const totals = ownTotals([
      work("08:00", "12:00"),
      work("08:00", "12:00", "ben"),
    ]);

    expect(totals.directMinutes).toBe(240);
    expect(totals.totalMinutes).toBe(240);
  });

  it("counts partly shared time once: 08:00–12:00 and 10:00–14:00 are 6 h", () => {
    const totals = ownTotals([
      work("10:00", "14:00", "ben"),
      work("08:00", "12:00"),
    ]);

    expect(totals.totalMinutes).toBe(360);
  });

  it("counts a shorter entry inside a longer one once", () => {
    const totals = ownTotals([
      work("08:00", "12:00"),
      work("09:00", "10:00", "ben"),
      work("11:00", "11:30", "lea"),
    ]);

    expect(totals.totalMinutes).toBe(240);
  });

  it("adds up separate and touching times", () => {
    const totals = ownTotals([
      work("08:00", "10:00"),
      work("10:00", "12:00", "ben"),
      work("13:00", "14:30"),
    ]);

    expect(totals.totalMinutes).toBe(330);
  });

  it("counts the same time on two days twice", () => {
    const totals = ownTotals([
      work("08:00", "12:00", "mia", "2026-11-02"),
      work("08:00", "12:00", "ben", "2026-11-03"),
    ]);

    expect(totals.directMinutes).toBe(480);
  });

  it("counts pool work at the time of work for a child once", () => {
    // Pool work has no child.
    const totals = ownTotals([
      work("08:00", "12:00", null),
      work("10:00", "13:00"),
    ]);

    expect(totals.directMinutes).toBe(300);
    expect(totals.totalMinutes).toBe(300);
  });

  it("counts an indirect entry stored twice for the same child once, as the export bills it", () => {
    const twice = ownTotals([
      indirect("14:00", "15:00"),
      indirect("14:00", "15:00"),
    ]);
    expect(twice.indirectMinutes).toBe(60);

    const partly = ownTotals([
      indirect("14:00", "15:00"),
      indirect("14:30", "15:30"),
    ]);
    expect(partly.indirectMinutes).toBe(90);
  });

  it("adds up indirect hours for different children, also at the same time", () => {
    const totals = ownTotals([
      work("08:00", "12:00"),
      indirect("14:00", "15:00"),
      indirect("14:00", "15:00", "ben"),
      indirect("11:00", "11:30", "ben"),
    ]);

    expect(totals.directMinutes).toBe(240);
    expect(totals.indirectMinutes).toBe(150);
    expect(totals.totalMinutes).toBe(390);
  });

  it("counts a Vertretung at the time of the Schulbegleiter's own direct work once, as direct work", () => {
    const isVertretung = (e: Entry) => e.childId === "ben";

    const same = ownTotals(
      [work("08:00", "12:00"), work("08:00", "12:00", "ben")],
      isVertretung,
    );
    expect(same).toMatchObject({
      directMinutes: 240,
      vertretungMinutes: 0,
      totalMinutes: 240,
    });

    const later = ownTotals(
      [work("08:00", "12:00"), work("10:00", "14:00", "ben")],
      isVertretung,
    );
    expect(later).toMatchObject({
      directMinutes: 240,
      vertretungMinutes: 120,
      totalMinutes: 360,
    });
  });

  it("counts two Vertretungen at the same time once", () => {
    const totals = ownTotals(
      [work("08:00", "12:00", "ben"), work("09:00", "13:00", "lea")],
      () => true,
    );

    expect(totals).toMatchObject({
      directMinutes: 0,
      vertretungMinutes: 300,
      totalMinutes: 300,
    });
  });

  it("counts sick days, and entries without times as 0 h", () => {
    const totals = ownTotals([
      entry("SICK", null),
      entry("SICK", null, { date: "2026-11-03" }),
      entry("WORK", null),
      entry("INDIRECT", null),
    ]);

    expect(totals).toEqual({
      directMinutes: 0,
      vertretungMinutes: 0,
      indirectMinutes: 0,
      totalMinutes: 0,
      sickDays: 2,
    });
  });
});

describe("hasTimesToCheck and entryMinutes: one entry", () => {
  it.each([
    ["12:00", "08:00"],
    ["10:00", "08:30"],
    ["08:00", "08:00"],
    ["08:00", "25:00"],
    ["07:75", "09:00"],
  ])("%s–%s needs checking and counts 0 minutes", (start, end) => {
    const stored = { startTime: start, endTime: end };

    expect(hasTimesToCheck(stored)).toBe(true);
    expect(entryMinutes(stored)).toBe(0);
  });

  it.each([
    ["08:00", "12:00", 240],
    ["08:15", "08:45", 30],
    ["20:00", "24:00", 240],
  ])("%s–%s is a real span of %i minutes", (start, end, minutes) => {
    const stored = { startTime: start, endTime: end };

    expect(hasTimesToCheck(stored)).toBe(false);
    expect(entryMinutes(stored)).toBe(minutes);
  });

  it("asks nothing about an entry without times", () => {
    expect(hasTimesToCheck({ startTime: null, endTime: null })).toBe(false);
    expect(hasTimesToCheck({ startTime: "08:00", endTime: null })).toBe(false);
    expect(entryMinutes({ startTime: "08:00", endTime: null })).toBe(0);
  });
});
