import { render, screen, waitFor, within } from "@testing-library/react";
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
import type { SerializedSchoolAssistantWeek } from "../../serialize";

// The read-only calendar of one Schulbegleiter in the admin's
// Schulbegleiter detail (Kalender tab). It loads a week through the action,
// shows it as a week grid (desktop) and a day list (phone), and links each
// Einsatz to the child's calendar, where it is changed.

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
        note: "Ausflug",
      },
      {
        id: "thursday",
        childId: "tom",
        date: "2026-11-19",
        startTime: "14:00",
        endTime: "15:00",
        signed: false,
        note: null,
      },
    ],
    sickDates: [],
  };
}

function renderCalendar() {
  const user = userEvent.setup();
  const { container } = render(<SchoolAssistantCalendar profileId="sb-1" />);
  return { user, container };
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

  it("shows each Einsatz with its child, school and recorded overtime, and the reasons in the day heads", async () => {
    const { container } = renderCalendar();
    const { desktop } = await views(container);

    // Monday: planned 08–12, recorded to 12:30 — one box, half an hour over.
    const monday = desktop.getByText("08:00–12:30").closest("button")!;
    expect(monday).toHaveTextContent("+0:30");
    expect(monday).toHaveTextContent("Lena Fischer");
    expect(desktop.getAllByText("Grundschule Nord").length).toBeGreaterThan(0);
    // Wednesday: Tom by Vertretung.
    expect(desktop.getByText("09:00–13:00")).toBeInTheDocument();
    // Thursday: recorded without a Stundenplan.
    expect(desktop.getByText("14:00–15:00")).toBeInTheDocument();
    // Tuesday: Lena is sick; Friday: holiday.
    expect(desktop.getByText("Lena Fischer krank")).toBeInTheDocument();
    expect(desktop.getByText("Ferien · Lena Fischer")).toBeInTheDocument();
    // The week's totals.
    expect(screen.getByText("Diese Woche:")).toBeInTheDocument();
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

    const wednesday = desktop.getByRole("button", { name: /09:00–13:00/ });
    expect(wednesday).toHaveClass("text-muted-foreground");
    expect(wednesday.querySelector(".bg-gray-400\\/40")).not.toBeNull();
    const monday = desktop.getByRole("button", { name: /08:00–12:30/ });
    expect(monday).not.toHaveClass("text-muted-foreground");
    expect(monday.querySelector(".bg-gray-400\\/40")).toBeNull();

    // Wednesday is the day the phone opens on.
    expect(mobile.getByRole("listitem")).toHaveClass("text-muted-foreground");
    expect(
      mobile.getByRole("listitem").querySelector(".bg-gray-400\\/40"),
    ).not.toBeNull();
  });

  it("opens the details of an Einsatz with a link to the child's calendar", async () => {
    const { user, container } = renderCalendar();
    const { desktop } = await views(container);

    await user.click(desktop.getByText("08:00–12:30"));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Geplant:")).toBeInTheDocument();
    expect(within(dialog).getByText("08:00–12:00")).toBeInTheDocument();
    expect(within(dialog).getByText(/Ausflug/)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("link", {
        name: /Im Kalender des Kindes ändern/,
      }),
    ).toHaveAttribute("href", "/admin/children?childId=lena&tab=calendar");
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
});
