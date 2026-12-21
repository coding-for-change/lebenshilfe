import { describe, expect, it } from "vitest";
import { holidayOn, holidayRefusal, schoolOffLabel } from "./school-holiday";

// A day the child has no school (#424): the holiday that covers it, and the
// refusal that names it, the same in the form and on the server.

const AUTUMN = {
  name: "Herbstferien",
  startDate: "2025-09-29",
  endDate: "2025-10-10",
};
const UNITY_DAY = {
  name: "Tag der Deutschen Einheit",
  startDate: "2025-10-03",
  endDate: "2025-10-03",
};

describe("holidayOn", () => {
  it.each([
    ["the first day", "2025-09-29"],
    ["a day inside", "2025-10-06"],
    ["the last day", "2025-10-10"],
  ])("finds a holiday on %s, both ends included", (_what, day) => {
    expect(holidayOn([AUTUMN], day)).toBe(AUTUMN);
  });

  it.each([
    ["the day before", "2025-09-28"],
    ["the day after", "2025-10-11"],
  ])("finds nothing on %s", (_what, day) => {
    expect(holidayOn([AUTUMN], day)).toBeNull();
  });

  it("finds nothing without holidays", () => {
    expect(holidayOn([], "2025-10-03")).toBeNull();
  });

  it("names the public holiday inside the school holidays, in any order", () => {
    expect(holidayOn([AUTUMN, UNITY_DAY], "2025-10-03")).toBe(UNITY_DAY);
    expect(holidayOn([UNITY_DAY, AUTUMN], "2025-10-03")).toBe(UNITY_DAY);
    expect(holidayOn([AUTUMN, UNITY_DAY], "2025-10-02")).toBe(AUTUMN);
  });

  it("of two that start on the same day, names the one that ends first", () => {
    const week = {
      name: "Woche",
      startDate: "2025-10-06",
      endDate: "2025-10-10",
    };
    const day = { name: "Tag", startDate: "2025-10-06", endDate: "2025-10-06" };

    expect(holidayOn([AUTUMN, week, day], "2025-10-06")).toBe(day);
    expect(holidayOn([day, week, AUTUMN], "2025-10-06")).toBe(day);
  });
});

describe("the refusal", () => {
  it("names the day and the holiday", () => {
    expect(holidayRefusal("2025-10-03", "Tag der Deutschen Einheit")).toBe(
      "Am 3. Oktober ist schulfrei (Tag der Deutschen Einheit).",
    );
    expect(holidayRefusal("2026-12-01", "Pädagogischer Tag")).toBe(
      "Am 1. Dezember ist schulfrei (Pädagogischer Tag).",
    );
  });

  it("names only the day for a holiday without a name", () => {
    expect(holidayRefusal("2026-03-01", null)).toBe(
      "Am 1. März ist schulfrei.",
    );
    expect(schoolOffLabel(null)).toBe("schulfrei");
    expect(schoolOffLabel("Herbstferien")).toBe("schulfrei (Herbstferien)");
  });
});
