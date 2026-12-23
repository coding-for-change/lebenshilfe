import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ActionResult } from "@/lib/action-result";
import { GENERIC_ACTION_ERROR } from "@/lib/run-action";
import type {
  SerializedAbsence,
  SerializedAssignment,
  SerializedSchedule,
  SerializedSchoolHoliday,
  SerializedVertretung,
  SerializedWorkEvent,
} from "../../serialize";
import { HOUR_HEIGHT } from "./week-utils";
import { describeInEachTimeZone } from "../../../../../tests/time-zone";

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
type ScheduleInput = {
  childId: string;
  weekday: number;
  startTime: string;
  endTime: string;
};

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
  createAssignmentAction:
    vi.fn<
      (input: {
        childId: string;
        profileId: string;
        weekday: number;
        startTime: string;
        endTime: string;
      }) => Promise<Ok>
    >(),
  deleteAssignmentAction: vi.fn<(id: string) => Promise<Ok>>(),
  updateAssignmentAction: vi.fn<() => Promise<Ok>>(),
  createScheduleAction: vi.fn<(input: ScheduleInput) => Promise<Ok>>(),
  deleteScheduleAction: vi.fn<(id: string) => Promise<Ok>>(),
  updateScheduleAction:
    vi.fn<(id: string, input: Omit<ScheduleInput, "childId">) => Promise<Ok>>(),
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

/** A Stundenplan block of the child, with the id "schedule-<weekday>". */
function schedule(
  weekday: number,
  startTime: string,
  endTime: string,
): SerializedSchedule {
  return { id: `schedule-${weekday}`, weekday, startTime, endTime };
}

/** A Schulbegleiter's recorded Einsatz with the child. */
function einsatz(
  date: string,
  startTime: string,
  endTime: string,
  userName = "Testperson Eins",
): SerializedWorkEvent {
  return {
    id: `einsatz-${date}-${startTime}`,
    date,
    startTime,
    endTime,
    userName,
  };
}

/**
 * Renders the calendar at the instant `now` (it opens on today's week). The
 * calendar loads `workEvents` as the Einsätze of whichever week it shows.
 */
function renderCalendar(
  now: string,
  data: {
    schedules?: SerializedSchedule[];
    assignments?: SerializedAssignment[];
    absences?: SerializedAbsence[];
    vertretungen?: SerializedVertretung[];
    holidays?: SerializedSchoolHoliday[];
    workEvents?: SerializedWorkEvent[];
  } = {},
) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  actions.listWorkEventsForChildInRangeAction.mockResolvedValue({
    ok: true,
    data: data.workEvents ?? [],
  });
  const onChanged = vi.fn();
  const user = userEvent.setup();
  const { container } = render(
    <KinderWeekCalendar
      childId={CHILD_ID}
      childLabel="Kind Eins"
      schedules={data.schedules ?? []}
      assignments={data.assignments ?? []}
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

/**
 * Adds an entry from a day's "+" menu. A Zuweisung or Vertretung needs the
 * person: their field starts empty (decided 2026-12-22).
 */
async function addFromMenu(
  user: ReturnType<typeof userEvent.setup>,
  addButton: HTMLElement,
  ...[kind, person]:
    | [kind: "Zuweisung" | "Vertretung", person: string]
    | [kind: "Krankheit"]
) {
  await user.click(addButton);
  await user.click(await screen.findByRole("button", { name: kind }));
  if (person) {
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: person }));
  }
  await user.click(screen.getByRole("button", { name: "Anlegen" }));
}

/**
 * The hour grid's column of a weekday (0 = Mo), below the day heads. The grid
 * starts with the hour gutter ("06:00", "07:00", …), the seven days follow.
 */
function desktopColumn(desktop: View, weekday: number) {
  const gutter = desktop.getByText("06:00", { exact: true }).parentElement!;
  return gutter.parentElement!.children[1 + weekday] as HTMLElement;
}

/** The Stundenplan block of the desktop grid that shows `times` ("08:00–12:00"). */
function desktopBlock(desktop: View, times: string) {
  return desktop.getByRole("button", {
    name: new RegExp(`^Stundenplan\\s*${times}`),
  });
}

// jsdom captures only pointer 1, the mouse (tests/setup-dom.ts). A mouse is
// always a primary pointer; jsdom's events are not unless told so, and a
// block's drag starts only for a primary pointer.
const MOUSE = { pointerId: 1, button: 0, isPrimary: true };

/**
 * Presses the mouse on `element` at the height `ys[0]` (px from the top of
 * the page; jsdom puts every element at the top), moves it to each further
 * height, and lets go there.
 */
function drag(element: HTMLElement, ys: number[]) {
  const [from, ...moves] = ys;
  fireEvent.pointerDown(element, { ...MOUSE, clientY: from });
  for (const y of moves) {
    fireEvent.pointerMove(element, { ...MOUSE, clientY: y });
  }
  fireEvent.pointerUp(element, { ...MOUSE, clientY: ys[ys.length - 1] });
}

/** A press and release without moving: a click with the mouse. */
function press(element: HTMLElement) {
  drag(element, [200]);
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
      "Testperson Eins",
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
      absences: [
        {
          id: "absence-1",
          version: "2026-10-01T08:00:00.000Z",
          date: "2026-10-27",
          note: null,
        },
      ],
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

    // A sick day is deleted by its id, after a question. Its buttons name
    // the day of their column.
    expect(
      days[1].getByRole("button", {
        name: "Krank – Notiz bearbeiten (Dienstag, 27.10.)",
      }),
    ).toBeInTheDocument();
    await user.click(
      days[1].getByRole("button", {
        name: "Krankheitstag löschen (Dienstag, 27.10.)",
      }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Krankheitstag löschen?",
    });
    await user.click(within(question).getByRole("button", { name: "Löschen" }));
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
      "Testperson Eins",
    );

    expect(actions.createVertretungAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      substituteProfileId: "profile-1",
      date: "2027-03-22",
    });
  });
});

// Editing the Stundenplan in the desktop grid: a block is moved by dragging it
// up or down and deleted from the popover a click opens; a new block is
// dragged out in an empty part of a day column. Moves snap to quarter hours
// and stay inside the grid's 06:00–21:00. A day with Einsätze shows its
// blocks as ScheduleEinsatzBlock, which moves and deletes the same way.
//
// Wednesday 21 Oct 2026, 10:00 in Berlin: the week of Monday 19 Oct.
const WEEK_OF_19_OCT = "2026-10-21T08:00:00Z";

describeInEachTimeZone(
  "KinderWeekCalendar, editing in the desktop grid",
  () => {
    describe.each([
      ["a Stundenplan block", [] as SerializedWorkEvent[]],
      [
        "a Stundenplan block with an Einsatz",
        [einsatz("2026-10-19", "08:00", "12:00")],
      ],
    ])("%s", (_name, workEvents) => {
      /** The calendar with the Monday block 08:00–12:00, once it shows. */
      async function renderMondayBlock() {
        const view = renderCalendar(WEEK_OF_19_OCT, {
          schedules: [schedule(0, "08:00", "12:00")],
          workEvents,
        });
        if (workEvents.length > 0) {
          await within(desktopColumn(view.desktop, 0)).findByText(
            "Testperson Eins",
          );
        }
        return { ...view, block: desktopBlock(view.desktop, "08:00–12:00") };
      }

      it("is moved to where it is dropped, snapped to the quarter hour, and saved on release", async () => {
        const { block, onChanged } = await renderMondayBlock();

        // 0.65 h down is 39 minutes; the block snaps to 45.
        fireEvent.pointerDown(block, { ...MOUSE, clientY: 200 });
        fireEvent.pointerMove(block, {
          ...MOUSE,
          clientY: 200 + 0.65 * HOUR_HEIGHT,
        });
        expect(actions.updateScheduleAction).not.toHaveBeenCalled();
        fireEvent.pointerUp(block, MOUSE);

        expect(actions.updateScheduleAction).toHaveBeenCalledTimes(1);
        expect(actions.updateScheduleAction).toHaveBeenCalledWith(
          "schedule-0",
          { weekday: 0, startTime: "08:45", endTime: "12:45" },
        );
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith("Verschoben.");
        expect(toast.error).not.toHaveBeenCalled();
      });

      it("is moved up by whole hours, keeping its length", async () => {
        const { block } = await renderMondayBlock();

        drag(block, [300, 300 - HOUR_HEIGHT, 300 - 1.1 * HOUR_HEIGHT]);

        // 66 minutes up snaps to 60.
        expect(actions.updateScheduleAction).toHaveBeenCalledWith(
          "schedule-0",
          { weekday: 0, startTime: "07:00", endTime: "11:00" },
        );
      });

      it("never leaves 06:00–21:00: a drop beyond the edge saves the block at the edge", async () => {
        const { block } = await renderMondayBlock();

        drag(block, [600, 600 - 10 * HOUR_HEIGHT]);
        expect(actions.updateScheduleAction).toHaveBeenLastCalledWith(
          "schedule-0",
          { weekday: 0, startTime: "06:00", endTime: "10:00" },
        );

        drag(block, [100, 100 + 20 * HOUR_HEIGHT]);
        expect(actions.updateScheduleAction).toHaveBeenLastCalledWith(
          "schedule-0",
          { weekday: 0, startTime: "17:00", endTime: "21:00" },
        );
        expect(actions.updateScheduleAction).toHaveBeenCalledTimes(2);
      });

      it("saves nothing for a click, a twitch of a few pixels, or a drag back to where it started", async () => {
        const { user, block, onChanged } = await renderMondayBlock();

        press(block);
        expect(
          await screen.findByRole("button", { name: "Löschen" }),
        ).toBeInTheDocument();
        await user.keyboard("{Escape}");

        drag(block, [200, 203]);
        drag(block, [200, 200 + HOUR_HEIGHT, 200]);

        expect(actions.updateScheduleAction).not.toHaveBeenCalled();
        expect(actions.deleteScheduleAction).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
      });

      it("shows the server's refusal of a move and reports no change", async () => {
        const { block, onChanged } = await renderMondayBlock();
        actions.updateScheduleAction.mockResolvedValueOnce({
          ok: false,
          error: "Stundenplan nicht gefunden.",
        });
        const top = block.style.top;

        drag(block, [200, 200 + HOUR_HEIGHT]);

        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith(
            "Stundenplan nicht gefunden.",
          ),
        );
        expect(toast.success).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
        // The block is back at 08:00–12:00, where the server still has it.
        expect(block.style.top).toBe(top);
        expect(block).toHaveTextContent("08:00–12:00");
      });

      it("shows a general error when the move fails on the way, and reports no change", async () => {
        const { block, onChanged } = await renderMondayBlock();
        actions.updateScheduleAction.mockRejectedValueOnce(
          new TypeError("Failed to fetch"),
        );

        drag(block, [200, 200 + HOUR_HEIGHT]);

        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith(GENERIC_ACTION_ERROR),
        );
        expect(onChanged).not.toHaveBeenCalled();
      });

      it("is deleted from the popover a click opens", async () => {
        const { user, block, onChanged } = await renderMondayBlock();

        press(block);
        await user.click(
          await screen.findByRole("button", { name: "Löschen" }),
        );

        expect(actions.deleteScheduleAction).toHaveBeenCalledTimes(1);
        expect(actions.deleteScheduleAction).toHaveBeenCalledWith("schedule-0");
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith("Eintrag gelöscht.");
        expect(actions.updateScheduleAction).not.toHaveBeenCalled();
      });

      it("shows the server's refusal of a delete and reports no change", async () => {
        const { user, block, onChanged } = await renderMondayBlock();
        actions.deleteScheduleAction.mockResolvedValueOnce({
          ok: false,
          error: "Stundenplan nicht gefunden.",
        });

        press(block);
        await user.click(
          await screen.findByRole("button", { name: "Löschen" }),
        );

        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith(
            "Stundenplan nicht gefunden.",
          ),
        );
        expect(toast.success).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
      });
    });

    it("creates a Stundenplan block dragged out in the Mi column, with the times snapped to quarter hours", async () => {
      const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT);

      // jsdom puts the column at the top of the page: y = 0 is 06:00.
      drag(desktopColumn(desktop, 2), [
        2.1 * HOUR_HEIGHT,
        3 * HOUR_HEIGHT,
        4.4 * HOUR_HEIGHT,
      ]);

      expect(
        await screen.findByText("Neuer Stundenplan-Eintrag"),
      ).toBeInTheDocument();
      expect(screen.getByText("Mittwoch · 08:00 – 10:30")).toBeInTheDocument();
      expect(screen.getByLabelText("Von")).toHaveValue("08:00");
      expect(screen.getByLabelText("Bis")).toHaveValue("10:30");
      expect(actions.createScheduleAction).not.toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText("Bis"), {
        target: { value: "11:15" },
      });
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createScheduleAction).toHaveBeenCalledTimes(1);
      expect(actions.createScheduleAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        weekday: 2,
        startTime: "08:00",
        endTime: "11:15",
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Stundenplan gespeichert.");
      expect(screen.queryByText("Neuer Stundenplan-Eintrag")).toBeNull();
    });

    it("creates a block dragged upwards from its end to its start", async () => {
      const { user, desktop } = renderCalendar(WEEK_OF_19_OCT);

      drag(desktopColumn(desktop, 6), [6 * HOUR_HEIGHT, 3.5 * HOUR_HEIGHT]);

      expect(
        await screen.findByText("Sonntag · 09:30 – 12:00"),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Anlegen" }));
      expect(actions.createScheduleAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        weekday: 6,
        startTime: "09:30",
        endTime: "12:00",
      });
    });

    it("saves no new block when it is cancelled or the popover is closed", async () => {
      const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT);

      drag(desktopColumn(desktop, 0), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);
      await user.click(
        await screen.findByRole("button", { name: "Abbrechen" }),
      );
      expect(screen.queryByText("Neuer Stundenplan-Eintrag")).toBeNull();
      // The dragged selection is gone too.
      expect(desktop.queryByText(/^08:00–/)).toBeNull();

      drag(desktopColumn(desktop, 1), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);
      expect(
        await screen.findByText("Neuer Stundenplan-Eintrag"),
      ).toBeInTheDocument();
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByText("Neuer Stundenplan-Eintrag")).toBeNull(),
      );

      expect(actions.createScheduleAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("keeps the new block's form open with the server's refusal, and reports no change", async () => {
      const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT);
      actions.createScheduleAction.mockResolvedValueOnce({
        ok: false,
        error: "Ungültige Zeit.",
      });

      drag(desktopColumn(desktop, 0), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);
      await user.click(await screen.findByRole("button", { name: "Anlegen" }));

      expect(await screen.findByText("Ungültige Zeit.")).toBeInTheDocument();
      expect(screen.getByText("Neuer Stundenplan-Eintrag")).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("starts nothing on a right-click, neither on a block nor in a column", async () => {
      const { desktop } = renderCalendar(WEEK_OF_19_OCT, {
        schedules: [schedule(0, "08:00", "12:00")],
      });

      fireEvent.pointerDown(desktopBlock(desktop, "08:00–12:00"), {
        ...MOUSE,
        button: 2,
      });
      fireEvent.pointerDown(desktopColumn(desktop, 3), { ...MOUSE, button: 2 });

      expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();
      expect(screen.queryByText("Neuer Stundenplan-Eintrag")).toBeNull();
    });
  },
);

// A drag the browser cancels (pointercancel: a system gesture, a palm on a
// tablet, the app losing the pointer; or the pointer capture lost before the
// release) is not a drop. The block goes back to where it was and nothing is
// saved, like a drag that is dragged back. Nor is it a click.
describeInEachTimeZone("KinderWeekCalendar, a drag the browser cancels", () => {
  describe.each([
    ["a Stundenplan block", [] as SerializedWorkEvent[]],
    [
      "a Stundenplan block with an Einsatz",
      [einsatz("2026-10-19", "08:00", "12:00")],
    ],
  ])("%s", (_name, workEvents) => {
    it.each([
      ["pointercancel", fireEvent.pointerCancel],
      ["lostpointercapture", fireEvent.lostPointerCapture],
    ])(
      "goes back and saves nothing on %s, and the next drag moves it once",
      async (_event, cancel) => {
        const { desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
          schedules: [schedule(0, "08:00", "12:00")],
          workEvents,
        });
        if (workEvents.length > 0) {
          await within(desktopColumn(desktop, 0)).findByText("Testperson Eins");
        }
        const block = desktopBlock(desktop, "08:00–12:00");
        const top = block.style.top;

        fireEvent.pointerDown(block, { ...MOUSE, clientY: 200 });
        fireEvent.pointerMove(block, { ...MOUSE, clientY: 200 + HOUR_HEIGHT });
        cancel(block, MOUSE);

        expect(actions.updateScheduleAction).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
        expect(toast.success).not.toHaveBeenCalled();
        expect(block.style.top).toBe(top);

        // A press the browser cancels is no click: no delete popover.
        fireEvent.pointerDown(block, { ...MOUSE, clientY: 200 });
        cancel(block, MOUSE);
        expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();

        // Nothing of the cancelled drags is left over: the next drag saves
        // its own move, once.
        drag(block, [200, 200 + 2 * HOUR_HEIGHT]);
        expect(actions.updateScheduleAction).toHaveBeenCalledTimes(1);
        expect(actions.updateScheduleAction).toHaveBeenCalledWith(
          "schedule-0",
          { weekday: 0, startTime: "10:00", endTime: "14:00" },
        );
        expect(actions.deleteScheduleAction).not.toHaveBeenCalled();
      },
    );
  });
});

// What a browser sends around a drop and jsdom does not: the block holds the
// pointer capture from the press to the release, and right after the
// pointerup handler the browser sends lostpointercapture (W3C Pointer Events,
// "Implicit release of pointer capture"). That lostpointercapture is no
// cancel: the drop is saved, once. And once dropped, the block no longer
// follows the pointer.
describeInEachTimeZone(
  "KinderWeekCalendar, a drop with the events a browser sends",
  () => {
    describe.each([
      ["a Stundenplan block", [] as SerializedWorkEvent[]],
      [
        "a Stundenplan block with an Einsatz",
        [einsatz("2026-10-19", "08:00", "12:00")],
      ],
    ])("%s", (_name, workEvents) => {
      /** The calendar with the Monday block 08:00–12:00, once it shows. */
      async function renderMondayBlock() {
        const view = renderCalendar(WEEK_OF_19_OCT, {
          schedules: [schedule(0, "08:00", "12:00")],
          workEvents,
        });
        if (workEvents.length > 0) {
          await within(desktopColumn(view.desktop, 0)).findByText(
            "Testperson Eins",
          );
        }
        return { ...view, block: desktopBlock(view.desktop, "08:00–12:00") };
      }

      it("saves the drop once and lets go of the pointer, though lostpointercapture follows the pointerup", async () => {
        const { block, onChanged } = await renderMondayBlock();
        // jsdom never reports a capture as held. Here the block holds it, as
        // in a browser, so every release the drag makes is seen.
        vi.spyOn(block, "hasPointerCapture").mockReturnValue(true);
        const release = vi
          .spyOn(block, "releasePointerCapture")
          .mockImplementation(() => {});

        fireEvent.pointerDown(block, { ...MOUSE, clientY: 200 });
        fireEvent.pointerMove(block, { ...MOUSE, clientY: 200 + HOUR_HEIGHT });
        fireEvent.pointerUp(block, MOUSE);
        fireEvent.lostPointerCapture(block, MOUSE);

        expect(actions.updateScheduleAction).toHaveBeenCalledTimes(1);
        expect(actions.updateScheduleAction).toHaveBeenCalledWith(
          "schedule-0",
          { weekday: 0, startTime: "09:00", endTime: "13:00" },
        );
        expect(release).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledWith(MOUSE.pointerId);
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith("Verschoben.");
      });

      it("no longer follows the mouse once it is dropped", async () => {
        const { block, onChanged } = await renderMondayBlock();
        const top = block.style.top;

        drag(block, [200, 200 + HOUR_HEIGHT]);
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        // Until the calendar has the moved Stundenplan, the block stays where
        // it was.
        expect(block.style.top).toBe(top);

        // The mouse moves on over the block, with no button down.
        fireEvent.pointerMove(block, {
          ...MOUSE,
          clientY: 200 + 3 * HOUR_HEIGHT,
        });

        expect(block.style.top).toBe(top);
        expect(block).not.toHaveClass("cursor-grabbing");
        expect(actions.updateScheduleAction).toHaveBeenCalledTimes(1);
      });
    });
  },
);

// Two fingers on one block during a drag, or a finger and a palm the tablet
// does not reject. Only the finger that started the drag moves the block.
// Before the fix the drag followed both fingers' events, and the second
// finger started a drag of its own: lifting it saved the block where neither
// finger had put it, and lifting the first saved it a second time.
describeInEachTimeZone(
  "KinderWeekCalendar, a second finger on a block during a drag",
  () => {
    // On a touch screen the first finger down is the primary pointer.
    const FIRST = { pointerId: 1, pointerType: "touch", isPrimary: true };
    const SECOND = { pointerId: 2, pointerType: "touch", isPrimary: false };

    describe.each([
      ["a Stundenplan block", [] as SerializedWorkEvent[]],
      [
        "a Stundenplan block with an Einsatz",
        [einsatz("2026-10-19", "08:00", "12:00")],
      ],
    ])("%s", (_name, workEvents) => {
      it.each([
        ["lifted", (block: HTMLElement) => fireEvent.pointerUp(block, SECOND)],
        [
          "cancelled by the device, as a rejected palm",
          (block: HTMLElement) => fireEvent.pointerCancel(block, SECOND),
        ],
      ])(
        "neither moves nor saves the block when the second finger moves and is %s, and the first finger's drop is saved once",
        async (_end, endSecond) => {
          const { desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
            schedules: [schedule(0, "08:00", "12:00")],
            workEvents,
          });
          if (workEvents.length > 0) {
            await within(desktopColumn(desktop, 0)).findByText(
              "Testperson Eins",
            );
          }
          const block = desktopBlock(desktop, "08:00–12:00");
          // jsdom captures only pointer 1. On a touch screen the block can
          // capture every finger.
          vi.spyOn(block, "setPointerCapture").mockImplementation(() => {});

          fireEvent.pointerDown(block, { ...FIRST, clientY: 200 });
          fireEvent.pointerMove(block, {
            ...FIRST,
            clientY: 200 + HOUR_HEIGHT,
          });
          const draggedTop = block.style.top;

          fireEvent.pointerDown(block, { ...SECOND, clientY: 300 });
          fireEvent.pointerMove(block, {
            ...SECOND,
            clientY: 300 + 3 * HOUR_HEIGHT,
          });
          expect(block.style.top).toBe(draggedTop);
          endSecond(block);
          // The browser lets go of the second finger's capture after it.
          fireEvent.lostPointerCapture(block, SECOND);

          expect(actions.updateScheduleAction).not.toHaveBeenCalled();
          expect(block.style.top).toBe(draggedTop);
          expect(block).toHaveClass("cursor-grabbing");

          // The first finger drags on, one more hour, and lifts.
          fireEvent.pointerMove(block, {
            ...FIRST,
            clientY: 200 + 2 * HOUR_HEIGHT,
          });
          fireEvent.pointerUp(block, FIRST);
          fireEvent.lostPointerCapture(block, FIRST);

          expect(actions.updateScheduleAction).toHaveBeenCalledTimes(1);
          expect(actions.updateScheduleAction).toHaveBeenCalledWith(
            "schedule-0",
            { weekday: 0, startTime: "10:00", endTime: "14:00" },
          );
          await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
          expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();
        },
      );
    });
  },
);

describeInEachTimeZone(
  "KinderWeekCalendar, dates around a change of summer time",
  () => {
    it("shows each Einsatz on the day of its date in the week summer time ends, on the desktop and on the phone", async () => {
      const { user, desktop, mobile } = renderCalendar(WEEK_OF_19_OCT, {
        schedules: [schedule(0, "08:00", "12:00")],
        workEvents: [
          einsatz("2026-10-26", "07:30", "12:00"),
          einsatz("2026-11-01", "09:00", "11:00", "Testperson Zwei"),
        ],
      });
      await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

      const columns = DAYS.map((_, weekday) =>
        within(desktopColumn(desktop, weekday)),
      );
      await columns[0].findByText("Testperson Eins");
      expect(
        columns.map((column) => column.queryByText("Testperson Eins") !== null),
      ).toEqual([true, false, false, false, false, false, false]);
      expect(
        columns.map((column) => column.queryByText("Testperson Zwei") !== null),
      ).toEqual([false, false, false, false, false, false, true]);
      // Monday's Einsatz starts before the Stundenplan, so its time is red.
      expect(columns[0].getByText("07:30–12:00")).toHaveClass("text-red-700");
      expect(columns[6].getByText("09:00–11:00")).toBeInTheDocument();

      await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
      expect(mobile.getByText("Montag, 26.10.")).toBeInTheDocument();
      expect(mobile.getByText("Testperson Eins")).toBeInTheDocument();
      expect(mobile.getByText("außerhalb")).toBeInTheDocument();
      expect(mobile.queryByText("Testperson Zwei")).toBeNull();

      await user.click(mobile.getByRole("button", { name: /^So\d/ }));
      expect(mobile.getByText("Sonntag, 01.11.")).toBeInTheDocument();
      expect(
        mobile.getByText("Kein Stundenplan für diesen Tag."),
      ).toBeInTheDocument();
      expect(mobile.getByText("Einsätze ohne Stundenplan")).toBeInTheDocument();
      expect(mobile.getByText("Testperson Zwei")).toBeInTheDocument();
      expect(mobile.queryByText("Testperson Eins")).toBeNull();
    });

    it.each([
      [
        "Monday 26 Oct, 00:30 in Berlin, still Sunday in UTC and New York",
        "2026-10-25T23:30:00Z",
        { label: "Montag", weekday: 0, date: "2026-10-26" },
      ],
      [
        "Sunday 25 Oct, 16:30 in Berlin, already Monday in Tokyo",
        "2026-10-25T15:30:00Z",
        { label: "Sonntag", weekday: 6, date: "2026-10-25" },
      ],
    ])(
      "marks today in Berlin, and saves to it on the phone without a day picked: %s",
      async (_name, now, today) => {
        const { user, desktop, mobile } = renderCalendar(now);

        expect(
          DAYS.map((day) =>
            desktop
              .getByText(day, { exact: true })
              .parentElement!.classList.contains("text-primary"),
          ),
        ).toEqual(DAYS.map((_, weekday) => weekday === today.weekday));

        await user.click(mobile.getByRole("button", { name: "Hinzufügen" }));
        const sheet = await screen.findByRole("dialog", {
          name: "Neuer Stundenplan",
        });
        expect(within(sheet).getByText(today.label)).toBeInTheDocument();
        await user.click(
          within(sheet).getByRole("button", { name: "Anlegen" }),
        );
        expect(actions.createScheduleAction).toHaveBeenCalledWith({
          childId: CHILD_ID,
          weekday: today.weekday,
          startTime: "08:00",
          endTime: "13:00",
        });

        await addFromMenu(
          user,
          mobile.getByRole("button", { name: ADD }),
          "Krankheit",
        );
        expect(actions.saveAbsenceAction).toHaveBeenCalledWith({
          childId: CHILD_ID,
          date: today.date,
          note: null,
        });
      },
    );
  },
);

// The phone shows one day at a time. Everything the desktop grid does by
// dragging is done there by tapping, with the same Server Actions.
describeInEachTimeZone("KinderWeekCalendar, editing in the mobile view", () => {
  it("adds a Stundenplan block by touch on the picked day", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT);

    await user.click(mobile.getByRole("button", { name: /^Fr\d/ }));
    await user.click(mobile.getByRole("button", { name: "Hinzufügen" }));
    const sheet = await screen.findByRole("dialog", {
      name: "Neuer Stundenplan",
    });
    expect(within(sheet).getByText("Freitag")).toBeInTheDocument();
    expect(within(sheet).getByLabelText("Von")).toHaveValue("08:00");
    expect(within(sheet).getByLabelText("Bis")).toHaveValue("13:00");
    fireEvent.change(within(sheet).getByLabelText("Von"), {
      target: { value: "07:45" },
    });
    await user.click(within(sheet).getByRole("button", { name: "Anlegen" }));

    expect(actions.createScheduleAction).toHaveBeenCalledTimes(1);
    expect(actions.createScheduleAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      weekday: 4,
      startTime: "07:45",
      endTime: "13:00",
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Stundenplan gespeichert.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("changes a Stundenplan block by touch", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await user.click(mobile.getByRole("button", { name: /08:00–12:00/ }));
    const sheet = await screen.findByRole("dialog", {
      name: "Stundenplan bearbeiten",
    });
    expect(within(sheet).getByText("Montag")).toBeInTheDocument();
    expect(within(sheet).getByLabelText("Von")).toHaveValue("08:00");
    expect(within(sheet).getByLabelText("Bis")).toHaveValue("12:00");
    fireEvent.change(within(sheet).getByLabelText("Bis"), {
      target: { value: "11:30" },
    });
    await user.click(within(sheet).getByRole("button", { name: "Speichern" }));

    expect(actions.updateScheduleAction).toHaveBeenCalledTimes(1);
    expect(actions.updateScheduleAction).toHaveBeenCalledWith("schedule-0", {
      weekday: 0,
      startTime: "08:00",
      endTime: "11:30",
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Stundenplan aktualisiert.");
    expect(actions.createScheduleAction).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("deletes a Stundenplan block by touch", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await user.click(mobile.getByRole("button", { name: /08:00–12:00/ }));
    const sheet = await screen.findByRole("dialog", {
      name: "Stundenplan bearbeiten",
    });
    await user.click(within(sheet).getByRole("button", { name: "Löschen" }));

    expect(actions.deleteScheduleAction).toHaveBeenCalledTimes(1);
    expect(actions.deleteScheduleAction).toHaveBeenCalledWith("schedule-0");
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Stundenplan gelöscht.");
    expect(actions.updateScheduleAction).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the sheet open with the server's refusal, and saves nothing on Abbrechen", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });
    actions.updateScheduleAction.mockResolvedValueOnce({
      ok: false,
      error: "Ungültige Zeit.",
    });
    actions.deleteScheduleAction.mockResolvedValueOnce({
      ok: false,
      error: "Stundenplan nicht gefunden.",
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await user.click(mobile.getByRole("button", { name: /08:00–12:00/ }));
    const sheet = await screen.findByRole("dialog", {
      name: "Stundenplan bearbeiten",
    });
    await user.click(within(sheet).getByRole("button", { name: "Speichern" }));
    expect(
      await within(sheet).findByText("Ungültige Zeit."),
    ).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Löschen" }));
    expect(
      await within(sheet).findByText("Stundenplan nicht gefunden."),
    ).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();

    fireEvent.change(within(sheet).getByLabelText("Bis"), {
      target: { value: "10:00" },
    });
    await user.click(within(sheet).getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(actions.updateScheduleAction).toHaveBeenCalledTimes(1);
    expect(actions.deleteScheduleAction).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("adds a whole-day Zuweisung by touch on the picked weekday", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT);

    await user.click(mobile.getByRole("button", { name: /^Do\d/ }));
    await addFromMenu(
      user,
      mobile.getByRole("button", { name: ADD }),
      "Zuweisung",
      "Testperson Eins",
    );

    expect(actions.createAssignmentAction).toHaveBeenCalledTimes(1);
    expect(actions.createAssignmentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        childId: CHILD_ID,
        profileId: "profile-1",
        weekday: 3,
        startTime: "00:00",
        endTime: "23:59",
      }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.");
  });

  it("removes a sick day and a Zuweisung of the picked day by touch", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      absences: [
        {
          id: "absence-1",
          version: "2026-10-01T08:00:00.000Z",
          date: "2026-10-19",
          note: null,
        },
      ],
      assignments: [
        {
          id: "assignment-1",
          profileId: "profile-1",
          userName: "Testperson Eins",
          weekday: 0,
          startTime: "00:00",
          endTime: "23:59",
        },
      ],
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    const chip = (label: string) =>
      within(mobile.getByText(label).parentElement!).getByRole("button", {
        name: "Entfernen",
      });
    // A sick day asks first.
    await user.click(
      mobile.getByRole("button", {
        name: "Krankheitstag löschen (Montag, 19.10.)",
      }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Krankheitstag löschen?" }),
      ).getByRole("button", { name: "Löschen" }),
    );
    expect(actions.deleteAbsenceAction).toHaveBeenCalledWith("absence-1");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Krankheitstag entfernt."),
    );

    await user.click(chip("Testperson Eins"));
    expect(actions.deleteAssignmentAction).toHaveBeenCalledWith("assignment-1");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Zuweisung entfernt."),
    );
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});

// The grid shows 06:00–21:00 and cuts a Stundenplan block that starts earlier
// or ends later at its edge. Moving such a block must still move the times
// the child has, keeping the block's length, not the cut ones. It moves no
// further outside than it is: the drawn block stays inside the grid.
describeInEachTimeZone(
  "KinderWeekCalendar, moving a block that reaches outside 06:00–21:00",
  () => {
    describe.each([
      ["a Stundenplan block", false],
      ["a Stundenplan block with an Einsatz", true],
    ])("%s", (_name, withEinsatz) => {
      async function renderMondayBlock(startTime: string, endTime: string) {
        const { desktop } = renderCalendar(WEEK_OF_19_OCT, {
          schedules: [schedule(0, startTime, endTime)],
          workEvents: withEinsatz
            ? [einsatz("2026-10-19", startTime, endTime)]
            : [],
        });
        if (withEinsatz) {
          await within(desktopColumn(desktop, 0)).findByText("Testperson Eins");
        }
        return desktopBlock(desktop, `${startTime}–${endTime}`);
      }

      it.each([
        [
          "starts before 06:00",
          "05:30",
          "08:00",
          HOUR_HEIGHT,
          "06:30",
          "09:00",
        ],
        ["ends after 21:00", "19:00", "22:00", -HOUR_HEIGHT, "18:00", "21:00"],
        [
          "lies wholly before 06:00",
          "04:00",
          "05:30",
          HOUR_HEIGHT,
          "05:00",
          "06:30",
        ],
      ])(
        "keeps the length of a block that %s",
        async (_case, startTime, endTime, dy, newStart, newEnd) => {
          const block = await renderMondayBlock(startTime, endTime);

          drag(block, [400, 400 + dy]);

          expect(actions.updateScheduleAction).toHaveBeenCalledTimes(1);
          expect(actions.updateScheduleAction).toHaveBeenCalledWith(
            "schedule-0",
            { weekday: 0, startTime: newStart, endTime: newEnd },
          );
        },
      );

      it.each([
        ["starts before 06:00", "05:30", "08:00", "3px"],
        ["ends after 21:00", "19:00", "22:00", `${13 * HOUR_HEIGHT + 3}px`],
      ])(
        "draws a block that %s cut at the edge of the grid",
        async (_case, startTime, endTime, top) => {
          const block = await renderMondayBlock(startTime, endTime);

          // Two hours inside the grid, less the gap of 3px above and below.
          expect(block.style.top).toBe(top);
          expect(block.style.height).toBe(`${2 * HOUR_HEIGHT - 6}px`);
        },
      );

      it.each([
        ["starts before 06:00, dragged up", "05:30", "08:00", -HOUR_HEIGHT],
        ["ends after 21:00, dragged down", "19:00", "22:00", HOUR_HEIGHT],
      ])(
        "saves nothing for a block that %s",
        async (_case, startTime, endTime, dy) => {
          const block = await renderMondayBlock(startTime, endTime);

          drag(block, [400, 400 + dy]);

          expect(actions.updateScheduleAction).not.toHaveBeenCalled();
        },
      );
    });
  },
);

// The desktop grid checks an Einsatz against the Stundenplan's own hours, as
// the phone does, not against a block cut at 06:00 or 21:00.
describeInEachTimeZone(
  "KinderWeekCalendar, an Einsatz in a block that reaches outside 06:00–21:00",
  () => {
    async function openMonday(start: string, end: string) {
      const rendered = renderCalendar(WEEK_OF_19_OCT, {
        schedules: [schedule(0, "05:00", "08:00")],
        workEvents: [einsatz("2026-10-19", start, end)],
      });
      await rendered.desktop.findByText("Testperson Eins");
      await rendered.user.click(
        rendered.mobile.getByRole("button", { name: /^Mo\d/ }),
      );
      return rendered;
    }

    it("does not mark an Einsatz inside the block, before 06:00 too, on the desktop and on the phone", async () => {
      const { desktop, mobile } = await openMonday("05:30", "07:30");

      const column = within(desktopColumn(desktop, 0));
      expect(column.getByText("05:30–07:30")).not.toHaveClass("text-red-700");
      expect(desktopBlock(desktop, "05:00–08:00")).not.toHaveClass(
        "bg-red-500/15",
      );
      expect(mobile.getByText("Testperson Eins")).toBeInTheDocument();
      expect(mobile.queryByText("außerhalb")).toBeNull();
    });

    it("marks an Einsatz that starts before the block, on the desktop and on the phone", async () => {
      const { desktop, mobile } = await openMonday("04:30", "07:30");

      const column = within(desktopColumn(desktop, 0));
      expect(column.getByText("04:30–07:30")).toHaveClass("text-red-700");
      expect(desktopBlock(desktop, "05:00–08:00")).toHaveClass("bg-red-500/15");
      expect(mobile.getAllByText("außerhalb")).toHaveLength(1);
    });
  },
);

describeInEachTimeZone(
  "KinderWeekCalendar, an Einsatz against a split Stundenplan",
  () => {
    const WEEK_OF_26_OCT = "2026-10-28T08:00:00Z";
    // Monday 26 Oct: 08:00–10:00 and 11:00–13:00.
    const MONDAY = "2026-10-26";
    const split = [
      { ...schedule(0, "08:00", "10:00"), id: "schedule-0-a" },
      { ...schedule(0, "11:00", "13:00"), id: "schedule-0-b" },
    ];

    async function openMonday(workEvents: SerializedWorkEvent[]) {
      const rendered = renderCalendar(WEEK_OF_26_OCT, {
        schedules: split,
        workEvents,
      });
      await rendered.desktop.findByText("Testperson Eins");
      await rendered.user.click(
        rendered.mobile.getByRole("button", { name: /^Mo\d/ }),
      );
      return rendered;
    }

    it.each([
      ["the first block", "08:00", "10:00"],
      ["the second block", "11:00", "13:00"],
    ])(
      "does not mark an Einsatz that is exactly %s, on the desktop and on the phone",
      async (_, start, end) => {
        const { desktop, mobile } = await openMonday([
          einsatz(MONDAY, start, end),
        ]);

        const column = within(desktopColumn(desktop, 0));
        for (const shown of column.getAllByText(`${start}–${end}`)) {
          expect(shown).not.toHaveClass("text-red-700");
        }
        expect(desktopBlock(desktop, "08:00–10:00")).not.toHaveClass(
          "bg-red-500/15",
        );
        expect(desktopBlock(desktop, "11:00–13:00")).not.toHaveClass(
          "bg-red-500/15",
        );
        expect(mobile.queryByText("außerhalb")).toBeNull();
      },
    );

    it("marks an Einsatz through the break once, listed once, on the desktop and on the phone", async () => {
      const { desktop, mobile } = await openMonday([
        einsatz(MONDAY, "08:00", "13:00"),
      ]);

      const column = within(desktopColumn(desktop, 0));
      expect(column.getAllByText("Testperson Eins")).toHaveLength(1);
      expect(column.getByText("08:00–13:00")).toHaveClass("text-red-700");
      // Listed under the first block it overlaps; the second block shows none.
      expect(
        within(desktopBlock(desktop, "08:00–10:00")).getByText("08:00–13:00"),
      ).toBeInTheDocument();
      expect(
        within(desktopBlock(desktop, "11:00–13:00")).queryByText(
          "Testperson Eins",
        ),
      ).toBeNull();
      expect(mobile.getAllByText("Testperson Eins")).toHaveLength(1);
      expect(mobile.getAllByText("außerhalb")).toHaveLength(1);
    });

    it("marks an Einsatz that starts before the first block once, on the desktop and on the phone", async () => {
      const { desktop, mobile } = await openMonday([
        einsatz(MONDAY, "07:30", "10:00"),
      ]);

      const column = within(desktopColumn(desktop, 0));
      expect(column.getAllByText("Testperson Eins")).toHaveLength(1);
      expect(column.getByText("07:30–10:00")).toHaveClass("text-red-700");
      expect(mobile.getAllByText("Testperson Eins")).toHaveLength(1);
      expect(mobile.getAllByText("außerhalb")).toHaveLength(1);
    });

    it("marks an Einsatz lying entirely in the break once, listed once", async () => {
      const { desktop, mobile } = await openMonday([
        einsatz(MONDAY, "10:15", "10:45"),
      ]);

      const column = within(desktopColumn(desktop, 0));
      expect(column.getAllByText("Testperson Eins")).toHaveLength(1);
      expect(column.getByText("10:15–10:45")).toHaveClass("text-red-700");
      expect(mobile.getAllByText("Testperson Eins")).toHaveLength(1);
      expect(mobile.getAllByText("außerhalb")).toHaveLength(1);
    });

    it("lists an Einsatz under the block it overlaps most", async () => {
      const { desktop } = renderCalendar(WEEK_OF_26_OCT, {
        schedules: [
          { ...schedule(0, "07:15", "08:00"), id: "schedule-0-a" },
          { ...schedule(0, "08:15", "13:00"), id: "schedule-0-b" },
        ],
        workEvents: [einsatz(MONDAY, "07:15", "13:00")],
      });
      await desktop.findByText("Testperson Eins");

      expect(
        within(desktopBlock(desktop, "08:15–13:00")).getByText(
          "Testperson Eins",
        ),
      ).toBeInTheDocument();
      expect(
        within(desktopBlock(desktop, "07:15–08:00")).queryByText(
          "Testperson Eins",
        ),
      ).toBeNull();
      expect(
        within(desktopColumn(desktop, 0)).getAllByText("Testperson Eins"),
      ).toHaveLength(1);
    });

    it("does not mark an Einsatz across two touching blocks", async () => {
      const { desktop, mobile, user } = renderCalendar(WEEK_OF_26_OCT, {
        schedules: [
          { ...schedule(0, "08:00", "10:00"), id: "schedule-0-a" },
          { ...schedule(0, "10:00", "12:00"), id: "schedule-0-b" },
        ],
        workEvents: [einsatz(MONDAY, "09:00", "11:00")],
      });
      await desktop.findByText("Testperson Eins");
      await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));

      expect(desktopBlock(desktop, "08:00–10:00")).not.toHaveClass(
        "bg-red-500/15",
      );
      expect(desktopBlock(desktop, "10:00–12:00")).not.toHaveClass(
        "bg-red-500/15",
      );
      expect(
        within(desktopColumn(desktop, 0)).getAllByText("Testperson Eins"),
      ).toHaveLength(1);
      expect(mobile.queryByText("außerhalb")).toBeNull();
    });

    it("keeps an Einsatz in the second block off the first block's marking", async () => {
      const { desktop, mobile } = await openMonday([
        einsatz(MONDAY, "08:00", "10:00", "Testperson Zwei"),
        einsatz(MONDAY, "11:00", "13:00"),
      ]);

      expect(desktopBlock(desktop, "08:00–10:00")).not.toHaveClass(
        "bg-red-500/15",
      );
      expect(desktopBlock(desktop, "11:00–13:00")).not.toHaveClass(
        "bg-red-500/15",
      );
      expect(mobile.queryByText("außerhalb")).toBeNull();
    });

    it("still marks an Einsatz outside the only block of a day", async () => {
      const { desktop, mobile, user } = renderCalendar(WEEK_OF_26_OCT, {
        schedules: [schedule(1, "08:00", "12:00")],
        workEvents: [
          einsatz("2026-10-27", "09:00", "12:00", "Testperson Zwei"),
          einsatz("2026-10-27", "08:00", "12:15"),
        ],
      });
      await desktop.findByText("Testperson Zwei");
      await user.click(mobile.getByRole("button", { name: /^Di\d/ }));

      const column = within(desktopColumn(desktop, 1));
      expect(column.getByText("09:00–12:00")).not.toHaveClass("text-red-700");
      expect(column.getByText("08:00–12:15")).toHaveClass("text-red-700");
      expect(mobile.getAllByText("außerhalb")).toHaveLength(1);
    });
  },
);
