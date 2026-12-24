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

/**
 * A day planned with a child, by Zuweisung or as a Vertretung; the child's
 * Stundenplan is that time.
 */
const day = (date: string, start: string, end: string, vertretung = false) => ({
  date,
  planned: [{ start, end, vertretung }],
  replaced: false,
  timeUnknown: false,
  lessons: [{ start, end }],
  regular: [] as { start: string; end: string }[],
  partlyOutside:
    [] as SerializedSchoolAssistantWeek["children"][number]["days"][number]["partlyOutside"],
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
      later: [{ childId: "lena", weekday: 0, validFrom: "2026-12-07" }],
    },
  });
  planning.changeAssignmentAction.mockResolvedValue({
    ok: true,
    data: { success: true, scheduleExtended: false },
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

    expect(await screen.findByText("16.11. – 22.11.")).toBeInTheDocument();
    expect(actions.getSchoolAssistantWeekAction).toHaveBeenLastCalledWith(
      "sb-1",
      MONDAY,
    );

    await user.click(screen.getByRole("button", { name: "Nächste Woche" }));
    expect(screen.getByText("23.11. – 29.11.")).toBeInTheDocument();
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
    expect(screen.getByText("16.11. – 22.11.")).toBeInTheDocument();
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
    // Lena's Stundenplan shows faint behind her blocks.
    expect(
      desktop.getAllByTitle("Stundenplan Lena Fischer 08:00–12:00"),
    ).toHaveLength(1);
    // Over: Monday 0:30, Thursday 1:00. Neither block nor day head says so.
    expect(screen.getByText("Diese Woche:").parentElement).toHaveTextContent(
      "+1:30",
    );
    expect(desktop.queryByText(/^[+−]\d/)).not.toBeInTheDocument();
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
                    partlyOutside: [],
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
    expect(totals).toHaveTextContent("Geplant 4:00 h· Erfasst 5:30 h· +1:30");
    expect(totals).not.toHaveTextContent("−");

    const monday = desktop.getByRole("button", {
      name: "Zuweisung Lena Fischer 08:00–12:00",
    });
    expect(monday.querySelector(".bg-violet-500\\/35")).not.toBeNull();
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

  // Review of the calendar feedback: a Stundenplan shortened later cut a
  // Zuweisung without a mark (decided by the developer 2026-12-24: mark it).
  it("marks a Zuweisung partly outside the Stundenplan, on the desktop and on the phone, and opens „Zuweisung bearbeiten“ from it", async () => {
    actions.getSchoolAssistantWeekAction.mockImplementation(
      async (_profileId, weekStart) => {
        const week = weekOf(weekStart);
        const [lena, tom] = week.children;
        return {
          ok: true,
          data: {
            ...week,
            children: [
              lena,
              {
                ...tom,
                days: [
                  {
                    ...day("2026-11-18", "09:00", "12:00"),
                    partlyOutside: [
                      {
                        window: { start: "09:00", end: "13:00" },
                        outside: [{ start: "12:00", end: "13:00" }],
                      },
                    ],
                  },
                ],
              },
            ],
            entries: [],
          },
        };
      },
    );
    // Tom's Zuweisung 09–13; his Stundenplan was shortened to 09–12.
    planning.getPlanningChildrenAction.mockResolvedValue({
      ok: true,
      data: {
        children: [
          toPlan("tom", "Tom Berg", [{ start: "09:00", end: "13:00" }], {
            lessons: [{ start: "09:00", end: "12:00" }],
          }),
        ],
        later: [],
      },
    });
    const { user, container } = renderCalendar();
    const { desktop, mobile } = await views(container);

    const label =
      "Zuweisung Tom Berg 09:00–12:00, teilweise außerhalb des Stundenplans";
    const block = desktop.getByRole("button", { name: label });
    expect(block).toHaveAttribute("title", label);
    expect(block).toHaveTextContent("!Tom Berg");
    expect(
      desktop.getByRole("button", {
        name: "Zuweisung Lena Fischer 08:00–12:00",
      }),
    ).not.toHaveTextContent("!");

    // Wednesday is the day the phone opens on: the details are in the list.
    const line = "Teilweise außerhalb des Stundenplans:";
    expect(mobile.getByText(line).parentElement).toHaveTextContent(
      "Teilweise außerhalb des Stundenplans: Zuweisung 09:00–13:00 Uhr – nicht geplant: 12:00–13:00 Uhr",
    );

    // The block opens „Zuweisung bearbeiten“ directly, with the line.
    await user.click(block);
    const details = within(await screen.findByRole("dialog"));
    expect(details.getByText(line)).toBeInTheDocument();
    expect(
      await details.findByText("Zuweisung bearbeiten · Tom Berg"),
    ).toBeInTheDocument();
    // The form offers to fix it: the time beyond the Stundenplan.
    expect(details.getByLabelText("Von")).toHaveValue("09:00");
    expect(details.getByLabelText("Bis")).toHaveValue("13:00");
    // And on the phone from its button.
    await user.keyboard("{Escape}");
    await user.click(
      mobile.getByRole("button", { name: "Zuweisung bearbeiten" }),
    );
    expect(
      await mobile.findByText("Zuweisung bearbeiten · Tom Berg"),
    ).toBeInTheDocument();
    expect(mobile.getByText(line)).toBeInTheDocument();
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
      name: "Vertretung Tom Berg 09:00–13:00",
    });
    expect(wednesday).toHaveClass("text-muted-foreground");
    expect(wednesday.querySelector(".bg-stone-400\\/50")).not.toBeNull();
    const monday = desktop.getByRole("button", {
      name: "Zuweisung Lena Fischer 08:00–12:30",
    });
    expect(monday).not.toHaveClass("text-muted-foreground");
    expect(monday.querySelector(".bg-stone-400\\/50")).toBeNull();

    // Wednesday is the day the phone opens on.
    expect(mobile.getByRole("listitem")).toHaveClass("text-muted-foreground");
    expect(
      mobile.getByRole("listitem").querySelector(".bg-stone-400\\/50"),
    ).not.toBeNull();
  });

  it("opens „Zuweisung bearbeiten“ from an Einsatz, with its entries and a link to the child's calendar", async () => {
    const { user, container } = renderCalendar();
    const { desktop } = await views(container);

    await user.click(
      desktop.getByRole("button", {
        name: "Zuweisung Lena Fischer 08:00–12:30",
      }),
    );

    const dialog = within(await screen.findByRole("dialog"));
    expect(
      await dialog.findByText("Zuweisung bearbeiten · Lena Fischer"),
    ).toBeInTheDocument();
    expect(dialog.getByText(/Ausflug/)).toBeInTheDocument();
    expect(
      dialog.getByRole("button", { name: "Eintrag 08:00–12:30 löschen" }),
    ).toBeInTheDocument();
    expect(
      dialog.getByRole("link", { name: /Kalender des Kindes öffnen/ }),
    ).toHaveAttribute("href", "/admin/children?childId=lena&tab=calendar");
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
          name: "Zuweisung Lena Fischer 08:00–12:30",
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
                      lessons: [{ start: "08:00", end: "12:00" }],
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
        data: { children: [], later: [] },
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
    expect(mobile.getByText("Mittwoch")).toBeInTheDocument();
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

    it("adds a Zuweisung, warns about two children at once, and loads the week again", async () => {
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(
        desktop.getByRole("button", { name: "Zuweisung hinzufügen (Montag)" }),
      );
      const form = within(await screen.findByRole("dialog"));
      await user.click(await form.findByRole("button", { name: "Anlegen" }));
      expect(form.getByText("Bitte ein Kind wählen.")).toBeInTheDocument();
      expect(form.queryByRole("status")).not.toBeInTheDocument();

      await pick(user, form.getByRole("combobox"), "Tom Berg");
      expect(form.getByRole("status")).toHaveTextContent(
        "Gleichzeitig bei Lena Fischer und Tom Berg: 08:00–12:00",
      );

      await user.click(form.getByRole("button", { name: "Anlegen" }));
      await waitFor(() =>
        expect(planning.changeAssignmentAction).toHaveBeenCalledWith({
          confirmed: undefined,
          childId: "tom",
          profileId: "sb-1",
          date: MONDAY,
          scope: "day",
          blocks: [{ startTime: null, endTime: null }],
        }),
      );
      await waitFor(() =>
        expect(actions.getSchoolAssistantWeekAction).toHaveBeenCalledTimes(2),
      );
    });

    // Lena is sick on Tuesday (absenceDates): "ja" for that day only would
    // be refused on save, so the form says so up front.
    it("says up front on the child's sick day that its Stundenplan can't change that day", async () => {
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(
        desktop.getByRole("button", {
          name: "Zuweisung hinzufügen (Dienstag)",
        }),
      );
      const form = within(await screen.findByRole("dialog"));
      await pick(user, await form.findByRole("combobox"), "Lena Fischer");
      await user.click(form.getByRole("checkbox", { name: /Ganzer Tag/ }));
      fireEvent.change(form.getByLabelText("Von"), {
        target: { value: "07:00" },
      });

      expect(
        form.getByText(
          "Kind krank – an diesem Tag kann der Stundenplan nicht geändert werden.",
        ),
      ).toBeInTheDocument();
      expect(
        form.queryByRole("radio", { name: /^Ja, Stundenplan/ }),
      ).toBeNull();
    });

    it("offers “ja” for a child who is not sick that day", async () => {
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(
        desktop.getByRole("button", { name: "Zuweisung hinzufügen (Montag)" }),
      );
      const form = within(await screen.findByRole("dialog"));
      await pick(user, await form.findByRole("combobox"), "Lena Fischer");
      await user.click(form.getByRole("checkbox", { name: /Ganzer Tag/ }));
      fireEvent.change(form.getByLabelText("Von"), {
        target: { value: "07:00" },
      });

      expect(
        form.getByRole("radio", { name: /^Ja, Stundenplan für diesen Tag/ }),
      ).toBeInTheDocument();
      expect(form.queryByText(/Kind krank – an diesem Tag/)).toBeNull();
    });

    it("suggests the child's lessons as times", async () => {
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [
            toPlan("tom", "Tom Berg", [], {
              lessons: [
                { start: "09:30", end: "11:00" },
                { start: "11:15", end: "14:00" },
              ],
            }),
          ],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);
      await user.click(
        desktop.getByRole("button", { name: "Zuweisung hinzufügen (Montag)" }),
      );
      const form = within(await screen.findByRole("dialog"));
      await pick(user, await form.findByRole("combobox"), "Tom Berg");

      await user.click(form.getByRole("checkbox", { name: /Ganzer Tag/ }));

      expect(form.getByLabelText("Von")).toHaveValue("09:30");
      expect(form.getByLabelText("Bis")).toHaveValue("14:00");
    });

    it("offers only children with lessons that day", async () => {
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [
            toPlan("a", "Ohne Unterricht", [], { lessons: [] }),
            toPlan("b", "In Ferien", [], { holiday: true }),
          ],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(
        desktop.getByRole("button", { name: "Zuweisung hinzufügen (Montag)" }),
      );

      expect(
        await screen.findByText("Kein Kind mit Stundenplan an diesem Tag."),
      ).toBeInTheDocument();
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
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(desktop.getByText("08:00–12:30"));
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
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);

      await user.click(desktop.getByText("08:00–12:30"));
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
      await user.click(
        mobile.getByRole("button", { name: "Zuweisung bearbeiten" }),
      );
      await mobile.findByText("Zuweisung bearbeiten · Lena Fischer");
      await user.click(mobile.getByRole("button", { name: /^Di/ }));

      expect(
        mobile.queryByText("Zuweisung bearbeiten · Lena Fischer"),
      ).toBeNull();
      expect(
        mobile.getByRole("button", { name: "Zuweisung bearbeiten" }),
      ).toBeInTheDocument();
    });

    it("goes back to the weekly schedule on a day without the child", async () => {
      planning.getPlanningChildrenAction.mockResolvedValue({
        ok: true,
        data: {
          children: [toPlan("lena", "Lena Fischer", [], { changed: true })],
          later: [],
        },
      });
      const { user, container } = renderCalendar();
      const { mobile } = await views(container);

      await user.click(
        mobile.getByRole("button", {
          name: "Zuweisung hinzufügen (Mittwoch)",
        }),
      );
      const form = within(await screen.findByRole("dialog"));
      await pick(user, await form.findByRole("combobox"), "Lena Fischer");
      await user.click(
        form.getByRole("button", { name: "Wieder den Wochenplan verwenden" }),
      );

      await waitFor(() =>
        expect(planning.resetAssignmentDayAction).toHaveBeenCalledWith(
          "lena",
          "sb-1",
          "2026-11-18",
          undefined,
        ),
      );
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
        data: { children: [], later: [] },
      });
      const { user, container } = renderCalendar();
      const { desktop } = await views(container);
      await user.click(desktop.getByText("08:00–12:30"));
      expect(
        await screen.findByText(/wurde inzwischen geändert/),
      ).toBeInTheDocument();

      await user.keyboard("{Escape}");
      planning.getPlanningChildrenAction.mockResolvedValueOnce({
        ok: false,
        error: "Nicht erreichbar.",
      });
      await user.click(
        desktop.getByRole("button", { name: "Zuweisung hinzufügen (Montag)" }),
      );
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
