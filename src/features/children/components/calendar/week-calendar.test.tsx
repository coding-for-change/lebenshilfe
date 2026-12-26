import {
  act,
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
  SerializedAssignmentSource,
  SerializedChildWeekEntries,
  SerializedSchedule,
  SerializedSchoolHoliday,
  SerializedVertretung,
  SerializedWorkEvent,
} from "../../serialize";
import type { PlanChangeUnconfirmed } from "../../emptied-vertretungen";
import { HOUR_HEIGHT } from "@/components/calendar/week-utils";
import { BrowserPrefsProvider } from "@/lib/browser-prefs";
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
/** The Stundenplan of one date, as the calendar saves it (#363). */
type DayScheduleInput = {
  childId: string;
  date: string;
  blocks: { startTime: string; endTime: string }[];
};

// The Server Actions the calendar calls (through runAction), replaced by mocks.
const actions = vi.hoisted(() => ({
  listChildWeekEntriesAction:
    vi.fn<
      (
        childId: string,
        weekStart: string,
      ) => Promise<ActionResult<SerializedChildWeekEntries>>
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
  changeAssignmentAction:
    vi.fn<
      (input: {
        childId: string;
        profileId: string;
        date: string;
        scope: "day" | "from";
        blocks: { startTime: string; endTime: string }[];
      }) => Promise<Ok>
    >(),
  resetAssignmentDayAction: vi.fn<() => Promise<Ok>>(),
  listAssignmentVersionsFromAction:
    vi.fn<() => Promise<ActionResult<string[]>>>(),
  setDayScheduleAction: vi.fn<(input: DayScheduleInput) => Promise<Ok>>(),
  resetDayScheduleAction:
    vi.fn<
      (
        childId: string,
        date: string,
        confirmed?: true,
      ) => Promise<ActionResult<{ success: true } | PlanChangeUnconfirmed>>
    >(),
  saveWeeklyPlanAction: vi.fn<() => Promise<Ok>>(),
  listPlanVersionsFromAction: vi.fn<() => Promise<ActionResult<string[]>>>(),
  listBusyTimesAction: vi.fn(),
  listSickSchoolAssistantsAction: vi.fn(),
  createSickDayAsAdminAction: vi.fn(),
  deleteWorkEventAsAdminAction: vi.fn<(id: string) => Promise<Ok>>(),
  listSickDaysForSchoolAssistantAction: vi.fn(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { KinderWeekCalendar } from "./week-calendar";
import { weekVersions } from "../../../../../tests/plan-versions";

const CHILD_ID = "child-1";
const ADD = "Zuweisung, Vertretung oder Krankheit hinzufügen";
const DAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const SCHOOL_ASSISTANTS = [
  { id: "profile-1", name: "Testperson Eins" },
  { id: "profile-2", name: "Testperson Zwei" },
];

/** Testperson Eins, assigned on Mondays for the whole Stundenplan. */
const MONDAY_ZUWEISUNG: SerializedAssignment = {
  id: "assignment-monday",
  profileId: "profile-1",
  userId: null,
  userName: "Testperson Eins",
  weekday: 0,
  startTime: null,
  endTime: null,
  source: "plan",
};

function vertretung(date: string): SerializedVertretung {
  return {
    id: `vertretung-${date}`,
    substituteProfileId: "profile-2",
    substituteUserId: null,
    substituteUserName: "Testperson Zwei",
    replacedProfileId: "profile-1",
    replacedUserName: "Testperson Eins",
    date,
    startTime: null,
    endTime: null,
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
    userId: `user-${userName}`,
    kind: "work",
    reported: false,
    userName,
    signed: true,
    note: null,
  };
}

/**
 * Zuweisung windows as the page sends them: one version per Schulbegleiter
 * that applies to every test date.
 */
function asSources(
  assignments: SerializedAssignment[],
): SerializedAssignmentSource[] {
  const byProfile = new Map<string, SerializedAssignmentSource>();
  for (const a of assignments) {
    const source = byProfile.get(a.profileId) ?? {
      childId: CHILD_ID,
      profileId: a.profileId,
      userId: a.userId,
      userName: a.userName,
      versions: weekVersions(`plan-${a.profileId}`, "2000-01-01", []),
      days: [],
    };
    source.versions[a.weekday].blocks.push({
      id: a.id,
      startTime: a.startTime,
      endTime: a.endTime,
    });
    byProfile.set(a.profileId, source);
  }
  return [...byProfile.values()];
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
    /** Dates with a Stundenplan of their own. */
    scheduleDays?: {
      date: string;
      blocks: { id: string; startTime: string; endTime: string }[];
    }[];
    sick?: { userId: string; date: string }[];
  } = {},
  /** The signed-in admin, whose settings this browser remembers. */
  userId?: string,
) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  actions.listChildWeekEntriesAction.mockResolvedValue({
    ok: true,
    data: { entries: data.workEvents ?? [], sick: data.sick ?? [] },
  });
  const onChanged = vi.fn();
  const user = userEvent.setup();
  const calendar = (
    <KinderWeekCalendar
      childId={CHILD_ID}
      childLabel="Kind Eins"
      // The weekly Stundenplan: one version that applies to every test date.
      schedulePlans={
        data.schedules?.length
          ? weekVersions("plan-1", "2000-01-01", data.schedules)
          : []
      }
      scheduleDays={data.scheduleDays ?? []}
      assignmentSources={asSources(data.assignments ?? [])}
      absences={data.absences ?? []}
      holidays={data.holidays ?? []}
      vertretungen={data.vertretungen ?? []}
      schoolAssistantOptions={SCHOOL_ASSISTANTS}
      onChanged={onChanged}
    />
  );
  const { container, unmount } = render(
    userId ? (
      <BrowserPrefsProvider userId={userId}>{calendar}</BrowserPrefsProvider>
    ) : (
      calendar
    ),
  );
  // The desktop grid comes first, then the mobile view.
  const [desktopRoot, mobileRoot] = Array.from(container.children);
  const desktop = within(desktopRoot as HTMLElement);
  const mobile = within(mobileRoot as HTMLElement);
  return { user, onChanged, desktop, mobile, container, unmount };
}

type View = ReturnType<typeof renderCalendar>["desktop"];

/** The labels of the desktop grid's hour gutter, top to bottom. */
function gutterHours(desktop: View) {
  const gutter = desktop.getByText("06:00", { exact: true }).parentElement!;
  return Array.from(gutter.children, (c) => c.textContent);
}

/** The head of a desktop day column ("Mo" … "So") with its chips and "+". */
function desktopDay(desktop: View, day: string) {
  return within(
    desktop
      .getByText(day, { exact: true })
      .closest<HTMLElement>("[data-day-head]")!,
  );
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
    [kind: "Zuweisung" | "Vertretung", person: string] | [kind: "Kind krank"]
) {
  await user.click(addButton);
  await user.click(await screen.findByRole("button", { name: kind }));
  if (person) {
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: person }));
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    // Then a tap on the day's Stundenplan (or a chip of someone without a
    // place in it), or "Zeit eingeben" where there is nothing to tap.
    const targets = screen.queryAllByRole("button", {
      name: /: hier eintragen$/,
    });
    await user.click(
      targets[0] ??
        (await screen.findByRole("button", { name: "Zeit eingeben" })),
    );
  }
  await user.click(await screen.findByRole("button", { name: "Anlegen" }));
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

/**
 * The handle ⋮⋮ that moves a block: the rest of the block opens its panel
 * (decided by the developer 2026-12-24). Its name says what Enter does.
 */
function desktopGrip(desktop: View, times: string) {
  return desktop.getByRole("button", {
    name: `Block ${times}: Zeiten ändern (Ziehen verschiebt)`,
  });
}

/** The drawn block around one of its buttons. */
function frameOf(element: HTMLElement) {
  return element.closest<HTMLElement>("[data-plan-block]")!;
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

/**
 * A press and release without moving: a click with the mouse. The browser
 * fires the click after the release; jsdom does not, so it is sent here.
 */
function press(element: HTMLElement) {
  drag(element, [200]);
  fireEvent.click(element);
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
  actions.listChildWeekEntriesAction.mockResolvedValue({
    ok: true,
    data: { entries: [], sick: [] },
  });
  actions.listPlanVersionsFromAction.mockResolvedValue({ ok: true, data: [] });
  for (const [name, action] of Object.entries(actions)) {
    if (
      name !== "listChildWeekEntriesAction" &&
      name !== "listPlanVersionsFromAction"
    ) {
      (action as (typeof actions)["deleteAbsenceAction"]).mockResolvedValue(ok);
    }
  }
  actions.listBusyTimesAction.mockResolvedValue({ ok: true, data: [] });
  actions.listSickSchoolAssistantsAction.mockResolvedValue({
    ok: true,
    data: [],
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describeInEachTimeZone("KinderWeekCalendar", () => {
  it("shows Monday 26 Oct to Sunday 1 Nov 2026 after Nächste Woche from the week of 19 Oct (summer time ends on 25 Oct)", async () => {
    // Wednesday 21 Oct 2026, 10:00 in Berlin.
    const { user, desktop, mobile } = renderCalendar("2026-10-21T08:00:00Z");
    expect(desktop.getByText("19.–25. Oktober 2026")).toBeInTheDocument();

    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    expect(
      desktop.getByText("26. Oktober – 1. November 2026"),
    ).toBeInTheDocument();
    expect(desktopDayNumbers(desktop)).toEqual([
      "26",
      "27",
      "28",
      "29",
      "30",
      "31",
      "1",
    ]);
    expect(mobile.getByText("26.10. – 01.11.")).toBeInTheDocument();
    expect(mobileStrip(mobile)).toEqual([
      "Mo26",
      "Di27",
      "Mi28",
      "Do29",
      "Fr30",
      "Sa31",
      "So1",
    ]);
    // The Einsätze of the shown week are loaded from its Monday.
    await waitFor(() =>
      expect(actions.listChildWeekEntriesAction).toHaveBeenLastCalledWith(
        CHILD_ID,
        "2026-10-26",
      ),
    );

    // The week stays right for the following weeks.
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));
    expect(desktop.getByText("2.–8. November 2026")).toBeInTheDocument();
    expect(desktopDayNumbers(desktop)[0]).toBe("2");

    await user.click(desktop.getByRole("button", { name: "Heute" }));
    expect(desktop.getByText("19.–25. Oktober 2026")).toBeInTheDocument();
  });

  it("shows Monday 22 to Sunday 28 Mar 2027 after Vorherige Woche from the week of 29 Mar (summer time starts on 28 Mar)", async () => {
    // Wednesday 31 Mar 2027, 10:00 in Berlin.
    const { user, desktop, mobile } = renderCalendar("2027-03-31T08:00:00Z");
    expect(desktop.getByText("29. März – 4. April 2027")).toBeInTheDocument();

    await user.click(desktop.getByRole("button", { name: "Vorherige Woche" }));

    expect(desktop.getByText("22.–28. März 2027")).toBeInTheDocument();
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
      expect(actions.listChildWeekEntriesAction).toHaveBeenLastCalledWith(
        CHILD_ID,
        "2027-03-22",
      ),
    );
  });

  it("saves a Vertretung added in the Mo column on that Monday", async () => {
    const { user, desktop, onChanged } = renderCalendar(
      "2026-10-21T08:00:00Z",
      { assignments: [MONDAY_ZUWEISUNG] },
    );
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    await addFromMenu(
      user,
      desktopDay(desktop, "Mo").getByRole("button", { name: ADD }),
      "Vertretung",
      "Testperson Zwei",
    );

    expect(actions.createVertretungAction).toHaveBeenCalledTimes(1);
    expect(actions.createVertretungAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      substituteProfileId: "profile-2",
      replacedProfileId: "profile-1",
      date: "2026-10-26",
      startTime: null,
      endTime: null,
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("saves a sick day added in the So column on that Sunday", async () => {
    const { user, desktop } = renderCalendar("2026-10-21T08:00:00Z");
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    await addFromMenu(
      user,
      desktopDay(desktop, "So").getByRole("button", { name: ADD }),
      "Kind krank",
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
      "Kind krank",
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
    expect(days.map((day) => day.queryByText("Kind krank") !== null)).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    const HOLIDAY = "Ferien (Herbstferien, bis 01.11.2026)";
    expect(days.map((day) => day.queryByTitle(HOLIDAY) !== null)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
      true,
    ]);
    expect(days[6].getByTitle(HOLIDAY)).toHaveTextContent("Ferien");

    // A sick day is deleted by its id, after a question. Its buttons name
    // the day of their column.
    expect(
      days[1].getByRole("button", {
        name: "Kind krank – Notiz bearbeiten (Dienstag, 27.10.)",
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

  it("shows a sick Schulbegleiter's time as their section of the block, in no chip, on the desktop and on the phone", async () => {
    const { desktop, mobile } = renderCalendar("2026-10-26T09:00:00Z", {
      schedules: [schedule(0, "08:00", "12:00")],
      assignments: [{ ...MONDAY_ZUWEISUNG, userId: "user-sick" }],
      sick: [{ userId: "user-sick", date: "2026-10-26" }],
    });

    for (const view of [desktop, mobile]) {
      expect(
        await view.findByRole("button", {
          name: "Schulbegleiter krank: Testperson Eins 08:00–12:00",
        }),
      ).toBeInTheDocument();
    }
    expect(desktopDay(desktop, "Mo").queryByText(/Testperson Eins/)).toBeNull();
  });

  it("shows no chips and no „+“ on a holiday, a sick day of the child included", async () => {
    const { user, desktop, mobile } = renderCalendar("2026-10-21T08:00:00Z", {
      assignments: [MONDAY_ZUWEISUNG],
      absences: [
        {
          id: "absence-1",
          version: "2026-10-01T08:00:00.000Z",
          date: "2026-10-26",
          note: null,
        },
      ],
      vertretungen: [vertretung("2026-10-26")],
      holidays: [
        {
          id: "holiday-1",
          name: "Herbstferien",
          startDate: "2026-10-26",
          endDate: "2026-10-26",
        },
      ],
    });
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));

    const monday = desktopDay(desktop, "Mo");
    expect(
      monday.getByTitle("Ferien (Herbstferien, bis 26.10.2026)"),
    ).toBeVisible();
    expect(monday.queryByRole("button", { name: ADD })).toBeNull();
    for (const label of ["Testperson Eins", "Testperson Zwei", "Kind krank"]) {
      expect(monday.queryByText(label)).toBeNull();
    }
    // The day after has them again.
    expect(
      desktopDay(desktop, "Di").getByRole("button", { name: ADD }),
    ).toBeVisible();

    // The phone shows the same week.
    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    expect(mobile.getByText("Montag, 26.10.")).toBeVisible();
    expect(mobile.queryByText("Ganztägig")).toBeNull();
    expect(mobile.queryByRole("button", { name: ADD })).toBeNull();
    expect(
      mobile.getByText(/Herbstferien – kein Einsatz geplant/),
    ).toBeVisible();
  });

  it("changes and deletes the Vertretung of the Mo column on that Monday", async () => {
    const { user, desktop } = renderCalendar("2026-10-21T08:00:00Z", {
      vertretungen: [vertretung("2026-10-26")],
    });
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));
    const monday = desktopDay(desktop, "Mo");

    // Testperson Eins is not assigned that day: the Vertretung has nothing
    // to cover and no place in a block, so it is a chip in the day head.
    const chip = monday.getByRole("button", {
      name: "Vertretung: Testperson Zwei vertritt Testperson Eins – an diesem Tag gibt es nichts zu vertreten",
    });
    await user.click(chip);
    expect(
      await screen.findByText("Vertretung bearbeiten"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    expect(actions.updateVertretungAction).toHaveBeenCalledWith(
      "vertretung-2026-10-26",
      { substituteProfileId: "profile-2", startTime: null, endTime: null },
    );

    await user.click(chip);
    await user.click(
      await screen.findByRole("button", { name: "Vertretung löschen" }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Vertretung löschen?" }),
      ).getByRole("button", { name: "Vertretung löschen" }),
    );
    expect(actions.deleteVertretungAction).toHaveBeenCalledWith(
      "vertretung-2026-10-26",
    );
  });

  it("opens on the week and day of today's date in Berlin, also where the device has another date", async () => {
    // Monday 26 Oct 2026, 00:30 in Berlin; still Sunday in UTC and New York.
    const { desktop, mobile } = renderCalendar("2026-10-25T23:30:00Z");

    expect(
      desktop.getByText("26. Oktober – 1. November 2026"),
    ).toBeInTheDocument();
    expect(
      mobile.getByRole("button", { name: /^Mo\d/, pressed: true }),
    ).toHaveTextContent("Mo26");
    expect(mobile.getByText("Montag, 26.10.")).toBeInTheDocument();
    await waitFor(() =>
      expect(actions.listChildWeekEntriesAction).toHaveBeenCalledWith(
        CHILD_ID,
        "2026-10-26",
      ),
    );
  });

  it("opens on Sunday of the old week until midnight in Berlin, also where the device already has Monday", () => {
    // Sunday 25 Oct 2026, 16:30 in Berlin; already Monday 00:30 in Tokyo.
    const { desktop, mobile } = renderCalendar("2026-10-25T15:30:00Z");

    expect(desktop.getByText("19.–25. Oktober 2026")).toBeInTheDocument();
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
      "Kind krank",
    );

    expect(actions.saveAbsenceAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      date: "2026-10-26",
      note: null,
    });
  });

  it("saves a Vertretung picked on Monday in the mobile view on that Monday", async () => {
    const { user, mobile } = renderCalendar("2027-03-31T08:00:00Z", {
      assignments: [MONDAY_ZUWEISUNG],
    });
    await user.click(mobile.getByRole("button", { name: "Vorherige Woche" }));

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await addFromMenu(
      user,
      mobile.getByRole("button", { name: ADD }),
      "Vertretung",
      "Testperson Zwei",
    );

    expect(actions.createVertretungAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      substituteProfileId: "profile-2",
      replacedProfileId: "profile-1",
      date: "2027-03-22",
      startTime: null,
      endTime: null,
    });
  });
});

// Editing the Stundenplan in the desktop grid: a block is moved by dragging it
// up or down and removed from the popover a click opens; a new block is
// dragged out in an empty part of a day column. Every change is saved as the
// Stundenplan of that one date (setDayScheduleAction); other dates keep the
// weekly plan. Moves snap to quarter hours and stay inside the hours the
// grid shows (06:00–17:00 here). A block with an entry moves and is removed
// the same way.
//
// Wednesday 21 Oct 2026, 10:00 in Berlin: the week of Monday 19 Oct.
const WEEK_OF_19_OCT = "2026-10-21T08:00:00Z";

/** What the calendar saves for Monday 19 Oct with these blocks. */
function mondaySaved(...blocks: [string, string][]): DayScheduleInput {
  return {
    childId: CHILD_ID,
    date: "2026-10-19",
    blocks: blocks.map(([startTime, endTime]) => ({ startTime, endTime })),
  };
}

const REMOVE_BLOCK = "Block an diesem Tag entfernen";
const NEW_BLOCK = "Block nur für diesen Tag";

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
        // The week's entries have loaded once the block shows their fill.
        await waitFor(() =>
          expect(actions.listChildWeekEntriesAction).toHaveBeenCalled(),
        );
        await act(async () => {});
        return {
          ...view,
          header: await view.desktop.findByRole("button", {
            name: /^Stundenplan\s*08:00–12:00/,
          }),
          block: desktopGrip(view.desktop, "08:00–12:00"),
        };
      }

      it("is moved to where it is dropped, snapped to the quarter hour, and saved for that day on release", async () => {
        const { block, onChanged } = await renderMondayBlock();

        // 0.65 h down is 39 minutes; the block snaps to 45.
        fireEvent.pointerDown(block, { ...MOUSE, clientY: 200 });
        fireEvent.pointerMove(block, {
          ...MOUSE,
          clientY: 200 + 0.65 * HOUR_HEIGHT,
        });
        expect(actions.setDayScheduleAction).not.toHaveBeenCalled();
        fireEvent.pointerUp(block, MOUSE);

        expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
        expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
          mondaySaved(["08:45", "12:45"]),
        );
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith(
          "Block für diesen Tag verschoben.",
          expect.anything(),
        );
        expect(toast.error).not.toHaveBeenCalled();
      });

      it("is moved up by whole hours, keeping its length", async () => {
        const { block } = await renderMondayBlock();

        drag(block, [300, 300 - HOUR_HEIGHT, 300 - 1.1 * HOUR_HEIGHT]);

        // 66 minutes up snaps to 60.
        expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
          mondaySaved(["07:00", "11:00"]),
        );
      });

      it("never leaves the hours shown: a drop beyond the edge saves the block at the edge", async () => {
        const { block } = await renderMondayBlock();

        drag(block, [600, 600 - 10 * HOUR_HEIGHT]);
        expect(actions.setDayScheduleAction).toHaveBeenLastCalledWith(
          mondaySaved(["06:00", "10:00"]),
        );

        drag(block, [100, 100 + 20 * HOUR_HEIGHT]);
        expect(actions.setDayScheduleAction).toHaveBeenLastCalledWith(
          mondaySaved(["13:00", "17:00"]),
        );
        expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(2);
      });

      it("saves nothing for a click, a twitch of a few pixels, or a drag back to where it started", async () => {
        const { user, block, onChanged } = await renderMondayBlock();

        // A click on the handle opens the block's times (as Enter does).
        press(block);
        expect(
          await screen.findByRole("dialog", { name: "Block bearbeiten" }),
        ).toBeInTheDocument();
        await user.keyboard("{Escape}");

        drag(block, [200, 203]);
        drag(block, [200, 200 + HOUR_HEIGHT, 200]);

        expect(actions.setDayScheduleAction).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
      });

      it("shows the server's refusal of a move and reports no change", async () => {
        const { block, onChanged } = await renderMondayBlock();
        actions.setDayScheduleAction.mockResolvedValueOnce({
          ok: false,
          error: "Blöcke überschneiden sich.",
        });
        const top = frameOf(block).style.top;

        drag(block, [200, 200 + HOUR_HEIGHT]);

        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith(
            "Blöcke überschneiden sich.",
          ),
        );
        expect(toast.success).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
        // The block is back at 08:00–12:00, where the server still has it.
        expect(frameOf(block).style.top).toBe(top);
        expect(
          within(frameOf(block)).getByRole("button", {
            name: /^Stundenplan 08:00–12:00/,
          }),
        ).toBeInTheDocument();
      });

      it("shows a general error when the move fails on the way, and reports no change", async () => {
        const { block, onChanged } = await renderMondayBlock();
        actions.setDayScheduleAction.mockRejectedValueOnce(
          new TypeError("Failed to fetch"),
        );

        drag(block, [200, 200 + HOUR_HEIGHT]);

        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith(GENERIC_ACTION_ERROR),
        );
        expect(onChanged).not.toHaveBeenCalled();
      });

      it("is removed for that day from the panel a click opens", async () => {
        const { user, header, onChanged } = await renderMondayBlock();

        await user.click(header);
        await user.click(
          await screen.findByRole("button", { name: REMOVE_BLOCK }),
        );

        expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
        expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
          mondaySaved(),
        );
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith(
          "Block für diesen Tag entfernt.",
          expect.anything(),
        );
      });

      it("shows the server's refusal of a removal and reports no change", async () => {
        const { user, header, onChanged } = await renderMondayBlock();
        actions.setDayScheduleAction.mockResolvedValueOnce({
          ok: false,
          error: "Kind nicht gefunden.",
        });

        await user.click(header);
        await user.click(
          await screen.findByRole("button", { name: REMOVE_BLOCK }),
        );

        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith("Kind nicht gefunden."),
        );
        expect(toast.success).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
      });
    });

    it("creates a block dragged out in the Mi column for that Wednesday only, with the times snapped to quarter hours", async () => {
      const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT);

      // jsdom puts the column at the top of the page: y = 0 is 06:00.
      drag(desktopColumn(desktop, 2), [
        2.1 * HOUR_HEIGHT,
        3 * HOUR_HEIGHT,
        4.4 * HOUR_HEIGHT,
      ]);

      expect(await screen.findByText(NEW_BLOCK)).toBeInTheDocument();
      expect(screen.getByText("Mittwoch · 08:00 – 10:30")).toBeInTheDocument();
      expect(screen.getByLabelText("Von")).toHaveValue("08:00");
      expect(screen.getByLabelText("Bis")).toHaveValue("10:30");
      expect(actions.setDayScheduleAction).not.toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText("Bis"), {
        target: { value: "11:15" },
      });
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
      expect(actions.setDayScheduleAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        date: "2026-10-21",
        blocks: [{ startTime: "08:00", endTime: "11:15" }],
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith(
        "Block hinzugefügt.",
        expect.anything(),
      );
      expect(screen.queryByText(NEW_BLOCK)).toBeNull();
    });

    it("keeps the day's other blocks when it adds one", async () => {
      const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, {
        schedules: [schedule(0, "08:00", "10:00")],
      });

      drag(desktopColumn(desktop, 0), [6 * HOUR_HEIGHT, 7 * HOUR_HEIGHT]);
      await user.click(await screen.findByRole("button", { name: "Anlegen" }));

      expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
        mondaySaved(["08:00", "10:00"], ["12:00", "13:00"]),
      );
    });

    it("creates a block dragged upwards from its end to its start", async () => {
      const { user, desktop } = renderCalendar(WEEK_OF_19_OCT);

      drag(desktopColumn(desktop, 6), [6 * HOUR_HEIGHT, 3.5 * HOUR_HEIGHT]);

      expect(
        await screen.findByText("Sonntag · 09:30 – 12:00"),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Anlegen" }));
      expect(actions.setDayScheduleAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        date: "2026-10-25",
        blocks: [{ startTime: "09:30", endTime: "12:00" }],
      });
    });

    it("saves no new block when it is cancelled or the popover is closed", async () => {
      const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT);

      drag(desktopColumn(desktop, 0), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);
      await user.click(
        await screen.findByRole("button", { name: "Abbrechen" }),
      );
      expect(screen.queryByText(NEW_BLOCK)).toBeNull();
      // The dragged selection is gone too.
      expect(desktop.queryByText(/^08:00–/)).toBeNull();

      drag(desktopColumn(desktop, 1), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);
      expect(await screen.findByText(NEW_BLOCK)).toBeInTheDocument();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByText(NEW_BLOCK)).toBeNull());

      expect(actions.setDayScheduleAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("keeps the new block's form open with the server's refusal, and reports no change", async () => {
      const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT);
      actions.setDayScheduleAction.mockResolvedValueOnce({
        ok: false,
        error: "Ungültige Zeit.",
      });

      drag(desktopColumn(desktop, 0), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);
      await user.click(await screen.findByRole("button", { name: "Anlegen" }));

      expect(await screen.findByText("Ungültige Zeit.")).toBeInTheDocument();
      expect(screen.getByText(NEW_BLOCK)).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("starts nothing on a right-click, neither on a block nor in a column", async () => {
      const { desktop } = renderCalendar(WEEK_OF_19_OCT, {
        schedules: [schedule(0, "08:00", "12:00")],
      });

      fireEvent.pointerDown(desktopGrip(desktop, "08:00–12:00"), {
        ...MOUSE,
        button: 2,
      });
      fireEvent.pointerDown(desktopColumn(desktop, 3), { ...MOUSE, button: 2 });

      expect(screen.queryByRole("button", { name: REMOVE_BLOCK })).toBeNull();
      expect(screen.queryByText(NEW_BLOCK)).toBeNull();
    });

    it("changes nothing on a day the child is sick, and says why", async () => {
      const { desktop } = renderCalendar(WEEK_OF_19_OCT, {
        absences: [
          {
            id: "absence-1",
            version: "2026-10-01T08:00:00.000Z",
            date: "2026-10-20",
            note: null,
          },
        ],
      });

      drag(desktopColumn(desktop, 1), [2 * HOUR_HEIGHT, 4 * HOUR_HEIGHT]);

      expect(toast.info).toHaveBeenCalledWith(
        "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar.",
      );
      expect(screen.queryByText(NEW_BLOCK)).toBeNull();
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
        await act(async () => {});
        const block = desktopGrip(desktop, "08:00–12:00");
        const top = frameOf(block).style.top;

        fireEvent.pointerDown(block, { ...MOUSE, clientY: 200 });
        fireEvent.pointerMove(block, { ...MOUSE, clientY: 200 + HOUR_HEIGHT });
        cancel(block, MOUSE);

        expect(actions.setDayScheduleAction).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
        expect(toast.success).not.toHaveBeenCalled();
        expect(frameOf(block).style.top).toBe(top);

        // A press the browser cancels is no click: no popover.
        fireEvent.pointerDown(block, { ...MOUSE, clientY: 200 });
        cancel(block, MOUSE);
        expect(screen.queryByRole("button", { name: REMOVE_BLOCK })).toBeNull();

        // Nothing of the cancelled drags is left over: the next drag saves
        // its own move, once.
        drag(block, [200, 200 + 2 * HOUR_HEIGHT]);
        expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
        expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
          mondaySaved(["10:00", "14:00"]),
        );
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
        await act(async () => {});
        return { ...view, block: desktopGrip(view.desktop, "08:00–12:00") };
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

        expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
        expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
          mondaySaved(["09:00", "13:00"]),
        );
        expect(release).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledWith(MOUSE.pointerId);
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith(
          "Block für diesen Tag verschoben.",
          expect.anything(),
        );
      });

      it("no longer follows the mouse once it is dropped", async () => {
        const { block, onChanged } = await renderMondayBlock();
        const top = frameOf(block).style.top;

        drag(block, [200, 200 + HOUR_HEIGHT]);
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        // Until the calendar has the moved Stundenplan, the block stays where
        // it was.
        expect(frameOf(block).style.top).toBe(top);

        // The mouse moves on over the block, with no button down.
        fireEvent.pointerMove(block, {
          ...MOUSE,
          clientY: 200 + 3 * HOUR_HEIGHT,
        });

        expect(frameOf(block).style.top).toBe(top);
        expect(block).not.toHaveClass("cursor-grabbing");
        expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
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
          await act(async () => {});
          const block = desktopGrip(desktop, "08:00–12:00");
          // jsdom captures only pointer 1. On a touch screen the block can
          // capture every finger.
          vi.spyOn(block, "setPointerCapture").mockImplementation(() => {});

          fireEvent.pointerDown(block, { ...FIRST, clientY: 200 });
          fireEvent.pointerMove(block, {
            ...FIRST,
            clientY: 200 + HOUR_HEIGHT,
          });
          const draggedTop = frameOf(block).style.top;

          fireEvent.pointerDown(block, { ...SECOND, clientY: 300 });
          fireEvent.pointerMove(block, {
            ...SECOND,
            clientY: 300 + 3 * HOUR_HEIGHT,
          });
          expect(frameOf(block).style.top).toBe(draggedTop);
          endSecond(block);
          // The browser lets go of the second finger's capture after it.
          fireEvent.lostPointerCapture(block, SECOND);

          expect(actions.setDayScheduleAction).not.toHaveBeenCalled();
          expect(frameOf(block).style.top).toBe(draggedTop);
          expect(block).toHaveClass("cursor-grabbing");

          // The first finger drags on, one more hour, and lifts.
          fireEvent.pointerMove(block, {
            ...FIRST,
            clientY: 200 + 2 * HOUR_HEIGHT,
          });
          fireEvent.pointerUp(block, FIRST);
          fireEvent.lostPointerCapture(block, FIRST);

          expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
          expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
            mondaySaved(["10:00", "14:00"]),
          );
          await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
          expect(
            screen.queryByRole("button", { name: REMOVE_BLOCK }),
          ).toBeNull();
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
      // Monday's Einsatz starts before the Stundenplan: the half hour before
      // joins the block as Überstunden, so the box runs 07:30–12:00.
      await columns[0].findByTitle(/^Stundenplan 07:30–12:00/);
      expect(
        columns.map(
          (column) => column.queryByTitle(/^Stundenplan 07:30–12:00/) !== null,
        ),
      ).toEqual([true, false, false, false, false, false, false]);
      // Sunday has no Stundenplan: the Einsatz is a box of its own.
      expect(
        columns.map((column) => column.queryByText("09:00–11:00") !== null),
      ).toEqual([false, false, false, false, false, false, true]);

      await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
      expect(mobile.getByText("Montag, 26.10.")).toBeInTheDocument();
      expect(mobile.getByText("Testperson Eins")).toBeInTheDocument();
      expect(mobile.queryByText("Testperson Zwei")).toBeNull();

      await user.click(mobile.getByRole("button", { name: /^So\d/ }));
      expect(mobile.getByText("Sonntag, 01.11.")).toBeInTheDocument();
      expect(
        mobile.getByText("Kein Stundenplan für diesen Tag."),
      ).toBeInTheDocument();
      expect(
        mobile.getByText("Einträge ohne Stundenplan (Überstunden, +)"),
      ).toBeInTheDocument();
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
          DAYS.map(
            (day) =>
              desktop
                .getByText(day, { exact: true })
                .nextElementSibling!.getAttribute("aria-current") === "date",
          ),
        ).toEqual(DAYS.map((_, weekday) => weekday === today.weekday));

        await user.click(mobile.getByRole("button", { name: "Block" }));
        const sheet = await screen.findByRole("dialog", {
          name: "Block hinzufügen",
        });
        expect(
          within(sheet).getByText(new RegExp(`^${today.label}, `)),
        ).toBeInTheDocument();
        await user.click(
          within(sheet).getByRole("button", { name: "Anlegen" }),
        );
        expect(actions.setDayScheduleAction).toHaveBeenCalledWith({
          childId: CHILD_ID,
          date: today.date,
          blocks: [{ startTime: "08:00", endTime: "13:00" }],
        });

        await addFromMenu(
          user,
          mobile.getByRole("button", { name: ADD }),
          "Kind krank",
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
// What a Stundenplan block shows in the child calendar: its time, and each
// section's marks (decided by the developer 2026-12-24: solid circles, one
// mark per meaning). Someone without an entry of their own while another
// entry fills the time gets the amber "−" on their own section, "kein
// Eintrag – erfasst von …"; there is no red "!". A click names who covers
// when and what is off. "Today" is Wednesday 21 October.
describeInEachTimeZone("KinderWeekCalendar, what a block shows", () => {
  const MONDAY_BLOCK = {
    schedules: [schedule(0, "08:00", "12:00"), schedule(3, "08:00", "12:00")],
    // Testperson Eins is assigned 08:00–10:00 on Mondays and all of
    // Thursday; on Monday Testperson Zwei recorded 08:00–09:00 only.
    assignments: [
      {
        ...MONDAY_ZUWEISUNG,
        userId: "user-Testperson Eins",
        startTime: "08:00",
        endTime: "10:00",
      },
      { ...MONDAY_ZUWEISUNG, id: "assignment-thursday", weekday: 3 },
    ],
    workEvents: [
      einsatz("2026-10-19", "08:00", "09:00", "Testperson Zwei"),
      // Tuesday has no Stundenplan.
      einsatz("2026-10-20", "13:00", "14:00"),
    ],
  };

  it('marks a past block only by its sections\' marks, with no red "!"', async () => {
    const { desktop } = renderCalendar(WEEK_OF_19_OCT, MONDAY_BLOCK);

    const monday = within(desktopColumn(desktop, 0)).getByRole("button", {
      name: /^Stundenplan/,
    });
    // 09–10 is over without any entry (−), nobody is assigned after 10:00
    // (!), and Testperson Zwei's entry fills 08–09 while Testperson Eins
    // has none of their own: their "−" too, "erfasst von Testperson Zwei".
    await waitFor(() =>
      expect(monday).toHaveAccessibleName(
        "Stundenplan 08:00–12:00, Minusstunden, ohne Zuweisung",
      ),
    );
    expect(within(monday).queryByRole("img")).toBeNull();
    expect(frameOf(monday).querySelector(".bg-red-600")).toBeNull();
    expect(monday).not.toHaveTextContent("Testperson Eins");
    const column = within(desktopColumn(desktop, 0));
    const eins = column.getByRole("button", {
      name: "Zuweisung Testperson Eins 08:00–10:00, Minusstunden, kein Eintrag – erfasst von Testperson Zwei",
    });
    expect(eins).toHaveAttribute(
      "title",
      "Zuweisung Testperson Eins 08:00–10:00, Minusstunden, kein Eintrag – erfasst von Testperson Zwei",
    );
    expect(eins.querySelector('[data-note="minus"]')).toHaveTextContent(
      "−2:00 fehlt",
    );
    expect(
      column
        .getByRole("button", { name: "ohne Zuweisung, 10:00–12:00" })
        .querySelector('[data-note="unassigned"]'),
    ).toHaveTextContent("!ohne Zuweisung");
    // Thursday is still to come: nothing is off yet.
    const thursday = within(desktopColumn(desktop, 3)).getByRole("button", {
      name: /^Stundenplan/,
    });
    expect(thursday).toHaveAccessibleName("Stundenplan 08:00–12:00");
    expect(within(thursday).queryByRole("img")).toBeNull();
    // No hours in the day head either.
    expect(desktopDay(desktop, "Mo").queryByText(/−|\+\d/)).toBeNull();
  });

  it("names who covers when and what is off in the block's details", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, MONDAY_BLOCK);

    await user.click(
      within(desktopColumn(desktop, 0)).getByRole("button", {
        name: /^Stundenplan/,
      }),
    );

    const details = within(
      (await screen.findByText("Stundenplan", { selector: "div" }))
        .parentElement!.parentElement!,
    );
    expect(details.getByText("Testperson Eins")).toBeInTheDocument();
    expect(details.getByText("08:00–10:00")).toBeInTheDocument();
    // Named per Schulbegleiter, not once more for the block.
    expect(
      details.getByText(/^Ohne Eintrag von Testperson Eins:/),
    ).toHaveTextContent("Ohne Eintrag von Testperson Eins: 08:00–10:00 Uhr");
    expect(details.queryByText(/^Ohne Eintrag:/)).toBeNull();
    // Nobody is assigned after 10:00.
    expect(details.getByText(/^Ohne Zuweisung:/)).toHaveTextContent(
      "Ohne Zuweisung: 10:00–12:00 Uhr",
    );
  });

  // Decided by the developer 2026-12-24 (option b): like any missing hours,
  // the amber "−" on the person's own section, with who recorded instead.
  it('marks a second Schulbegleiter without an entry by the amber "−" on their section, though the first one\'s entry fills the block', async () => {
    const both = (profileId: string, userName: string) => ({
      ...MONDAY_ZUWEISUNG,
      id: `assignment-${profileId}`,
      profileId,
      userId: `user-${userName}`,
      userName,
    });
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
      assignments: [
        both("profile-1", "Testperson Eins"),
        both("profile-2", "Testperson Zwei"),
      ],
      workEvents: [einsatz("2026-10-19", "08:00", "12:00")],
    });

    const block = within(desktopColumn(desktop, 0)).getByRole("button", {
      name: /^Stundenplan/,
    });
    // The child's time counts as recorded; Testperson Zwei's doesn't.
    await waitFor(() =>
      expect(block).toHaveAccessibleName(
        "Stundenplan 08:00–12:00, Minusstunden",
      ),
    );
    expect(frameOf(block).querySelector(".bg-red-600")).toBeNull();
    const zwei = within(desktopColumn(desktop, 0)).getByRole("button", {
      name: "Zuweisung Testperson Zwei 08:00–12:00, kein Eintrag – erfasst von Testperson Eins",
    });
    expect(zwei.querySelector('[data-note="minus"]')).toHaveClass(
      "text-cal-check-text",
    );
    expect(
      within(desktopColumn(desktop, 0)).getByRole("button", {
        name: "Zuweisung Testperson Eins 08:00–12:00",
      }),
    ).not.toContainHTML("data-note");
    await user.click(block);

    const line = await screen.findByText(/^Ohne Eintrag von Testperson Zwei:/);
    expect(line).toHaveTextContent(
      "Ohne Eintrag von Testperson Zwei: 08:00–12:00 Uhr – erfasst von Testperson Eins",
    );
    expect(line.parentElement).toHaveClass("text-cal-check-text");
    expect(screen.queryByText(/^Ohne Eintrag von Testperson Eins/)).toBeNull();
  });

  it('marks a block without Zuweisung by the amber "!", in its usual colour, past or to come', async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, {
      // Monday 19 (over) and Friday 23 October, nobody assigned.
      schedules: [schedule(0, "08:00", "12:00"), schedule(4, "08:00", "12:00")],
    });

    const monday = within(desktopColumn(desktop, 0)).getByRole("button", {
      name: /^Stundenplan/,
    });
    await waitFor(() =>
      expect(monday).toHaveAccessibleName(
        "Stundenplan 08:00–12:00, ohne Zuweisung",
      ),
    );

    const friday = within(desktopColumn(desktop, 4)).getByRole("button", {
      name: /^Stundenplan/,
    });
    await waitFor(() =>
      expect(friday).toHaveAccessibleName(
        "Stundenplan 08:00–12:00, ohne Zuweisung",
      ),
    );
    // One mark per meaning: the section's amber "!", no red one.
    expect(within(friday).queryByRole("img")).toBeNull();

    // The time nobody is assigned to is a section of its own.
    const gap = within(desktopColumn(desktop, 4)).getByRole("button", {
      name: "ohne Zuweisung, 08:00–12:00",
    });
    expect(gap).toHaveClass("border-dashed", "border-cal-check");
    expect(gap).toHaveTextContent(/^!ohne Zuweisung$/);
    expect(gap).toHaveAttribute("title", "ohne Zuweisung, 08:00–12:00");
    await user.click(friday);

    expect(await screen.findByText(/^Ohne Zuweisung:/)).toHaveTextContent(
      "Ohne Zuweisung: 08:00–12:00 Uhr",
    );
    expect(screen.getByText("Keine Zuweisung")).toBeInTheDocument();
  });

  // Taken over from main's tests of the calendar before the redesign.
  it("marks an entry through the break of a split Stundenplan once, and lists it once, on the desktop and on the phone", async () => {
    const { user, desktop, mobile } = renderCalendar(WEEK_OF_19_OCT, {
      // Thursday 22 October: 08:00–10:00 and 11:00–13:00.
      schedules: [
        { ...schedule(3, "08:00", "10:00"), id: "schedule-3-a" },
        { ...schedule(3, "11:00", "13:00"), id: "schedule-3-b" },
      ],
      assignments: [
        { ...MONDAY_ZUWEISUNG, id: "assignment-thursday", weekday: 3 },
      ],
      workEvents: [einsatz("2026-10-22", "08:00", "13:00")],
    });

    const thursday = desktopColumn(desktop, 3);
    await waitFor(() =>
      expect(thursday.querySelectorAll('[data-note="plus"]')).toHaveLength(1),
    );
    await user.click(mobile.getByRole("button", { name: /^Do\d/ }));
    expect(mobile.getAllByText("Eintrag 08:00–13:00")).toHaveLength(1);
    expect(
      mobile.getAllByRole("button", { name: /^Stundenplan.*Überstunden/ }),
    ).toHaveLength(1);
    expect(mobile.getAllByText(/^Nicht geplant \(\+\)/)).toHaveLength(1);
  });

  it("shows an indirect entry outside the Stundenplan like overtime, named as indirect with its reason", async () => {
    const { user, desktop, mobile } = renderCalendar(WEEK_OF_19_OCT, {
      workEvents: [
        {
          ...einsatz("2026-10-20", "13:00", "14:00"),
          kind: "indirect",
          note: "Gespräch mit der Lehrerin",
        },
      ],
    });

    const tuesday = within(desktopColumn(desktop, 1));
    const box = (await tuesday.findByText("13:00–14:00")).closest("button")!;
    expect(box.querySelector('[data-note="plus"]')).toBeVisible();
    expect(box).toHaveAccessibleName(
      "Indirekte Leistung 13:00–14:00, Testperson Eins, Überstunden",
    );
    expect(box).toHaveTextContent("Indirekte Leistung");
    await user.click(box);
    expect(
      await screen.findByText("Indirekte Leistung außerhalb des Stundenplans"),
    ).toBeVisible();
    expect(screen.getByText("Gespräch mit der Lehrerin")).toBeVisible();
    expect(screen.getByText("Grund:")).toBeVisible();
    await user.keyboard("{Escape}");

    await user.click(mobile.getByRole("button", { name: /^Di\d/ }));
    expect(
      mobile.getByText("Indirekte Leistung 13:00–14:00", { exact: false }),
    ).toBeInTheDocument();
  });

  it('marks time recorded outside the Stundenplan by the amber "+" instead of hours, without a red "!"', async () => {
    const { desktop } = renderCalendar(WEEK_OF_19_OCT, MONDAY_BLOCK);

    const tuesday = within(desktopColumn(desktop, 1));
    const box = (await tuesday.findByText("13:00–14:00")).closest("button")!;
    expect(box.querySelector('[data-note="plus"]')).toHaveClass(
      "text-cal-check-text",
    );
    expect(within(box).queryByRole("img")).toBeNull();
    expect(box).not.toHaveTextContent("+1:00");
  });

  // The legend's other direction (review 2026-12-24): plan-boxes.test.tsx
  // proves the legend draws only the calendar's colours; this proves the
  // calendar still draws each legend item's colours where it shows that
  // meaning, so a calendar that drifts from the shared look fails too.
  it("draws each legend item's marks, fills and chips as the legend shows them", async () => {
    const eins = { ...MONDAY_ZUWEISUNG, userId: "user-Testperson Eins" };
    const { user, container, desktop } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [0, 2, 3, 4].map((d) => schedule(d, "08:00", "12:00")),
      assignments: [
        // Monday, over: recorded 08–09, missing 09–10, nobody after 10:00.
        { ...eins, startTime: "08:00", endTime: "10:00" },
        // Wednesday sick (with an entry all the same), Thursday still to
        // come, Friday stood in for.
        ...[2, 3, 4].map((weekday) => ({
          ...eins,
          id: `assignment-${weekday}`,
          weekday,
        })),
      ],
      workEvents: [
        einsatz("2026-10-19", "08:00", "09:00"),
        einsatz("2026-10-19", "12:00", "13:00"),
        einsatz("2026-10-21", "08:00", "09:00"),
      ],
      absences: [
        {
          id: "absence-1",
          version: "2026-10-01T08:00:00.000Z",
          date: "2026-10-20",
          note: null,
        },
      ],
      sick: [{ userId: "user-Testperson Eins", date: "2026-10-21" }],
      vertretungen: [vertretung("2026-10-23")],
      holidays: [
        {
          id: "holiday-1",
          name: "Herbstferien",
          startDate: "2026-10-24",
          endDate: "2026-10-25",
        },
      ],
    });
    await waitFor(() =>
      expect(
        desktopColumn(desktop, 0).querySelector('[data-note="plus"]'),
      ).not.toBeNull(),
    );

    await user.click(desktop.getByRole("button", { name: "Legende" }));

    const COLOUR =
      /^(?:dark:)?(?:(?:bg|border(?:-[lrtb])?|text|outline)-(?:[a-z]+-\d{2,3}|cal-[a-z-]+)(?:\/(?:\d+|\[[\d.]+\]))?|bg-\[.+\])$/;
    const colours = (el: Element) =>
      (el.getAttribute("class") ?? "")
        .split(/\s+/)
        .filter((c) => COLOUR.test(c))
        .sort();
    const legend = [...container.querySelectorAll("[data-legend-item]")];
    expect(legend.length).toBeGreaterThan(0);
    const drawn = [...container.querySelectorAll("*")].filter(
      (el) => !legend.some((item) => item.contains(el)),
    );
    const drawnColours = new Set(drawn.flatMap(colours));

    for (const item of legend) {
      const label = item.textContent!;
      // A mark: the same mark, in the same colours.
      for (const badge of item.querySelectorAll("[data-badge]")) {
        const kind = badge.getAttribute("data-badge");
        const inCalendar = drawn.filter(
          (el) =>
            el.getAttribute("data-badge") === kind ||
            el.getAttribute("data-note") === kind,
        );
        expect(inCalendar.length, `${label}: mark ${kind}`).toBeGreaterThan(0);
        for (const el of inCalendar) {
          // In words where there is room: the tone, not the circle.
          if (el.hasAttribute("data-note")) continue;
          expect(colours(el), `${label}: mark ${kind}`).toEqual(colours(badge));
        }
      }
      // A day chip: one in a day head, in the same colours.
      const chip = item.querySelector(".rounded-md.border");
      if (chip) {
        expect(
          drawn.some((el) => colours(el).join(" ") === colours(chip).join(" ")),
          `${label}: chip`,
        ).toBe(true);
      }
      // A swatch: its fill and its left mark drawn in the grid. Its frame is
      // not checked here: inside a block every section has the block's blue
      // frame (the stone frame of "Schulbegleiter krank" is the
      // Schulbegleiter calendar's).
      const swatch = item.querySelector("[data-legend-swatch]");
      for (const c of swatch ? colours(swatch) : []) {
        if (!c.startsWith("bg-") && !c.startsWith("border-l-")) continue;
        expect(drawnColours.has(c), `${label}: ${c}`).toBe(true);
      }
    }
  });

  it("shows the marks, the sections and the details in the mobile view", async () => {
    const { user, mobile } = renderCalendar(WEEK_OF_19_OCT, MONDAY_BLOCK);

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));

    const header = await mobile.findByRole("button", {
      name: "Stundenplan 08:00–12:00, Minusstunden, ohne Zuweisung",
    });
    const block = within(header.closest("li")!);
    expect(block.queryByRole("img")).toBeNull();
    expect(header.closest("li")!.querySelector(".bg-red-600")).toBeNull();
    // Each mark once in the block, with its words (decided 2026-12-25).
    expect(
      [...header.closest("li")!.querySelectorAll("[data-badge]")].map((b) =>
        b.getAttribute("data-badge"),
      ),
    ).toEqual(["unassigned", "minus"]);
    expect(block.getByText("ohne Zuweisung")).toBeVisible();
    // The week strip says the same about the day.
    expect(mobile.getByRole("button", { name: /^Mo\d/ })).toHaveAttribute(
      "title",
      "etwas zu prüfen",
    );
    expect(
      block.getByRole("button", {
        name: "Zuweisung Testperson Eins 08:00–10:00, Minusstunden, kein Eintrag – erfasst von Testperson Zwei",
      }),
    ).toBeInTheDocument();
    expect(
      block.getByRole("button", { name: "ohne Zuweisung, 10:00–12:00" }),
    ).toBeInTheDocument();
    expect(header.closest("li")).toHaveTextContent(
      "Ohne Eintrag von Testperson Eins: 08:00–10:00 Uhr – erfasst von Testperson Zwei",
    );
    expect(header.closest("li")).not.toHaveTextContent("Ohne Eintrag:");
  });

  // One panel per block (decided by the developer 2026-12-24): where the
  // block is clicked only decides which person's card is open.
  it("opens one panel wherever the block is clicked, with the clicked card open", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, MONDAY_BLOCK);
    const column = within(desktopColumn(desktop, 0));

    await user.click(
      await column.findByRole("button", {
        name: "ohne Zuweisung, 10:00–12:00",
      }),
    );
    const panel = within(await screen.findByRole("dialog"));
    expect(
      panel.getByRole("button", { name: "Block an diesem Tag entfernen" }),
    ).toBeVisible();
    expect(
      panel.getByRole("button", { name: /^Ohne Zuweisung · 10:00–12:00/ }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      panel.getByRole("button", { name: /^Testperson Eins · 08:00–10:00/ }),
    ).toHaveAttribute("aria-expanded", "false");
    // The missing entries in amber with the "−", like the calendar.
    expect(
      panel.getByText(/^Ohne Eintrag von Testperson Eins:/).parentElement,
    ).toHaveClass("text-cal-check-text");

    // Another section of the same block: the same panel, its card open.
    await user.keyboard("{Escape}");
    await user.click(
      column.getByRole("button", {
        name: "Zuweisung Testperson Eins 08:00–10:00, Minusstunden, kein Eintrag – erfasst von Testperson Zwei",
      }),
    );
    const again = within(await screen.findByRole("dialog"));
    expect(
      again.getByRole("button", { name: /^Testperson Eins · 08:00–10:00/ }),
    ).toHaveAttribute("aria-expanded", "true");
    await user.click(again.getByRole("button", { name: "Bearbeiten" }));
    expect(again.getByLabelText("Von")).toHaveValue("08:00");
  });

  // On a wide screen the details stand beside the week (decided by the
  // developer 2026-12-25), so it stays visible.
  describe("with the details column", () => {
    const details = () =>
      within(
        screen.getByRole("complementary", { name: "Details zum Kalender" }),
      );
    beforeEach(() => {
      const original = window.matchMedia;
      vi.spyOn(window, "matchMedia").mockImplementation((query) =>
        query === "(min-width: 1200px)"
          ? ({
              matches: true,
              media: query,
              addEventListener: () => {},
              removeEventListener: () => {},
            } as unknown as MediaQueryList)
          : original.call(window, query),
      );
    });
    afterEach(() => {
      vi.mocked(window.matchMedia).mockRestore();
    });

    it("shows the week's hours and what to check, and opens the block of a day", async () => {
      const { user } = renderCalendar(WEEK_OF_19_OCT, MONDAY_BLOCK);

      expect(
        await details().findByText(
          "Kein Eintrag: 08:00–10:00 Uhr – erfasst von Testperson Zwei",
        ),
      ).toBeInTheDocument();
      const value = (label: string) =>
        details().getByText(label).nextElementSibling?.textContent;
      expect(value("Stundenplan")).toBe("8:00");
      expect(value("Erfasst")).toBe("2:00");
      // Testperson Zwei recorded one of the two hours.
      expect(value("Ohne Eintrag")).toBe("1:00");

      await user.click(
        details().getByRole("button", {
          name: "Testperson Eins, Montag, 19.10.: Block öffnen",
        }),
      );
      expect(
        details().getByRole("heading", { name: "Montag, 19.10." }),
      ).toHaveFocus();
      expect(
        details().getByRole("button", {
          name: /^Testperson Eins · 08:00–10:00/,
        }),
      ).toHaveAttribute("aria-expanded", "true");
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("opens the clicked block there, and Esc goes back to the week and the block", async () => {
      const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, MONDAY_BLOCK);
      const gap = await within(desktopColumn(desktop, 0)).findByRole("button", {
        name: "ohne Zuweisung, 10:00–12:00",
      });

      await user.click(gap);
      expect(
        details().getByRole("button", { name: /^Ohne Zuweisung · 10:00/ }),
      ).toHaveAttribute("aria-expanded", "true");
      expect(frameOf(gap)).toHaveClass("ring-primary");

      await user.keyboard("{Escape}");
      expect(
        details().getByRole("heading", { name: "Diese Woche" }),
      ).toBeInTheDocument();
      expect(gap).toHaveFocus();
      expect(frameOf(gap)).not.toHaveClass("ring-primary");
    });

    it("goes back to the week once the block is removed, and with another week", async () => {
      const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, MONDAY_BLOCK);
      const open = async () =>
        user.click(
          await within(desktopColumn(desktop, 0)).findByRole("button", {
            name: "ohne Zuweisung, 10:00–12:00",
          }),
        );
      await open();
      await user.click(details().getByRole("button", { name: REMOVE_BLOCK }));
      expect(actions.setDayScheduleAction).toHaveBeenCalled();
      expect(
        details().getByRole("heading", { name: "Diese Woche" }),
      ).toBeInTheDocument();

      await open();
      await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));
      expect(
        details().getByRole("heading", { name: "Diese Woche" }),
      ).toBeInTheDocument();
    });
  });

  it("moves a block from the keyboard: Enter on its handle opens its times", async () => {
    const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });

    desktopGrip(desktop, "08:00–12:00").focus();
    await user.keyboard("{Enter}");
    const sheet = within(
      await screen.findByRole("dialog", { name: "Block bearbeiten" }),
    );
    fireEvent.change(sheet.getByLabelText("Von"), {
      target: { value: "09:00" },
    });
    fireEvent.change(sheet.getByLabelText("Bis"), {
      target: { value: "13:00" },
    });
    await user.click(sheet.getByRole("button", { name: "Speichern" }));

    expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
      mondaySaved(["09:00", "13:00"]),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("opens the block's panel on the phone from any of its rows, with that card open", async () => {
    const { user, mobile } = renderCalendar(WEEK_OF_19_OCT, MONDAY_BLOCK);

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await user.click(
      await mobile.findByRole("button", {
        name: "Zuweisung Testperson Eins 08:00–10:00, Minusstunden, kein Eintrag – erfasst von Testperson Zwei",
      }),
    );
    const sheet = within(
      await screen.findByRole("dialog", { name: "Stundenplan 08:00–12:00" }),
    );
    expect(
      sheet.getByRole("button", { name: /^Testperson Eins · 08:00–10:00/ }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      sheet.getByRole("button", { name: "Block an diesem Tag entfernen" }),
    ).toBeVisible();
  });
});

// Where a date's Stundenplan leaves out part of the weekly one, the weekly
// block shows faint behind with "Wieder hinzufügen" (decided 2026-12-24); a
// changed date can also go back from a block's details.
describeInEachTimeZone("KinderWeekCalendar, resetting a changed day", () => {
  it("shows the weekly block a date leaves out as a ghost, and adds it back", async () => {
    const { user, desktop, mobile, onChanged } = renderCalendar(
      WEEK_OF_19_OCT,
      {
        schedules: [
          schedule(0, "08:00", "12:00"),
          schedule(1, "08:00", "12:00"),
        ],
        scheduleDays: [
          {
            date: "2026-10-19",
            blocks: [{ id: "day-1", startTime: "09:00", endTime: "11:00" }],
          },
        ],
      },
    );

    const ghost = within(desktopColumn(desktop, 0)).getByRole("button", {
      name: "Wochenstundenplan 08:00–12:00: an diesem Tag 08:00–09:00, 11:00–12:00 nicht im Stundenplan – wieder hinzufügen",
    });
    expect(ghost).toHaveTextContent("Wieder hinzufügen");
    expect(ghost.parentElement).toHaveClass("border-dashed");
    // Tuesday follows the weekly plan: no ghost there.
    expect(
      within(desktopColumn(desktop, 1)).queryByRole("button", {
        name: /wieder hinzufügen/,
      }),
    ).toBeNull();
    expect(desktopDay(desktop, "Mo").queryByText(/Zurücksetzen/)).toBeNull();

    await user.click(ghost);
    expect(actions.resetDayScheduleAction).toHaveBeenCalledWith(
      CHILD_ID,
      "2026-10-19",
      undefined,
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));

    // The phone lists it above the day's blocks.
    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    expect(mobile.getByText(/Laut Wochenstundenplan/)).toHaveTextContent(
      "Laut Wochenstundenplan 08:00–12:00; an diesem Tag nicht: 08:00–09:00, 11:00–12:00",
    );
    await user.click(mobile.getByRole("button", { name: "Wieder hinzufügen" }));
    expect(actions.resetDayScheduleAction).toHaveBeenCalledTimes(2);
  });

  // Review of the calendar feedback: "Wieder hinzufügen" reset the whole
  // date, so a block extended for that day (07:30) was lost with it. Only
  // the ghost's missing time comes back now.
  it("adds back only the ghost's missing time, keeping the date's other changes, on the desktop and the phone", async () => {
    const { user, desktop, mobile, onChanged } = renderCalendar(
      WEEK_OF_19_OCT,
      {
        schedules: [
          schedule(0, "08:00", "12:00"),
          schedule(0, "13:00", "15:00"),
        ],
        scheduleDays: [
          {
            date: "2026-10-19",
            blocks: [{ id: "day-1", startTime: "07:30", endTime: "12:00" }],
          },
        ],
      },
    );

    await user.click(
      within(desktopColumn(desktop, 0)).getByRole("button", {
        name: "Wochenstundenplan 13:00–15:00: an diesem Tag 13:00–15:00 nicht im Stundenplan – wieder hinzufügen",
      }),
    );
    expect(actions.setDayScheduleAction).toHaveBeenCalledWith({
      confirmed: undefined,
      childId: CHILD_ID,
      date: "2026-10-19",
      blocks: [
        { startTime: "07:30", endTime: "12:00" },
        { startTime: "13:00", endTime: "15:00" },
      ],
    });
    expect(actions.resetDayScheduleAction).not.toHaveBeenCalled();
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith(
      "Stundenplan-Zeit wieder hinzugefügt.",
      {
        description:
          "Nur am 19.10.2026: 13:00–15:00 – die anderen Änderungen dieses Tages bleiben.",
      },
    );

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await user.click(mobile.getByRole("button", { name: "Wieder hinzufügen" }));
    expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(2);
    expect(actions.setDayScheduleAction).toHaveBeenLastCalledWith(
      expect.objectContaining({
        blocks: [
          { startTime: "07:30", endTime: "12:00" },
          { startTime: "13:00", endTime: "15:00" },
        ],
      }),
    );
    expect(actions.resetDayScheduleAction).not.toHaveBeenCalled();
  });

  it("says why when the time can't be added back, and reports no change", async () => {
    actions.setDayScheduleAction.mockResolvedValueOnce({
      ok: false,
      error: "Oktober 2026 ist schon übergeben.",
    });
    const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00"), schedule(0, "13:00", "15:00")],
      scheduleDays: [
        {
          date: "2026-10-19",
          blocks: [{ id: "day-1", startTime: "07:30", endTime: "12:00" }],
        },
      ],
    });

    await user.click(
      within(desktopColumn(desktop, 0)).getByRole("button", {
        name: /^Wochenstundenplan 13:00–15:00/,
      }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Oktober 2026 ist schon übergeben.",
      ),
    );
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("shows a day changed to no school with the weekly block as a ghost, not a chip", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
      scheduleDays: [{ date: "2026-10-19", blocks: [] }],
    });

    expect(desktopDay(desktop, "Mo").queryByText(/Kein Unterricht/)).toBeNull();
    await user.click(
      within(desktopColumn(desktop, 0)).getByRole("button", {
        name: /^Wochenstundenplan 08:00–12:00/,
      }),
    );

    expect(actions.resetDayScheduleAction).toHaveBeenCalledWith(
      CHILD_ID,
      "2026-10-19",
      undefined,
    );
  });

  it("goes back to the weekly Stundenplan from the details of a changed day's block", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00"), schedule(1, "08:00", "12:00")],
      scheduleDays: [
        {
          date: "2026-10-19",
          blocks: [{ id: "day-1", startTime: "08:00", endTime: "13:00" }],
        },
      ],
    });

    await user.click(desktopBlock(desktop, "08:00–13:00"));
    expect(
      await screen.findByText("Nur für diesen Tag geändert."),
    ).toBeVisible();
    // A full reset, unlike a ghost's "Wieder hinzufügen": it says so.
    const reset = screen.getByRole("button", {
      name: "Wieder den Wochenstundenplan verwenden",
    });
    expect(reset).toHaveAccessibleDescription(
      "Setzt den ganzen Tag zurück: Alle Änderungen am Stundenplan dieses Tages gehen verloren.",
    );
    await user.click(reset);
    expect(actions.resetDayScheduleAction).toHaveBeenCalledWith(
      CHILD_ID,
      "2026-10-19",
      undefined,
    );

    // Tuesday follows the weekly plan: nothing to go back to there.
    await user.click(desktopBlock(desktop, "08:00–12:00"));
    expect(
      await screen.findByText("Block an diesem Tag entfernen"),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: "Wieder den Wochenstundenplan verwenden",
      }),
    ).toBeNull();
  });
});

describeInEachTimeZone("KinderWeekCalendar, editing in the mobile view", () => {
  it("adds a Stundenplan block by touch for the picked day only", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT);

    await user.click(mobile.getByRole("button", { name: /^Fr\d/ }));
    await user.click(mobile.getByRole("button", { name: "Block" }));
    const sheet = await screen.findByRole("dialog", {
      name: "Block hinzufügen",
    });
    expect(within(sheet).getByText(/^Freitag, /)).toBeInTheDocument();
    expect(within(sheet).getByLabelText("Von")).toHaveValue("08:00");
    expect(within(sheet).getByLabelText("Bis")).toHaveValue("13:00");
    fireEvent.change(within(sheet).getByLabelText("Von"), {
      target: { value: "07:45" },
    });
    await user.click(within(sheet).getByRole("button", { name: "Anlegen" }));

    expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
    expect(actions.setDayScheduleAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      date: "2026-10-23",
      blocks: [{ startTime: "07:45", endTime: "13:00" }],
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith(
      "Block hinzugefügt.",
      expect.anything(),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("changes a Stundenplan block by touch", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    // The block's panel, then its times (decided by the developer
    // 2026-12-24: one panel per block).
    await user.click(
      mobile.getByRole("button", { name: /^Stundenplan 08:00–12:00/ }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Stundenplan 08:00–12:00" }),
      ).getByRole("button", { name: "Stundenplan bearbeiten" }),
    );
    const sheet = await screen.findByRole("dialog", {
      name: "Block bearbeiten",
    });
    expect(within(sheet).getByText(/^Montag, /)).toBeInTheDocument();
    expect(within(sheet).getByLabelText("Von")).toHaveValue("08:00");
    expect(within(sheet).getByLabelText("Bis")).toHaveValue("12:00");
    fireEvent.change(within(sheet).getByLabelText("Bis"), {
      target: { value: "11:30" },
    });
    await user.click(within(sheet).getByRole("button", { name: "Speichern" }));

    expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
    expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
      mondaySaved(["08:00", "11:30"]),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith(
      "Block geändert.",
      expect.anything(),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("removes a Stundenplan block by touch for that day", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    // The block's panel, then its times (decided by the developer
    // 2026-12-24: one panel per block).
    await user.click(
      mobile.getByRole("button", { name: /^Stundenplan 08:00–12:00/ }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Stundenplan 08:00–12:00" }),
      ).getByRole("button", { name: "Stundenplan bearbeiten" }),
    );
    const sheet = await screen.findByRole("dialog", {
      name: "Block bearbeiten",
    });
    await user.click(within(sheet).getByRole("button", { name: "Löschen" }));

    expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
    expect(actions.setDayScheduleAction).toHaveBeenCalledWith(mondaySaved());
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith(
      "Block für diesen Tag entfernt.",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the sheet open with the server's refusal, and saves nothing on Abbrechen", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });
    actions.setDayScheduleAction
      .mockResolvedValueOnce({ ok: false, error: "Ungültige Zeit." })
      .mockResolvedValueOnce({ ok: false, error: "Kind nicht gefunden." });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    // The block's panel, then its times (decided by the developer
    // 2026-12-24: one panel per block).
    await user.click(
      mobile.getByRole("button", { name: /^Stundenplan 08:00–12:00/ }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Stundenplan 08:00–12:00" }),
      ).getByRole("button", { name: "Stundenplan bearbeiten" }),
    );
    const sheet = await screen.findByRole("dialog", {
      name: "Block bearbeiten",
    });
    await user.click(within(sheet).getByRole("button", { name: "Speichern" }));
    expect(
      await within(sheet).findByText("Ungültige Zeit."),
    ).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Löschen" }));
    expect(
      await within(sheet).findByText("Kind nicht gefunden."),
    ).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();

    fireEvent.change(within(sheet).getByLabelText("Bis"), {
      target: { value: "10:00" },
    });
    await user.click(within(sheet).getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(2);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("removes a block for that day from its panel, and says when the server refuses", async () => {
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });
    const removeBlock = async () => {
      await user.click(
        mobile.getByRole("button", { name: /^Stundenplan 08:00–12:00/ }),
      );
      const sheet = await screen.findByRole("dialog", {
        name: "Stundenplan 08:00–12:00",
      });
      await user.click(
        within(sheet).getByRole("button", {
          name: "Block an diesem Tag entfernen",
        }),
      );
    };
    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));

    actions.setDayScheduleAction.mockResolvedValueOnce({
      ok: false,
      error: "Kind nicht gefunden.",
    });
    await removeBlock();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Kind nicht gefunden."),
    );
    expect(onChanged).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    if (screen.queryByRole("dialog")) await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await removeBlock();
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(2);
    expect(actions.setDayScheduleAction).toHaveBeenLastCalledWith(
      mondaySaved(),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Block für diesen Tag entfernt.",
    );
  });

  describe("on a day changed for itself", () => {
    // Longer than the weekly block, so no ghost: the note offers the reset.
    const CHANGED_MONDAY = {
      schedules: [schedule(0, "08:00", "12:00")],
      scheduleDays: [
        {
          date: "2026-10-19",
          blocks: [{ id: "day-1", startTime: "08:00", endTime: "13:00" }],
        },
      ],
    };
    const RESET = "Wieder den Wochenstundenplan verwenden";

    it("goes back to the weekly Stundenplan, and says when the server refuses", async () => {
      const { user, mobile, onChanged } = renderCalendar(
        WEEK_OF_19_OCT,
        CHANGED_MONDAY,
      );
      await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
      expect(mobile.getByText("Nur für diesen Tag geändert.")).toBeVisible();

      actions.resetDayScheduleAction.mockResolvedValueOnce({
        ok: false,
        error: "Kind nicht gefunden.",
      });
      await user.click(mobile.getByRole("button", { name: RESET }));
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Kind nicht gefunden."),
      );
      expect(onChanged).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();

      await user.click(mobile.getByRole("button", { name: RESET }));
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(actions.resetDayScheduleAction).toHaveBeenLastCalledWith(
        CHILD_ID,
        "2026-10-19",
        undefined,
      );
      expect(toast.success).toHaveBeenCalledWith(
        "Wochenstundenplan gilt wieder.",
      );
    });

    it("asks before a reset that leaves a Vertretung nothing to cover, and saves only on yes", async () => {
      const { user, mobile, onChanged } = renderCalendar(
        WEEK_OF_19_OCT,
        CHANGED_MONDAY,
      );
      actions.resetDayScheduleAction.mockImplementation(
        async (_childId, _date, confirmed) =>
          confirmed
            ? ok
            : {
                ok: true,
                data: {
                  success: false,
                  emptied: [
                    {
                      date: "2026-10-19",
                      replacedName: "Testperson Eins",
                      substituteName: "Testperson Zwei",
                    },
                  ],
                },
              },
      );
      await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));

      await user.click(mobile.getByRole("button", { name: RESET }));
      let question = within(
        await screen.findByRole("dialog", { name: "Trotzdem speichern?" }),
      );
      expect(
        question.getByText(/19\.10\.2026: Testperson Zwei für Testperson Eins/),
      ).toBeVisible();
      await user.click(question.getByRole("button", { name: "Abbrechen" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(actions.resetDayScheduleAction).toHaveBeenCalledTimes(1);
      expect(onChanged).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();

      await user.click(mobile.getByRole("button", { name: RESET }));
      question = within(
        await screen.findByRole("dialog", { name: "Trotzdem speichern?" }),
      );
      await user.click(
        question.getByRole("button", { name: "Trotzdem speichern" }),
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(actions.resetDayScheduleAction).toHaveBeenLastCalledWith(
        CHILD_ID,
        "2026-10-19",
        true,
      );
    });
  });

  // The day says its Stundenplan can't be changed: so nothing there offers to.
  it.each<[string, string, NonNullable<Parameters<typeof renderCalendar>[1]>]>([
    [
      "the child is sick",
      "Kind krank – kein Einsatz geplant, Stundenplan nicht änderbar.",
      {
        absences: [
          {
            id: "absence-1",
            version: "2026-10-01T08:00:00.000Z",
            date: "2026-10-19",
            note: null,
          },
        ],
      },
    ],
    [
      "of the holidays",
      "Herbstferien – kein Einsatz geplant, Stundenplan nicht änderbar.",
      {
        holidays: [
          {
            id: "holiday-1",
            name: "Herbstferien",
            startDate: "2026-10-19",
            endDate: "2026-10-19",
          },
        ],
      },
    ],
  ])(
    "shows the Stundenplan on a day %s, and offers no change to it",
    async (_day, reason, dayOff) => {
      const { user, mobile } = renderCalendar(WEEK_OF_19_OCT, {
        schedules: [schedule(0, "08:00", "12:00")],
        // Changed for that day: without the day off it could be reset.
        scheduleDays: [
          {
            date: "2026-10-19",
            blocks: [{ id: "day-1", startTime: "08:00", endTime: "13:00" }],
          },
        ],
        assignments: [MONDAY_ZUWEISUNG],
        ...dayOff,
      });
      await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));

      expect(mobile.getByText(reason)).toBeVisible();
      expect(mobile.getByText("08:00–13:00")).toBeVisible();
      expect(mobile.getByText("Kein Einsatz geplant")).toBeVisible();
      expect(mobile.getByRole("button", { name: "Block" })).toBeDisabled();
      expect(mobile.queryByRole("button", { name: /^Stundenplan/ })).toBeNull();
      expect(
        mobile.queryByRole("button", {
          name: "Wieder den Wochenstundenplan verwenden",
        }),
      ).toBeNull();
    },
  );

  it.each([
    ["in a block", /^Mo\d/, "2026-10-19", "08:00", "12:00"],
    ["outside the Stundenplan", /^Di\d/, "2026-10-20", "13:00", "14:00"],
  ])(
    "deletes an entry %s from the day's list, after a question",
    async (_where, day, date, start, end) => {
      const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
        schedules: [schedule(0, "08:00", "12:00")],
        workEvents: [einsatz(date, start, end)],
      });
      await user.click(mobile.getByRole("button", { name: day }));
      const remove = await mobile.findByRole("button", {
        name: `Eintrag ${start}–${end} von Testperson Eins löschen`,
      });

      await user.click(remove);
      let question = within(await screen.findByRole("dialog"));
      await user.click(question.getByRole("button", { name: "Abbrechen" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(actions.deleteWorkEventAsAdminAction).not.toHaveBeenCalled();

      await user.click(remove);
      question = within(await screen.findByRole("dialog"));
      await user.click(question.getByRole("button", { name: "Löschen" }));
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(actions.deleteWorkEventAsAdminAction).toHaveBeenCalledTimes(1);
      expect(actions.deleteWorkEventAsAdminAction).toHaveBeenCalledWith(
        `einsatz-${date}-${start}`,
      );
    },
  );

  it("adds a Zuweisung by touch on the picked date only", async () => {
    // A Zuweisung needs a Stundenplan (decided by the developer 2026-12-24).
    const { user, mobile, onChanged } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(3, "08:00", "12:00")],
    });

    await user.click(mobile.getByRole("button", { name: /^Do\d/ }));
    await addFromMenu(
      user,
      mobile.getByRole("button", { name: ADD }),
      "Zuweisung",
      "Testperson Eins",
    );

    expect(actions.changeAssignmentAction).toHaveBeenCalledTimes(1);
    expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        childId: CHILD_ID,
        profileId: "profile-1",
        date: "2026-10-22",
        scope: "day",
        blocks: [{ startTime: "08:00", endTime: "12:00" }],
      }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.", {
      description: "Nur am 22.10.2026 – andere Tage bleiben unverändert.",
    });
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
          userId: null,
          userName: "Testperson Eins",
          weekday: 0,
          startTime: null,
          endTime: null,
          source: "plan",
        },
      ],
    });

    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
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

    // On the child's sick day nothing is planned: the Zuweisung is a chip.
    await user.click(
      mobile.getByRole("button", {
        name: "Zuweisung Testperson Eins, Ganzer Tag – Kind krank, kein Einsatz geplant",
      }),
    );
    const form = within(
      (await screen.findByText("Zuweisung bearbeiten · Testperson Eins"))
        .parentElement!,
    );
    await user.click(form.getByRole("button", { name: "Entfernen" }));
    expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      profileId: "profile-1",
      date: "2026-10-19",
      scope: "day",
      blocks: [],
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Zuweisung entfernt.", {
        description: "Nur am 19.10.2026 – andere Tage bleiben unverändert.",
      }),
    );
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});

// The grid shows 06:00–17:00, widened to every block of the week (decided by
// the developer 2026-12-24): a block outside shows whole, never cut. Moving it
// keeps its length and stops at the edge of the hours shown.
describeInEachTimeZone(
  "KinderWeekCalendar, a block outside 06:00–17:00",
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
        await act(async () => {});
        return {
          desktop,
          block: desktopGrip(desktop, `${startTime}–${endTime}`),
        };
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
        ["ends after 17:00", "16:00", "18:30", -HOUR_HEIGHT, "15:00", "17:30"],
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
          const { block } = await renderMondayBlock(startTime, endTime);

          drag(block, [400, 400 + dy]);

          expect(actions.setDayScheduleAction).toHaveBeenCalledTimes(1);
          expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
            mondaySaved([newStart, newEnd]),
          );
        },
      );

      it.each([
        ["starts before 06:00", "05:30", "08:00", "05:00", "16:00", "25px"],
        [
          "ends after 17:00",
          "16:00",
          "18:30",
          "06:00",
          "18:00",
          `${10 * HOUR_HEIGHT + 1}px`,
        ],
      ])(
        "shows a block that %s whole, with the week's hours widened to it",
        async (_case, startTime, endTime, first, last, top) => {
          const { desktop, block } = await renderMondayBlock(
            startTime,
            endTime,
          );

          const hours = gutterHours(desktop);
          expect([hours[0], hours.at(-1)]).toEqual([first, last]);
          // Two and a half hours, less the gap of 1px above and below.
          const frame = frameOf(block);
          expect(frame.style.top).toBe(top);
          expect(frame.style.height).toBe(`${2.5 * HOUR_HEIGHT - 2}px`);
        },
      );

      it.each([
        [
          "starts before 06:00, dragged up",
          "05:30",
          "08:00",
          -HOUR_HEIGHT,
          "05:00",
          "07:30",
        ],
        [
          "ends after 17:00, dragged down",
          "16:00",
          "18:30",
          HOUR_HEIGHT,
          "16:30",
          "19:00",
        ],
      ])(
        "stops a block that %s at the edge of the hours shown",
        async (_case, startTime, endTime, dy, newStart, newEnd) => {
          const { block } = await renderMondayBlock(startTime, endTime);

          drag(block, [400, 400 + dy]);

          expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
            mondaySaved([newStart, newEnd]),
          );
        },
      );
    });
  },
);

// Decided by the developer (2026-12-24): 06:00–17:00 by default; a week widens
// by itself to anything outside; "Früher" and "Später" open the night and the
// evening, and this browser remembers them for the signed-in admin.
describe("KinderWeekCalendar, the hours shown", () => {
  afterEach(() => localStorage.clear());

  it("shows 06:00–17:00 by default, with „Früher“ and „Später“ to open the rest", async () => {
    const { desktop } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });
    await act(async () => {});

    expect(gutterHours(desktop)).toEqual(
      Array.from(
        { length: 11 },
        (_, i) => `${String(6 + i).padStart(2, "0")}:00`,
      ),
    );
    expect(
      desktop.getByRole("button", { name: "Früher (00:00–06:00)" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      desktop.getByRole("button", { name: "Später (17:00–24:00)" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("widens a week to an entry before 06:00 and one after 17:00, and the next week starts from 06:00–17:00 again", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
      workEvents: [
        einsatz("2026-10-20", "05:15", "06:30"),
        einsatz("2026-10-22", "17:00", "18:45"),
      ],
    });
    await desktop.findByRole("button", {
      name: /^Ohne Stundenplan 05:15–06:30/,
    });

    const hours = gutterHours(desktop);
    expect([hours[0], hours.at(-1)]).toEqual(["05:00", "18:00"]);
    expect(
      desktop.getByRole("button", { name: /^Ohne Stundenplan 17:00–18:45/ }),
    ).toBeInTheDocument();
    // What stays hidden is the rest of the night and the evening.
    expect(
      desktop.getByRole("button", { name: "Früher (00:00–05:00)" }),
    ).toBeInTheDocument();
    expect(
      desktop.getByRole("button", { name: "Später (19:00–24:00)" }),
    ).toBeInTheDocument();

    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));
    await act(async () => {});
    const next = gutterHours(desktop);
    expect([next[0], next.at(-1)]).toEqual(["06:00", "16:00"]);
  });

  it("opens the night and the evening, keeps them across weeks and „Heute“, and hides them again", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
    });
    await act(async () => {});

    await user.click(
      desktop.getByRole("button", { name: "Früher (00:00–06:00)" }),
    );
    await user.click(
      desktop.getByRole("button", { name: "Später (17:00–24:00)" }),
    );
    expect(gutterHours(desktop)).toHaveLength(24);
    expect([gutterHours(desktop)[0], gutterHours(desktop).at(-1)]).toEqual([
      "00:00",
      "23:00",
    ]);

    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));
    await user.click(desktop.getByRole("button", { name: "Heute" }));
    expect(gutterHours(desktop)).toHaveLength(24);

    const hideEarlier = desktop.getByRole("button", {
      name: "Früher ausblenden",
    });
    expect(hideEarlier).toHaveAttribute("aria-expanded", "true");
    await user.click(hideEarlier);
    expect(gutterHours(desktop)[0]).toBe("06:00");
    await user.click(
      desktop.getByRole("button", { name: "Später ausblenden" }),
    );
    expect(gutterHours(desktop).at(-1)).toBe("16:00");
  });

  it("remembers „Früher“ and „Später“ in this browser for the signed-in admin only, as two yes/no values", async () => {
    const first = renderCalendar(WEEK_OF_19_OCT, {}, "admin-1");
    await act(async () => {});
    await first.user.click(
      first.desktop.getByRole("button", { name: "Später (17:00–24:00)" }),
    );
    expect(
      JSON.parse(localStorage.getItem("lebenshilfe:admin-1:calendar-hours")!),
    ).toEqual({ earlier: false, later: true });
    first.unmount();

    const again = renderCalendar(WEEK_OF_19_OCT, {}, "admin-1");
    await act(async () => {});
    expect(gutterHours(again.desktop).at(-1)).toBe("23:00");
    again.unmount();

    // Another admin on the same browser starts with 06:00–17:00.
    const other = renderCalendar(WEEK_OF_19_OCT, {}, "admin-2");
    await act(async () => {});
    expect(gutterHours(other.desktop).at(-1)).toBe("16:00");
  });

  it.each([
    ["10:00", "2026-10-21T08:00:00Z", true],
    ["19:30", "2026-10-21T17:30:00Z", false],
  ])(
    "draws the line for now (%s) only inside the hours shown",
    async (_time, now, shown) => {
      const { user, desktop, container } = renderCalendar(now, {
        schedules: [schedule(2, "08:00", "12:00")],
      });
      await act(async () => {});
      const line = () => container.querySelector("[data-now-line]");

      expect(line() !== null).toBe(shown);
      await user.click(
        desktop.getByRole("button", { name: "Später (17:00–24:00)" }),
      );
      expect(line()).not.toBeNull();
    },
  );
});

describe("KinderWeekCalendar, loading the week's entries", () => {
  // The whole Monday is assigned, and recorded in every week.
  const PLANNED = {
    schedules: [schedule(0, "08:00", "12:00")],
    assignments: [{ ...MONDAY_ZUWEISUNG, userId: "user-Testperson Eins" }],
    workEvents: [einsatz("2026-10-19", "08:00", "12:00")],
  };
  const mondayBlock = (desktop: View) =>
    within(desktopColumn(desktop, 0)).getByRole("button", {
      name: /^Stundenplan/,
    });

  it("drops an answer for a week no longer shown", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, PLANNED);
    const answers = new Map<string, () => void>();
    actions.listChildWeekEntriesAction.mockImplementation(
      (_child, week) =>
        new Promise((resolve) => {
          const entries = [einsatz(week, "08:00", "12:00")];
          answers.set(week, () =>
            resolve({ ok: true, data: { entries, sick: [] } }),
          );
        }),
    );
    const back = desktop.getByRole("button", { name: "Vorherige Woche" });
    await user.click(back);
    await user.click(back);
    // Nothing counts as missing while the entries are on their way.
    expect(mondayBlock(desktop)).toHaveAccessibleName(
      "Stundenplan 08:00–12:00",
    );

    // The week shown answers first, the one left behind last.
    await act(async () => answers.get("2026-10-05")!());
    await act(async () => answers.get("2026-10-12")!());

    expect(mondayBlock(desktop)).toHaveAccessibleName(
      "Stundenplan 08:00–12:00",
    );
  });

  it("loads the week again after a save: who was just assigned may be sick", async () => {
    const { user, desktop, onChanged } = renderCalendar(
      WEEK_OF_19_OCT,
      PLANNED,
    );
    await waitFor(() =>
      expect(actions.listChildWeekEntriesAction).toHaveBeenCalledTimes(1),
    );

    await user.click(desktopDay(desktop, "Do").getByRole("button"));
    await user.click(await screen.findByRole("button", { name: "Kind krank" }));
    await user.click(await screen.findByRole("button", { name: "Anlegen" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(actions.listChildWeekEntriesAction).toHaveBeenCalledTimes(2);
    expect(actions.listChildWeekEntriesAction).toHaveBeenLastCalledWith(
      CHILD_ID,
      "2026-10-19",
    );
  });

  it("says that the entries could not be loaded, and counts no time as missing", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, PLANNED);
    actions.listChildWeekEntriesAction.mockResolvedValue({
      ok: false,
      error: GENERIC_ACTION_ERROR,
    });

    await user.click(desktop.getByRole("button", { name: "Vorherige Woche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /konnten nicht geladen werden/,
    );
    expect(mondayBlock(desktop)).toHaveAccessibleName(
      "Stundenplan 08:00–12:00",
    );
  });
});

// Choose, then tap (decided 2026-12-24): "+" → Zuweisung or Vertretung asks
// who, then a banner asks for a tap on that day's Stundenplan. Only that
// day's sections can be tapped; the rest of the week is inert meanwhile.
describe("choose, then tap", () => {
  const MONDAY_EINS: SerializedAssignment = {
    ...MONDAY_ZUWEISUNG,
    userId: "user-eins",
    startTime: "08:00",
    endTime: "10:00",
  };
  const DATA = {
    schedules: [schedule(0, "08:00", "12:00")],
    assignments: [MONDAY_EINS],
  };

  // A Zuweisung needs a Stundenplan (decided by the developer 2026-12-24):
  // on a day without a block the banner says so, with the ways to add one,
  // and no "Zeit eingeben" (the server refuses a Zuweisung there).
  it("says a day without a Stundenplan block needs one, and offers a block for the day or the Wochenstundenplan", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, DATA);

    await user.click(
      desktopDay(desktop, "Di").getByRole("button", { name: ADD }),
    );
    await user.click(await screen.findByRole("button", { name: "Zuweisung" }));
    await user.click(screen.getByRole("combobox"));
    await user.click(
      await screen.findByRole("option", { name: "Testperson Zwei" }),
    );
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    expect(screen.getByRole("status")).toHaveTextContent(
      "Zuweisung für Testperson Zwei: An diesem Tag hat Kind Eins keinen Stundenplan.",
    );
    expect(
      screen.getByText("Eine Zuweisung braucht einen Stundenplan."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Zeit eingeben" })).toBeNull();

    await user.click(
      screen.getByRole("button", {
        name: "Stundenplan für diesen Tag anlegen",
      }),
    );
    const sheet = within(
      await screen.findByRole("dialog", { name: /Block hinzufügen/ }),
    );
    expect(sheet.getByText("Dienstag, 20.10.2026")).toBeInTheDocument();
    await user.click(sheet.getByRole("button", { name: "Anlegen" }));
    await waitFor(() =>
      expect(actions.setDayScheduleAction).toHaveBeenCalledWith(
        expect.objectContaining({
          childId: CHILD_ID,
          date: "2026-10-20",
          blocks: [{ startTime: "08:00", endTime: "13:00" }],
        }),
      ),
    );
    // Still placing: the new block is tapped next.
    expect(screen.getByRole("status")).toHaveTextContent(
      "Zuweisung für Testperson Zwei",
    );

    // The banner's, next to the calendar's own "Wochenstundenplan".
    await user.click(
      screen
        .getAllByRole("button", { name: "Wochenstundenplan" })
        .find(
          (b) => b.getAttribute("aria-describedby") === "placing-instruction",
        )!,
    );
    expect(
      await screen.findByRole("dialog", { name: "Wochenstundenplan" }),
    ).toBeInTheDocument();
    expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
  });

  // "Zeit eingeben" stays where a day has blocks but nothing to tap: here
  // a Vertretung covers all of Monday's Stundenplan.
  it("offers “Zeit eingeben” on a day whose blocks have nothing to tap, and saves the time typed", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, {
      schedules: [schedule(0, "08:00", "12:00")],
      assignments: [MONDAY_ZUWEISUNG],
      vertretungen: [vertretung("2026-10-19")],
    });

    await user.click(
      desktopDay(desktop, "Mo").getByRole("button", { name: ADD }),
    );
    await user.click(await screen.findByRole("button", { name: "Zuweisung" }));
    await user.click(screen.getByRole("combobox"));
    await user.click(
      await screen.findByRole("option", { name: "Testperson Zwei" }),
    );
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    expect(screen.getByRole("status")).toHaveTextContent(
      "Zuweisung für Testperson Zwei: An diesem Tag gibt es keinen Abschnitt zum Antippen.",
    );
    expect(
      screen.queryByRole("button", {
        name: "Stundenplan für diesen Tag anlegen",
      }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Zeit eingeben" }));
    await user.click(await screen.findByRole("button", { name: "Anlegen" }));
    await waitFor(() =>
      expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          childId: CHILD_ID,
          profileId: "profile-2",
          date: "2026-10-19",
        }),
      ),
    );
  });

  it("assigns the person chosen to the section tapped, for that Monday, and ends the banner", async () => {
    const { user, desktop, onChanged } = renderCalendar(WEEK_OF_19_OCT, DATA);

    await user.click(
      desktopDay(desktop, "Mo").getByRole("button", { name: ADD }),
    );
    await user.click(await screen.findByRole("button", { name: "Zuweisung" }));
    await user.click(screen.getByRole("combobox"));
    await user.click(
      await screen.findByRole("option", { name: "Testperson Zwei" }),
    );
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    expect(screen.getByRole("status")).toHaveTextContent(
      "Zuweisung für Testperson Zwei: Tippen Sie auf den Abschnitt im Stundenplan, für den sie gilt.",
    );
    // The other days can't be used meanwhile, nor another "+".
    expect(desktopColumn(desktop, 1)).toHaveAttribute("inert");
    expect(desktopColumn(desktop, 0)).not.toHaveAttribute("inert");
    for (const add of screen.getAllByRole("button", { name: ADD })) {
      expect(add).toBeDisabled();
    }

    await user.click(
      within(desktopColumn(desktop, 0)).getByRole("button", {
        name: "ohne Zuweisung, 10:00–12:00: hier eintragen",
      }),
    );
    const card = within(await screen.findByRole("dialog"));
    expect(card.getByLabelText("Von")).toHaveValue("10:00");
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        childId: CHILD_ID,
        profileId: "profile-2",
        date: "2026-10-19",
        scope: "day",
        blocks: [{ startTime: "10:00", endTime: "12:00" }],
      }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("status")).toBeEmptyDOMElement(),
    );
    expect(screen.queryByRole("button", { name: "Abbrechen" })).toBeNull();
  });

  it("saves a Vertretung for the sick person's section tapped on the phone", async () => {
    const { user, mobile } = renderCalendar(WEEK_OF_19_OCT, {
      ...DATA,
      sick: [{ userId: "user-eins", date: "2026-10-19" }],
    });
    await user.click(mobile.getByRole("button", { name: /^Mo\d/ }));
    await user.click(mobile.getByRole("button", { name: ADD }));
    await user.click(await screen.findByRole("button", { name: "Vertretung" }));
    await user.click(screen.getByRole("combobox"));
    await user.click(
      await screen.findByRole("option", { name: "Testperson Zwei" }),
    );
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Vertretung durch Testperson Zwei: Tippen Sie auf den Abschnitt der Person, die ausfällt.",
    );

    await user.click(
      mobile.getByRole("button", {
        name: "Schulbegleiter krank: Testperson Eins 08:00–10:00: hier eintragen",
      }),
    );
    expect(
      await screen.findByText(
        "Testperson Zwei vertritt Testperson Eins · 08:00–10:00",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Anlegen" }));

    expect(actions.createVertretungAction).toHaveBeenCalledWith({
      childId: CHILD_ID,
      substituteProfileId: "profile-2",
      replacedProfileId: "profile-1",
      date: "2026-10-19",
      startTime: "08:00",
      endTime: "10:00",
    });
  });

  it("ends without saving on “Abbrechen”, and also when another week is shown", async () => {
    const { user, desktop } = renderCalendar(WEEK_OF_19_OCT, DATA);
    const start = async () => {
      await user.click(
        desktopDay(desktop, "Mo").getByRole("button", { name: ADD }),
      );
      await user.click(
        await screen.findByRole("button", { name: "Zuweisung" }),
      );
      await user.click(screen.getByRole("combobox"));
      await user.click(
        await screen.findByRole("option", { name: "Testperson Zwei" }),
      );
      await user.click(screen.getByRole("button", { name: "Weiter" }));
    };

    await start();
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(desktopColumn(desktop, 1)).not.toHaveAttribute("inert");

    await start();
    await user.click(desktop.getByRole("button", { name: "Nächste Woche" }));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
  });
});
