import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type {
  SerializedAbsence,
  SerializedSchoolHoliday,
  SerializedVertretung,
  SerializedWorkEvent,
} from "../../serialize";
import { describeInEachTimeZone } from "../../../../../tests/time-zones";

// The admin week calendar of a child (#398). It must show Monday to Sunday of
// the shown week and save a Vertretung or sick day on the date of the column
// that was clicked, in every week and on every device. Before the fix the
// week after the end of summer time (25 Oct 2026) started on Sunday 25 Oct in
// German time, and a click on "Mo" saved the Sunday.
//
// The calendar renders the desktop grid and the mobile view at once (CSS hides
// one of them), so both are tested here.

type Ok = ActionResult<{ success: true }>;
const ok: Ok = { ok: true, data: { success: true } };

// The Server Actions the calendar calls (through runAction), replaced by mocks.
const actions = vi.hoisted(() => ({
  listWorkEventsForChildInRangeAction:
    vi.fn<
      (
        childId: string,
        weekStart: string,
      ) => Promise<ActionResult<SerializedWorkEvent[]>>
    >(),
  createVertretungAction:
    vi.fn<
      (input: {
        childId: string;
        substituteProfileId: string;
        date: string;
      }) => Promise<Ok>
    >(),
  updateVertretungAction:
    vi.fn<
      (
        childId: string,
        date: string,
        input: { substituteProfileId: string },
      ) => Promise<Ok>
    >(),
  deleteVertretungAction:
    vi.fn<(childId: string, date: string) => Promise<Ok>>(),
  saveAbsenceAction:
    vi.fn<
      (input: {
        childId: string;
        date: string;
        note: string | null;
      }) => Promise<Ok>
    >(),
  deleteAbsenceAction: vi.fn<(id: string) => Promise<Ok>>(),
  createAssignmentAction: vi.fn<() => Promise<Ok>>(),
  deleteAssignmentAction: vi.fn<() => Promise<Ok>>(),
  updateAssignmentAction: vi.fn<() => Promise<Ok>>(),
  createScheduleAction: vi.fn<() => Promise<Ok>>(),
  deleteScheduleAction: vi.fn<() => Promise<Ok>>(),
  updateScheduleAction: vi.fn<() => Promise<Ok>>(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { KinderWeekCalendar } from "./week-calendar";

const CHILD_ID = "child-1";
const ADD = "Zuweisung, Vertretung oder Krankheit hinzufügen";
const DAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const SCHOOL_ASSISTANTS = [
  { id: "profile-1", name: "Testperson Eins" },
  { id: "profile-2", name: "Testperson Zwei" },
];

function vertretung(date: string): SerializedVertretung {
  return {
    id: `vertretung-${date}`,
    substituteProfileId: "profile-2",
    substituteUserId: null,
    substituteUserName: "Testperson Zwei",
    date,
    startTime: "08:00",
    endTime: "12:00",
  };
}

/** Renders the calendar at the instant `now` (it opens on today's week). */
function renderCalendar(
  now: string,
  data: {
    absences?: SerializedAbsence[];
    vertretungen?: SerializedVertretung[];
    holidays?: SerializedSchoolHoliday[];
  } = {},
) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  const onChanged = vi.fn();
  const user = userEvent.setup();
  const { container } = render(
    <KinderWeekCalendar
      childId={CHILD_ID}
      childLabel="Kind Eins"
      schedules={[]}
      assignments={[]}
      absences={data.absences ?? []}
      holidays={data.holidays ?? []}
      vertretungen={data.vertretungen ?? []}
      schoolAssistantOptions={SCHOOL_ASSISTANTS}
      onChanged={onChanged}
    />,
  );
  // The desktop grid comes first, then the mobile view.
  const [desktopRoot, mobileRoot] = Array.from(container.children);
  const desktop = within(desktopRoot as HTMLElement);
  const mobile = within(mobileRoot as HTMLElement);
  return { user, onChanged, desktop, mobile };
}

type View = ReturnType<typeof renderCalendar>["desktop"];

/** The head of a desktop day column ("Mo" … "So") with its chips and "+". */
function desktopDay(desktop: View, day: string) {
  return within(desktop.getByText(day, { exact: true }).parentElement!);
}

/** The day numbers in the desktop column heads, Mo … So. */
function desktopDayNumbers(desktop: View) {
  return DAYS.map(
    (day) =>
      desktop.getByText(day, { exact: true }).nextElementSibling?.textContent,
  );
}

/** The day buttons of the mobile week strip, Mo … So, as "Mo26". */
function mobileStrip(mobile: View) {
  return DAYS.map(
    (day) =>
      mobile.getByRole("button", { name: new RegExp(`^${day}\\d`) })
        .textContent,
  );
}

async function addFromMenu(
  user: ReturnType<typeof userEvent.setup>,
  addButton: HTMLElement,
  kind: "Vertretung" | "Krankheit",
) {
  await user.click(addButton);
  await user.click(await screen.findByRole("button", { name: kind }));
  await user.click(screen.getByRole("button", { name: "Anlegen" }));
}

beforeAll(() => {
  // Radix measures the popover anchor; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  actions.listWorkEventsForChildInRangeAction.mockResolvedValue({
    ok: true,
    data: [],
  });
  for (const [name, action] of Object.entries(actions)) {
    if (name !== "listWorkEventsForChildInRangeAction") {
      (action as (typeof actions)["deleteAbsenceAction"]).mockResolvedValue(ok);
    }
  }
});

afterEach(() => {
  vi.useRealTimers();
});

describeInEachTimeZone("KinderWeekCalendar", () => {
  it("shows Monday 26 Oct to Sunday 1 Nov 2026 after Nächste Woche from the week of 19 Oct (summer time ends on 25 Oct)", async () => {
    // Wednesday 21 Oct 2026, 10:00 in Berlin.
    const { user, desktop, mobile } = renderCalendar("2026-10-21T08:00:00Z");
    expect(desktop.getByText("19.10. – 25.10.")).toBeInTheDocument();

    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    expect(desktop.getByText("26.10. – 01.11.")).toBeInTheDocument();
    expect(desktopDayNumbers(desktop)).toEqual([
      "26",
      "27",
      "28",
      "29",
      "30",
      "31",
      "01",
    ]);
    expect(mobile.getByText("26.10. – 01.11.")).toBeInTheDocument();
    expect(mobileStrip(mobile)).toEqual([
      "Mo26",
      "Di27",
      "Mi28",
      "Do29",
      "Fr30",
      "Sa31",
      "So01",
    ]);
    // The Einsätze of the shown week are loaded from its Monday.
    await waitFor(() =>
      expect(
        actions.listWorkEventsForChildInRangeAction,
      ).toHaveBeenLastCalledWith(CHILD_ID, "2026-10-26"),
    );

    // The week stays right for the following weeks.
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));
    expect(desktop.getByText("02.11. – 08.11.")).toBeInTheDocument();
    expect(desktopDayNumbers(desktop)[0]).toBe("02");

    await user.click(desktop.getByRole("button", { name: "Heute" }));
    expect(desktop.getByText("19.10. – 25.10.")).toBeInTheDocument();
  });

  it("shows Monday 22 to Sunday 28 Mar 2027 after Vorherige Woche from the week of 29 Mar (summer time starts on 28 Mar)", async () => {
    // Wednesday 31 Mar 2027, 10:00 in Berlin.
    const { user, desktop, mobile } = renderCalendar("2027-03-31T08:00:00Z");
    expect(desktop.getByText("29.03. – 04.04.")).toBeInTheDocument();

    await user.click(desktop.getByRole("button", { name: "Vorherige Woche" }));

    expect(desktop.getByText("22.03. – 28.03.")).toBeInTheDocument();
    expect(desktopDayNumbers(desktop)).toEqual([
      "22",
      "23",
      "24",
      "25",
      "26",
      "27",
      "28",
    ]);
    expect(mobileStrip(mobile)[0]).toBe("Mo22");
    await waitFor(() =>
      expect(
        actions.listWorkEventsForChildInRangeAction,
      ).toHaveBeenLastCalledWith(CHILD_ID, "2027-03-22"),
    );
  });

  it("saves a Vertretung added in the Mo column on that Monday", async () => {
    const { user, desktop, onChanged } = renderCalendar("2026-10-21T08:00:00Z");
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    await addFromMenu(
      user,
      desktopDay(desktop, "Mo").getByRole("button", { name: ADD }),
      "Vertretung",
    );

    expect(actions.createVertretungAction).toHaveBeenCalledTimes(1);
    expect(actions.createVertretungAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      substituteProfileId: "profile-1",
      date: "2026-10-26",
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("saves a sick day added in the So column on that Sunday", async () => {
    const { user, desktop } = renderCalendar("2026-10-21T08:00:00Z");
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    await addFromMenu(
      user,
      desktopDay(desktop, "So").getByRole("button", { name: ADD }),
      "Krankheit",
    );

    expect(actions.saveAbsenceAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      date: "2026-11-01",
      note: null,
    });
  });

  it("saves a sick day added on Monday in the week before the start of summer time", async () => {
    const { user, desktop } = renderCalendar("2027-03-31T08:00:00Z");
    await user.click(desktop.getByRole("button", { name: "Vorherige Woche" }));

    await addFromMenu(
      user,
      desktopDay(desktop, "Mo").getByRole("button", { name: ADD }),
      "Krankheit",
    );

    expect(actions.saveAbsenceAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      date: "2027-03-22",
      note: null,
    });
  });

  it("shows Vertretungen, sick days and holidays under their own weekday", async () => {
    const { user, desktop } = renderCalendar("2026-10-21T08:00:00Z", {
      absences: [{ id: "absence-1", date: "2026-10-27", note: null }],
      vertretungen: [vertretung("2026-10-26")],
      holidays: [
        {
          id: "holiday-1",
          name: "Herbstferien",
          startDate: "2026-10-31",
          endDate: "2026-11-01",
        },
      ],
    });
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    const days = DAYS.map((day) => desktopDay(desktop, day));
    expect(
      days.map((day) => day.queryByText("Testperson Zwei") !== null),
    ).toEqual([true, false, false, false, false, false, false]);
    expect(days.map((day) => day.queryByText("Krank") !== null)).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(days.map((day) => day.queryByText("Herbstferien") !== null)).toEqual(
      [false, false, false, false, false, true, true],
    );
    expect(days[6].getByText("Herbstferien")).toHaveAttribute(
      "title",
      "Herbstferien · bis 01.11.2026",
    );

    // A sick day is deleted by its id.
    await user.click(days[1].getByRole("button", { name: "Entfernen" }));
    expect(actions.deleteAbsenceAction).toHaveBeenCalledWith("absence-1");
  });

  it("changes and deletes the Vertretung of the Mo column on that Monday", async () => {
    const { user, desktop } = renderCalendar("2026-10-21T08:00:00Z", {
      vertretungen: [vertretung("2026-10-26")],
    });
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));
    const monday = desktopDay(desktop, "Mo");

    await user.click(monday.getByRole("button", { name: "Testperson Zwei" }));
    expect(
      await screen.findByText("Vertretung bearbeiten"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    expect(actions.updateVertretungAction).toHaveBeenCalledWith(
      CHILD_ID,
      "2026-10-26",
      { substituteProfileId: "profile-2" },
    );

    await user.click(monday.getByRole("button", { name: "Entfernen" }));
    expect(actions.deleteVertretungAction).toHaveBeenCalledWith(
      CHILD_ID,
      "2026-10-26",
    );
  });

  it("opens on the week and day of today's date in Berlin, also where the device has another date", async () => {
    // Monday 26 Oct 2026, 00:30 in Berlin; still Sunday in UTC and New York.
    const { desktop, mobile } = renderCalendar("2026-10-25T23:30:00Z");

    expect(desktop.getByText("26.10. – 01.11.")).toBeInTheDocument();
    expect(
      mobile.getByRole("button", { name: /^Mo\d/, pressed: true }),
    ).toHaveTextContent("Mo26");
    expect(mobile.getByText("Montag, 26.10.")).toBeInTheDocument();
    await waitFor(() =>
      expect(actions.listWorkEventsForChildInRangeAction).toHaveBeenCalledWith(
        CHILD_ID,
        "2026-10-26",
      ),
    );
  });

  it("opens on Sunday of the old week until midnight in Berlin, also where the device already has Monday", () => {
    // Sunday 25 Oct 2026, 16:30 in Berlin; already Monday 00:30 in Tokyo.
    const { desktop, mobile } = renderCalendar("2026-10-25T15:30:00Z");

    expect(desktop.getByText("19.10. – 25.10.")).toBeInTheDocument();
    expect(
      mobile.getByRole("button", { name: /^So\d/, pressed: true }),
    ).toHaveTextContent("So25");
    expect(mobile.getByText("Sonntag, 25.10.")).toBeInTheDocument();
  });

  it("saves a sick day picked on Monday in the mobile view on that Monday", async () => {
    const { user, mobile } = renderCalendar("2026-10-21T08:00:00Z");
    await user.click(mobile.getByRole("button", { name: "Nächste Woche" }));

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    expect(mobile.getByText("Montag, 26.10.")).toBeInTheDocument();
    await addFromMenu(
      user,
      mobile.getByRole("button", { name: ADD }),
      "Krankheit",
    );

    expect(actions.saveAbsenceAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      date: "2026-10-26",
      note: null,
    });
  });

  it("saves a Vertretung picked on Monday in the mobile view on that Monday", async () => {
    const { user, mobile } = renderCalendar("2027-03-31T08:00:00Z");
    await user.click(mobile.getByRole("button", { name: "Vorherige Woche" }));

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await addFromMenu(
      user,
      mobile.getByRole("button", { name: ADD }),
      "Vertretung",
    );

    expect(actions.createVertretungAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      substituteProfileId: "profile-1",
      date: "2027-03-22",
    });
  });
});
