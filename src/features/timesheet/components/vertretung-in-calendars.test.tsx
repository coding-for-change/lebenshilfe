import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CalendarGrid } from "./calendar-grid";
import { WeekGrid } from "./week-grid";
import type { VertretungDay } from "./timesheet-shell";

// A planned Vertretung in the Schulbegleiter's week and month: with its time,
// or saying that the time is not known (the child has no Stundenplan and the
// replaced person no times).

const MONDAY = "2026-12-14";
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function vertretung(
  startTime: string | null,
  endTime: string | null,
): VertretungDay {
  return {
    id: "v1",
    date: MONDAY,
    childId: "mia",
    childName: "Mia Vertretungskind",
    startTime,
    endTime,
    vorviertelstunde: false,
    nachviertelstunde: false,
    sbRequestId: null,
  };
}

describe.each([
  { start: "08:00", end: "10:00", text: "08:00–10:00" },
  { start: null, end: null, text: "Zeit nicht bekannt" },
])("a Vertretung shown as $text", ({ start, end, text }) => {
  it("in the week", () => {
    render(
      <WeekGrid
        anchorDate={day(MONDAY)}
        today={day(MONDAY)}
        childList={[]}
        selectedChildIds={["mia"]}
        events={[]}
        schedules={[]}
        assignedChildIdsByDate={{}}
        onSelectDay={vi.fn()}
        substituteOn={[vertretung(start, end)]}
      />,
    );
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("in the month", () => {
    render(
      <CalendarGrid
        year={2026}
        month={12}
        today={day(MONDAY)}
        selectedDate={day(MONDAY)}
        events={[]}
        onSelectDay={vi.fn()}
        substituteOn={[vertretung(start, end)]}
      />,
    );
    expect(
      screen.getByTitle(`Vertretung · Mia Vertretungskind · ${text}`),
    ).toBeInTheDocument();
  });
});
