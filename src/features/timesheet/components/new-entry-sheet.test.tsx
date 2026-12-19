import { fireEvent, render, screen } from "@testing-library/react";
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
import { todayIsoBerlin } from "@/lib/dates";
import { runInTimeZone } from "../../../../tests/time-zone";
import {
  emptyAssignmentsByWeekday,
  type AssignmentsByWeekday,
} from "../weekday";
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
      todayIso={todayIsoBerlin(new Date(now))}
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

// The page's today is the later of the server's and the device's Berlin date
// (useBerlinToday). Here the server already has Monday 1 February, while the
// device clock still says Sunday 23:59:30 in Berlin. The form follows the
// page, so it neither refuses nor pulls back the page's today.
describe("NewEntrySheet with a device clock behind the page's today", () => {
  const DEVICE_SUNDAY_235930_BERLIN = "2027-01-31T22:59:30.000Z";
  const PAGE_TODAY = "2027-02-01";

  function openFormBehind(defaultDate: string) {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date(DEVICE_SUNDAY_235930_BERLIN),
    });
    render(
      <NewEntrySheet
        open
        onOpenChange={() => {}}
        todayIso={PAGE_TODAY}
        defaultDate={new Date(`${defaultDate}T00:00:00.000Z`)}
        assignedChildren={[]}
        assignmentsByWeekday={emptyAssignmentsByWeekday()}
        currentUserName="Testperson Eins"
        schedules={[]}
      />,
    );
    return screen.getByLabelText("Datum");
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows the page's today, not only the device's", () => {
    const date = openFormBehind(PAGE_TODAY);

    expect(date).toHaveAttribute("max", PAGE_TODAY);
    expect(date).toHaveValue(PAGE_TODAY);
  });

  it("pulls a future date back to the page's today", () => {
    const date = openFormBehind("2027-02-03");

    expect(date).toHaveValue(PAGE_TODAY);
  });

  it("pulls a future own sick report's date back to the page's today when it becomes work", async () => {
    const user = userEvent.setup();
    const date = openFormBehind(PAGE_TODAY);
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    fireEvent.change(date, { target: { value: "2027-02-05" } });

    await user.click(screen.getByRole("button", { name: "Arbeit" }));

    expect(date).toHaveValue(PAGE_TODAY);
    expect(date).toHaveAttribute("max", PAGE_TODAY);
  });
});

const CHILD = {
  id: "child-1",
  firstName: "Ben",
  lastName: "Beispiel",
  vorviertelstunde: false,
  nachviertelstunde: false,
};

// The child is assigned from Monday to Friday.
const SCHOOL_DAYS: AssignmentsByWeekday = {
  ...emptyAssignmentsByWeekday(),
  mon: [CHILD.id],
  tue: [CHILD.id],
  wed: [CHILD.id],
  thu: [CHILD.id],
  fri: [CHILD.id],
};

/**
 * The form as the time recording shows it at `now` (UTC), with `defaultDate`
 * preselected. `todayIso` is the page's Berlin date, which moves on at
 * midnight on a page left open. With the child assigned on school days, a
 * work entry can be saved.
 */
function sheet(now: string, defaultDate: Date, open = true) {
  return (
    <NewEntrySheet
      open={open}
      onOpenChange={() => {}}
      todayIso={todayIsoBerlin(new Date(now))}
      defaultDate={defaultDate}
      assignedChildren={[CHILD]}
      assignmentsByWeekday={SCHOOL_DAYS}
      currentUserName="Testperson Eins"
      schedules={[]}
    />
  );
}

/**
 * Opens the form at `now`; `moveTo` lets the clock and the page's today go on.
 * Like the shell, it hands the form the same Date object until the form is
 * opened for another day: a new one resets the form.
 */
function openFormAt(now: string, defaultDate: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  let shownDate = new Date(`${defaultDate}T00:00:00.000Z`);
  const { rerender } = render(sheet(now, shownDate));
  const moveTo = (later: string, { open = true, date = defaultDate } = {}) => {
    vi.setSystemTime(new Date(later));
    const next = new Date(`${date}T00:00:00.000Z`);
    if (next.getTime() !== shownDate.getTime()) shownDate = next;
    rerender(sheet(later, shownDate, open));
  };
  return { date: screen.getByLabelText("Datum"), moveTo };
}

const hint = () => screen.queryByText(/Inzwischen ist ein neuer Tag/);

// Berlin is UTC+1 in winter: 22:30 UTC is 23:30 in Berlin, 23:30 UTC is 00:30
// on the next day.
const TUESDAY_2330_BERLIN = "2027-02-02T22:30:00.000Z";
const WEDNESDAY_0030_BERLIN = "2027-02-02T23:30:00.000Z";

// A form left open overnight keeps its date, so nothing typed is lost. When
// that date is still the day the form was opened on, the form says so at the
// field. The day changes at midnight in Berlin; the tests run on devices in
// other time zones, so they don't pass by chance with the device's own date.
describe.each(["UTC", "America/New_York"])(
  "NewEntrySheet left open past midnight, on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    afterEach(() => {
      vi.useRealTimers();
    });

    it("says at the date field that the date is now yesterday, and keeps it", () => {
      const { date, moveTo } = openFormAt(TUESDAY_2330_BERLIN, "2027-02-02");
      expect(hint()).toBeNull();
      expect(date).not.toHaveAttribute("aria-describedby");

      moveTo(WEDNESDAY_0030_BERLIN);

      expect(hint()).toBeVisible();
      expect(date).toHaveAccessibleDescription(
        "Inzwischen ist ein neuer Tag: Das Datum ist gestern. Bitte prüfen.",
      );
      // The date stays, and the entry can still be saved.
      expect(date).toHaveValue("2027-02-02");
      expect(
        screen.getByRole("button", { name: "Speichern & signieren" }),
      ).toBeEnabled();
    });

    it("says how many days back the date lies after a weekend", () => {
      // Friday 16:00 and Monday 08:00 in Berlin.
      const { date, moveTo } = openFormAt(
        "2027-02-05T15:00:00.000Z",
        "2027-02-05",
      );

      moveTo("2027-02-08T07:00:00.000Z");

      expect(date).toHaveAccessibleDescription(
        "Inzwischen ist ein neuer Tag: Das Datum liegt 3 Tage zurück. Bitte prüfen.",
      );
      expect(date).toHaveValue("2027-02-05");
    });

    it("gives no hint for an earlier day the user picked in the form", () => {
      const { date, moveTo } = openFormAt(TUESDAY_2330_BERLIN, "2027-02-02");
      fireEvent.change(date, { target: { value: "2027-02-01" } });

      moveTo(WEDNESDAY_0030_BERLIN);

      expect(date).toHaveValue("2027-02-01");
      expect(hint()).toBeNull();
      expect(date).not.toHaveAttribute("aria-describedby");
    });

    it("gives no hint for an earlier day the form was opened on", () => {
      // The user went back a day in the day view and pressed "+".
      const { date, moveTo } = openFormAt(TUESDAY_2330_BERLIN, "2027-02-01");

      moveTo(WEDNESDAY_0030_BERLIN);

      expect(date).toHaveValue("2027-02-01");
      expect(hint()).toBeNull();
    });

    it("gives no hint on a form opened on the new day", () => {
      const { date } = openFormAt(WEDNESDAY_0030_BERLIN, "2027-02-03");

      expect(date).toHaveValue("2027-02-03");
      expect(hint()).toBeNull();
      expect(date).not.toHaveAttribute("aria-describedby");
    });

    it("gives no hint on a form reopened on the new day, also for the day before", () => {
      const { moveTo } = openFormAt(TUESDAY_2330_BERLIN, "2027-02-02");
      moveTo(TUESDAY_2330_BERLIN, { open: false });

      // Closed over midnight, then opened again for Tuesday on purpose.
      moveTo(WEDNESDAY_0030_BERLIN, { open: false });
      moveTo(WEDNESDAY_0030_BERLIN, { date: "2027-02-02" });

      expect(screen.getByLabelText("Datum")).toHaveValue("2027-02-02");
      expect(hint()).toBeNull();
    });
  },
);
