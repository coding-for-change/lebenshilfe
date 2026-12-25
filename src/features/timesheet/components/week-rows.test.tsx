import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { describeInEachTimeZone } from "../../../../tests/time-zone";
import { WeekRows } from "./week-rows";
import { WeekStrip } from "./week-strip";
import type { OwnWeekPlan } from "./own-day";

// The Schulbegleiter's week as one row per day, and the day view's week strip
// with the same marks (decided by the developer 2026-12-25).

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const base = { startTime: "08:00", endTime: "10:00", childId: "ben" };
const plan: OwnWeekPlan = {
  assignedChildren: [
    {
      id: "ben",
      firstName: "Ben",
      lastName: "Beispiel",
      vorviertelstunde: false,
      nachviertelstunde: false,
    },
  ],
  events: [
    { ...base, id: "mo", date: day("2026-12-14"), type: "WORK" },
    {
      id: "mo2",
      date: day("2026-12-14"),
      type: "INDIRECT",
      startTime: "13:00",
      endTime: "13:30",
      childId: null,
    },
    {
      id: "mi",
      date: day("2026-12-16"),
      type: "SICK",
      startTime: null,
      endTime: null,
      childId: null,
    },
    // Stored before #399.
    {
      ...base,
      id: "fr",
      date: day("2026-12-18"),
      type: "WORK",
      endTime: "07:00",
    },
  ],
  schedules: [
    {
      id: "di",
      childId: "ben",
      date: "2026-12-15",
      weekday: 1,
      startTime: "08:00",
      endTime: "12:00",
      source: "plan",
    },
  ],
  childSchoolHolidays: [
    {
      childId: "ben",
      startDate: "2026-12-17",
      endDate: "2026-12-17",
      name: "Winterferien",
    },
  ],
  assignedChildIdsByDate: { "2026-12-15": ["ben"] },
  substituteOn: [],
  // Saturday: a Vertretung by a typed name, and one an admin has assigned
  // (its entry shows instead), and indirect work.
  pendingVertretungRequests: [
    {
      id: "r1",
      date: "2026-12-19",
      childNameText: "Max Muster",
      startTime: "09:00",
      endTime: "10:00",
      status: "PENDING",
    },
    {
      id: "r2",
      date: "2026-12-19",
      childNameText: "Tom Erledigt",
      startTime: "11:00",
      endTime: "12:00",
      status: "RESOLVED",
    },
  ],
  pendingIndirectRequests: [
    {
      id: "r3",
      date: "2026-12-19",
      childNameText: "Ida Muster",
      startTime: "13:00",
      endTime: "14:00",
      note: null,
    },
  ],
};

describeInEachTimeZone("the Schulbegleiter's week", () => {
  it("has a row per day with names, times, marks and the day's hours, and opens the day tapped", async () => {
    const onSelectDay = vi.fn();
    render(
      <WeekRows
        anchorDate={day("2026-12-16")}
        today={day("2026-12-15")}
        selectedChildIds={["ben"]}
        plan={plan}
        onSelectDay={onSelectDay}
      />,
    );
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(7);
    expect(rows[0]).toHaveTextContent("Ben Beispiel, erfasst08:00–10:00");
    expect(rows[0]).toHaveTextContent("Indirekte Leistung");
    expect(rows[0]).toHaveTextContent("2h 30m");
    expect(rows[1]).toHaveTextContent("Ben Beispiel, Stundenplan08:00–12:00");
    expect(rows[1].querySelector("[data-rail=planned]")).not.toBeNull();
    expect(within(rows[1]).getByText("15")).toHaveAttribute(
      "aria-current",
      "date",
    );
    expect(within(rows[2]).getAllByText("Krank").length).toBeGreaterThan(0);
    expect(rows[3]).toHaveTextContent("Winterferien");
    expect(rows[4]).toHaveTextContent("Zeiten prüfen");
    expect(rows[5]).toHaveTextContent(
      "Max Muster, erfasst09:00–10:00wird geprüft",
    );
    expect(
      within(rows[5]).getByRole("img", { name: "Vertretung" }),
    ).toBeInTheDocument();
    expect(rows[5]).toHaveTextContent(
      "Ida Muster, erfasst13:00–14:00indirektwird geprüft",
    );
    expect(rows[5]).not.toHaveTextContent("Tom Erledigt");
    expect(rows[6]).toHaveTextContent("Nichts geplant oder erfasst");

    await userEvent.click(within(rows[1]).getByRole("button"));
    expect(onSelectDay).toHaveBeenCalledWith(day("2026-12-15"));
  });

  it("marks the same in the day view's strip, and opens the day tapped", async () => {
    const onSelectDate = vi.fn();
    render(
      <WeekStrip
        selectedDate={day("2026-12-16")}
        onSelectDate={onSelectDate}
        today={day("2026-12-15")}
        plan={plan}
      />,
    );
    const button = (name: RegExp) => screen.getByRole("button", { name });
    expect(button(/^Mo\s*14/)).toHaveAttribute("title", "erfasst");
    expect(button(/^Di\s*15/)).toHaveAttribute("title", "geplant");
    expect(button(/^Mi\s*16/)).toHaveAttribute("title", "Krank");
    expect(button(/^Mi\s*16/)).toHaveAttribute("aria-pressed", "true");
    expect(button(/^Do\s*17/)).toHaveAttribute("title", "Ferien");
    expect(button(/^Sa\s*19/)).toHaveAttribute("title", "erfasst");
    expect(button(/^So\s*20/)).not.toHaveAttribute("title");

    await userEvent.click(button(/^Do\s*17/));
    expect(onSelectDate).toHaveBeenCalledWith(day("2026-12-17"));
  });
});
