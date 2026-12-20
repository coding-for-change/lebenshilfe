import { describe, expect, it } from "vitest";
import {
  clampHours,
  einsatzExceeds,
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

describe("einsatzExceeds: the red flag for an Einsatz outside the Stundenplan", () => {
  // The Stundenplan block runs 08:00–12:00.
  it.each([
    ["inside", "08:30", "11:30", false],
    ["exactly on it", "08:00", "12:00", false],
    ["starting earlier", "07:45", "12:00", true],
    ["ending later", "08:00", "12:15", true],
    ["around it", "07:00", "13:00", true],
  ])("is %s for an Einsatz %s, %s–%s", (_, start, end, exceeds) => {
    expect(einsatzExceeds({ startTime: start, endTime: end }, 8, 12)).toBe(
      exceeds,
    );
  });

  it.each([
    [{ startTime: null, endTime: "12:00" }],
    [{ startTime: "08:00", endTime: null }],
    [{ startTime: null, endTime: null }],
  ])("is false without both times (%o)", (einsatz) => {
    expect(einsatzExceeds(einsatz, 8, 12)).toBe(false);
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
