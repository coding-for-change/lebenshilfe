import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { describeInEachTimeZone } from "../../../../tests/time-zone";
import { emptyAssignmentsByWeekday } from "../weekday";
import { TabWoche } from "./tab-woche";

// The week view heads each week "KW <week> · <year>". The year is the one the
// ISO week belongs to (the year of its Thursday), not the calendar year of the
// day the view is anchored on (#441). The week from Monday 28 December 2026 to
// Sunday 3 January 2027 is week 53 of 2026 on every one of its days, and the
// week of 30 December 2024 is week 1 of 2025. The arrows move the anchor day
// by 7 days, so the anchor can be any weekday.

function renderWeek(anchor: string) {
  const day = new Date(`${anchor}T00:00:00.000Z`);
  render(
    <TabWoche
      anchorDate={day}
      onAnchorDateChange={vi.fn()}
      today={day}
      onSelectDay={vi.fn()}
      onRequestNewEntry={vi.fn()}
      assignedChildren={[]}
      selectedChildIds={[]}
      onSelectedChildIdsChange={vi.fn()}
      events={[]}
      schedules={[]}
      assignmentsByWeekday={emptyAssignmentsByWeekday()}
    />,
  );
}

describeInEachTimeZone(
  "the week view's KW heading at the turn of the year",
  () => {
    describe("names the year the ISO week belongs to (#441)", () => {
      it.each([
        ["Monday 28 December 2026", "2026-12-28", "KW 53 · 2026"],
        ["Friday 1 January 2027", "2027-01-01", "KW 53 · 2026"],
        ["Sunday 3 January 2027", "2027-01-03", "KW 53 · 2026"],
        ["Monday 4 January 2027", "2027-01-04", "KW 1 · 2027"],
        ["Monday 30 December 2024", "2024-12-30", "KW 1 · 2025"],
        ["Friday 3 January 2025", "2025-01-03", "KW 1 · 2025"],
        // Thursday 1 January 2026 is still 31 December on a clock west of
        // Greenwich, so the year must be read in UTC.
        ["Monday 29 December 2025", "2025-12-29", "KW 1 · 2026"],
      ])("anchored on %s (%s) reads %s", (_, anchor, heading) => {
        renderWeek(anchor);

        expect(screen.getByText(heading)).toBeInTheDocument();
      });
    });
  },
);
