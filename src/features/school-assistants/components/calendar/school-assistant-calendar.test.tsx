import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
import type { AssignmentChangeInput } from "@/features/children";
import type {
  PlanningChild,
  PlanningChildren,
  SerializedAssignment,
  SerializedChildDay,
} from "@/features/children/serialize";
import type { SerializedSchoolAssistantWeek } from "../../serialize";

// The calendar of one Schulbegleiter in the admin's Schulbegleiter detail
// (Kalender tab). It loads a week through the action, shows it as a week grid
// (desktop) and a day list (phone), and lets the admin plan: "+" on a day, a
// click on an Einsatz ("Zuweisung bearbeiten", its entries with "Löschen"),
// a ghost to add the weekly Zuweisung back, and the weekly schedule
// ("Wöchentliche Zuweisungen").

const actions = vi.hoisted(() => ({
  getSchoolAssistantWeekAction:
    vi.fn<
      (
        profileId: string,
        weekStart: string,
      ) => Promise<ActionResult<SerializedSchoolAssistantWeek>>
    >(),
}));
vi.mock("../../actions", () => actions);

const planning = vi.hoisted(() => ({
  getPlanningChildrenAction:
    vi.fn<
      (
        profileId: string,
        date: string,
      ) => Promise<ActionResult<PlanningChildren>>
    >(),
  changeAssignmentAction:
    vi.fn<
      (
        input: AssignmentChangeInput,
      ) => Promise<ActionResult<{ success: true; scheduleExtended: boolean }>>
    >(),
  resetAssignmentDayAction:
    vi.fn<() => Promise<ActionResult<{ success: true }>>>(),
  listAssignmentVersionsFromAction:
    vi.fn<() => Promise<ActionResult<string[]>>>(),
  saveSchoolAssistantWeeklyPlanAction:
    vi.fn<(input: unknown) => Promise<ActionResult<{ success: true }>>>(),
  listPlanVersionsFromAction:
    vi.fn<
      () => Promise<ActionResult<{ weekday: number; validFrom: string }[]>>
    >(),
  deleteWorkEventAsAdminAction:
    vi.fn<(id: string) => Promise<ActionResult<{ success: true }>>>(),
  getChildDayAction:
    vi.fn<
      (
        childId: string,
        date: string,
      ) => Promise<ActionResult<SerializedChildDay>>
    >(),
  listBusyTimesAction: vi.fn(),
  listSickSchoolAssistantsAction: vi.fn(),
  createVertretungAction: vi.fn(),
  createSickDayAsAdminAction: vi.fn(),
  listSickDaysForSchoolAssistantAction: vi.fn(),
  saveAbsenceAction: vi.fn(),
}));
vi.mock("@/features/children/actions", () => planning);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { toast } from "sonner";
import { SchoolAssistantCalendar } from "./school-assistant-calendar";

// Wednesday 18 November 2026, 10:00 in Berlin: the week of Monday 16 Nov.
const NOW = new Date("2026-11-18T09:00:00Z");
const MONDAY = "2026-11-16";

/** A day planned with a child, by Zuweisung or as a Vertretung. */
const day = (date: string, start: string, end: string, vertretung = false) => ({
  date,
  planned: [{ start, end, vertretung }],
  replaced: false,
  timeUnknown: false,
  regular: [] as { start: string; end: string }[],
});

/**
 * Lena on Monday 08–12 (recorded 08–12:30) and Tuesday 08–12 (sick); Tom by
 * Vertretung on Wednesday 09–13; an entry for Tom on Thursday without a
 * Stundenplan; Friday is a holiday at Lena's school.
 */
function weekOf(weekStart: string): SerializedSchoolAssistantWeek {
  return {
    weekStart,
    children: [
      {
        id: "lena",
        name: "Lena Fischer",
        schoolName: "Grundschule Nord",
        holidays: [
          {
            name: "Brückentag",
            startDate: "2026-11-20",
            endDate: "2026-11-20",
          },
        ],
        days: [
          day("2026-11-16", "08:00", "12:00"),
          day("2026-11-17", "08:00", "12:00"),
          day("2026-11-20", "08:00", "12:00"),
        ],
        reported: [],
        absenceDates: ["2026-11-17"],
      },
      {
        id: "tom",
        name: "Tom Berg",
        schoolName: null,
        holidays: [],
        days: [day("2026-11-18", "09:00", "13:00", true)],
        reported: [],
        absenceDates: [],
      },
    ],
    entries: [
      {
        id: "monday",
        childId: "lena",
        date: "2026-11-16",
        startTime: "08:00",
        endTime: "12:30",
        signed: true,
        indirect: false,
        note: "Ausflug",
      },
      {
        id: "thursday",
        childId: "tom",
        date: "2026-11-19",
        startTime: "14:00",
        endTime: "15:00",
        signed: false,
        indirect: false,
        note: null,
      },
    ],
    sickDates: [],
  };
}

function renderCalendar() {
  const user = userEvent.setup();
  const { container } = render(
    <SchoolAssistantCalendar
      profileId="sb-1"
      name="Anna Schmidt"
      schoolAssistantOptions={[
        { id: "sb-1", name: "Anna Schmidt" },
        { id: "sb-2", name: "Ben Krause" },
      ]}
    />,
  );
  return { user, container };
}

const LESSONS = [{ start: "08:00", end: "12:00" }];
const WHOLE = [{ start: null, end: null }];

/** A child to plan with: lessons and windows on Mondays, and on the date. */
function toPlan(
  id: string,
  name: string,
  windows: PlanningChild["day"]["windows"],
  day: Partial<PlanningChild["day"]> = {},
): PlanningChild {
  return {
    id,
    name,
    hasSchedule: true,
    week: Array.from({ length: 7 }, (_, wd) =>
      wd === 0 ? { lessons: LESSONS, windows } : { lessons: [], windows: [] },
    ),
    day: { lessons: LESSONS, windows, changed: false, holiday: false, ...day },
  };
}

/** Anna's Zuweisung with a child, for the whole Stundenplan. */
const annaWith = (childId: string): SerializedAssignment => ({
  id: `a-anna-${childId}`,
  profileId: "sb-1",
  userId: "user-anna",
  userName: "Anna Schmidt",
  weekday: 0,
  startTime: null,
  endTime: null,
  source: "plan",
});

/** A child's date as tap-to-place loads it: lessons 08–12 by default. */
function childDay(
  childId: string,
  childName: string,
  over: Partial<SerializedChildDay> = {},
): SerializedChildDay {
  return {
    childId,
    childName,
    blocks: [{ id: `b-${childId}`, startTime: "08:00", endTime: "12:00" }],
    weeklyBlocks: null,
    hasPlan: true,
    lessons: { day: LESSONS, weekly: LESSONS },
    assignments: [],
    weeklyAssignments: [],
    vertretungen: [],
    sickUserIds: [],
    absent: false,
    holiday: false,
    ...over,
    ...(over.assignments && !over.weeklyAssignments
      ? { weeklyAssignments: over.assignments }
      : {}),
  };
}

/** The desktop grid and the phone list, once the week has loaded. */
async function views(container: HTMLElement) {
  await screen.findAllByText("Lena Fischer");
  const desktop = container.querySelector(".hidden.md\\:block") as HTMLElement;
  const mobile = container.querySelector(".md\\:hidden") as HTMLElement;
  return { desktop: within(desktop), mobile: within(mobile) };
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
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  actions.getSchoolAssistantWeekAction.mockImplementation(
    async (_profileId, weekStart) => ({ ok: true, data: weekOf(weekStart) }),
  );
  planning.getPlanningChildrenAction.mockResolvedValue({
    ok: true,
    data: {
      children: [
        toPlan("lena", "Lena Fischer", WHOLE),
        toPlan("tom", "Tom Berg", []),
      ],
      withoutStundenplan: [],
      later: [{ childId: "lena", weekday: 0, validFrom: "2026-12-07" }],
    },
  });
  planning.changeAssignmentAction.mockResolvedValue({
    ok: true,
    data: { success: true, scheduleExtended: false },
  });
  planning.getChildDayAction.mockImplementation(async (childId) => ({
    ok: true,
    data: childDay(childId, childId === "tom" ? "Tom Berg" : "Lena Fischer"),
  }));
  planning.listBusyTimesAction.mockResolvedValue({ ok: true, data: [] });
  planning.listSickSchoolAssistantsAction.mockResolvedValue({
    ok: true,
    data: [],
  });
  for (const a of [
    planning.createVertretungAction,
    planning.createSickDayAsAdminAction,
    planning.saveAbsenceAction,
  ]) {
    a.mockResolvedValue({ ok: true, data: { success: true } });
  }
  planning.listSickDaysForSchoolAssistantAction.mockResolvedValue({
    ok: true,
    data: { sickDays: [], handedOverMonths: [] },
  });
  planning.listPlanVersionsFromAction.mockResolvedValue({
    ok: true,
    data: [],
  });
  planning.deleteWorkEventAsAdminAction.mockResolvedValue({
    ok: true,
    data: { success: true },
  });
  planning.resetAssignmentDayAction.mockResolvedValue({
    ok: true,
    data: { success: true },
  });
  planning.listAssignmentVersionsFromAction.mockResolvedValue({
    ok: true,
    data: [],
  });
  planning.saveSchoolAssistantWeeklyPlanAction.mockResolvedValue({
    ok: true,
    data: { success: true },
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SchoolAssistantCalendar", () => {
  it("loads the week of today in Berlin, and the weeks before and after", async () => {
    const { user } = renderCalendar();

    expect(
      await screen.findByText("16.–22. November 2026"),
    ).toBeInTheDocument();
    expect(actions.getSchoolAssistantWeekAction).toHaveBeenLastCalledWith(
      "sb-1",
      MONDAY,
    );

    await user.click(screen.getByRole("button", { name: "Nächste Woche" }));
    expect(screen.getByText("23.–29. November 2026")).toBeInTheDocument();
    await waitFor(() =>
      expect(actions.getSchoolAssistantWeekAction).toHaveBeenLastCalledWith(
        "sb-1",
        "2026-11-23",
      ),
    );

    await user.click(screen.getByRole("button", { name: "Vorherige Woche" }));
    await user.click(screen.getByRole("button", { name: "Vorherige Woche" }));
    await waitFor(() =>
      expect(actions.getSchoolAssistantWeekAction).toHaveBeenLastCalledWith(
        "sb-1",
        "2026-11-09",
      ),
    );

    await user.click(screen.getByRole("button", { name: "Heute" }));
    expect(screen.getByText("16.–22. November 2026")).toBeInTheDocument();
  });

  it("shows each Einsatz with its child and school, the reasons in the day heads, and plus and minus hours only in the week's total", async () => {
    const { container } = renderCalendar();
    const { desktop } = await views(container);

    // Monday: planned 08–12, recorded to 12:30 — one box.
    const monday = desktop.getByText("08:00–12:30").closest("button")!;
    expect(monday).toHaveTextContent("Lena Fischer");
    expect(desktop.getAllByText("Grundschule Nord").length).toBeGreaterThan(0);
    // Wednesday: Tom by Vertretung.
    expect(desktop.getByText("09:00–13:00")).toBeInTheDocument();
    // Thursday: recorded without a Stundenplan.
    expect(desktop.getByText("14:00–15:00")).toBeInTheDocument();
    // Tuesday: Lena is sick; Friday: holiday. Each chip shows the child's
    // name, the rest is in its tooltip, like in the child's calendar.
    expect(desktop.getByTitle("Kind krank: Lena Fischer")).toHaveTextContent(
      "Lena Fischer",
    );
    expect(
      desktop.getByTitle("Ferien (Brückentag, bis 20.11.2026): Lena Fischer"),
    ).toHaveTextContent("Lena Fischer");
    // Over: Monday 0:30, Thursday 1:00. Neither block nor day head says so.
    expect(screen.getByText("Diese Woche:").parentElement).toHaveTextContent(
      "Überstunden 1:30 h",
    );
    expect(desktop.queryByText(/^[+−]\d/)).not.toBeInTheDocument();
  });

  it("puts the marks under the time where two children are side by side, and beside the name where there is no room", async () => {
    actions.getSchoolAssistantWeekAction.mockImplementation(
      async (_profileId, weekStart) => {
        const week = weekOf(weekStart);
        week.children[1].days = [
          day("2026-11-16", "09:00", "11:00"),
          day("2026-11-17", "09:00", "09:45"),
        ];
        week.children[0].absenceDates = [];
        return { ok: true, data: week };
      },
    );
    const { container } = renderCalendar();
    const { desktop } = await views(container);
    const parts = (time: string) => {
      const button = desktop.getByText(time).closest("button")!;
      const name = within(button).getByText("Tom Berg").parentElement!;
      const mark = button.querySelector('[data-badge="minus"]')!;
      expect(mark).not.toBeNull();
      return { name, mark };
    };

    const long = parts("09:00–11:00");
    expect(long.name).not.toContainElement(long.mark as HTMLElement);
    const short = parts("09:00–09:45");
    expect(short.name).toContainElement(short.mark as HTMLElement);
  });

  // Decided 2026-12-25: a Schulbegleiter can have several children at once, so
  // "ohne Zuweisung" says nothing here, and the faint Stundenplan looked like it.
  it("draws nothing for a day a Vertretung covers, and explains no „ohne Zuweisung“", async () => {
    actions.getSchoolAssistantWeekAction.mockImplementation(
      async (_profileId, weekStart) => {
        const week = weekOf(weekStart);
        const covered = {
          ...day(MONDAY, "08:00", "12:00"),
          planned: [],
          replaced: true,
          // The child's Stundenplan, as the server sent it until then.
          lessons: [{ start: "08:00", end: "12:00" }],
        };
        return {
          ok: true,
          data: {
            ...week,
            children: [{ ...week.children[0], days: [covered] }],
            entries: [],
          },
        };
      },
    );
    const { user, container } = renderCalendar();
    await screen.findAllByText("Lena Fischer: vertreten");

    expect(container.querySelector('[title^="Stundenplan "]')).toBeNull();
    await user.click(screen.getByRole("button", { name: "Legende" }));
    const legend = [...container.querySelectorAll("[data-legend-item]")].map(
      (i) => i.textContent,
    );
    expect(legend).toContain("geplant");
    expect(legend.join()).not.toContain("ohne Zuweisung");
  });

  it("plans no time on the Schulbegleiter's sick days, whether someone stands in or not", async () => {
    // Sick on Monday (nobody stands in for Lena 08–12) and on Tuesday (a
    // Vertretung takes over all of Lena's time). Only the Vertretung for Tom
    // on Wednesday, 09–13, is planned. Monday's entry counts as recorded.
    actions.getSchoolAssistantWeekAction.mockImplementation(
      async (_profileId, weekStart) => {
        const week = weekOf(weekStart);
        const [lena, tom] = week.children;
        return {
          ok: true,
          data: {
            ...week,
            children: [
              {
                ...lena,
                days: [
                  day("2026-11-16", "08:00", "12:00"),
                  {
                    date: "2026-11-17",
                    planned: [],
                    replaced: true,
                    timeUnknown: false,
                    lessons: [{ start: "08:00", end: "12:00" }],
                    regular: [],
                  },
                ],
                absenceDates: [],
              },
              tom,
            ],
            sickDates: ["2026-11-16", "2026-11-17"],
          },
        };
      },
    );
    renderCalendar();

    const totals = (await screen.findByText("Diese Woche:")).parentElement!;
    expect(totals).toHaveTextContent("Geplant 4:00 h");
    // Their own sick day is warm grey, told apart from a sick child.
    expect(screen.getAllByTitle("Schulbegleiter krank").length).toBeGreaterThan(
      0,
    );
  });

  // Review of the calendar feedback: work recorded on their own sick day
  // counted as "Erfasst" against "Geplant" 0, but showed no "+" anywhere.
  // It is Überstunden now, in the day and in the week's total (decided by
  // the developer 2026-12-24).
  it("counts work recorded on their own sick day as Überstunden, in the block and in the week's total", async () => {
    actions.getSchoolAssistantWeekAction.mockImplementation(
      async (_profileId, weekStart) => {
        const week = weekOf(weekStart);
        return {
          ok: true,
          data: {
            ...week,
            entries: [
              {
                id: "sick-monday",
                childId: "lena",
                date: "2026-11-16",
                startTime: "08:00",
                endTime: "09:30",
                signed: true,
                indirect: false,
                note: null,
              },
              {
                id: "wednesday",
                childId: "tom",
                date: "2026-11-18",
                startTime: "09:00",
                endTime: "13:00",
                signed: true,
                indirect: false,
                note: null,
              },
            ],
            sickDates: ["2026-11-16"],
          },
        };
      },
    );
    const { user, container } = renderCalendar();
    const { desktop, mobile } = await views(container);

    // Geplant 4:00 (Wednesday), Erfasst 1:30 + 4:00, all of Monday "+".
    const totals = screen.getByText("Diese Woche:").parentElement!;
    expect(totals).toHaveTextContent(
      "Geplant 4:00 h· Erfasst 5:30 h· Überstunden 1:30 h",
    );
    expect(totals).not.toHaveTextContent("−");

    const monday = desktop.getByRole("button", {
      name: "Zuweisung Lena Fischer 08:00–12:00, Überstunden, Schulbegleiter krank",
    });
    expect(monday.querySelector(".bg-cal-check")).not.toBeNull();
    expect(
      [...monday.querySelectorAll("[data-note]")].map((n) =>
        n.getAttribute("data-note"),
      ),
    ).toEqual(["plus", "sbSick"]);
    // The phone lists the block with its details.
    await user.click(mobile.getByRole("button", { name: /^Mo/ }));
    const details = mobile;
    expect(details.getByText(/nichts, Schulbegleiter krank/)).toHaveTextContent(
      "nichts, Schulbegleiter krank (laut Plan 08:00–12:00)",
    );
    expect(details.getByText(/Überstunden \(\+\)/)).toHaveTextContent(
      "Überstunden (+): 08:00–09:30 Uhr (1:30 h)",
    );
    expect(details.queryByText(/Minusstunden/)).toBeNull();
  });

  it("says in a block's details what the rail shows: Überstunden and Minusstunden with their times", async () => {
    const recorded = (
      id: string,
      childId: string,
      date: string,
      startTime: string,
      endTime: string,
      indirect = false,
    ) => ({
      id,
      childId,
      date,
      startTime,
      endTime,
      signed: true,
      indirect,
      note: null,
    });
    actions.getSchoolAssistantWeekAction.mockImplementation(
      async (_profileId, weekStart) => {
        const week = weekOf(weekStart);
        const [lena, tom] = week.children;
        return {
          ok: true,
          data: {
            ...week,
            children: [
              {
                ...lena,
                absenceDates: [],
                days: [
                  {
                    ...day(MONDAY, "08:00", "10:00"),
                    planned: [
                      { start: "08:00", end: "10:00", vertretung: false },
                      { start: "10:00", end: "12:00", vertretung: false },
                    ],
                  },
                  day("2026-11-17", "08:00", "12:00"),
                ],
              },
              tom,
            ],
            entries: [
              // One entry over two blocks in a row, and half an hour more.
              recorded("long", "lena", MONDAY, "08:00", "12:30"),
              recorded("late", "tom", MONDAY, "14:00", "15:00", true),
            ],
          },
        };
      },
    );
    const { user, container } = renderCalendar();
    const { desktop } = await views(container);
    const details = async (name: string) => {
      await user.click(desktop.getByRole("button", { name }));
      const text = (await screen.findByRole("dialog")).textContent;
      await user.keyboard("{Escape}");
      return text;
    };

    expect(await details("Zuweisung Lena Fischer 08:00–10:00")).not.toMatch(
      /Überstunden|Minusstunden/,
    );
    expect(
      await details("Zuweisung Lena Fischer 10:00–12:30, Überstunden"),
    ).toContain("Überstunden (+): 12:00–12:30 Uhr (0:30 h)");
    // No entry at all.
    expect(
      await details("Zuweisung Lena Fischer 08:00–12:00, Minusstunden"),
    ).toContain("Minusstunden (−): 08:00–12:00 Uhr (4:00 h)");
    // A box of its own.
    const own = await details(
      "Indirekte Leistung 14:00–15:00, Tom Berg, Überstunden",
    );
    expect(own).toContain("Tom Berg");
    expect(own).toContain("Überstunden (+): 14:00–15:00 Uhr (1:00 h)");
    expect(own).toContain("Kalender des Kindes öffnen");
  });

  it("greys out the Einsätze of the Schulbegleiter's sick day only, on the desktop and on the phone", async () => {
    actions.getSchoolAssistantWeekAction.mockImplementation(
      async (_profileId, weekStart) => ({
        ok: true,
        data: { ...weekOf(weekStart), sickDates: ["2026-11-18"] },
      }),
    );
    const { container } = renderCalendar();
    const { desktop, mobile } = await views(container);

    const wednesday = desktop.getByRole("button", {
      name: "Vertretung Tom Berg 09:00–13:00, Schulbegleiter krank",
    });
    expect(wednesday).toHaveClass("text-muted-foreground");
    expect(wednesday.querySelector(".bg-stone-300")).not.toBeNull();
    const monday = desktop.getByRole("button", {
      name: "Zuweisung Lena Fischer 08:00–12:30, Überstunden",
    });
    expect(monday).not.toHaveClass("text-muted-foreground");
    expect(monday.querySelector(".bg-stone-300")).toBeNull();

    // Wednesday is the day the phone opens on.
    expect(mobile.getByRole("listitem")).toHaveClass("text-muted-foreground");
    expect(
      mobile.getByRole("listitem").querySelector(".bg-stone-300"),
    ).not.toBeNull();
  });

  it("opens „Zuweisung bearbeiten“ from an Einsatz, with its entries and a link to the child's calendar", async () => {
    const { user, container } = renderCalendar();
    const { desktop } = await views(container);

    await user.click(
      desktop.getByRole("button", {
        name: "Zuweisung Lena Fischer 08:00–12:30, Überstunden",
      }),
    );

    const dialog = within(await screen.findByRole("dialog"));
    // First what is there, then the form (decided 2026-12-25).
    expect(dialog.queryByText(/^Zuweisung bearbeiten/)).toBeNull();
    // The block's overview on top, as in the child's calendar (decided by
    // the developer 2026-12-24): the child, the plan and what is off.
    expect(dialog.getByText("Geplant:").parentElement).toHaveTextContent(
      "Geplant: 08:00–12:00",
    );
    expect(dialog.getByText(/^Überstunden \(\+\)/)).toBeInTheDocument();
    expect(dialog.getByText(/Ausflug/)).toBeInTheDocument();
    expect(
      dialog.getByRole("button", { name: "Eintrag 08:00–12:30 löschen" }),
    ).toBeInTheDocument();
    expect(
      dialog.getByRole("link", { name: /Kalender des Kindes öffnen/ }),
    ).toHaveAttribute("href", "/admin/children?childId=lena&tab=calendar");

    await user.click(dialog.getByRole("button", { name: "Bearbeiten" }));
    expect(
      await dialog.findByText("Zuweisung bearbeiten · Lena Fischer"),
    ).toBeInTheDocument();
  });

  describe("deleting an entry", () => {
    /** Answers the app's own question before a delete. */
    const answer = async (
      user: ReturnType<typeof userEvent.setup>,
      title: string,
      button: "Löschen" | "Abbrechen",
    ) => {
      const question = await screen.findByRole("dialog", { name: title });
      await user.click(within(question).getByRole("button", { name: button }));
    };

    it("deletes it through the admin's soft delete once confirmed, and loads the week again", async () => {
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);
      await user.click(
        desktop.getByRole("button", {
          name: "Zuweisung Lena Fischer 08:00–12:30, Überstunden",
        }),
      );

      await user.click(
        await screen.findByRole("button", {
          name: "Eintrag 08:00–12:30 löschen",
        }),
      );

      expect(planning.deleteWorkEventAsAdminAction).not.toHaveBeenCalled();
      expect(
        await screen.findByRole("dialog", {
          name: "Eintrag 08:00–12:30 löschen?",
        }),
      ).toHaveTextContent(
        "Er lässt sich in der Historie des Kindes wiederherstellen.",
      );
      await answer(user, "Eintrag 08:00–12:30 löschen?", "Löschen");
      expect(planning.deleteWorkEventAsAdminAction).toHaveBeenCalledWith(
        "monday",
      );
      await waitFor(() =>
        expect(actions.getSchoolAssistantWeekAction).toHaveBeenCalledTimes(2),
      );
      expect(toast.success).toHaveBeenCalledWith("Eintrag gelöscht.");
    });

    it("deletes nothing when the question is cancelled, and shows a refusal", async () => {
      const { user, container } = renderCalendar();
      const { desktop, mobile } = await views(container);
      await user.click(mobile.getByRole("button", { name: /^Do/ }));
      const remove = mobile.getByRole("button", {
        name: "Eintrag 14:00–15:00 löschen",
      });

      await user.click(remove);
      await answer(user, "Eintrag 14:00–15:00 löschen?", "Abbrechen");
      expect(planning.deleteWorkEventAsAdminAction).not.toHaveBeenCalled();

      planning.deleteWorkEventAsAdminAction.mockResolvedValueOnce({
        ok: false,
        error: "Eintrag nicht gefunden.",
      });
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: /löschen\?$/ }),
        ).not.toBeInTheDocument(),
      );
      await user.click(remove);
      await answer(user, "Eintrag 14:00–15:00 löschen?", "Löschen");
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Eintrag nicht gefunden."),
      );
      expect(actions.getSchoolAssistantWeekAction).toHaveBeenCalledTimes(1);
      expect(desktop.getByText("14:00–15:00")).toBeInTheDocument();
    });
  });

  describe("the weekly Zuweisung a change for the day took away", () => {
    beforeEach(() => {
      actions.getSchoolAssistantWeekAction.mockImplementation(
        async (_profileId, weekStart) => {
          const week = weekOf(weekStart);
          const [lena, tom] = week.children;
          return {
            ok: true,
            data: {
              ...week,
              children: [
                {
                  ...lena,
                  days: [
                    // Monday shortened to 08–10, Thursday taken away.
                    {
                      ...day("2026-11-16", "08:00", "10:00"),
                      regular: [{ start: "10:00", end: "12:00" }],
                    },
                    {
                      ...day("2026-11-19", "08:00", "12:00"),
                      planned: [],
                      regular: [{ start: "08:00", end: "12:00" }],
                    },
                  ],
                  absenceDates: [],
                },
                tom,
              ],
            },
          };
        },
      );
    });

    // Review of the calendar feedback: a single click on the ghost reset
    // the whole day. It opens the child calendar's panel now, which says
    // what is saved, and adds back only the ghost's time.
    it("shows it faint; a click opens „Wieder hinzufügen“, which adds back only its time", async () => {
      // Monday as loaded for planning: 08–10 and 12–13 that day (the day's
      // Stundenplan 08–13), 08–12 weekly.
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [
            {
              ...toPlan("lena", "Lena Fischer", [
                { start: "08:00", end: "12:00" },
              ]),
              day: {
                lessons: [{ start: "08:00", end: "13:00" }],
                windows: [
                  { start: "08:00", end: "10:00" },
                  { start: "12:00", end: "13:00" },
                ],
                changed: true,
                holiday: false,
              },
            },
          ],
          withoutStundenplan: [],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      const ghost = desktop.getByRole("button", {
        name: "Wöchentliche Zuweisung Lena Fischer 10:00–12:00: wieder hinzufügen",
      });
      expect(ghost).toHaveClass("border-dashed");
      expect(ghost).toHaveTextContent("Wieder hinzufügen");
      expect(
        desktop.getByRole("button", {
          name: "Wöchentliche Zuweisung Lena Fischer 08:00–12:00: wieder hinzufügen",
        }),
      ).toBeInTheDocument();

      await user.click(ghost);
      const panel = within(await screen.findByRole("dialog"));
      expect(
        await panel.findByText(
          "Mit „Wieder hinzufügen“ kommt nur 10:00–12:00 dazu; an diesem Tag dann: 08:00–13:00.",
        ),
      ).toBeInTheDocument();
      expect(planning.getPlanningChildrenAction).toHaveBeenCalledWith(
        "sb-1",
        MONDAY,
      );
      expect(planning.changeAssignmentAction).not.toHaveBeenCalled();
      expect(planning.resetAssignmentDayAction).not.toHaveBeenCalled();

      await user.click(
        panel.getByRole("button", {
          name: "Zuweisung Anna Schmidt wieder hinzufügen",
        }),
      );
      expect(planning.changeAssignmentAction).toHaveBeenCalledWith({
        confirmed: undefined,
        childId: "lena",
        profileId: "sb-1",
        date: MONDAY,
        scope: "day",
        blocks: [{ startTime: "08:00", endTime: "13:00" }],
      });
      expect(planning.resetAssignmentDayAction).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(actions.getSchoolAssistantWeekAction).toHaveBeenCalledTimes(2),
      );
    });

    it("lists it on the phone too, also on a day with nothing else planned, and brings the weekly Zuweisung back once the day has its time again", async () => {
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [
            {
              ...toPlan("lena", "Lena Fischer", []),
              week: Array.from({ length: 7 }, (_, wd) =>
                wd === 3
                  ? {
                      lessons: LESSONS,
                      windows: [{ start: "08:00", end: "12:00" }],
                    }
                  : { lessons: [], windows: [] },
              ),
              day: {
                lessons: LESSONS,
                windows: [],
                changed: true,
                holiday: false,
              },
            },
          ],
          withoutStundenplan: [],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { mobile } = await views(container);

      await user.click(mobile.getByRole("button", { name: /^Do/ }));
      expect(
        mobile.getByText(/Laut Wochenplan Lena Fischer/),
      ).toHaveTextContent("Laut Wochenplan Lena Fischer 08:00–12:00");
      await user.click(
        mobile.getByRole("button", {
          name: "Wöchentliche Zuweisung Lena Fischer 08:00–12:00: wieder hinzufügen",
        }),
      );
      const panel = within(await screen.findByRole("dialog"));
      expect(
        await panel.findByText(
          "Mit „Wieder hinzufügen“ gilt an diesem Tag wieder die wöchentliche Zuweisung (08:00–12:00).",
        ),
      ).toBeInTheDocument();
      expect(planning.resetAssignmentDayAction).not.toHaveBeenCalled();
      await user.click(
        panel.getByRole("button", {
          name: "Zuweisung Anna Schmidt wieder hinzufügen",
        }),
      );
      expect(planning.resetAssignmentDayAction).toHaveBeenCalledWith(
        "lena",
        "sb-1",
        "2026-11-19",
        undefined,
      );
    });

    it("says when the child's plan can't be loaded, or is gone meanwhile, and saves nothing", async () => {
      planning.getPlanningChildrenAction.mockResolvedValueOnce({
        ok: false,
        error: "Keine Berechtigung.",
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);
      const ghost = desktop.getByRole("button", {
        name: "Wöchentliche Zuweisung Lena Fischer 10:00–12:00: wieder hinzufügen",
      });

      await user.click(ghost);
      expect(
        await within(await screen.findByRole("dialog")).findByText(
          "Keine Berechtigung.",
        ),
      ).toBeInTheDocument();
      await user.keyboard("{Escape}");

      planning.getPlanningChildrenAction.mockResolvedValueOnce({
        ok: true,
        data: { children: [], withoutStundenplan: [], later: [] },
      });
      await user.click(ghost);
      expect(
        await within(await screen.findByRole("dialog")).findByText(
          "Das wurde inzwischen geändert. Bitte die Ansicht neu laden.",
        ),
      ).toBeInTheDocument();
      expect(planning.changeAssignmentAction).not.toHaveBeenCalled();
      expect(planning.resetAssignmentDayAction).not.toHaveBeenCalled();
    });
  });

  it("lists the picked day on the phone, starting with today", async () => {
    const { user, container } = renderCalendar();
    const { mobile } = await views(container);

    // Wednesday is today: Tom's Vertretung.
    expect(mobile.getByRole("button", { pressed: true })).toHaveTextContent(
      "Mi18",
    );
    expect(mobile.getByText("Mittwoch, 18.11.")).toBeInTheDocument();
    expect(
      mobile.getByText(/Keine Schule hinterlegt · Vertretung/),
    ).toBeInTheDocument();

    await user.click(mobile.getByRole("button", { name: /^Do/ }));
    expect(mobile.getByText(/Tom Berg · ohne Stundenplan/)).toBeInTheDocument();

    await user.click(mobile.getByRole("button", { name: /^So/ }));
    expect(
      mobile.getByText("Kein Einsatz geplant oder erfasst."),
    ).toBeInTheDocument();
  });

  // Decided by the developer (2026-12-24), as in the child's calendar.
  it("shows 06:00–17:00, widened to an entry in the evening, with „Früher“ and „Später“", async () => {
    actions.getSchoolAssistantWeekAction.mockImplementation(
      async (_profileId, weekStart) => {
        const week = weekOf(weekStart);
        return {
          ok: true,
          data: {
            ...week,
            entries: [
              ...week.entries,
              {
                id: "evening",
                childId: "tom",
                date: "2026-11-19",
                startTime: "18:00",
                endTime: "19:30",
                signed: false,
                indirect: false,
                note: null,
              },
            ],
          },
        };
      },
    );
    const { user, container } = renderCalendar();
    const { desktop } = await views(container);
    const hours = () =>
      Array.from(
        desktop.getByText("06:00", { exact: true }).parentElement!.children,
        (c) => c.textContent,
      );

    expect(desktop.getByText("18:00–19:30")).toBeInTheDocument();
    expect([hours()[0], hours().at(-1)]).toEqual(["06:00", "19:00"]);
    await user.click(
      desktop.getByRole("button", { name: "Früher (00:00–06:00)" }),
    );
    expect(hours()[0]).toBe("00:00");
    await user.click(
      desktop.getByRole("button", { name: "Später (20:00–24:00)" }),
    );
    expect(hours()).toHaveLength(24);
  });

  it("says why a week could not be loaded", async () => {
    actions.getSchoolAssistantWeekAction.mockResolvedValue({
      ok: false,
      error: "Schulbegleiter nicht gefunden.",
    });
    renderCalendar();

    expect(
      await screen.findByText("Schulbegleiter nicht gefunden."),
    ).toBeInTheDocument();
  });

  describe("planning on a day", () => {
    const pick = async (
      user: ReturnType<typeof userEvent.setup>,
      field: HTMLElement,
      child: string,
    ) => {
      await user.click(field);
      await user.click(await screen.findByRole("option", { name: child }));
    };

    /** Opens "+" of a day, picks an entry and, for Zuweisung and Vertretung, a child. */
    async function add(
      user: ReturnType<typeof userEvent.setup>,
      view: ReturnType<typeof within>,
      dayName: string,
      kind: string,
      child?: string,
    ) {
      await user.click(
        view.getByRole("button", {
          name: `Zuweisung, Vertretung oder Krankheit hinzufügen (${dayName})`,
        }),
      );
      await user.click(await screen.findByRole("button", { name: kind }));
      if (!child) return;
      await pick(user, await screen.findByRole("combobox"), child);
      await user.click(screen.getByRole("button", { name: "Weiter" }));
    }

    // A Zuweisung needs a Stundenplan (decided by the developer 2026-12-24):
    // the "+" says so for a child without one that day, before any placing,
    // with the way to the child's Stundenplan.
    it("says a Zuweisung needs a Stundenplan for a child without one that day, with a link to it", async () => {
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [
            toPlan("lena", "Lena Fischer", WHOLE),
            toPlan("tom", "Tom Berg", [], { lessons: [] }),
          ],
          withoutStundenplan: [{ id: "mia", name: "Mia Neu" }],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await add(user, desktop, "Montag", "Zuweisung", "Tom Berg");
      expect(
        await screen.findByText(/An diesem Tag hat Tom Berg/),
      ).toHaveTextContent(
        "An diesem Tag hat Tom Berg keinen Stundenplan. Eine Zuweisung braucht einen Stundenplan.",
      );
      expect(
        screen.getByRole("link", { name: "Stundenplan von Tom Berg" }),
      ).toHaveAttribute("href", "/admin/children?childId=tom&tab=calendar");
      expect(
        screen.queryByText(/Tippen Sie auf den Abschnitt/),
      ).not.toBeInTheDocument();
      expect(planning.getChildDayAction).not.toHaveBeenCalled();

      // A child without any Stundenplan is listed for a Zuweisung, last.
      await user.click(screen.getByRole("button", { name: "Zurück" }));
      await pick(user, await screen.findByRole("combobox"), "Mia Neu");
      await user.click(screen.getByRole("button", { name: "Weiter" }));
      expect(
        await screen.findByText(/Für Mia Neu gibt es noch keinen Stundenplan/),
      ).toHaveTextContent(
        "Für Mia Neu gibt es noch keinen Stundenplan. Eine Zuweisung braucht einen Stundenplan.",
      );
      expect(
        screen.getByRole("link", { name: "Stundenplan von Mia Neu" }),
      ).toHaveAttribute("href", "/admin/children?childId=mia&tab=calendar");
    });

    it("says so for a Vertretung where the child has no lessons that day, and doesn't list children without a Stundenplan", async () => {
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [toPlan("tom", "Tom Berg", [], { lessons: [] })],
          withoutStundenplan: [{ id: "mia", name: "Mia Neu" }],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await add(user, desktop, "Montag", "Vertretung");
      await user.click(await screen.findByRole("combobox"));
      expect(
        screen.queryByRole("option", { name: "Mia Neu" }),
      ).not.toBeInTheDocument();
      await user.click(await screen.findByRole("option", { name: "Tom Berg" }));
      await user.click(screen.getByRole("button", { name: "Weiter" }));
      expect(
        await screen.findByText(/An diesem Tag hat Tom Berg/),
      ).toHaveTextContent(
        "An diesem Tag hat Tom Berg keinen Stundenplan. Eine Vertretung übernimmt Zeit im Stundenplan.",
      );
      expect(planning.getChildDayAction).not.toHaveBeenCalled();
    });

    it("offers the four entries of the child calendar's “+”", async () => {
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);
      await user.click(
        desktop.getByRole("button", {
          name: "Zuweisung, Vertretung oder Krankheit hinzufügen (Montag)",
        }),
      );
      const menu = within(
        await screen.findByRole("group", { name: "Hinzufügen" }),
      );
      expect(menu.getAllByRole("button").map((b) => b.textContent)).toEqual([
        "Zuweisung",
        "Vertretung",
        "Schulbegleiter krank",
        "Kind krank",
      ]);
    });

    it("adds a Zuweisung by a tap on the child's Stundenplan, warns about two children at once, and loads the week again", async () => {
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(
        desktop.getByRole("button", {
          name: "Zuweisung, Vertretung oder Krankheit hinzufügen (Montag)",
        }),
      );
      await user.click(
        await screen.findByRole("button", { name: "Zuweisung" }),
      );
      await user.click(await screen.findByRole("button", { name: "Weiter" }));
      expect(screen.getByText("Bitte ein Kind wählen.")).toBeInTheDocument();
      await pick(user, screen.getByRole("combobox"), "Tom Berg");
      await user.click(screen.getByRole("button", { name: "Weiter" }));

      expect(await screen.findByRole("status")).toHaveTextContent(
        "Zuweisung für Anna Schmidt bei Tom Berg: Tippen Sie auf den Abschnitt im Stundenplan, für den sie gilt.",
      );
      expect(planning.getChildDayAction).toHaveBeenCalledWith("tom", MONDAY);
      await user.click(
        await desktop.findByRole("button", {
          name: "ohne Zuweisung, 08:00–12:00: hier eintragen",
        }),
      );
      const card = within(await screen.findByRole("dialog"));
      expect(
        card.getByText("Neue Zuweisung · Anna Schmidt"),
      ).toBeInTheDocument();
      expect(card.getByLabelText("Von")).toHaveValue("08:00");
      expect(card.getByRole("status")).toHaveTextContent(
        "Gleichzeitig bei Lena Fischer und Tom Berg: 08:00–12:00",
      );

      await user.click(card.getByRole("button", { name: "Anlegen" }));
      await waitFor(() =>
        expect(planning.changeAssignmentAction).toHaveBeenCalledWith(
          expect.objectContaining({
            childId: "tom",
            profileId: "sb-1",
            date: MONDAY,
            scope: "day",
            blocks: [{ startTime: "08:00", endTime: "12:00" }],
          }),
        ),
      );
      await waitFor(() =>
        expect(actions.getSchoolAssistantWeekAction).toHaveBeenCalledTimes(2),
      );
      expect(
        screen.queryByText(/Tippen Sie auf den Abschnitt/),
      ).not.toBeInTheDocument();
    });

    // The child's day as loaded has no block (its Stundenplan changed
    // since the list was loaded): a Zuweisung has nothing to attach to, so
    // the banner says so, with the link, and offers no "Zeit eingeben".
    it("says in the banner that the child has no Stundenplan that day when the day loads without a block", async () => {
      planning.getChildDayAction.mockResolvedValue({
        ok: true,
        data: childDay("lena", "Lena Fischer", { blocks: [] }),
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await add(user, desktop, "Montag", "Zuweisung", "Lena Fischer");
      await waitFor(() =>
        expect(screen.getByRole("status")).toHaveTextContent(
          "Zuweisung für Anna Schmidt: An diesem Tag hat Lena Fischer keinen Stundenplan.",
        ),
      );
      expect(
        screen.getByText("Eine Zuweisung braucht einen Stundenplan."),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Stundenplan von Lena Fischer" }),
      ).toHaveAttribute("href", "/admin/children?childId=lena&tab=calendar");
      expect(
        screen.queryByRole("button", { name: "Zeit eingeben" }),
      ).toBeNull();
    });

    // Lena is sick on Tuesday: nothing is planned, so nothing to tap; "Zeit
    // eingeben" opens the times, and "ja" for that day only would be
    // refused on save, so the form says so up front.
    it("offers “Zeit eingeben” on the child's sick day, saying its Stundenplan can't change that day", async () => {
      planning.getChildDayAction.mockResolvedValue({
        ok: true,
        data: childDay("lena", "Lena Fischer", {
          absent: true,
          blocks: [],
          hasPlan: false,
        }),
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await add(user, desktop, "Dienstag", "Zuweisung", "Lena Fischer");
      await user.click(
        await screen.findByRole("button", { name: "Zeit eingeben" }),
      );
      await user.click(screen.getByRole("checkbox", { name: /Ganzer Tag/ }));
      fireEvent.change(screen.getByLabelText("Von"), {
        target: { value: "07:00" },
      });

      expect(
        screen.getByText(
          "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar.",
        ),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("radio", { name: /^Ja, Stundenplan/ }),
      ).toBeNull();
    });

    it("opens their own Zuweisung when they tap their own section, and offers “ja” beyond the Stundenplan", async () => {
      planning.getChildDayAction.mockResolvedValue({
        ok: true,
        data: childDay("lena", "Lena Fischer", {
          assignments: [annaWith("lena")],
        }),
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await add(user, desktop, "Montag", "Zuweisung", "Lena Fischer");
      await user.click(
        await desktop.findByRole("button", {
          name: "Zuweisung Anna Schmidt 08:00–12:00: hier eintragen",
        }),
      );
      const card = within(await screen.findByRole("dialog"));
      expect(
        card.getByText("Zuweisung bearbeiten · Anna Schmidt"),
      ).toBeInTheDocument();
      await user.click(card.getByRole("checkbox", { name: /Ganzer Tag/ }));
      fireEvent.change(card.getByLabelText("Von"), {
        target: { value: "07:00" },
      });
      expect(
        card.getByRole("radio", { name: /^Ja, Stundenplan für diesen Tag/ }),
      ).toBeInTheDocument();
    });

    it("lists the children with lessons that day first, and none in the holidays", async () => {
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [
            toPlan("a", "Ohne Unterricht", [], { lessons: [] }),
            toPlan("b", "In Ferien", [], { holiday: true }),
            toPlan("c", "Mit Unterricht", []),
          ],
          withoutStundenplan: [],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await add(user, desktop, "Montag", "Zuweisung");
      await user.click(await screen.findByRole("combobox"));
      expect(
        (await screen.findAllByRole("option")).map((o) => o.textContent),
      ).toEqual(["Mit Unterricht", "Ohne Unterricht"]);
      expect(
        screen.getByText("Mit Stundenplan an diesem Tag"),
      ).toBeInTheDocument();
    });

    it("places a Vertretung by them on the absent person's section, and saves it", async () => {
      planning.getChildDayAction.mockResolvedValue({
        ok: true,
        data: childDay("tom", "Tom Berg", {
          assignments: [
            {
              id: "a-ben",
              profileId: "sb-2",
              userId: "user-ben",
              userName: "Ben Krause",
              weekday: 0,
              startTime: null,
              endTime: null,
              source: "plan",
            },
          ],
          sickUserIds: ["user-ben"],
        }),
      });
      const { user, container } = renderCalendar();
      const { mobile } = await views(container);
      await user.click(mobile.getByRole("button", { name: /^Mo/ }));

      await add(user, mobile, "Montag", "Vertretung", "Tom Berg");
      expect(await screen.findByRole("status")).toHaveTextContent(
        "Vertretung durch Anna Schmidt bei Tom Berg: Tippen Sie auf den Abschnitt der Person, die ausfällt.",
      );
      await user.click(
        await mobile.findByRole("button", {
          name: "Schulbegleiter krank: Ben Krause 08:00–12:00: hier eintragen",
        }),
      );
      expect(
        await screen.findByText(
          "Anna Schmidt vertritt Ben Krause · 08:00–12:00",
        ),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      await waitFor(() =>
        expect(planning.createVertretungAction).toHaveBeenCalledWith({
          childId: "tom",
          substituteProfileId: "sb-1",
          replacedProfileId: "sb-2",
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
        }),
      );
    });

    it("enters a Vertretung for them straight from their block, asking only who steps in", async () => {
      planning.getChildDayAction.mockResolvedValue({
        ok: true,
        data: childDay("lena", "Lena Fischer", {
          assignments: [annaWith("lena")],
        }),
      });
      const { user, container } = renderCalendar();
      const { mobile } = await views(container);
      await user.click(mobile.getByRole("button", { name: /^Mo/ }));

      await user.click(
        mobile.getByRole("button", { name: "Vertretung eintragen" }),
      );
      expect(
        await mobile.findByText(
          (_, el) =>
            el?.tagName === "P" &&
            el.textContent === "Anna Schmidt · 08:00–12:00",
        ),
      ).toBeInTheDocument();
      await pick(user, mobile.getByRole("combobox"), "Ben Krause");
      await user.click(mobile.getByRole("button", { name: "Anlegen" }));

      await waitFor(() =>
        expect(planning.createVertretungAction).toHaveBeenCalledWith({
          childId: "lena",
          substituteProfileId: "sb-2",
          replacedProfileId: "sb-1",
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
        }),
      );
    });

    it("enters their own sick day for the date, without asking who", async () => {
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);
      await add(user, desktop, "Montag", "Schulbegleiter krank");

      expect(screen.queryByRole("combobox")).toBeNull();
      await user.click(await screen.findByRole("button", { name: "Anlegen" }));
      await waitFor(() =>
        expect(planning.createSickDayAsAdminAction).toHaveBeenCalledWith({
          profileId: "sb-1",
          date: MONDAY,
          note: null,
        }),
      );
    });

    it("asks which child is sick, and saves the child's sick day", async () => {
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);
      await add(user, desktop, "Montag", "Kind krank");

      await pick(user, await screen.findByRole("combobox"), "Tom Berg");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));
      await waitFor(() =>
        expect(planning.saveAbsenceAction).toHaveBeenCalledWith(
          expect.objectContaining({ childId: "tom", date: MONDAY }),
        ),
      );
    });

    it("removes one of two windows and keeps the other, from the date on", async () => {
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [
            toPlan("lena", "Lena Fischer", [
              { start: "08:00", end: "12:00" },
              { start: "13:00", end: "14:00" },
            ]),
          ],
          withoutStundenplan: [],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(desktop.getByText("08:00–12:30"));
      await user.click(
        await screen.findByRole("button", { name: "Bearbeiten" }),
      );
      await screen.findByText("Zuweisung bearbeiten · Lena Fischer");
      await user.click(screen.getByRole("radio", { name: /Ab diesem Datum/ }));
      await user.click(screen.getByRole("button", { name: "Entfernen" }));

      await waitFor(() =>
        expect(planning.changeAssignmentAction).toHaveBeenCalledWith(
          expect.objectContaining({
            childId: "lena",
            scope: "from",
            blocks: [{ startTime: "13:00", endTime: "14:00" }],
          }),
        ),
      );
    });

    it("changes two windows shown as one time together", async () => {
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [
            toPlan("lena", "Lena Fischer", [
              { start: "08:00", end: "10:00" },
              { start: "10:00", end: "12:00" },
            ]),
          ],
          withoutStundenplan: [],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(desktop.getByText("08:00–12:30"));
      await user.click(
        await screen.findByRole("button", { name: "Bearbeiten" }),
      );
      await screen.findByText("Zuweisung bearbeiten · Lena Fischer");
      expect(screen.getByDisplayValue("08:00")).toBeInTheDocument();
      expect(screen.getByDisplayValue("12:00")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Entfernen" }));

      await waitFor(() =>
        expect(planning.changeAssignmentAction).toHaveBeenCalledWith(
          expect.objectContaining({ childId: "lena", blocks: [] }),
        ),
      );
    });

    it("closes the form on the phone when another day is picked", async () => {
      actions.getSchoolAssistantWeekAction.mockImplementation(
        async (_profileId, weekStart) => {
          const data = weekOf(weekStart);
          return {
            ok: true,
            // Lena on Tuesday too, from the same time on.
            data: {
              ...data,
              children: data.children.map((c) => ({ ...c, absenceDates: [] })),
            },
          };
        },
      );
      const { user, container } = renderCalendar();
      const { mobile } = await views(container);

      await user.click(mobile.getByRole("button", { name: /^Mo/ }));
      await user.click(mobile.getByRole("button", { name: "Bearbeiten" }));
      await mobile.findByText("Zuweisung bearbeiten · Lena Fischer");
      await user.click(mobile.getByRole("button", { name: /^Di/ }));

      expect(
        mobile.queryByText("Zuweisung bearbeiten · Lena Fischer"),
      ).toBeNull();
      expect(
        mobile.getByRole("button", { name: "Bearbeiten" }),
      ).toBeInTheDocument();
    });

    it("offers no change of a Vertretung", async () => {
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(desktop.getByText("09:00–13:00"));

      const details = within(await screen.findByRole("dialog"));
      expect(details.getByRole("link")).toBeInTheDocument();
      expect(details.queryByRole("button")).not.toBeInTheDocument();
    });

    it("says when the Zuweisung is gone, or the children can't be loaded", async () => {
      planning.getPlanningChildrenAction.mockResolvedValueOnce({
        ok: true,
        data: { children: [], withoutStundenplan: [], later: [] },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);
      await user.click(desktop.getByText("08:00–12:30"));
      await user.click(
        await screen.findByRole("button", { name: "Bearbeiten" }),
      );
      expect(
        await screen.findByText(/wurde inzwischen geändert/),
      ).toBeInTheDocument();

      await user.keyboard("{Escape}");
      planning.getPlanningChildrenAction.mockResolvedValueOnce({
        ok: false,
        error: "Nicht erreichbar.",
      });
      await add(user, desktop, "Montag", "Zuweisung");
      expect(await screen.findByText("Nicht erreichbar.")).toBeInTheDocument();
    });
  });

  describe("the weekly schedule", () => {
    async function openDialog() {
      const { user, container } = renderCalendar();
      await views(container);
      await user.click(
        screen.getByRole("button", { name: "Wöchentliche Zuweisungen" }),
      );
      const dialog = within(
        await screen.findByRole("dialog", { name: "Wöchentliche Zuweisungen" }),
      );
      const monday = within(
        await dialog.findByRole("region", { name: "Montag" }),
      );
      return { user, dialog, monday };
    }
    const save = (dialog: ReturnType<typeof within>) =>
      dialog.getByRole("button", { name: "Speichern" });

    it("saves only what changed, for several children at once", async () => {
      const { user, dialog, monday } = await openDialog();
      expect(planning.getPlanningChildrenAction).toHaveBeenLastCalledWith(
        "sb-1",
        "2026-11-18",
      );
      const tuesday = within(dialog.getByRole("region", { name: "Dienstag" }));
      expect(tuesday.getByRole("button", { name: "Kind" })).toBeDisabled();

      await user.click(monday.getByRole("button", { name: "Kind" }));
      await user.click(save(dialog));
      expect(dialog.getByRole("alert")).toHaveTextContent(
        "Bitte in jeder Zeile ein Kind wählen.",
      );

      await user.click(monday.getAllByRole("combobox")[1]);
      await user.click(await screen.findByRole("option", { name: "Tom Berg" }));
      expect(monday.getByRole("status")).toHaveTextContent(
        "Gleichzeitig bei Lena Fischer und Tom Berg: 08:00–12:00",
      );
      // Lena is untouched: what is planned for her later stays.
      expect(dialog.queryByText(/Ersetzt bereits/)).not.toBeInTheDocument();

      await user.click(save(dialog));
      await waitFor(() =>
        expect(
          planning.saveSchoolAssistantWeeklyPlanAction,
        ).toHaveBeenCalledWith({
          confirmed: undefined,
          profileId: "sb-1",
          validFrom: "2026-11-18",
          changes: [
            {
              childId: "tom",
              weekday: 0,
              blocks: [{ startTime: null, endTime: null }],
            },
          ],
        }),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Wöchentliche Zuweisungen" }),
        ).not.toBeInTheDocument(),
      );
      expect(actions.getSchoolAssistantWeekAction).toHaveBeenCalledTimes(2);
    });

    it("names later changes it replaces, and removes with no windows", async () => {
      const { user, dialog, monday } = await openDialog();

      await user.click(
        monday.getByRole("button", { name: "Montag: Einsatz entfernen" }),
      );
      expect(dialog.getByText(/Ersetzt bereits/)).toHaveTextContent(
        "07.12.2026",
      );
      await user.click(save(dialog));

      await waitFor(() =>
        expect(
          planning.saveSchoolAssistantWeeklyPlanAction,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            changes: [{ childId: "lena", weekday: 0, blocks: [] }],
          }),
        ),
      );
    });

    it("saves times instead of the whole day, and stays open on a refusal", async () => {
      planning.saveSchoolAssistantWeeklyPlanAction.mockResolvedValue({
        ok: false,
        error: "Lena Fischer, Montag: Die Zeit passt nicht.",
      });
      const { user, dialog, monday } = await openDialog();

      await user.click(monday.getByRole("checkbox", { name: "Ganzer Tag" }));
      expect(monday.getByLabelText("Montag Beginn")).toHaveValue("08:00");
      expect(monday.getByLabelText("Montag Ende")).toHaveValue("12:00");
      fireEvent.change(monday.getByLabelText("Montag Beginn"), {
        target: { value: "09:00" },
      });
      fireEvent.change(monday.getByLabelText("Montag Ende"), {
        target: { value: "11:00" },
      });
      await user.click(save(dialog));

      expect(await dialog.findByRole("alert")).toHaveTextContent(
        "Lena Fischer, Montag: Die Zeit passt nicht.",
      );
      expect(planning.saveSchoolAssistantWeeklyPlanAction).toHaveBeenCalledWith(
        expect.objectContaining({
          changes: [
            {
              childId: "lena",
              weekday: 0,
              blocks: [{ startTime: "09:00", endTime: "11:00" }],
            },
          ],
        }),
      );
    });

    // A Zuweisung needs a Stundenplan (decided by the developer 2026-12-24):
    // a weekday the child has no lessons on says so on its row, and a window
    // added there is refused before it is sent.
    it("says “kein Stundenplan an diesem Wochentag” on such a row, and refuses a window added there before saving", async () => {
      const lena = toPlan("lena", "Lena Fischer", WHOLE);
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [
            {
              ...lena,
              // Wednesday: a Zuweisung from before, no lessons any more.
              week: lena.week.map((d, wd) =>
                wd === 2 ? { lessons: [], windows: WHOLE } : d,
              ),
            },
          ],
          withoutStundenplan: [],
          later: [],
        },
      });
      const { user, dialog } = await openDialog();
      const wednesday = within(
        dialog.getByRole("region", { name: "Mittwoch" }),
      );
      expect(
        wednesday.getByText(/kein Stundenplan an diesem Wochentag/),
      ).toHaveTextContent(
        "Lena Fischer: kein Stundenplan an diesem Wochentag. Eine Zuweisung braucht einen Stundenplan.",
      );
      expect(
        within(dialog.getByRole("region", { name: "Dienstag" })).getByText(
          "Kein Stundenplan an diesem Wochentag: Kein Kind hat dann Unterricht.",
        ),
      ).toBeInTheDocument();

      await user.click(wednesday.getByRole("checkbox", { name: "Ganzer Tag" }));
      await user.click(save(dialog));
      expect(dialog.getByRole("alert")).toHaveTextContent(
        "Lena Fischer, Mittwoch: Kein Stundenplan an diesem Wochentag. Eine Zuweisung braucht einen Stundenplan.",
      );
      // No "Stundenplan mit ändern?" for it: a Stundenplan comes first.
      expect(wednesday.queryByRole("radio")).toBeNull();
      expect(
        planning.saveSchoolAssistantWeeklyPlanAction,
      ).not.toHaveBeenCalled();

      // Removing it is saved.
      await user.click(
        wednesday.getByRole("button", { name: "Mittwoch: Einsatz entfernen" }),
      );
      await user.click(save(dialog));
      await waitFor(() =>
        expect(
          planning.saveSchoolAssistantWeeklyPlanAction,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            changes: [{ childId: "lena", weekday: 2, blocks: [] }],
          }),
        ),
      );
    });

    describe("a time beyond the child's Stundenplan", () => {
      const QUESTION =
        "Der Stundenplan von Lena Fischer montags ab 18.11.2026: 08:00–12:00. Die Zuweisung reicht darüber hinaus (07:00–08:00 Uhr).";

      async function enterEarly() {
        const opened = await openDialog();
        const { user, monday } = opened;
        await user.click(monday.getByRole("checkbox", { name: "Ganzer Tag" }));
        fireEvent.change(monday.getByLabelText("Montag Beginn"), {
          target: { value: "07:00" },
        });
        fireEvent.change(monday.getByLabelText("Montag Ende"), {
          target: { value: "11:00" },
        });
        return opened;
      }

      it("asks whether the Stundenplan changes too, and saves nothing until answered", async () => {
        const { user, dialog, monday } = await enterEarly();

        expect(monday.getByText(QUESTION)).toBeInTheDocument();
        expect(dialog.queryByText(/^Stundenplan:/)).toBeNull();
        await user.click(save(dialog));

        expect(dialog.getByRole("alert")).toHaveTextContent(
          "Lena Fischer, Montag: Bitte wählen, ob der Stundenplan mit geändert wird.",
        );
        expect(
          planning.saveSchoolAssistantWeeklyPlanAction,
        ).not.toHaveBeenCalled();
      });

      it("saves the weekly Stundenplan with it once the admin says yes", async () => {
        const { user, dialog, monday } = await enterEarly();

        await user.click(
          monday.getByRole("radio", {
            name: "Ja, Stundenplan ab 18.11.2026 auch auf 07:00–12:00 ändern",
          }),
        );
        await user.click(save(dialog));

        await waitFor(() =>
          expect(
            planning.saveSchoolAssistantWeeklyPlanAction,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              changes: [
                {
                  childId: "lena",
                  weekday: 0,
                  blocks: [{ startTime: "07:00", endTime: "11:00" }],
                  extendSchedule: true,
                },
              ],
            }),
          ),
        );
        expect(toast.success).toHaveBeenCalledWith(
          "Wöchentliche Zuweisungen gespeichert.",
          {
            description:
              "Gilt ab 18.11.2026 für alle Wochen. Der Stundenplan wurde mit geändert.",
          },
        );
      });

      // Review of the calendar feedback: "ja" here deleted later Stundenplan
      // versions of the weekday without a word, unlike the child calendar's
      // form. It names them now, before saving (replace, decided by the
      // developer 2026-12-24).
      it("names the later Stundenplan changes “ja” replaces, as the child calendar does", async () => {
        planning.listPlanVersionsFromAction.mockResolvedValue({
          ok: true,
          data: [
            { weekday: 0, validFrom: "2026-11-18" },
            { weekday: 0, validFrom: "2027-02-01" },
            { weekday: 1, validFrom: "2027-01-12" },
          ],
        });
        const { user, monday } = await enterEarly();
        expect(monday.queryByText(/Ersetzt auch/)).toBeNull();

        await user.click(
          monday.getByRole("radio", {
            name: "Ja, Stundenplan ab 18.11.2026 auch auf 07:00–12:00 ändern",
          }),
        );

        expect(
          await monday.findByText(
            "Ersetzt auch die geplante Stundenplan-Änderung ab 01.02.2027.",
          ),
        ).toBeInTheDocument();
        expect(planning.listPlanVersionsFromAction).toHaveBeenCalledWith(
          "lena",
          "2026-11-18",
        );
      });

      // Review of the calendar feedback: a "ja" given for one "Gültig ab"
      // stayed when the date changed, so it extended the Stundenplan from a
      // date the admin never answered for.
      it("forgets the answer when „Gültig ab“ changes, and asks again", async () => {
        const { user, dialog, monday } = await enterEarly();
        await user.click(
          monday.getByRole("radio", {
            name: "Ja, Stundenplan ab 18.11.2026 auch auf 07:00–12:00 ändern",
          }),
        );

        fireEvent.change(dialog.getByLabelText("Gültig ab"), {
          target: { value: "2026-11-25" },
        });
        const yes = await monday.findByRole("radio", {
          name: "Ja, Stundenplan ab 25.11.2026 auch auf 07:00–12:00 ändern",
        });
        expect(yes).not.toBeChecked();
        await user.click(save(dialog));

        expect(dialog.getByRole("alert")).toHaveTextContent(
          "Lena Fischer, Montag: Bitte wählen, ob der Stundenplan mit geändert wird.",
        );
        expect(
          planning.saveSchoolAssistantWeeklyPlanAction,
        ).not.toHaveBeenCalled();
      });

      it("keeps the time within the Stundenplan when the admin says no", async () => {
        const { user, dialog, monday } = await enterEarly();

        await user.click(
          monday.getByRole("radio", {
            name: "Nein, nur innerhalb des Stundenplans zuweisen: 08:00–11:00",
          }),
        );
        await user.click(save(dialog));

        await waitFor(() =>
          expect(
            planning.saveSchoolAssistantWeeklyPlanAction,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              changes: [
                {
                  childId: "lena",
                  weekday: 0,
                  blocks: [{ startTime: "08:00", endTime: "11:00" }],
                },
              ],
            }),
          ),
        );
      });

      it("saves nothing when no time stays within the Stundenplan", async () => {
        const { user, dialog, monday } = await openDialog();
        await user.click(monday.getByRole("checkbox", { name: "Ganzer Tag" }));
        fireEvent.change(monday.getByLabelText("Montag Beginn"), {
          target: { value: "13:00" },
        });
        fireEvent.change(monday.getByLabelText("Montag Ende"), {
          target: { value: "14:00" },
        });
        await user.click(
          monday.getByRole("radio", {
            name: "Nein – dann bleibt keine Zeit zum Zuweisen",
          }),
        );
        await user.click(save(dialog));

        expect(dialog.getByRole("alert")).toHaveTextContent(
          "Lena Fischer, Montag: Innerhalb des Stundenplans bleibt keine Zeit. Bitte die Zeit ändern.",
        );
        expect(
          planning.saveSchoolAssistantWeeklyPlanAction,
        ).not.toHaveBeenCalled();
      });
    });

    it("sends nothing when nothing changed, and shows the weekend on request", async () => {
      const { user, dialog } = await openDialog();
      expect(
        dialog.queryByRole("region", { name: "Samstag" }),
      ).not.toBeInTheDocument();
      await user.click(
        dialog.getByRole("button", { name: "Samstag und Sonntag anzeigen" }),
      );
      expect(
        dialog.getByRole("region", { name: "Samstag" }),
      ).toBeInTheDocument();

      await user.click(save(dialog));

      expect(
        planning.saveSchoolAssistantWeeklyPlanAction,
      ).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("dialog", { name: "Wöchentliche Zuweisungen" }),
      ).not.toBeInTheDocument();
    });
  });
});
