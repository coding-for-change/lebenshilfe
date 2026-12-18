import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Event } from "@/generated/prisma";
import { emptyAssignmentsByWeekday } from "../weekday";

// The Server Actions the day view can call; no test here calls one.
vi.mock("../actions", () => ({ deleteEventAction: vi.fn() }));
vi.mock("@/features/children/actions", () => ({
  cancelChildSickAction: vi.fn(),
}));
vi.mock("@/features/vertretung-requests/actions", () => ({
  deleteOwnVertretungAction: vi.fn(),
  deleteOwnVertretungRequestAction: vi.fn(),
}));

import { TabDay } from "./tab-day";

const MONDAY = new Date("2026-11-02T00:00:00.000Z");

type Entry = Event & { child: { firstName: string; lastName: string } };

function entry(overrides: Partial<Entry>): Entry {
  return {
    id: "entry",
    childId: "child-1",
    poolId: null,
    userId: "sb-1",
    type: "WORK",
    date: MONDAY,
    startTime: "08:00",
    endTime: "12:00",
    note: null,
    signatureKey: null,
    deleted: false,
    replacesEventId: null,
    createdAt: MONDAY,
    updatedAt: MONDAY,
    child: { firstName: "Mia", lastName: "Beispiel" },
    ...overrides,
  };
}

function renderDay(events: Entry[]) {
  render(
    <TabDay
      currentUserId="sb-1"
      selectedDate={MONDAY}
      today={MONDAY}
      onSelectDate={vi.fn()}
      onRequestNewEntry={vi.fn()}
      events={events}
      lockedMonths={new Set()}
      assignedChildren={[]}
      childAbsences={[]}
      schedules={[]}
      childSchoolHolidays={[]}
      assignmentsByWeekday={emptyAssignmentsByWeekday()}
    />,
  );
}

// The end-to-end tests find the day's entries by these roles.
it("lists the day's work and indirect entries as the list Einträge, one item each", () => {
  renderDay([
    entry({ id: "work" }),
    entry({ id: "indirect", type: "INDIRECT", startTime: "13:00" }),
  ]);

  const list = screen.getByRole("list", { name: "Einträge" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
});

it("shows no list of entries on a day without any", () => {
  renderDay([]);

  expect(screen.queryByRole("list", { name: "Einträge" })).toBeNull();
});
