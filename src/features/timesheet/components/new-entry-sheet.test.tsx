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
import { NewEntrySheet } from "./new-entry-sheet";

// The Server Actions the form calls on submit; these tests never submit, so
// they only need to exist.
vi.mock("../actions", () => ({
  createEventAction: vi.fn(),
  createIndirectEventByNameAction: vi.fn(),
  createPoolWorkEventAction: vi.fn(),
}));
vi.mock("@/features/children/actions", () => ({
  reportChildSickAction: vi.fn(),
}));
vi.mock("@/features/vertretung-requests/actions", () => ({
  createVertretungRequestAction: vi.fn(),
  lookupVertretungPrefillAction: vi.fn(),
}));

/** Opens the form at `now` (UTC) with `defaultDate` preselected, as the shell does. */
function openForm(now: string, defaultDate: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  render(
    <NewEntrySheet
      open
      onOpenChange={() => {}}
      defaultDate={new Date(`${defaultDate}T00:00:00.000Z`)}
      assignedChildren={[]}
      assignmentsByWeekday={emptyAssignmentsByWeekday()}
      currentUserName="Testperson Eins"
      schedules={[]}
    />,
  );
  return screen.getByLabelText("Datum");
}

describe("NewEntrySheet date field", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Berlin is UTC+1 in winter: 23:30 UTC on 30 November is 00:30 on
  // 1 December in Berlin, while UTC still has 30 November.
  it("allows today's Berlin date at 00:30 in Berlin, but not tomorrow", () => {
    const date = openForm("2026-11-30T23:30:00.000Z", "2026-12-01");

    expect(date).toHaveAttribute("max", "2026-12-01");
    expect(date).toHaveValue("2026-12-01");
  });

  it("pulls a future date back to today's Berlin date at 00:30 in Berlin", () => {
    const date = openForm("2026-11-30T23:30:00.000Z", "2026-12-02");

    expect(date).toHaveValue("2026-12-01");
  });

  it("allows today's Berlin date at 00:30 in Berlin in summer time", () => {
    // UTC+2: 22:30 UTC on 30 June is 00:30 on 1 July in Berlin.
    const date = openForm("2026-06-30T22:30:00.000Z", "2026-07-01");

    expect(date).toHaveAttribute("max", "2026-07-01");
    expect(date).toHaveValue("2026-07-01");
  });

  it("allows today's Berlin date at 00:30 on New Year's Day", () => {
    const date = openForm("2026-12-31T23:30:00.000Z", "2027-01-01");

    expect(date).toHaveAttribute("max", "2027-01-01");
    expect(date).toHaveValue("2027-01-01");
  });

  it("keeps the previous day as today until midnight in Berlin", () => {
    // 22:30 UTC is 23:30 on 30 November in Berlin.
    const date = openForm("2026-11-30T22:30:00.000Z", "2026-12-01");

    expect(date).toHaveAttribute("max", "2026-11-30");
    expect(date).toHaveValue("2026-11-30");
  });

  it("allows a future date for an own sick report, and not for work", async () => {
    const user = userEvent.setup();
    const date = openForm("2026-11-30T23:30:00.000Z", "2026-12-01");

    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    expect(date).not.toHaveAttribute("max");

    await user.click(screen.getByRole("button", { name: "Arbeit" }));
    expect(date).toHaveAttribute("max", "2026-12-01");
  });
});

describe("NewEntrySheet on a device set to New York time", () => {
  // A calendar date is UTC midnight, which is still the evening before in New
  // York: read in the device's time zone, Saturday would be a Friday and
  // Monday a Sunday.
  beforeAll(() => {
    vi.stubEnv("TZ", "America/New_York");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const WEEKEND_NOTE = /nur an Werktagen möglich/;

  it("says that work is not possible on a Saturday", () => {
    openForm("2027-02-08T12:00:00.000Z", "2027-02-06");

    expect(screen.getByText(WEEKEND_NOTE)).toBeInTheDocument();
  });

  it("allows work on a Monday", () => {
    openForm("2027-02-08T12:00:00.000Z", "2027-02-08");

    expect(screen.queryByText(WEEKEND_NOTE)).not.toBeInTheDocument();
  });
});
