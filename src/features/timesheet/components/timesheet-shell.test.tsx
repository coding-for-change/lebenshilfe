import { render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { Event } from "@/generated/prisma";
import { emptyAssignmentsByWeekday } from "../weekday";

// The Server Actions the app's components import, replaced by mocks: these
// tests only render the app.
vi.mock("../actions", () => ({
  createEventAction: vi.fn(),
  createPoolWorkEventAction: vi.fn(),
  createIndirectEventByNameAction: vi.fn(),
  deleteEventAction: vi.fn(),
  submitMonthlyReportAction: vi.fn(),
  confirmWorkEventsAction: vi.fn(),
}));
vi.mock("@/features/children/actions", () => ({
  searchAssignedChildrenAction: vi.fn(),
  reportChildSickAction: vi.fn(),
  cancelChildSickAction: vi.fn(),
}));
vi.mock("@/features/vertretung-requests/actions", () => ({
  createVertretungRequestAction: vi.fn(),
  lookupVertretungPrefillAction: vi.fn(),
  deleteOwnVertretungAction: vi.fn(),
  deleteOwnVertretungRequestAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ authClient: {} }));
// Rendered outside Next.js: no app router.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

import { SchoolAssistantApp } from "./timesheet-shell";

// The sidebar asks the browser for the screen width.
beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});

type EntryWithChild = ComponentProps<
  typeof SchoolAssistantApp
>["events"][number];

/** An unsigned work entry, as an admin restored or corrected it. */
function unsignedEntry(id: string, isoDate: string): EntryWithChild {
  return {
    id,
    childId: "child-1",
    poolId: null,
    userId: "sb-1",
    type: "WORK",
    date: new Date(`${isoDate}T00:00:00.000Z`),
    startTime: "08:00",
    endTime: "12:00",
    note: null,
    signatureKey: null,
    previousSignatureKey: null,
    deleted: false,
    replacesEventId: null,
    requestId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    child: { firstName: "Mia", lastName: "Beispiel" },
  } satisfies Event & { child: { firstName: string; lastName: string } };
}

function renderApp(
  props: Pick<
    ComponentProps<typeof SchoolAssistantApp>,
    "events" | "awaitingConfirmation"
  >,
) {
  render(
    <SchoolAssistantApp
      currentUser={{ id: "sb-1", name: "Sam Muster", email: "sb@example.test" }}
      assignedChildren={[
        {
          id: "child-1",
          firstName: "Mia",
          lastName: "Beispiel",
          vorviertelstunde: false,
          nachviertelstunde: false,
        },
      ]}
      schedules={[]}
      lockedMonthKeys={[]}
      childAbsences={[]}
      assignmentsByWeekday={emptyAssignmentsByWeekday()}
      childSchoolHolidays={[]}
      {...props}
    />,
  );
}

// Review of #380, N1: the start page loads only the months around today
// (`events`). The entries to confirm come separately, of any date, so an
// entry an admin restored in an older month can still be confirmed.
describe("SchoolAssistantApp: entries to confirm", () => {
  it("asks to confirm the entries it is given, also of a month it has not loaded, with the year", () => {
    renderApp({
      events: [],
      awaitingConfirmation: [unsignedEntry("old", "2026-03-02")],
    });

    const dialog = screen.getByRole("dialog", {
      name: "Änderungen bestätigen",
    });
    expect(
      within(dialog).getByText("Montag, 2. März 2026"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Mia Beispiel")).toBeInTheDocument();
  });

  it("does not take the entries to confirm from the loaded months", () => {
    // The page passes both lists; an unsigned entry in `events` is also in
    // `awaitingConfirmation`. Here it is not, so no dialog may open.
    renderApp({
      events: [unsignedEntry("recent", "2026-11-02")],
      awaitingConfirmation: [],
    });

    expect(
      screen.queryByRole("dialog", { name: "Änderungen bestätigen" }),
    ).not.toBeInTheDocument();
  });
});
