import { describe, expect, it } from "vitest";
import { doubleBookings } from "./double-booking";

const child = (
  name: string,
  lessons: [string, string],
  window: [string, string] | null,
) => ({
  id: name,
  name,
  lessons: [{ start: lessons[0], end: lessons[1] }],
  windows: window
    ? [{ start: window[0], end: window[1] }]
    : [{ start: null, end: null }],
});

describe("doubleBookings", () => {
  it("names both children and the time they share", () => {
    expect(
      doubleBookings([
        child("Lena", ["08:00", "12:00"], null),
        child("Tom", ["10:00", "14:00"], ["11:00", "13:00"]),
      ]),
    ).toEqual([
      { names: ["Lena", "Tom"], spans: [{ start: "11:00", end: "12:00" }] },
    ]);
  });

  it("counts only time within the lessons, and allows times that touch", () => {
    expect(
      doubleBookings([
        // Reaches to 13:00, but her lessons end at 12:00.
        child("Lena", ["08:00", "12:00"], ["08:00", "13:00"]),
        child("Tom", ["12:00", "14:00"], null),
        { id: "x", name: "Ohne", lessons: [], windows: [] },
      ]),
    ).toEqual([]);
  });
});
