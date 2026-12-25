import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ComponentProps } from "react";
import type { Event } from "@/generated/prisma";
import { parseIsoDate, todayIsoBerlin } from "@/lib/dates";
import { loadedRange } from "../loaded-range";
import type { ChildAbsenceItem } from "./timesheet-shell";
import { SchoolAssistantApp } from "./timesheet-shell";
import { drawSignature } from "../../../../tests/setup-dom";
import {
  answer,
  findQuestion,
  questionText,
} from "../../../../tests/confirm-dialog";

/** The first day the page loads for `today` (YYYY-MM-DD), as the page does. */
function loadedFromFor(today: string) {
  return loadedRange(parseIsoDate(today)).start.toISOString().slice(0, 10);
}

// The Server Actions the time recording calls. Most tests never save, so they
// only need to exist; the tests of "Ablehnen" (#414) check what is called.
const entries = vi.hoisted(() => ({
  confirm: vi.fn(),
  delete: vi.fn(),
  rejectCorrection: vi.fn(),
  getOwnChildrenInWeekOf: vi.fn(),
}));
vi.mock("../actions", () => ({
  confirmWorkEventsAction: entries.confirm,
  createEventAction: vi.fn(),
  createIndirectEventByNameAction: vi.fn(),
  createPoolWorkEventAction: vi.fn(),
  deleteEventAction: entries.delete,
  getOwnChildrenInWeekOfAction: entries.getOwnChildrenInWeekOf,
  rejectCorrectionAction: entries.rejectCorrection,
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
}));
// Sign-out in the sidebar and the settings; not used here.
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));
const routerRefresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({
    push: vi.fn(),
    refresh: routerRefresh,
    replace: vi.fn(),
  }),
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

/**
 * The time recording as the page renders it at `now` (UTC). `serverToday` is
 * the date the server passes; it is the Berlin date at `now` unless a test
 * gives the server a different clock than the device.
 */
function app(
  now: string,
  childAbsences: ChildAbsenceItem[] = [],
  serverToday = todayIsoBerlin(new Date(now)),
) {
  return (
    <SchoolAssistantApp
      today={serverToday}
      loadedFrom={loadedFromFor(serverToday)}
      loadedUntil="2099-12-31"
      currentUser={{
        id: USER_ID,
        name: "Testperson Eins",
        email: "sb@example.test",
      }}
      assignedChildren={[CHILD]}
      events={[]}
      awaitingConfirmation={[]}
      schedules={[]}
      lockedMonthKeys={[]}
      childAbsences={childAbsences}
      assignedChildIdsByDate={{}}
      childSchoolHolidays={[]}
    />
  );
}

function renderAt(now: string, childAbsences: ChildAbsenceItem[] = []) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  const user = userEvent.setup();
  const { rerender } = render(app(now, childAbsences));
  // AutoRefresh's router.refresh() at a later time: the server renders the
  // page again, and the client keeps its state.
  const refreshAt = (later: string, laterAbsences = childAbsences) => {
    vi.setSystemTime(new Date(later));
    rerender(app(later, laterAbsences));
  };
  return { user, refreshAt };
}

const heading = () => screen.getByRole("heading", { level: 1 });
const dateField = () => screen.getByLabelText("Datum");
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
      const { user } = renderAt(MONDAY_0030_BERLIN);

      expect(heading()).toHaveTextContent("Montag, 1. Februar");
      expect(dayLabel()).toHaveTextContent("Heute");

      // The day before is yesterday, not today.
      await user.click(button("Vorherige Woche"));
      await user.click(screen.getByRole("button", { name: /^So\s*31$/ }));
      expect(heading()).toHaveTextContent("Sonntag, 31. Januar");
      expect(dayLabel()).toHaveTextContent("Gestern");
    });

    it("goes to the new day with Heute in the day view", async () => {
      const { user } = renderAt(MONDAY_0030_BERLIN);

      await user.click(button("Vorherige Woche"));
      expect(heading()).toHaveTextContent("Montag, 25. Januar");

      await user.click(button("Heute"));
      expect(heading()).toHaveTextContent("Montag, 1. Februar");
      expect(dayLabel()).toHaveTextContent("Heute");
    });

    it("opens the week view on the new week and goes back to it with Heute", async () => {
      const { user } = renderAt(MONDAY_0030_BERLIN);

      await openTab(user, "Woche");
      expect(heading()).toHaveTextContent("1.–7. Feb");
      expect(screen.getByText("KW 5 · 2027")).toBeInTheDocument();

      await user.click(button("Vorherige Woche"));
      expect(heading()).toHaveTextContent("25.–31. Jan");

      await user.click(button("Heute"));
      expect(heading()).toHaveTextContent("1.–7. Feb");
    });

    it("opens the month view on the new month and goes back to it with Heute", async () => {
      const { user } = renderAt(MONDAY_0030_BERLIN);

      await openTab(user, "Lehrer Ansicht");
      expect(heading()).toHaveTextContent("Februar 2027");

      await user.click(button("Vorheriger Monat"));
      expect(heading()).toHaveTextContent("Januar 2027");

      await user.click(button("Heute"));
      expect(heading()).toHaveTextContent("Februar 2027");
    });

    it("offers to withdraw a child's sick report the Schulbegleiter made for the new day", () => {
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
      const { user } = renderAt(SUNDAY_2330_BERLIN, [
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

// "Zurücknehmen" belongs on the Schulbegleiter's own reports only. The server
// refuses anyone else's, so the day view must not offer it on a colleague's
// report, nor on one whose creator's account is gone (createdByUserId null).
describe("SchoolAssistantApp: who may withdraw a child's sick report", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["the Schulbegleiter's own report", USER_ID, true],
    ["a colleague's report", "user-2", false],
    ["a report whose creator is gone", null, false],
  ] as const)("%s", (_, createdByUserId, offered) => {
    renderAt(MONDAY_0030_BERLIN, [
      {
        id: "absence-1",
        childId: CHILD.id,
        date: "2027-02-01",
        note: null,
        createdByUserId,
      },
    ]);

    expect(screen.getByText("Ben Beispiel ist krank gemeldet")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Zurücknehmen" }) !== null,
    ).toBe(offered);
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

// The page's today is the later of the server's date (the `today` prop) and
// the device's Berlin date. Here the server already has Monday 1 February,
// while the device clock still says Sunday 23:59:30 in Berlin: the page, the
// withdraw button and the entry form all follow the server's date.
describe("SchoolAssistantApp with a device clock behind the server's date", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const DEVICE_SUNDAY_235930_BERLIN = "2027-01-31T22:59:30.000Z";
  const SERVER_MONDAY = "2027-02-01";

  function renderBehind(childAbsences: ChildAbsenceItem[] = []) {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date(DEVICE_SUNDAY_235930_BERLIN),
    });
    const user = userEvent.setup();
    render(app(DEVICE_SUNDAY_235930_BERLIN, childAbsences, SERVER_MONDAY));
    return user;
  }

  it("shows the server's date as Heute", () => {
    renderBehind();

    expect(heading()).toHaveTextContent("Montag, 1. Februar");
    expect(dayLabel()).toHaveTextContent("Heute");
  });

  it("offers to withdraw a child's sick report made on the server's date", () => {
    renderBehind([
      {
        id: "absence-1",
        childId: CHILD.id,
        date: SERVER_MONDAY,
        note: null,
        createdByUserId: USER_ID,
      },
    ]);

    expect(screen.getByText("Ben Beispiel ist krank gemeldet")).toBeVisible();
    expect(button("Zurücknehmen")).toBeEnabled();
  });

  it("starts a new entry on the server's date, and the form allows it", async () => {
    const user = renderBehind();

    await user.click(button("Neuer Eintrag"));

    expect(dateField()).toHaveValue(SERVER_MONDAY);
    expect(dateField()).toHaveAttribute("max", SERVER_MONDAY);
  });
});

// The iOS home-screen app stays open for days. AutoRefresh's router.refresh()
// brings new server data when it comes back into view, but keeps the client
// state, so the page has to move on to a new day by itself.
describe("SchoolAssistantApp on a page left open overnight", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const SUNDAY_1600_BERLIN = "2027-01-31T15:00:00.000Z";
  const MONDAY_0800_BERLIN = "2027-02-01T07:00:00.000Z";

  it("shows the new day as Heute after the first refresh, and + starts a new entry on it", async () => {
    const { user, refreshAt } = renderAt(SUNDAY_1600_BERLIN);
    expect(heading()).toHaveTextContent("Sonntag, 31. Januar");

    refreshAt(MONDAY_0800_BERLIN);

    expect(heading()).toHaveTextContent("Montag, 1. Februar");
    expect(dayLabel()).toHaveTextContent("Heute");
    await user.click(button("Neuer Eintrag"));
    expect(dateField()).toHaveValue("2027-02-01");
  });

  it("moves the week and month views on to the new week and month", async () => {
    const { user, refreshAt } = renderAt(SUNDAY_1600_BERLIN);

    refreshAt(MONDAY_0800_BERLIN);

    await openTab(user, "Woche");
    expect(heading()).toHaveTextContent("1.–7. Feb");
    await openTab(user, "Lehrer Ansicht");
    expect(heading()).toHaveTextContent("Februar 2027");
  });

  it("offers to withdraw a child's sick report made on the new day", () => {
    const { refreshAt } = renderAt(SUNDAY_1600_BERLIN);

    refreshAt(MONDAY_0800_BERLIN, [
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

  it("moves on to the new day when the page comes back into view without reaching the server", async () => {
    const { user } = renderAt(SUNDAY_2330_BERLIN);

    // Offline: no refresh, the page only learns the time from the device.
    // 00:30 in Berlin, while UTC still has Sunday.
    vi.setSystemTime(new Date(MONDAY_0030_BERLIN));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(heading()).toHaveTextContent("Montag, 1. Februar");
    expect(dayLabel()).toHaveTextContent("Heute");
    await user.click(button("Neuer Eintrag"));
    expect(dateField()).toHaveValue("2027-02-01");
  });

  it("stays on a day, week and month the user went to", async () => {
    const { user, refreshAt } = renderAt(SUNDAY_1600_BERLIN);
    await user.click(button("Vorherige Woche"));
    expect(heading()).toHaveTextContent("Sonntag, 24. Januar");
    await openTab(user, "Woche");
    await user.click(button("Vorherige Woche"));
    expect(heading()).toHaveTextContent("18.–24. Jan");
    await openTab(user, "Lehrer Ansicht");
    await user.click(button("Vorheriger Monat"));
    expect(heading()).toHaveTextContent("Dezember 2026");

    refreshAt(MONDAY_0800_BERLIN);

    expect(heading()).toHaveTextContent("Dezember 2026");
    await openTab(user, "Woche");
    expect(heading()).toHaveTextContent("18.–24. Jan");
    await openTab(user, "Tag");
    expect(heading()).toHaveTextContent("Sonntag, 24. Januar");
    expect(dayLabel()).toHaveTextContent("8 Tage zurück");
  });

  it("keeps an open entry form as it is; + then starts on the new day", async () => {
    // Monday 23:30 and Tuesday 00:30 in Berlin: both are school days.
    const { user, refreshAt } = renderAt("2027-02-01T22:30:00.000Z");
    await user.click(button("Neuer Eintrag"));
    await user.type(screen.getByLabelText("Notiz (optional)"), "Ausflug");

    refreshAt("2027-02-01T23:30:00.000Z");

    // What was typed stays, the date included, and the field says that the
    // date is now yesterday.
    expect(dateField()).toHaveValue("2027-02-01");
    expect(screen.getByLabelText("Notiz (optional)")).toHaveValue("Ausflug");
    expect(dateField()).toHaveAccessibleDescription(
      "Inzwischen ist ein neuer Tag: Das Datum ist gestern. Bitte prüfen.",
    );

    await user.keyboard("{Escape}");
    expect(dayLabel()).toHaveTextContent("Heute");
    expect(heading()).toHaveTextContent("Dienstag, 2. Februar");
    await user.click(button("Neuer Eintrag"));
    expect(dateField()).toHaveValue("2027-02-02");
    expect(screen.getByLabelText("Notiz (optional)")).toHaveValue("");
    expect(dateField()).not.toHaveAttribute("aria-describedby");
  });

  it("says at an open entry form's date when the day changed offline", async () => {
    const { user } = renderAt(SUNDAY_2330_BERLIN);
    await user.click(button("Neuer Eintrag"));
    expect(dateField()).not.toHaveAttribute("aria-describedby");

    // No refresh: the page only learns the time from the device when it
    // comes back into view, at 00:30 in Berlin while UTC still has Sunday.
    vi.setSystemTime(new Date(MONDAY_0030_BERLIN));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(dateField()).toHaveValue("2027-01-31");
    expect(dateField()).toHaveAccessibleDescription(
      "Inzwischen ist ein neuer Tag: Das Datum ist gestern. Bitte prüfen.",
    );
  });
});

type EntryWithChild = ComponentProps<
  typeof SchoolAssistantApp
>["events"][number];

/** An unsigned work entry, as an admin restored or corrected it. */
function unsignedEntry(id: string, isoDate: string): EntryWithChild {
  return {
    id,
    childId: CHILD.id,
    poolId: null,
    userId: USER_ID,
    type: "WORK",
    date: new Date(`${isoDate}T00:00:00.000Z`),
    startTime: "08:00",
    endTime: "12:00",
    note: null,
    signatureKey: null,
    previousSignatureKey: null,
    deleted: false,
    replacesEventId: null,
    requestId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    child: { firstName: CHILD.firstName, lastName: CHILD.lastName },
  } satisfies Event & { child: { firstName: string; lastName: string } };
}

function renderApp(
  props: Pick<
    ComponentProps<typeof SchoolAssistantApp>,
    | "events"
    | "awaitingConfirmation"
    | "pendingVertretungRequests"
    | "pendingIndirectRequests"
  >,
) {
  render(
    <SchoolAssistantApp
      today={todayIsoBerlin()}
      loadedFrom={loadedFromFor(todayIsoBerlin())}
      loadedUntil="2099-12-31"
      currentUser={{
        id: USER_ID,
        name: "Testperson Eins",
        email: "sb@example.test",
      }}
      assignedChildren={[CHILD]}
      schedules={[]}
      lockedMonthKeys={[]}
      childAbsences={[]}
      assignedChildIdsByDate={{}}
      childSchoolHolidays={[]}
      {...props}
    />,
  );
}

// Review of #380, N1: the start page loads only the months around today
// (`events`). The entries to confirm come separately, of any date, so an
// entry an admin restored in an older month can still be confirmed.
describe("SchoolAssistantApp: entries to confirm", () => {
  it("asks to confirm the entries it is given, also of a month it has not loaded, with the year", () => {
    renderApp({
      events: [],
      awaitingConfirmation: [unsignedEntry("old", "2026-03-02")],
    });

    const dialog = screen.getByRole("dialog", {
      name: "Änderungen bestätigen",
    });
    expect(
      within(dialog).getByText("Montag, 2. März 2026"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Ben Beispiel")).toBeInTheDocument();
  });

  // #491: the confirmation carries each entry's version as the page loaded
  // it, so the signature covers only what the Schulbegleiter was shown.
  it("confirms each entry with the version the page loaded", async () => {
    entries.confirm.mockResolvedValue({
      ok: true,
      data: { confirmedCount: 1 },
    });
    const user = userEvent.setup();
    renderApp({
      events: [],
      awaitingConfirmation: [
        {
          ...unsignedEntry("corrected", "2026-11-02"),
          updatedAt: new Date("2026-12-18T09:15:00.123Z"),
        },
      ],
    });

    await user.click(button("Signieren"));
    await drawSignature();
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Änderungen signieren" }),
      ).getByRole("button", { name: "Bestätigen" }),
    );

    expect(entries.confirm).toHaveBeenCalledWith({
      entries: [{ id: "corrected", version: "2026-12-18T09:15:00.123Z" }],
      signaturePngBase64: expect.any(String),
    });
  });

  it("does not take the entries to confirm from the loaded months", () => {
    // The page passes both lists; an unsigned entry in `events` is also in
    // `awaitingConfirmation`. Here it is not, so no dialog may open.
    renderApp({
      events: [unsignedEntry("recent", "2026-11-02")],
      awaitingConfirmation: [],
    });

    expect(
      screen.queryByRole("dialog", { name: "Änderungen bestätigen" }),
    ).not.toBeInTheDocument();
  });

  it("leads from the hand-over of a month with an open correction back to the confirmation (#466)", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-15T12:00:00.000Z"),
    });
    try {
      const user = userEvent.setup();
      renderApp({
        events: [],
        awaitingConfirmation: [unsignedEntry("open", "2026-11-03")],
      });
      await user.click(button("Später"));
      expect(
        screen.queryByRole("dialog", { name: "Änderungen bestätigen" }),
      ).not.toBeInTheDocument();

      await openTab(user, "Lehrer Ansicht");
      await user.click(button("Vorheriger Monat"));
      await user.click(button("An Lehrkraft übergeben"));
      const handover = screen.getByRole("dialog", {
        name: "Freigabe — November 2026",
      });
      expect(within(handover).getByRole("alert")).toHaveTextContent(
        "Es gibt noch 1 offene Korrektur in diesem Monat. Bitte prüfen Sie sie zuerst.",
      );

      await user.click(
        within(handover).getByRole("button", { name: "Korrekturen prüfen" }),
      );

      expect(
        screen.getByRole("dialog", { name: "Änderungen bestätigen" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("dialog", { name: "Freigabe — November 2026" }),
      ).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

// F11: the hand-over also waits until the admins have decided the month's
// requests, of both kinds. A Vertretung matched at once is listed as decided
// (RESOLVED) and doesn't count.
describe("SchoolAssistantApp: the hand-over of a month with open requests", () => {
  it("names the open requests of the month in the hand-over", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-15T12:00:00.000Z"),
    });
    try {
      const user = userEvent.setup();
      const request = (id: string, date: string) => ({
        id,
        date,
        childNameText: "Lina B.",
        startTime: "08:00",
        endTime: "12:00",
      });
      renderApp({
        events: [],
        awaitingConfirmation: [],
        pendingVertretungRequests: [
          { ...request("open", "2026-11-03"), status: "PENDING" },
          { ...request("matched", "2026-11-04"), status: "RESOLVED" },
          { ...request("december", "2026-12-01"), status: "PENDING" },
        ],
        pendingIndirectRequests: [
          { ...request("indirect", "2026-11-05"), note: "Elterngespräch" },
        ],
      });

      await openTab(user, "Lehrer Ansicht");
      await user.click(button("Vorheriger Monat"));
      await user.click(button("An Lehrkraft übergeben"));
      const handover = screen.getByRole("dialog", {
        name: "Freigabe — November 2026",
      });

      expect(within(handover).getByRole("alert")).toHaveTextContent(
        "Für diesen Monat sind noch 2 Anträge offen, die die Verwaltung zuordnen muss. Bitte warten Sie, bis sie zugeordnet sind.",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

/** An admin's correction of a signed entry, waiting for confirmation. */
function openCorrection(id: string, isoDate: string): EntryWithChild {
  return {
    ...unsignedEntry(id, isoDate),
    endTime: "13:00",
    replacesEventId: `${id}-original`,
  };
}

/** A work entry the Schulbegleiter signed. */
function signedEntry(id: string, isoDate: string): EntryWithChild {
  return {
    ...unsignedEntry(id, isoDate),
    signatureKey: `signatures/events/${USER_ID}/${id}.png`,
  };
}

// #414: the Schulbegleiter rejects an admin's correction ("Ablehnen")
// instead of deleting it, so their signed entry counts again.
describe("SchoolAssistantApp: rejecting an admin's correction", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    entries.rejectCorrection.mockReset();
    entries.delete.mockReset();
    routerRefresh.mockClear();
  });

  const today = () => todayIsoBerlin();

  // "Ablehnen" asks in the app's own dialog, never in the browser's box
  // (decided 2026-12-24).
  const QUESTION = "Korrektur ablehnen?";

  it("offers Ablehnen for a correction in the dialog, and rejects it after asking", async () => {
    const user = userEvent.setup();
    entries.rejectCorrection.mockResolvedValue({
      ok: true,
      data: undefined,
    });
    renderApp({
      events: [],
      awaitingConfirmation: [
        openCorrection("corrected", today()),
        unsignedEntry("created", today()),
      ],
    });

    const dialog = screen.getByRole("dialog", {
      name: "Änderungen bestätigen",
    });
    // One button: the entry an admin created replaced nothing.
    const reject = within(dialog).getAllByRole("button", { name: "Ablehnen" });
    expect(reject).toHaveLength(1);
    expect(
      within(dialog).getByText(/lehnen Sie sie ab: Dann gilt Ihr/),
    ).toBeInTheDocument();
    expect(
      within(reject[0].closest("li")!).getByText("08:00–13:00"),
    ).toBeInTheDocument();

    await user.click(reject[0]);

    const question = await findQuestion(QUESTION);
    expect(questionText(question)).toBe(
      "Die Änderung der Verwaltung wird verworfen. Ihr ursprünglicher, unterschriebener Eintrag gilt wieder.",
    );
    expect(entries.rejectCorrection).not.toHaveBeenCalled();
    await answer(user, question, "Ablehnen");
    expect(entries.rejectCorrection).toHaveBeenCalledExactlyOnceWith(
      "corrected",
    );
  });

  it("shows the server's reason when the rejection is refused", async () => {
    const user = userEvent.setup();
    const reason =
      "Die Korrektur kann nicht abgelehnt werden: Für die Zeit des ursprünglichen Eintrags gibt es bereits einen anderen Eintrag. Bitte wenden Sie sich an die Verwaltung.";
    entries.rejectCorrection.mockResolvedValue({ ok: false, error: reason });
    renderApp({
      events: [],
      awaitingConfirmation: [openCorrection("corrected", today())],
    });

    await user.click(screen.getByRole("button", { name: "Ablehnen" }));
    await answer(user, await findQuestion(QUESTION), "Ablehnen");

    expect(await screen.findByText(reason)).toBeInTheDocument();
    // The page is loaded again, so the stale correction shows its state.
    expect(routerRefresh).toHaveBeenCalled();
  });

  it("loads the day again when the rejection in the day view is refused", async () => {
    const user = userEvent.setup();
    const reason =
      "Die Korrektur kann nicht abgelehnt werden: Die Korrektur wurde bereits zurückgenommen.";
    entries.rejectCorrection.mockResolvedValue({ ok: false, error: reason });
    renderApp({
      events: [openCorrection("corrected", today())],
      awaitingConfirmation: [],
    });

    await user.click(await screen.findByRole("button", { name: "Ablehnen" }));
    const question = await findQuestion(QUESTION);
    await answer(user, question, "Ablehnen");

    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(routerRefresh).toHaveBeenCalledTimes(1);
    // The question closes: the day shows the correction's current state.
    expect(question).not.toBeInTheDocument();
  });

  it("rejects nothing when the Schulbegleiter does not confirm the question", async () => {
    const user = userEvent.setup();
    renderApp({
      events: [],
      awaitingConfirmation: [openCorrection("corrected", today())],
    });

    await user.click(screen.getByRole("button", { name: "Ablehnen" }));
    const question = await findQuestion(QUESTION);
    await answer(user, question, "Abbrechen");

    expect(question).not.toBeInTheDocument();
    expect(entries.rejectCorrection).not.toHaveBeenCalled();
    // Back to the list of changes to confirm.
    expect(
      screen.getByRole("dialog", { name: "Änderungen bestätigen" }),
    ).toBeVisible();
  });

  it("shows no Ablehnen in the dialog when no entry is a correction", () => {
    renderApp({
      events: [],
      awaitingConfirmation: [unsignedEntry("created", today())],
    });

    const dialog = screen.getByRole("dialog", {
      name: "Änderungen bestätigen",
    });
    expect(
      within(dialog).queryByRole("button", { name: "Ablehnen" }),
    ).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/lehnen Sie sie ab/)).toBeNull();
  });

  it.each([
    { what: "an open month", locked: false },
    { what: "a month already handed over", locked: true },
  ])(
    "offers Ablehnen instead of Löschen for a correction in the day view, in $what",
    async ({ locked }) => {
      const user = userEvent.setup();
      entries.rejectCorrection.mockResolvedValue({
        ok: true,
        data: undefined,
      });
      const [year, month] = today().split("-").map(Number);
      render(
        <SchoolAssistantApp
          today={today()}
          loadedFrom={loadedFromFor(today())}
          loadedUntil="2099-12-31"
          currentUser={{
            id: USER_ID,
            name: "Testperson Eins",
            email: "sb@example.test",
          }}
          assignedChildren={[CHILD]}
          events={[openCorrection("corrected", today())]}
          awaitingConfirmation={[]}
          schedules={[]}
          lockedMonthKeys={locked ? [`${year}-${month}`] : []}
          childAbsences={[]}
          assignedChildIdsByDate={{}}
          childSchoolHolidays={[]}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Löschen" }),
      ).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Ablehnen" }));
      await answer(user, await findQuestion(QUESTION), "Ablehnen");

      expect(entries.rejectCorrection).toHaveBeenCalledExactlyOnceWith(
        "corrected",
      );
      expect(entries.delete).not.toHaveBeenCalled();
    },
  );

  it("keeps Löschen for the Schulbegleiter's own signed entry", () => {
    renderApp({
      events: [signedEntry("own", today())],
      awaitingConfirmation: [],
    });

    expect(screen.getByRole("button", { name: "Löschen" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Ablehnen" }),
    ).not.toBeInTheDocument();
  });
});

describe("SchoolAssistantApp: a week the page has not loaded", () => {
  // The page has loaded up to Sunday 28 February 2027.
  const NOW = "2027-02-22T09:00:00.000Z";
  const MIA = { ...CHILD, id: "child-2", firstName: "Mia", lastName: "Neu" };
  const lessons = (childId: string) => ({
    id: `b-${childId}`,
    childId,
    date: "2027-03-01",
    weekday: 0,
    startTime: "08:15",
    endTime: "11:45",
    source: "plan" as const,
  });

  const NOTHING_RECORDED = {
    events: [],
    childAbsences: [],
    substituteOn: [],
    pendingVertretungRequests: [],
    pendingIndirectRequests: [],
  };

  function shell(
    props: Partial<ComponentProps<typeof SchoolAssistantApp>> = {},
  ) {
    return (
      <SchoolAssistantApp
        today="2027-02-22"
        loadedFrom="2026-08-01"
        loadedUntil="2027-02-28"
        currentUser={{ id: USER_ID, name: "Testperson Eins", email: "" }}
        assignedChildren={[CHILD]}
        events={[]}
        awaitingConfirmation={[]}
        schedules={[]}
        lockedMonthKeys={[]}
        childAbsences={[]}
        assignedChildIdsByDate={{}}
        childSchoolHolidays={[]}
        {...props}
      />
    );
  }

  function renderShell() {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
    const user = userEvent.setup();
    render(shell());
    return user;
  }

  beforeEach(() => entries.getOwnChildrenInWeekOf.mockReset());
  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads its Stundenplan for the day and the week view, with a child who only joins then", async () => {
    const week = {
      ok: true,
      data: {
        children: [CHILD, MIA],
        assignedChildIdsByDate: { "2027-03-01": [CHILD.id, MIA.id] },
        schedules: [lessons(CHILD.id), lessons(MIA.id)],
        holidays: [],
        ...NOTHING_RECORDED,
      },
    };
    let answer = () => {};
    entries.getOwnChildrenInWeekOf.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = () => resolve(week);
      }),
    );
    entries.getOwnChildrenInWeekOf.mockResolvedValue(week);
    const user = renderShell();
    expect(entries.getOwnChildrenInWeekOf).not.toHaveBeenCalled();

    await user.click(button("Nächste Woche"));
    expect(screen.getByText("Diese Woche wird geladen…")).toBeInTheDocument();
    answer();
    expect(await screen.findByText(/Mia Neu/)).toBeInTheDocument();
    expect(screen.getByText(/Ben Beispiel/)).toBeInTheDocument();
    expect(entries.getOwnChildrenInWeekOf).toHaveBeenCalledExactlyOnceWith(
      "2027-03-01",
    );

    await openTab(user, "Woche");
    await user.click(button("Nächste Woche"));
    expect((await screen.findAllByText(/08:15/)).length).toBe(2);
  });

  it("says so when it can't be loaded", async () => {
    entries.getOwnChildrenInWeekOf.mockResolvedValue({ ok: false, error: "x" });
    const user = renderShell();

    await user.click(button("Nächste Woche"));

    expect(
      await screen.findByText(/konnte nicht geladen werden/),
    ).toBeInTheDocument();
    // An empty day doesn't claim that nothing is there.
    expect(screen.getByText("Noch nicht geladen")).toBeInTheDocument();
    expect(screen.queryByText("Keine Einträge")).not.toBeInTheDocument();
  });

  it("says in the week that nothing is there only once it knows, and shows requests still to be checked", async () => {
    let answer = () => {};
    entries.getOwnChildrenInWeekOf.mockReturnValue(
      new Promise((resolve) => {
        answer = () =>
          resolve({
            ok: true,
            data: {
              children: [],
              assignedChildIdsByDate: {},
              schedules: [],
              holidays: [],
              ...NOTHING_RECORDED,
              pendingVertretungRequests: [
                {
                  id: "r1",
                  date: "2027-03-02",
                  childNameText: "Max Muster",
                  startTime: "09:00",
                  endTime: "10:00",
                  status: "PENDING",
                },
              ],
            },
          });
      }),
    );
    const user = renderShell();
    await openTab(user, "Woche");
    await user.click(button("Nächste Woche"));
    expect(screen.getAllByText("Noch nicht geladen")).toHaveLength(7);
    expect(screen.queryByText(/Nichts geplant/)).not.toBeInTheDocument();

    answer();
    expect(await screen.findByText("Max Muster")).toBeInTheDocument();
    expect(screen.getAllByText("Nichts geplant oder erfasst")).toHaveLength(6);
    expect(screen.queryByText("Noch nicht geladen")).not.toBeInTheDocument();
  });

  it("keeps showing every child when none is selected and a week brings a new one", async () => {
    entries.getOwnChildrenInWeekOf.mockResolvedValue({
      ok: true,
      data: {
        children: [CHILD, MIA],
        assignedChildIdsByDate: { "2027-03-01": [CHILD.id, MIA.id] },
        schedules: [lessons(CHILD.id), lessons(MIA.id)],
        holidays: [],
        ...NOTHING_RECORDED,
      },
    });
    const user = renderShell();
    await openTab(user, "Woche");
    await user.click(screen.getByRole("button", { name: "Alle Kinder" }));
    await user.click(
      await screen.findByRole("checkbox", { name: /Ben Beispiel/ }),
    );
    await user.keyboard("{Escape}");

    await user.click(button("Nächste Woche"));
    expect(await screen.findByText(/Mia Neu/)).toBeInTheDocument();
    expect(screen.getByText(/Ben Beispiel/)).toBeInTheDocument();
  });

  it.each([
    ["a Schulbegleiter with children", false],
    ["one of a pool", true],
  ])("shows what was recorded in it, for %s", async (_who, inPool) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
    const recorded = {
      ...signedEntry("march", "2027-03-01"),
      startTime: "09:10",
      endTime: "10:20",
    };
    const answer = (events: EntryWithChild[]) => ({
      ok: true,
      data: {
        children: [],
        assignedChildIdsByDate: {},
        schedules: [],
        holidays: [],
        ...NOTHING_RECORDED,
        // The page has the Sunday already: it must not show twice.
        events: [...events, signedEntry("loaded", "2027-02-28")],
      },
    });
    entries.getOwnChildrenInWeekOf.mockResolvedValue(answer([recorded]));
    const user = userEvent.setup();
    const { rerender } = render(shell({ inPool }));

    await user.click(button("Nächste Woche"));
    expect(await screen.findByText(/09:10/)).toBeInTheDocument();
    expect(screen.queryByText("Keine Einträge")).not.toBeInTheDocument();

    // After a save the page comes with new entries: the week loads again.
    entries.getOwnChildrenInWeekOf.mockResolvedValue(answer([]));
    rerender(shell({ inPool, events: [] }));
    expect(await screen.findByText("Keine Einträge")).toBeInTheDocument();
    expect(screen.queryByText(/09:10/)).not.toBeInTheDocument();
  });
});
