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
import type { ChangeScope, PlanBlock } from "@/lib/block-plan";
import type {
  SerializedAbsence,
  SerializedAssignment,
  SerializedPlan,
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
  // The Stundenplan blocks (#516).
  createBlockAction:
    vi.fn<
      (
        input: ScheduleInput & { profileIds: string[]; scope: ChangeScope },
      ) => Promise<Ok>
    >(),
  updateBlockAction: vi.fn<
    (
      blockId: string,
      input: {
        times?: { startTime: string; endTime: string };
        profileIds?: string[];
        scope: ChangeScope;
      },
    ) => Promise<Ok>
  >(),
  removeBlockAction:
    vi.fn<(blockId: string, scope: ChangeScope) => Promise<Ok>>(),
  setDayCoverAction:
    vi.fn<
      (input: {
        childId: string;
        date: string;
        profileIds: string[];
        scope: ChangeScope;
      }) => Promise<Ok>
    >(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { KinderWeekCalendar } from "./week-calendar";

const CHILD_ID = "child-1";
const ADD = "Schulbegleitung oder Krankheit hinzufügen";
const DAY_COVER = "Schulbegleitung für den Tag";
// The scope's default: today in Berlin (#516).
const FROM_21_OCT = { kind: "from", date: "2026-10-21" } as const;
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
 * The week as Stundenplan blocks (#516), the way the migration maps the old
 * rows: each block valid always, the Zuweisungen as the people of the blocks
 * they overlap, each Vertretung as an exception of its date on the blocks it
 * overlaps.
 */
function toPlan(
  schedules: SerializedSchedule[],
  assignments: SerializedAssignment[],
  vertretungen: SerializedVertretung[],
): SerializedPlan {
  const overlaps = (
    a: { startTime: string; endTime: string },
    b: { startTime: string; endTime: string },
  ) => a.startTime < b.endTime && b.startTime < a.endTime;
  const people: SerializedPlan["people"] = {};
  for (const o of SCHOOL_ASSISTANTS)
    people[o.id] = { name: o.name, userId: null };
  const blocks: PlanBlock[] = schedules.map((s) => ({
    id: s.id,
    childId: CHILD_ID,
    weekday: s.weekday,
    versions: [
      {
        validFrom: null,
        validUntil: null,
        startTime: s.startTime,
        endTime: s.endTime,
      },
    ],
    covers: assignments
      .filter((a) => a.weekday === s.weekday && overlaps(a, s))
      .map((a) => ({
        profileId: a.profileId,
        validFrom: null,
        validUntil: null,
      })),
    exceptions: [],
  }));
  for (const v of vertretungen) {
    const weekday = (new Date(`${v.date}T00:00:00Z`).getUTCDay() + 6) % 7;
    for (const b of blocks) {
      if (b.weekday !== weekday || !overlaps(v, b.versions[0])) continue;
      b.exceptions.push({
        id: `${v.id}-${b.id}`,
        date: v.date as PlanBlock["exceptions"][number]["date"],
        startTime: null,
        endTime: null,
        cancelled: false,
        coverOverride: true,
        profileIds: [v.substituteProfileId],
      });
    }
  }
  return { blocks, people };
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
      plan={toPlan(
        data.schedules ?? [],
        data.assignments ?? [],
        data.vertretungen ?? [],
      )}
      absences={data.absences ?? []}
      holidays={data.holidays ?? []}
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
  kind: "Krankheit",
) {
  await user.click(addButton);
  await user.click(await screen.findByRole("button", { name: kind }));
  await user.click(screen.getByRole("button", { name: "Anlegen" }));
}

/** The open dialog of a block or a day (#516), by its title. */
async function openDialog(name: string) {
  return within(await screen.findByRole("dialog", { name }));
}

/** Picks a Schulbegleiter in the dialog's people field. */
async function pickPerson(
  user: ReturnType<typeof userEvent.setup>,
  dialog: ReturnType<typeof within>,
  name: string,
) {
  await user.click(dialog.getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name }));
}

/** Opens "Schulbegleitung für den Tag" from a day's "+". */
async function openDayCover(
  user: ReturnType<typeof userEvent.setup>,
  addButton: HTMLElement,
) {
  await user.click(addButton);
  await user.click(await screen.findByRole("button", { name: DAY_COVER }));
  return openDialog(DAY_COVER);
}

/** Monday's regular Schulbegleiter, as a Zuweisung over the whole day. */
const MONDAY_EINS: SerializedAssignment = {
  id: "assignment-1",
  profileId: "profile-1",
  userName: "Testperson Eins",
  weekday: 0,
  startTime: "00:00",
  endTime: "23:59",
};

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

// jsdom captures only pointer 1, the mouse (tests/setup-dom.ts).
const MOUSE = { pointerId: 1, button: 0 };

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

  it("gives every block of the Mo column another person only on that Monday: a Vertretung (#516)", async () => {
    const { user, desktop, onChanged } = renderCalendar(
      "2026-10-21T08:00:00Z",
      {
        schedules: [
          schedule(0, "08:00", "12:00"),
          {
            id: "schedule-0b",
            weekday: 0,
            startTime: "13:00",
            endTime: "15:00",
          },
        ],
        assignments: [MONDAY_EINS],
      },
    );
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    const dialog = await openDayCover(
      user,
      desktopDay(desktop, "Mo").getByRole("button", { name: ADD }),
    );
    expect(
      dialog.getByText("Montag, 26.10.2026 · 2 Blöcke"),
    ).toBeInTheDocument();
    // It starts with the day's people.
    await user.click(
      dialog.getByRole("button", { name: "Testperson Eins entfernen" }),
    );
    await pickPerson(user, dialog, "Testperson Zwei");
    await user.click(dialog.getByRole("radio", { name: /Nur an diesem Tag/ }));
    expect(dialog.getByText(/ist eine Vertretung/)).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Speichern" }));

    expect(actions.setDayCoverAction).toHaveBeenCalledTimes(1);
    expect(actions.setDayCoverAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      date: "2026-10-26",
      profileIds: ["profile-2"],
      scope: { kind: "day", date: "2026-10-26" },
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith("Schulbegleitung gespeichert.");
  });

  it("asks for a block first on a day without Stundenplan", async () => {
    const { user, desktop } = renderCalendar("2026-10-21T08:00:00Z");

    const dialog = await openDayCover(
      user,
      desktopDay(desktop, "Mi").getByRole("button", { name: ADD }),
    );
    expect(
      dialog.getByText(/kein Block geplant. Bitte zuerst einen Block anlegen/),
    ).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Speichern" })).toBeDisabled();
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

  it("shows Vertretungen on their block, sick days and holidays under their own weekday", async () => {
    const { user, desktop } = renderCalendar("2026-10-21T08:00:00Z", {
      schedules: [schedule(0, "08:00", "12:00")],
      assignments: [MONDAY_EINS],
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
    // The week before: the regular plan.
    expect(desktopBlock(desktop, "08:00–12:00")).toHaveTextContent(
      "Testperson Eins",
    );
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    // The Vertretung shows on its Monday's block, on top of the plan.
    expect(desktopBlock(desktop, "08:00–12:00")).toHaveTextContent(
      "Vertretung: Testperson Zwei",
    );
    const days = DAYS.map((day) => desktopDay(desktop, day));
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

  it("opens the Vertretung's block on that Monday, and gives the day back to the regular plan", async () => {
    const { user, desktop } = renderCalendar("2026-10-21T08:00:00Z", {
      schedules: [schedule(0, "08:00", "12:00")],
      assignments: [MONDAY_EINS],
      vertretungen: [vertretung("2026-10-26")],
    });
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    press(desktopBlock(desktop, "08:00–12:00"));
    const dialog = await openDialog("Block bearbeiten");
    expect(
      dialog.getByText("Montag, 26.10.2026 · Vertretung an diesem Tag"),
    ).toBeInTheDocument();
    expect(
      dialog.getByText("Im regelmäßigen Plan: Testperson Eins"),
    ).toBeInTheDocument();
    await user.click(
      dialog.getByRole("button", { name: "Testperson Zwei entfernen" }),
    );
    await pickPerson(user, dialog, "Testperson Eins");
    await user.click(dialog.getByRole("radio", { name: /Nur an diesem Tag/ }));
    await user.click(dialog.getByRole("button", { name: "Speichern" }));

    expect(actions.updateBlockAction).toHaveBeenCalledWith("schedule-0", {
      profileIds: ["profile-1"],
      scope: { kind: "day", date: "2026-10-26" },
    });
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

  it("gives the picked Monday one person in the mobile view, from that date on", async () => {
    const { user, mobile } = renderCalendar("2027-03-31T08:00:00Z", {
      schedules: [schedule(0, "08:00", "12:00")],
    });
    await user.click(mobile.getByRole("button", { name: "Vorherige Woche" }));

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    const dialog = await openDayCover(
      user,
      mobile.getByRole("button", { name: ADD }),
    );
    expect(dialog.getByText("nicht besetzt")).toBeInTheDocument();
    await pickPerson(user, dialog, "Testperson Eins");
    // "Ab" starts with today, 31 March; the admin picks that Monday.
    expect(dialog.getByLabelText("Ab Datum")).toHaveValue("2027-03-31");
    fireEvent.change(dialog.getByLabelText("Ab Datum"), {
      target: { value: "2027-03-22" },
    });
    await user.click(dialog.getByRole("button", { name: "Speichern" }));

    expect(actions.setDayCoverAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      date: "2027-03-22",
      profileIds: ["profile-1"],
      scope: { kind: "from", date: "2027-03-22" },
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

      it("is moved to where it is dropped, snapped to the quarter hour, and saved from today on once confirmed", async () => {
        const { user, block, onChanged } = await renderMondayBlock();

        // 0.65 h down is 39 minutes; the block snaps to 45.
        fireEvent.pointerDown(block, { ...MOUSE, clientY: 200 });
        fireEvent.pointerMove(block, {
          ...MOUSE,
          clientY: 200 + 0.65 * HOUR_HEIGHT,
        });
        fireEvent.pointerUp(block, MOUSE);

        // The move asks from when it applies before anything is saved.
        const dialog = await openDialog("Block bearbeiten");
        expect(dialog.getByLabelText("Von")).toHaveValue("08:45");
        expect(dialog.getByLabelText("Bis")).toHaveValue("12:45");
        expect(actions.updateBlockAction).not.toHaveBeenCalled();
        await user.click(dialog.getByRole("button", { name: "Speichern" }));

        expect(actions.updateBlockAction).toHaveBeenCalledTimes(1);
        expect(actions.updateBlockAction).toHaveBeenCalledWith("schedule-0", {
          times: { startTime: "08:45", endTime: "12:45" },
          scope: FROM_21_OCT,
        });
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith("Block gespeichert.");
      });

      it("is moved up by whole hours, keeping its length", async () => {
        const { block } = await renderMondayBlock();

        drag(block, [300, 300 - HOUR_HEIGHT, 300 - 1.1 * HOUR_HEIGHT]);

        // 66 minutes up snaps to 60.
        const dialog = await openDialog("Block bearbeiten");
        expect(dialog.getByLabelText("Von")).toHaveValue("07:00");
        expect(dialog.getByLabelText("Bis")).toHaveValue("11:00");
      });

      it("never leaves 06:00–21:00: a drop beyond the edge stops the block at the edge", async () => {
        const { user, block } = await renderMondayBlock();

        drag(block, [600, 600 - 10 * HOUR_HEIGHT]);
        let dialog = await openDialog("Block bearbeiten");
        expect(dialog.getByLabelText("Von")).toHaveValue("06:00");
        await user.click(dialog.getByRole("button", { name: "Abbrechen" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

        drag(block, [100, 100 + 20 * HOUR_HEIGHT]);
        dialog = await openDialog("Block bearbeiten");
        expect(dialog.getByLabelText("Bis")).toHaveValue("21:00");
      });

      it("opens on a click, and saves nothing for a twitch, a drag back, or Abbrechen", async () => {
        const { user, block, onChanged } = await renderMondayBlock();

        drag(block, [200, 203]);
        const dialog = await openDialog("Block bearbeiten");
        expect(dialog.getByLabelText("Von")).toHaveValue("08:00");
        await user.click(dialog.getByRole("button", { name: "Abbrechen" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

        drag(block, [200, 200 + HOUR_HEIGHT, 200]);
        expect(screen.queryByRole("dialog")).toBeNull();

        // Saving an unchanged block sends nothing.
        press(block);
        await user.click(
          (await openDialog("Block bearbeiten")).getByRole("button", {
            name: "Speichern",
          }),
        );
        expect(actions.updateBlockAction).not.toHaveBeenCalled();
        expect(actions.removeBlockAction).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
      });

      it("keeps the dialog open with the server's refusal, and reports no change", async () => {
        const { user, block, onChanged } = await renderMondayBlock();
        actions.updateBlockAction.mockResolvedValueOnce({
          ok: false,
          error: "Block nicht gefunden. Bitte die Ansicht neu laden.",
        });

        drag(block, [200, 200 + HOUR_HEIGHT]);
        const dialog = await openDialog("Block bearbeiten");
        await user.click(dialog.getByRole("button", { name: "Speichern" }));

        expect(
          await dialog.findByText(
            "Block nicht gefunden. Bitte die Ansicht neu laden.",
          ),
        ).toBeInTheDocument();
        expect(toast.success).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
        // The block is still at 08:00–12:00, where the server has it.
        expect(block).toHaveTextContent("08:00–12:00");
      });

      it("shows a general error when the save fails on the way, and reports no change", async () => {
        const { user, block, onChanged } = await renderMondayBlock();
        actions.updateBlockAction.mockRejectedValueOnce(
          new TypeError("Failed to fetch"),
        );

        drag(block, [200, 200 + HOUR_HEIGHT]);
        const dialog = await openDialog("Block bearbeiten");
        await user.click(dialog.getByRole("button", { name: "Speichern" }));

        expect(
          await dialog.findByText(GENERIC_ACTION_ERROR),
        ).toBeInTheDocument();
        expect(onChanged).not.toHaveBeenCalled();
      });

      it("is removed for all weeks from the dialog a click opens", async () => {
        const { user, block, onChanged } = await renderMondayBlock();

        press(block);
        const dialog = await openDialog("Block bearbeiten");
        await user.click(
          dialog.getByRole("radio", { name: "Für alle Wochen" }),
        );
        await user.click(
          dialog.getByRole("button", { name: "Block entfernen" }),
        );

        expect(actions.removeBlockAction).toHaveBeenCalledTimes(1);
        expect(actions.removeBlockAction).toHaveBeenCalledWith("schedule-0", {
          kind: "always",
        });
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith("Block entfernt.");
        expect(actions.updateBlockAction).not.toHaveBeenCalled();
      });

      it("shows the server's refusal of a removal and reports no change", async () => {
        const { user, block, onChanged } = await renderMondayBlock();
        actions.removeBlockAction.mockResolvedValueOnce({
          ok: false,
          error: "An diesem Tag ist der Block nicht geplant.",
        });

        press(block);
        const dialog = await openDialog("Block bearbeiten");
        await user.click(
          dialog.getByRole("button", { name: "Block entfernen" }),
        );

        expect(
          await dialog.findByText("An diesem Tag ist der Block nicht geplant."),
        ).toBeInTheDocument();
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

      const dialog = await openDialog("Neuer Block");
      expect(dialog.getByText("Mittwoch, 21.10.2026")).toBeInTheDocument();
      expect(dialog.getByLabelText("Von")).toHaveValue("08:00");
      expect(dialog.getByLabelText("Bis")).toHaveValue("10:30");
      expect(dialog.getByText("nicht besetzt")).toBeInTheDocument();
      expect(actions.createBlockAction).not.toHaveBeenCalled();

      fireEvent.change(dialog.getByLabelText("Bis"), {
        target: { value: "11:15" },
      });
      await pickPerson(user, dialog, "Testperson Eins");
      await user.click(dialog.getByRole("button", { name: "Speichern" }));

      expect(actions.createBlockAction).toHaveBeenCalledTimes(1);
      expect(actions.createBlockAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        weekday: 2,
        startTime: "08:00",
        endTime: "11:15",
        profileIds: ["profile-1"],
        scope: FROM_21_OCT,
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Block gespeichert.");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("creates a block dragged upwards from its end to its start, only on that day", async () => {
      const { user, desktop } = renderCalendar(WEEK_OF_19_OCT);

      drag(desktopColumn(desktop, 6), [6 * HOUR_HEIGHT, 3.5 * HOUR_HEIGHT]);

      const dialog = await openDialog("Neuer Block");
      expect(dialog.getByText("Sonntag, 25.10.2026")).toBeInTheDocument();
      await user.click(
        dialog.getByRole("radio", { name: /Nur an diesem Tag/ }),
      );
      await user.click(dialog.getByRole("button", { name: "Speichern" }));
      expect(actions.createBlockAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        weekday: 6,
        startTime: "09:30",
        endTime: "12:00",
        profileIds: [],
        scope: { kind: "day", date: "2026-10-25" },
      });
    });

    it("saves no new block when it is cancelled or the dialog is closed", async () => {
      const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT);

      drag(desktopColumn(desktop, 0), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);
      await user.click(
        (await openDialog("Neuer Block")).getByRole("button", {
          name: "Abbrechen",
        }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      // The dragged selection is gone too.
      expect(desktop.queryByText(/^08:00–/)).toBeNull();

      drag(desktopColumn(desktop, 1), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);
      await openDialog("Neuer Block");
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      expect(actions.createBlockAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("keeps the new block's dialog open with the server's refusal, and reports no change", async () => {
      const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT);
      actions.createBlockAction.mockResolvedValueOnce({
        ok: false,
        error: "Ende muss nach Start liegen.",
      });

      drag(desktopColumn(desktop, 0), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);
      const dialog = await openDialog("Neuer Block");
      await user.click(dialog.getByRole("button", { name: "Speichern" }));

      expect(
        await dialog.findByText("Ende muss nach Start liegen."),
      ).toBeInTheDocument();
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

      expect(screen.queryByRole("dialog")).toBeNull();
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
        const sheet = await openDialog("Neuer Block");
        expect(
          sheet.getByText(new RegExp(`^${today.label}, `)),
        ).toBeInTheDocument();
        await user.click(sheet.getByRole("button", { name: "Speichern" }));
        expect(actions.createBlockAction).toHaveBeenCalledWith({
          childId: CHILD_ID,
          weekday: today.weekday,
          startTime: "08:00",
          endTime: "12:00",
          profileIds: [],
          scope: { kind: "from", date: today.date },
        });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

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
    const sheet = await openDialog("Neuer Block");
    expect(sheet.getByText("Freitag, 23.10.2026")).toBeInTheDocument();
    expect(sheet.getByLabelText("Von")).toHaveValue("08:00");
    expect(sheet.getByLabelText("Bis")).toHaveValue("12:00");
    fireEvent.change(sheet.getByLabelText("Von"), {
      target: { value: "07:45" },
    });
    await user.click(sheet.getByRole("radio", { name: "Für alle Wochen" }));
    await user.click(sheet.getByRole("button", { name: "Speichern" }));

    expect(actions.createBlockAction).toHaveBeenCalledTimes(1);
    expect(actions.createBlockAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      weekday: 4,
      startTime: "07:45",
      endTime: "12:00",
      profileIds: [],
      scope: { kind: "always" },
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Block gespeichert.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("changes a block's times and people by touch, from a picked date on", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
      assignments: [MONDAY_EINS],
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    expect(mobile.getByText("Testperson Eins")).toBeInTheDocument();
    await user.click(mobile.getByRole("button", { name: /08:00–12:00/ }));
    const sheet = await openDialog("Block bearbeiten");
    expect(sheet.getByText("Montag, 19.10.2026")).toBeInTheDocument();
    expect(sheet.getByLabelText("Von")).toHaveValue("08:00");
    expect(sheet.getByLabelText("Bis")).toHaveValue("12:00");
    fireEvent.change(sheet.getByLabelText("Bis"), {
      target: { value: "11:30" },
    });
    await pickPerson(user, sheet, "Testperson Zwei");
    fireEvent.change(sheet.getByLabelText("Ab Datum"), {
      target: { value: "2026-11-02" },
    });
    await user.click(sheet.getByRole("button", { name: "Speichern" }));

    expect(actions.updateBlockAction).toHaveBeenCalledTimes(1);
    expect(actions.updateBlockAction).toHaveBeenCalledWith("schedule-0", {
      times: { startTime: "08:00", endTime: "11:30" },
      profileIds: ["profile-1", "profile-2"],
      scope: { kind: "from", date: "2026-11-02" },
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(actions.createBlockAction).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("cancels a block only on the picked day by touch", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await user.click(mobile.getByRole("button", { name: /08:00–12:00/ }));
    const sheet = await openDialog("Block bearbeiten");
    await user.click(sheet.getByRole("radio", { name: /Nur an diesem Tag/ }));
    await user.click(sheet.getByRole("button", { name: "Block entfernen" }));

    expect(actions.removeBlockAction).toHaveBeenCalledWith("schedule-0", {
      kind: "day",
      date: "2026-10-19",
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Block entfernt.");
    expect(actions.updateBlockAction).not.toHaveBeenCalled();
  });

  it("keeps the sheet open with the server's refusal, and saves nothing on Abbrechen", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });
    actions.updateBlockAction.mockResolvedValueOnce({
      ok: false,
      error: "Ende muss nach Start liegen.",
    });
    actions.removeBlockAction.mockResolvedValueOnce({
      ok: false,
      error: "Block nicht gefunden. Bitte die Ansicht neu laden.",
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await user.click(mobile.getByRole("button", { name: /08:00–12:00/ }));
    const sheet = await openDialog("Block bearbeiten");
    fireEvent.change(sheet.getByLabelText("Bis"), {
      target: { value: "07:00" },
    });
    await user.click(sheet.getByRole("button", { name: "Speichern" }));
    expect(
      await sheet.findByText("Ende muss nach Start liegen."),
    ).toBeInTheDocument();
    await user.click(sheet.getByRole("button", { name: "Block entfernen" }));
    expect(
      await sheet.findByText(
        "Block nicht gefunden. Bitte die Ansicht neu laden.",
      ),
    ).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();

    await user.click(sheet.getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(actions.updateBlockAction).toHaveBeenCalledTimes(1);
    expect(actions.removeBlockAction).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("removes a sick day of the picked day by touch", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      absences: [{ id: "absence-1", date: "2026-10-19", note: null }],
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await user.click(
      within(mobile.getByText("Krank").parentElement!).getByRole("button", {
        name: "Entfernen",
      }),
    );
    expect(actions.deleteAbsenceAction).toHaveBeenCalledWith("absence-1");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Krankheitstag entfernt."),
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});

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
