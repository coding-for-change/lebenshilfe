import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { emptyAssignmentsByWeekday } from "../weekday";
import type { ChildAbsenceItem } from "./timesheet-shell";
import { SchoolAssistantApp } from "./timesheet-shell";

// The Server Actions the time recording calls; these tests never save, so they
// only need to exist.
vi.mock("../actions", () => ({
  confirmWorkEventsAction: vi.fn(),
  createEventAction: vi.fn(),
  createIndirectEventByNameAction: vi.fn(),
  createPoolWorkEventAction: vi.fn(),
  deleteEventAction: vi.fn(),
  submitMonthlyReportAction: vi.fn(),
}));
vi.mock("@/features/children/actions", () => ({
  cancelChildSickAction: vi.fn(),
  reportChildSickAction: vi.fn(),
}));
vi.mock("@/features/vertretung-requests/actions", () => ({
  createVertretungRequestAction: vi.fn(),
  deleteOwnVertretungAction: vi.fn(),
  deleteOwnVertretungRequestAction: vi.fn(),
  lookupVertretungPrefillAction: vi.fn(),
}));
// Sign-out in the sidebar and the settings; not used here.
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

beforeAll(() => {
  // jsdom has neither: the sidebar asks for the viewport width, and Radix
  // measures some of its elements.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
});

const USER_ID = "user-1";
const CHILD = {
  id: "child-1",
  firstName: "Ben",
  lastName: "Beispiel",
  vorviertelstunde: false,
  nachviertelstunde: false,
};

// Monday 1 February 2027 is a new day, week and month. Berlin is UTC+1 in
// winter, so at 00:30 there UTC still has Sunday 31 January, 23:30.
const MONDAY_0030_BERLIN = "2027-01-31T23:30:00.000Z";
const SUNDAY_2330_BERLIN = "2027-01-31T22:30:00.000Z";

function renderAt(now: string, childAbsences: ChildAbsenceItem[] = []) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  const user = userEvent.setup();
  render(
    <SchoolAssistantApp
      currentUser={{
        id: USER_ID,
        name: "Testperson Eins",
        email: "sb@example.test",
      }}
      assignedChildren={[CHILD]}
      events={[]}
      schedules={[]}
      lockedMonthKeys={[]}
      childAbsences={childAbsences}
      assignmentsByWeekday={emptyAssignmentsByWeekday()}
      childSchoolHolidays={[]}
    />,
  );
  return user;
}

const heading = () => screen.getByRole("heading", { level: 1 });
const dayLabel = () => heading().nextElementSibling;
const button = (name: string) => screen.getByRole("button", { name });
// The sidebar and the bottom tab bar both switch tabs.
const openTab = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(screen.getAllByRole("button", { name })[0]);

describe("SchoolAssistantApp: today is the Berlin date", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("at 00:30 in Berlin, before UTC has the new day", () => {
    it("opens the day view on the new day, labelled as today", async () => {
      const user = renderAt(MONDAY_0030_BERLIN);

      expect(heading()).toHaveTextContent("Montag, 1. Februar");
      expect(dayLabel()).toHaveTextContent("Heute");

      // The day before is yesterday, not today.
      await user.click(button("Vorherige Woche"));
      await user.click(screen.getByRole("button", { name: /^So\s*31$/ }));
      expect(heading()).toHaveTextContent("Sonntag, 31. Januar");
      expect(dayLabel()).toHaveTextContent("Gestern");
    });

    it("goes to the new day with Heute in the day view", async () => {
      const user = renderAt(MONDAY_0030_BERLIN);

      await user.click(button("Vorherige Woche"));
      expect(heading()).toHaveTextContent("Montag, 25. Januar");

      await user.click(button("Heute"));
      expect(heading()).toHaveTextContent("Montag, 1. Februar");
      expect(dayLabel()).toHaveTextContent("Heute");
    });

    it("opens the week view on the new week and goes back to it with Heute", async () => {
      const user = renderAt(MONDAY_0030_BERLIN);

      await openTab(user, "Woche");
      expect(heading()).toHaveTextContent("1.–7. Feb");
      expect(screen.getByText("KW 5 · 2027")).toBeInTheDocument();

      await user.click(button("Vorherige Woche"));
      expect(heading()).toHaveTextContent("25.–31. Jan");

      await user.click(button("Heute"));
      expect(heading()).toHaveTextContent("1.–7. Feb");
    });

    it("opens the month view on the new month and goes back to it with Heute", async () => {
      const user = renderAt(MONDAY_0030_BERLIN);

      await openTab(user, "Lehrer Ansicht");
      expect(heading()).toHaveTextContent("Februar 2027");

      await user.click(button("Vorheriger Monat"));
      expect(heading()).toHaveTextContent("Januar 2027");

      await user.click(button("Heute"));
      expect(heading()).toHaveTextContent("Februar 2027");
    });

    it("offers to withdraw an own sick report for the new day", () => {
      renderAt(MONDAY_0030_BERLIN, [
        {
          id: "absence-1",
          childId: CHILD.id,
          date: "2027-02-01",
          note: null,
          createdByUserId: USER_ID,
        },
      ]);

      expect(screen.getByText("Ben Beispiel ist krank gemeldet")).toBeVisible();
      expect(button("Zurücknehmen")).toBeEnabled();
    });
  });

  describe("at 23:30 in Berlin, before midnight", () => {
    it("keeps the previous day, week and month as today", async () => {
      const user = renderAt(SUNDAY_2330_BERLIN, [
        {
          id: "absence-1",
          childId: CHILD.id,
          date: "2027-01-31",
          note: null,
          createdByUserId: USER_ID,
        },
      ]);

      expect(heading()).toHaveTextContent("Sonntag, 31. Januar");
      expect(dayLabel()).toHaveTextContent("Heute");
      expect(button("Zurücknehmen")).toBeEnabled();

      await openTab(user, "Woche");
      expect(heading()).toHaveTextContent("25.–31. Jan");
      expect(screen.getByText("KW 4 · 2027")).toBeInTheDocument();

      await openTab(user, "Lehrer Ansicht");
      expect(heading()).toHaveTextContent("Januar 2027");
    });
  });
});

describe("SchoolAssistantApp on a device set to New York time", () => {
  beforeAll(() => {
    vi.stubEnv("TZ", "America/New_York");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("greets by the Berlin clock", () => {
    // 06:30 in Berlin, 00:30 in New York.
    renderAt("2027-02-01T05:30:00.000Z");

    expect(screen.getByText("Guten Morgen, Testperson")).toBeInTheDocument();
  });

  it("shows the Berlin date as today", () => {
    // 00:30 on Monday in Berlin, still 18:30 on Sunday in New York.
    renderAt(MONDAY_0030_BERLIN);

    expect(heading()).toHaveTextContent("Montag, 1. Februar");
    expect(dayLabel()).toHaveTextContent("Heute");
  });
});
