import { describe, expect, it } from "vitest";
import {
  clampHours,
  einsatzHomeBlock,
  einsatzOutsideBlocks,
  END_HOUR,
  hoursToTime,
  packEvents,
  parseTime,
  snapHours,
  START_HOUR,
  type CalendarEvent,
} from "./week-utils";

// The layout helpers of the admin week calendar: where a block sits in the
// hour grid, how overlapping blocks share a day column, and when a logged
// Einsatz gets the red "outside the Stundenplan" flag. They work on hours of
// the day only. The calendar's dates (which day a column is) are tested with
// the fix for the summer-time drift in week-utils.test.ts.

/** A block on a weekday; times as fractional hours (8.5 = 08:30). */
function block(
  id: string,
  startHour: number,
  endHour: number,
  weekday = 0,
): CalendarEvent {
  return { layer: "event", weekday, startHour, endHour, id, label: id };
}

/** Column and column count of each block, by id. */
function layout(events: CalendarEvent[]) {
  return Object.fromEntries(
    packEvents(events).map((e) => [e.id, { col: e.col, cols: e.cols }]),
  );
}

describe("packEvents: overlapping blocks share the day column", () => {
  it("returns nothing for no blocks", () => {
    expect(packEvents([])).toEqual([]);
  });

  it("gives a block on its own the full width, and keeps its fields", () => {
    const einsatz: CalendarEvent = {
      ...block("a", 8, 12),
      sublabel: "Erika Beispiel",
      eventKind: "work",
    };

    expect(packEvents([einsatz])).toEqual([{ ...einsatz, col: 0, cols: 1 }]);
  });

  it("puts two overlapping blocks side by side, the longer one first when they start together", () => {
    expect(layout([block("short", 8, 9), block("long", 8, 12)])).toEqual({
      long: { col: 0, cols: 2 },
      short: { col: 1, cols: 2 },
    });
  });

  it("orders by start time, whatever order the blocks come in", () => {
    expect(layout([block("later", 9, 11), block("earlier", 8, 10)])).toEqual({
      earlier: { col: 0, cols: 2 },
      later: { col: 1, cols: 2 },
    });
  });

  it("does not count blocks that only touch as overlapping", () => {
    expect(layout([block("morning", 8, 10), block("noon", 10, 12)])).toEqual({
      morning: { col: 0, cols: 1 },
      noon: { col: 0, cols: 1 },
    });
  });

  it("keeps a block that only touches a group of overlapping blocks at full width", () => {
    // a and b overlap each other and share the column. c starts when both
    // end, so it is not part of their group and keeps the full width.
    expect(
      layout([block("a", 8, 10), block("b", 8, 10), block("c", 10, 12)]),
    ).toEqual({
      a: { col: 0, cols: 2 },
      b: { col: 1, cols: 2 },
      c: { col: 0, cols: 1 },
    });
  });

  it("gives every block of a chain of overlaps the same width", () => {
    // a overlaps b, b overlaps c, but a and c do not meet: all three are one
    // group of two columns, and c reuses the column a has left.
    expect(
      layout([block("a", 8, 10), block("b", 9, 11), block("c", 10.5, 12)]),
    ).toEqual({
      a: { col: 0, cols: 2 },
      b: { col: 1, cols: 2 },
      c: { col: 0, cols: 2 },
    });
  });

  it("puts a later block into the first free column, at the group's width", () => {
    expect(
      layout([
        block("day", 8, 13),
        block("two", 8, 10),
        block("one", 8, 9),
        block("after", 10, 11),
      ]),
    ).toEqual({
      day: { col: 0, cols: 3 },
      two: { col: 1, cols: 3 },
      one: { col: 2, cols: 3 },
      // Column 1 is free again from 10:00.
      after: { col: 1, cols: 3 },
    });
  });

  it("sizes separate groups on the same day on their own", () => {
    expect(
      layout([block("a", 8, 9), block("b", 8, 9), block("alone", 12, 13)]),
    ).toEqual({
      a: { col: 0, cols: 2 },
      b: { col: 1, cols: 2 },
      alone: { col: 0, cols: 1 },
    });
  });

  it("lays out each weekday on its own", () => {
    expect(
      layout([block("monday", 8, 12, 0), block("tuesday", 8, 12, 1)]),
    ).toEqual({
      monday: { col: 0, cols: 1 },
      tuesday: { col: 0, cols: 1 },
    });
  });
});

describe("einsatzOutsideBlocks: the red flag for an Einsatz outside the Stundenplan", () => {
  const single = [{ startHour: 8, endHour: 12 }];
  const split = [
    { startHour: 8, endHour: 10 },
    { startHour: 11, endHour: 13 },
  ];

  it.each([
    ["inside", "08:30", "11:30", false],
    ["exactly on it", "08:00", "12:00", false],
    ["starting earlier", "07:45", "12:00", true],
    ["ending later", "08:00", "12:15", true],
    ["around it", "07:00", "13:00", true],
  ])("with one block is %s for an Einsatz %s, %s–%s", (_, start, end, out) => {
    expect(
      einsatzOutsideBlocks({ startTime: start, endTime: end }, single),
    ).toBe(out);
  });

  it.each([
    ["the first block", "08:00", "10:00", false],
    ["the second block", "11:00", "13:00", false],
    ["inside the first block", "08:15", "09:45", false],
    ["through the break", "08:00", "13:00", true],
    ["starting before the first block", "07:30", "10:00", true],
    ["only in the break", "10:15", "10:45", true],
    ["ending after the second block", "12:00", "13:15", true],
    ["from the first block into the break", "09:00", "10:30", true],
  ])("with a split Stundenplan is %s for %s–%s", (_, start, end, out) => {
    expect(
      einsatzOutsideBlocks({ startTime: start, endTime: end }, split),
    ).toBe(out);
  });

  it("counts blocks that touch or overlap as one", () => {
    const touching = [
      { startHour: 8, endHour: 10 },
      { startHour: 10, endHour: 12 },
    ];
    const overlapping = [
      { startHour: 8, endHour: 11 },
      { startHour: 10, endHour: 12 },
    ];
    const einsatz = { startTime: "08:00", endTime: "12:00" };
    expect(einsatzOutsideBlocks(einsatz, touching)).toBe(false);
    expect(einsatzOutsideBlocks(einsatz, overlapping)).toBe(false);
  });

  it("flags an Einsatz when the day has no block", () => {
    expect(
      einsatzOutsideBlocks({ startTime: "08:00", endTime: "09:00" }, []),
    ).toBe(true);
  });

  it.each([
    [{ startTime: null, endTime: "12:00" }],
    [{ startTime: "08:00", endTime: null }],
    [{ startTime: null, endTime: null }],
  ])("is false without both times (%o)", (einsatz) => {
    expect(einsatzOutsideBlocks(einsatz, single)).toBe(false);
  });
});

describe("einsatzHomeBlock: the one block an Einsatz is listed under", () => {
  const split = [
    { startHour: 11, endHour: 13 },
    { startHour: 8, endHour: 10 },
  ];

  it.each([
    ["inside the first block (by time)", "08:00", "10:00", 1],
    ["inside the second block", "11:00", "13:00", 0],
    [
      "through the break, equal overlap: the earlier block",
      "08:00",
      "13:00",
      1,
    ],
    ["more overlap in the later block", "09:30", "13:00", 0],
    [
      "only in the second block, starting early in the break",
      "10:30",
      "12:00",
      0,
    ],
    ["in no block: the first block of the day", "10:15", "10:45", 1],
  ])("is %s for %s–%s", (_, start, end, home) => {
    expect(einsatzHomeBlock({ startTime: start, endTime: end }, split)).toBe(
      home,
    );
  });

  it("picks the block with most overlap, not the first one touched", () => {
    const blocks = [
      { startHour: 7.25, endHour: 8 },
      { startHour: 8.25, endHour: 13 },
    ];
    expect(
      einsatzHomeBlock({ startTime: "07:15", endTime: "13:00" }, blocks),
    ).toBe(1);
  });

  it("resolves blocks with the same start by their end, whatever the order", () => {
    const einsatz = { startTime: "07:00", endTime: "07:30" };
    const a = { startHour: 8, endHour: 9 };
    const b = { startHour: 8, endHour: 10 };
    expect(einsatzHomeBlock(einsatz, [a, b])).toBe(0);
    expect(einsatzHomeBlock(einsatz, [b, a])).toBe(1);
  });

  it("is the first block without times and -1 without blocks", () => {
    expect(einsatzHomeBlock({ startTime: null, endTime: null }, split)).toBe(1);
    expect(einsatzHomeBlock({ startTime: "08:00", endTime: "09:00" }, [])).toBe(
      -1,
    );
  });
});

describe("hours of the grid", () => {
  it.each([
    ["00:00", 0],
    ["08:30", 8.5],
    ["12:15", 12.25],
    ["20:45", 20.75],
  ])("reads %s as %f hours", (time, hours) => {
    expect(parseTime(time)).toBe(hours);
  });

  it.each([
    [8.5, "08:30"],
    [12.25, "12:15"],
    [0, "00:00"],
    // Rounded to the minute, carrying into the next hour.
    [7.9999, "08:00"],
    [10 + 59.6 / 60, "11:00"],
    [10 + 20.4 / 60, "10:20"],
  ])("writes %f hours as %s", (hours, time) => {
    expect(hoursToTime(hours)).toBe(time);
  });

  it.each([
    [8.1, 8],
    [8.13, 8.25],
    [8.125, 8.25],
    [8.37, 8.25],
    [8.38, 8.5],
    [8.9, 9],
  ])("snaps %f hours to the quarter hour %f", (hours, snapped) => {
    expect(snapHours(hours)).toBe(snapped);
  });

  it("keeps a dragged time inside the visible hours, 06:00 to 21:00", () => {
    expect([START_HOUR, END_HOUR]).toEqual([6, 21]);
    expect(clampHours(5.5)).toBe(6);
    expect(clampHours(6)).toBe(6);
    expect(clampHours(14.25)).toBe(14.25);
    expect(clampHours(21)).toBe(21);
    expect(clampHours(22.75)).toBe(21);
  });
});
