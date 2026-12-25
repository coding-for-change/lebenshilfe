import { describe, expect, it } from "vitest";
import { holidayTitle } from "./holiday-title";

describe("holidayTitle", () => {
  it("names the holidays and their last day, or says Schulferien", () => {
    expect(holidayTitle({ name: "Herbstferien", endDate: "2026-10-30" })).toBe(
      "Ferien (Herbstferien, bis 30.10.2026)",
    );
    expect(holidayTitle({ name: null, endDate: "2026-12-31" })).toBe(
      "Ferien (Schulferien, bis 31.12.2026)",
    );
  });
});
