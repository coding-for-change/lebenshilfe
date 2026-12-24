import { describe, expect, it } from "vitest";
import { formLessons, weeklyBlocksOn } from "./day-lessons";
import type { PlanVersion } from "@/lib/schedule";

// The Stundenplan a calendar day hands to the Zuweisung form: the date's own
// or weekly one, and the weekly one of its weekday.

const MONDAY = "2026-11-16";
const version = (weekday: number, startTime: string): PlanVersion => ({
  id: `v${weekday}`,
  weekday,
  validFrom: "2026-01-01",
  blocks: [{ id: `b${weekday}`, startTime, endTime: "12:00" }],
});

describe("weeklyBlocksOn", () => {
  it("gives the weekday's blocks, none for a weekday without school, and null without any Stundenplan", () => {
    const versions = [version(0, "08:00"), version(1, "09:00")];
    expect(weeklyBlocksOn(versions, MONDAY)).toEqual(versions[0].blocks);
    expect(weeklyBlocksOn(versions, "2026-11-18")).toEqual([]);
    expect(weeklyBlocksOn(versions, "2025-12-29")).toBeNull();
  });
});

describe("formLessons", () => {
  it("gives the date's own Stundenplan next to the weekly one", () => {
    expect(
      formLessons([version(0, "08:00")], {
        date: MONDAY,
        source: "day",
        planned: true,
        blocks: [{ id: "d", startTime: "09:00", endTime: "11:00" }],
      }),
    ).toEqual({
      day: [{ start: "09:00", end: "11:00" }],
      weekly: [{ start: "08:00", end: "12:00" }],
    });
  });

  it("gives null for both without any Stundenplan", () => {
    expect(
      formLessons([], {
        date: MONDAY,
        source: "plan",
        planned: false,
        blocks: [],
      }),
    ).toEqual({ day: null, weekly: null });
  });
});
