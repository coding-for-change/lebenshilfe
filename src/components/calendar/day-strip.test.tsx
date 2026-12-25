import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DayStrip, type StripDay } from "./day-strip";

// The phone's week in both admin calendars: one rail per day in the look of
// the blocks' rails (decided by the developer 2026-12-25).

const DAYS: StripDay[] = [
  { isoDate: "2026-10-19", mark: "recorded", tint: null },
  { isoDate: "2026-10-20", mark: "check", tint: "vertretung" },
  { isoDate: "2026-10-21", mark: "planned", tint: null },
  { isoDate: "2026-10-22", mark: null, tint: "sick" },
  { isoDate: "2026-10-23", mark: "over", tint: "sbSick" },
  { isoDate: "2026-10-24", mark: null, tint: "holiday" },
  { isoDate: "2026-10-25", mark: null, tint: null },
];

describe("DayStrip", () => {
  it("says how each day stands, in words too, and opens the day tapped", async () => {
    const onSelect = vi.fn();
    render(
      <DayStrip
        days={DAYS}
        selected={1}
        today="2026-10-21"
        inert={false}
        onSelect={onSelect}
      />,
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("title"))).toEqual([
      "erfasst",
      "etwas zu prüfen",
      "geplant",
      "Kind krank",
      "Schulbegleiter krank, nur Überstunden",
      "Ferien",
      null,
    ]);
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent(
      "Di20",
    );
    expect(screen.getByText("21")).toHaveAttribute("aria-current", "date");

    await userEvent.click(buttons[3]);
    expect(onSelect).toHaveBeenCalledWith(3);
  });
});
