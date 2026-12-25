import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CalendarGrid } from "./calendar-grid";
import { WeekRows } from "./week-rows";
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
      <WeekRows
        anchorDate={day(MONDAY)}
        today={day(MONDAY)}
        selectedChildIds={["mia"]}
        plan={{
          assignedChildren: [],
          events: [],
          schedules: [],
          childSchoolHolidays: [],
          assignedChildIdsByDate: {},
          substituteOn: [vertretung(start, end)],
        }}
        onSelectDay={vi.fn()}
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

describe("the month of the Lehrer Ansicht", () => {
  const work = {
    id: "e1",
    date: day("2026-12-15"),
    type: "WORK" as const,
    startTime: "08:00",
    endTime: "10:00",
    childId: "ben",
  };

  function renderMonth(year = 2026, month = 12) {
    const onSelectDay = vi.fn();
    render(
      <CalendarGrid
        year={year}
        month={month}
        today={day(MONDAY)}
        selectedDate={day("2026-12-16")}
        events={[
          work,
          {
            ...work,
            id: "e2",
            date: day("2026-12-16"),
            type: "SICK",
            startTime: null,
            endTime: null,
            childId: null,
          },
        ]}
        onSelectDay={onSelectDay}
        holidays={[
          {
            childId: "ben",
            startDate: "2026-12-24",
            endDate: "2027-01-08",
            name: "Weihnachtsferien",
          },
        ]}
        substituteOn={[vertretung("08:00", "10:00")]}
      />,
    );
    return onSelectDay;
  }

  it("marks recorded days, a planned Vertretung, a sick day and the holidays like the week", async () => {
    const onSelectDay = renderMonth();
    const cell = (n: string) => screen.getAllByRole("button", { name: n })[0];
    expect(cell("15")).toHaveAttribute("title", "erfasst");
    expect(cell("15").querySelector("[data-rail=recorded]")).not.toBeNull();
    expect(cell("14").querySelector("[data-rail=planned]")).not.toBeNull();
    expect(cell("16")).toHaveAttribute("title", "Krank");
    expect(cell("16")).toHaveClass("border-primary");
    expect(cell("24")).toHaveAttribute(
      "title",
      "Schulferien · Weihnachtsferien",
    );
    expect(cell("17")).not.toHaveAttribute("title");
    // Their name stands once, under the month.
    expect(screen.getByText("Weihnachtsferien")).toBeVisible();

    await userEvent.click(cell("15"));
    expect(onSelectDay).toHaveBeenCalledWith(day("2026-12-15"));
  });

  it.each([
    // Monday 1 February to Sunday 28 February.
    [2027, 2, 28],
    [2026, 12, 35],
    [2026, 8, 42],
  ])("shows only the weeks %s-%s has", (year, month, count) => {
    renderMonth(year, month);
    expect(screen.getAllByRole("button")).toHaveLength(count);
  });
});
