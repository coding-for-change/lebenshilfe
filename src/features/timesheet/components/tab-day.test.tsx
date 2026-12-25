import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { Event } from "@/generated/prisma";
import type { DatedBlock } from "@/lib/schedule";
import {
  NON_BERLIN_TIME_ZONES,
  runInTimeZone,
} from "../../../../tests/time-zone";
import { assignedOnWeekdays } from "../../../../tests/assigned-dates";
import {
  answer,
  findQuestion,
  questionText,
} from "../../../../tests/confirm-dialog";
import type { ChildOption } from "./children-filter";
import type {
  ChildAbsenceItem,
  ChildSchoolHolidayItem,
  PendingIndirectRequestItem,
  PendingVertretungRequestItem,
  VertretungDay,
} from "./timesheet-shell";
import { TabDay } from "./tab-day";

// The Schulbegleiter's day: what was recorded, and the buttons that take an
// entry, a request, a Vertretung or a child's sick report back. The Server
// Actions are mocks that return an ActionResult like the real ones.
const actions = vi.hoisted(() => ({
  deleteEvent: vi.fn(),
  rejectCorrection: vi.fn(),
  cancelChildSick: vi.fn(),
  deleteOwnVertretung: vi.fn(),
  deleteOwnVertretungRequest: vi.fn(),
}));
vi.mock("../actions", () => ({
  deleteEventAction: actions.deleteEvent,
  rejectCorrectionAction: actions.rejectCorrection,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/features/children/actions", () => ({
  cancelChildSickAction: actions.cancelChildSick,
}));
vi.mock("@/features/vertretung-requests/actions", () => ({
  deleteOwnVertretungAction: actions.deleteOwnVertretung,
  deleteOwnVertretungRequestAction: actions.deleteOwnVertretungRequest,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const USER_ID = "user-1";
const LINA: ChildOption = {
  id: "lina",
  firstName: "Lina",
  lastName: "Beispielkind",
  vorviertelstunde: true,
  nachviertelstunde: true,
};
const TOM: ChildOption = {
  id: "tom",
  firstName: "Tom",
  lastName: "Testkind",
  vorviertelstunde: false,
  nachviertelstunde: false,
};

// Monday 2 November 2026.
const MONDAY = "2026-11-02";
const LOCKED_MESSAGE =
  "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.";

type DayEvent = Event & {
  child: { firstName: string; lastName: string } | null;
};

function entry(
  id: string,
  {
    date = MONDAY,
    type = "WORK",
    times = ["08:00", "12:00"],
    child = LINA,
    signatureKey = `signatures/events/${USER_ID}/${id}.png`,
    note = null,
  }: {
    date?: string;
    type?: "WORK" | "INDIRECT" | "SICK";
    times?: [string, string] | null;
    child?: ChildOption | null;
    signatureKey?: string | null;
    note?: string | null;
  } = {},
): DayEvent {
  return {
    id,
    childId: child?.id ?? null,
    poolId: null,
    userId: USER_ID,
    type,
    date: new Date(`${date}T00:00:00.000Z`),
    startTime: times?.[0] ?? null,
    endTime: times?.[1] ?? null,
    note,
    signatureKey,
    previousSignatureKey: null,
    deleted: false,
    replacesEventId: null,
    requestId: null,
    createdAt: new Date("2026-11-02T12:00:00.000Z"),
    updatedAt: new Date("2026-11-02T12:00:00.000Z"),
    child: child && { firstName: child.firstName, lastName: child.lastName },
  };
}

function renderDay({
  date = MONDAY,
  events = [] as DayEvent[],
  lockedMonths = [] as string[],
  childAbsences = [] as ChildAbsenceItem[],
  substituteOn = [] as VertretungDay[],
  pendingVertretungRequests = [] as PendingVertretungRequestItem[],
  pendingIndirectRequests = [] as PendingIndirectRequestItem[],
  schedules = [] as DatedBlock[],
  childSchoolHolidays = [] as ChildSchoolHolidayItem[],
  assignedChildIdsByDate = {},
} = {}) {
  const onRequestNewEntry = vi.fn();
  const day = new Date(`${date}T00:00:00.000Z`);
  render(
    <TabDay
      currentUserId={USER_ID}
      selectedDate={day}
      today={day}
      onSelectDate={() => {}}
      onRequestNewEntry={onRequestNewEntry}
      events={events}
      lockedMonths={new Set(lockedMonths)}
      assignedChildren={[LINA, TOM]}
      childAbsences={childAbsences}
      schedules={schedules}
      childSchoolHolidays={childSchoolHolidays}
      assignedChildIdsByDate={assignedChildIdsByDate}
      substituteOn={substituteOn}
      pendingVertretungRequests={pendingVertretungRequests}
      pendingIndirectRequests={pendingIndirectRequests}
    />,
  );
  return { onRequestNewEntry };
}

/** The card that shows `text`. */
function card(text: string | RegExp) {
  const cards = screen
    .getAllByText(text)
    .map((el) => el.closest<HTMLElement>('[data-slot="card"]'))
    .filter((el): el is HTMLElement => el !== null);
  expect(cards).toHaveLength(1);
  return cards[0];
}

const deleteButtons = () =>
  screen.queryAllByRole("button", { name: "Löschen" });

/**
 * Taps "Löschen" in `scope` and returns the question the app asks first, in
 * its own dialog (decided 2026-12-24).
 */
async function askToDelete(
  user: ReturnType<typeof userEvent.setup>,
  scope: HTMLElement,
  title: string,
) {
  await user.click(within(scope).getByRole("button", { name: "Löschen" }));
  return findQuestion(title);
}

/** The day's total, shown next to the day's heading. */
function dayTotal() {
  return screen.getByRole("heading", { level: 1 }).parentElement
    ?.nextElementSibling?.textContent;
}

/** A Server Action call that stays pending until `settle` is called. */
function pending(action: ReturnType<typeof vi.fn>) {
  let settle: (result: unknown) => void = () => {};
  action.mockReturnValue(new Promise((resolve) => (settle = resolve)));
  return (result: unknown) => settle(result);
}

beforeEach(() => {
  vi.clearAllMocks();
  const done = { ok: true, data: { success: true } };
  actions.deleteEvent.mockResolvedValue(done);
  actions.cancelChildSick.mockResolvedValue(done);
  actions.deleteOwnVertretung.mockResolvedValue(done);
  actions.deleteOwnVertretungRequest.mockResolvedValue(done);
});

describe("TabDay: the day's entries", () => {
  it("shows each entry with its times, its duration and the day's total", () => {
    renderDay({
      events: [
        entry("morning", { times: ["08:00", "11:00"] }),
        entry("afternoon", { times: ["12:00", "14:30"] }),
        entry("indirect", {
          type: "INDIRECT",
          times: ["15:00", "15:45"],
          note: "Elterngespräch",
        }),
      ],
    });

    expect(
      screen.getByRole("heading", { name: "Montag, 2. November" }),
    ).toBeVisible();
    expect(screen.getByText("Heute", { selector: "p" })).toBeVisible();
    // 3h + 2h 30m + 45m
    expect(screen.getByText("6h 15m")).toBeVisible();
    expect(card("08:00–11:00")).toHaveTextContent(
      "Lina Beispielkind08:00–11:003hUnterschrieben",
    );
    expect(card("15:00–15:45")).toHaveTextContent(
      "Indirekt — Lina Beispielkind15:00–15:450h 45mUnterschrieben",
    );
    expect(card("15:00–15:45")).toHaveTextContent("Elterngespräch");
  });

  it("shows the quarter hours only on the child's earliest start and latest end, and only on direct work", () => {
    renderDay({
      events: [
        entry("morning", { times: ["08:00", "11:00"] }),
        entry("afternoon", { times: ["12:00", "14:30"] }),
        entry("indirect", { type: "INDIRECT", times: ["07:00", "16:00"] }),
      ],
    });

    expect(card("08:00–11:00")).toHaveTextContent(
      "inkl. Vorviertelstunde · ab 07:45",
    );
    expect(card("08:00–11:00")).not.toHaveTextContent("Nachviertelstunde");
    expect(card("12:00–14:30")).toHaveTextContent(
      "inkl. Nachviertelstunde · bis 14:45",
    );
    expect(card("12:00–14:30")).not.toHaveTextContent("Vorviertelstunde");
    expect(card("07:00–16:00")).not.toHaveTextContent("inkl.");
  });

  it("counts time with two children at once once in the day's total", () => {
    renderDay({
      events: [
        entry("lina", { times: ["08:00", "12:00"] }),
        entry("tom", { child: TOM, times: ["08:00", "12:00"] }),
        entry("tom-later", { child: TOM, times: ["13:00", "14:30"] }),
      ],
    });

    // 08:00–12:00 once, plus 1h 30m: not 9h 30m.
    expect(
      screen.getByText("5h 30m", { selector: "[data-slot='badge']" }),
    ).toBeVisible();
    expect(screen.queryByText("9h 30m")).not.toBeInTheDocument();
  });

  it("counts partly shared time once in the day's total", () => {
    renderDay({
      events: [
        entry("lina", { times: ["08:00", "12:00"] }),
        entry("tom", { child: TOM, times: ["10:00", "14:00"] }),
      ],
    });

    // 08:00–14:00, not 4h + 4h.
    expect(
      screen.getByText("6h", { selector: "[data-slot='badge']" }),
    ).toBeVisible();
    expect(screen.queryByText("8h")).not.toBeInTheDocument();
  });

  it("counts indirect hours for two children at the same time once in the day's total", () => {
    renderDay({
      events: [
        entry("lina", { type: "INDIRECT", times: ["14:00", "15:00"] }),
        entry("tom", {
          type: "INDIRECT",
          child: TOM,
          times: ["14:00", "15:00"],
        }),
      ],
    });

    // 14:00–15:00 once: not 2h.
    expect(dayTotal()).toBe("1h");
  });

  it("counts indirect hours at the time of direct work for another child in the day's total, as well as the direct work", () => {
    renderDay({
      events: [
        entry("tom", { child: TOM, times: ["08:00", "12:00"] }),
        entry("lina", { type: "INDIRECT", times: ["11:00", "12:00"] }),
      ],
    });

    // 4h direct plus 1h indirect.
    expect(dayTotal()).toBe("5h");
  });

  it("counts a Vertretung at the time of the own direct work once in the day's total", () => {
    const mia: ChildOption = {
      id: "mia",
      firstName: "Mia",
      lastName: "Vertretungskind",
      vorviertelstunde: false,
      nachviertelstunde: false,
    };
    renderDay({
      events: [
        entry("lina", { times: ["08:00", "10:00"] }),
        entry("mia", { child: mia, times: ["08:15", "12:00"] }),
      ],
      substituteOn: [
        {
          id: "block",
          date: MONDAY,
          childId: "mia",
          childName: "Mia Vertretungskind",
          startTime: "08:15",
          endTime: "12:00",
          vorviertelstunde: false,
          nachviertelstunde: false,
          sbRequestId: null,
        },
      ],
    });

    // 08:00–12:00: not 2h + 3h 45m.
    expect(dayTotal()).toBe("4h");
  });

  it("asks to check the times of an entry stored as ending before it starts, and counts it as 0 h", () => {
    renderDay({
      events: [
        entry("lina", { times: ["08:00", "10:00"] }),
        entry("tom", { child: TOM, times: ["10:30", "12:00"] }),
        entry("stored", { child: TOM, times: ["12:00", "09:30"] }),
      ],
    });

    expect(card("12:00–09:30")).toHaveTextContent(
      "Tom Testkind12:00–09:30Zeiten prüfenUnterschrieben",
    );
    expect(card("12:00–09:30")).not.toHaveTextContent(/-\d+h/);
    // 2h + 1h 30m; the stored entry takes nothing off.
    expect(
      screen.getByText("3h 30m", { selector: "[data-slot='badge']" }),
    ).toBeVisible();
    expect(card("08:00–10:00")).not.toHaveTextContent("Zeiten prüfen");
  });

  it("gives an entry with impossible times no quarter hour, and leaves the child's latest end to the real entry", () => {
    renderDay({
      events: [
        entry("real", { times: ["08:00", "12:00"] }),
        entry("stored", { times: ["14:00", "13:00"] }),
      ],
    });

    expect(card("08:00–12:00")).toHaveTextContent(
      "inkl. Vor- & Nachviertelstunde · 07:45–12:15",
    );
    expect(card("14:00–13:00")).toHaveTextContent("Zeiten prüfen");
    expect(card("14:00–13:00")).not.toHaveTextContent("inkl.");
  });

  it("marks an entry an admin made or corrected as awaiting the Schulbegleiter's confirmation", () => {
    renderDay({
      events: [
        entry("signed", { times: ["08:00", "11:00"] }),
        entry("correction", { times: ["12:00", "13:00"], signatureKey: null }),
      ],
    });

    expect(card("08:00–11:00")).toHaveTextContent("Unterschrieben");
    expect(card("08:00–11:00")).not.toHaveTextContent(
      "Unterschrift ausstehend",
    );
    expect(card("12:00–13:00")).toHaveTextContent("Unterschrift ausstehend");
    expect(card("12:00–13:00")).not.toHaveTextContent("Unterschrieben");
  });

  it("marks entries signed together for several children", () => {
    const shared = `signatures/events/${USER_ID}/shared.png`;
    renderDay({
      events: [
        entry("lina", { signatureKey: shared }),
        entry("tom", { child: TOM, signatureKey: shared }),
        entry("alone", { child: TOM, times: ["13:00", "14:00"] }),
      ],
    });

    const [lina, tom] = screen
      .getAllByText("08:00–12:00")
      .map((el) => el.closest<HTMLElement>('[data-slot="card"]')!);
    expect(lina).toHaveTextContent("Mehrere Kinder");
    expect(tom).toHaveTextContent("Mehrere Kinder");
    expect(card("13:00–14:00")).not.toHaveTextContent("Mehrere Kinder");
  });

  it("offers to add an entry on an empty day", async () => {
    const user = userEvent.setup();
    const { onRequestNewEntry } = renderDay();

    expect(screen.getByText("Keine Einträge")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Eintrag hinzufügen" }),
    );
    await user.click(screen.getByRole("button", { name: "Neuer Eintrag" }));

    expect(onRequestNewEntry).toHaveBeenCalledTimes(2);
  });
});

describe("TabDay: withdrawing an entry", () => {
  it("asks first, naming the child, the day and the time, then withdraws the entry", async () => {
    const user = userEvent.setup();
    renderDay({
      events: [
        entry("morning", { times: ["08:00", "11:00"] }),
        entry("afternoon", { times: ["12:00", "14:30"] }),
      ],
    });
    const settle = pending(actions.deleteEvent);
    const withdraw = within(card("12:00–14:30")).getByRole("button", {
      name: "Löschen",
    });

    await user.click(withdraw);
    const question = await findQuestion("Eintrag löschen?");

    expect(questionText(question)).toBe(
      "Eintrag bei Lina Beispielkind am Mo 02.11.2026, 12:00–14:30 löschen?",
    );
    expect(actions.deleteEvent).not.toHaveBeenCalled();
    await answer(user, question, "Löschen");

    // Only once, however often it is tapped while the request runs.
    expect(
      within(question).getByRole("button", { name: "Bitte warten…" }),
    ).toBeDisabled();
    expect(withdraw).toBeDisabled();
    expect(actions.deleteEvent).toHaveBeenCalledTimes(1);
    expect(actions.deleteEvent).toHaveBeenCalledWith("afternoon");
    settle({ ok: true, data: { success: true } });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Eintrag gelöscht."),
    );
    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(withdraw).toBeEnabled();
  });

  it("withdraws nothing when the Schulbegleiter cancels the question", async () => {
    const user = userEvent.setup();
    renderDay({ events: [entry("morning")] });

    const question = await askToDelete(
      user,
      card("Lina Beispielkind"),
      "Eintrag löschen?",
    );
    await answer(user, question, "Abbrechen");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(actions.deleteEvent).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("names indirect work as such, and an entry without a child without one", async () => {
    const user = userEvent.setup();
    renderDay({
      events: [
        entry("indirect", { type: "INDIRECT", times: ["13:00", "14:00"] }),
        entry("pool", { child: null, times: ["15:00", "16:00"] }),
      ],
    });

    const indirect = await askToDelete(
      user,
      card("Indirekt — Lina Beispielkind"),
      "Indirekte Leistung löschen?",
    );
    expect(questionText(indirect)).toBe(
      "Indirekte Leistung bei Lina Beispielkind am Mo 02.11.2026, 13:00–14:00 löschen?",
    );
    await answer(user, indirect, "Abbrechen");
    await waitFor(() => expect(indirect).not.toBeInTheDocument());

    const pool = await askToDelete(user, card("Arbeit"), "Eintrag löschen?");
    expect(questionText(pool)).toBe(
      "Eintrag am Mo 02.11.2026, 15:00–16:00 löschen?",
    );
    await answer(user, pool, "Löschen");
    expect(actions.deleteEvent).toHaveBeenCalledWith("pool");
  });

  it("withdraws the Schulbegleiter's own sick day after asking", async () => {
    const user = userEvent.setup();
    renderDay({
      events: [
        entry("sick", {
          type: "SICK",
          times: null,
          child: null,
          note: "Arzttermin",
        }),
      ],
    });

    expect(card("Krank · ganztägig")).toHaveTextContent("Arzttermin");
    const question = await askToDelete(
      user,
      card("Krank · ganztägig"),
      "Krankheitstag löschen?",
    );

    expect(questionText(question)).toBe(
      "Krankheitstag am Mo 02.11.2026 löschen?",
    );
    expect(actions.deleteEvent).not.toHaveBeenCalled();
    await answer(user, question, "Löschen");
    expect(actions.deleteEvent).toHaveBeenCalledWith("sick");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Eintrag gelöscht."),
    );
  });

  // An own sick day an admin entered or changed counts once the
  // Schulbegleiter signs it (decided 2026-12-21).
  it("marks a sick day an admin entered as waiting, and lets the Schulbegleiter withdraw it", async () => {
    const user = userEvent.setup();
    renderDay({
      events: [
        entry("sick", {
          type: "SICK",
          times: null,
          child: null,
          signatureKey: null,
        }),
      ],
    });

    expect(card("Krank · ganztägig")).toHaveTextContent(
      "Unterschrift ausstehend",
    );
    const question = await askToDelete(
      user,
      card("Krank · ganztägig"),
      "Krankheitstag löschen?",
    );
    await answer(user, question, "Löschen");
    expect(actions.deleteEvent).toHaveBeenCalledWith("sick");
  });

  it("offers Ablehnen instead of Löschen on an admin's change of a signed sick day, also in a handed-over month", async () => {
    const user = userEvent.setup();
    actions.rejectCorrection.mockResolvedValue({ ok: true, data: undefined });
    renderDay({
      events: [
        {
          ...entry("sick-correction", {
            type: "SICK",
            times: null,
            child: null,
            signatureKey: null,
          }),
          replacesEventId: "sick-original",
        },
      ],
      lockedMonths: ["2026-11"],
    });

    const sick = card("Krank · ganztägig");
    expect(sick).toHaveTextContent("Unterschrift ausstehend");
    expect(
      within(sick).queryByRole("button", { name: "Löschen" }),
    ).not.toBeInTheDocument();
    await user.click(within(sick).getByRole("button", { name: "Ablehnen" }));

    // The app's own dialog, never the browser's box (decided 2026-12-24).
    const question = await findQuestion("Korrektur ablehnen?");
    expect(questionText(question)).toBe(
      "Die Änderung der Verwaltung wird verworfen. Ihr ursprünglicher, unterschriebener Eintrag gilt wieder.",
    );
    expect(actions.rejectCorrection).not.toHaveBeenCalled();
    await answer(user, question, "Ablehnen");
    expect(actions.rejectCorrection).toHaveBeenCalledWith("sick-correction");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Korrektur abgelehnt. Ihr ursprünglicher Eintrag gilt wieder.",
      ),
    );
    await waitFor(() => expect(question).not.toBeInTheDocument());
  });

  it("rejects nothing when the Schulbegleiter cancels the question", async () => {
    const user = userEvent.setup();
    renderDay({
      events: [
        {
          ...entry("sick-correction", {
            type: "SICK",
            times: null,
            child: null,
            signatureKey: null,
          }),
          replacesEventId: "sick-original",
        },
      ],
    });

    await user.click(
      within(card("Krank · ganztägig")).getByRole("button", {
        name: "Ablehnen",
      }),
    );
    const question = await findQuestion("Korrektur ablehnen?");
    await answer(user, question, "Abbrechen");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(actions.rejectCorrection).not.toHaveBeenCalled();
  });

  it("shows no Unterschrift ausstehend on the Schulbegleiter's own, signed sick day", () => {
    renderDay({
      events: [entry("sick", { type: "SICK", times: null, child: null })],
    });

    expect(card("Krank · ganztägig")).not.toHaveTextContent(
      "Unterschrift ausstehend",
    );
  });

  it("shows the server's message when withdrawing is refused, and keeps the question open", async () => {
    actions.deleteEvent.mockResolvedValue({ ok: false, error: LOCKED_MESSAGE });
    const user = userEvent.setup();
    renderDay({ events: [entry("morning")] });
    const withdraw = screen.getByRole("button", { name: "Löschen" });

    const question = await askToDelete(
      user,
      card("Lina Beispielkind"),
      "Eintrag löschen?",
    );
    await answer(user, question, "Löschen");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(LOCKED_MESSAGE),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(question).toBeInTheDocument();
    expect(
      within(question).getByRole("button", { name: "Löschen" }),
    ).toBeEnabled();
    expect(withdraw).toBeEnabled();
  });
});

describe("TabDay: Vertretungen and requests", () => {
  const MIA_BLOCKS: VertretungDay[] = [
    {
      id: "block-2",
      date: MONDAY,
      childId: "mia",
      childName: "Mia Vertretungskind",
      startTime: "11:00",
      endTime: "12:00",
      vorviertelstunde: true,
      nachviertelstunde: false,
      sbRequestId: "request-1",
    },
    {
      id: "block-1",
      date: MONDAY,
      childId: "mia",
      childName: "Mia Vertretungskind",
      startTime: "08:00",
      endTime: "10:00",
      vorviertelstunde: true,
      nachviertelstunde: false,
      sbRequestId: "request-1",
    },
  ];

  it("undoes the Vertretung the Schulbegleiter submitted, as a whole", async () => {
    const user = userEvent.setup();
    renderDay({ substituteOn: MIA_BLOCKS });
    const vertretung = card("Mia Vertretungskind");

    expect(vertretung).toHaveTextContent(
      "VertretungMia Vertretungskind08:00–10:00, 11:00–12:00inkl. Vorviertelstunde · ab 07:45",
    );
    const question = await askToDelete(user, vertretung, "Vertretung löschen?");

    expect(questionText(question)).toBe(
      "Vertretung bei Mia Vertretungskind am Mo 02.11.2026, 08:00–10:00, 11:00–12:00 löschen?",
    );
    expect(actions.deleteOwnVertretung).not.toHaveBeenCalled();
    await answer(user, question, "Löschen");

    expect(actions.deleteOwnVertretung).toHaveBeenCalledTimes(1);
    expect(actions.deleteOwnVertretung).toHaveBeenCalledWith("request-1");
    expect(actions.deleteEvent).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Vertretung gelöscht."),
    );
  });

  it("shows a Vertretung whose time is not known, without a quarter hour", () => {
    renderDay({
      substituteOn: [
        {
          ...MIA_BLOCKS[0],
          startTime: null,
          endTime: null,
          sbRequestId: null,
        },
      ],
    });

    const vertretung = card("Mia Vertretungskind");
    expect(vertretung).toHaveTextContent("Zeit nicht bekannt");
    expect(vertretung).not.toHaveTextContent("Vorviertelstunde");
  });

  it("shows two Vertretungen reported for one child apart, each with its own undo", async () => {
    const user = userEvent.setup();
    renderDay({
      substituteOn: MIA_BLOCKS.map((b) => ({
        ...b,
        sbRequestId: `of-${b.id}`,
      })),
    });

    expect(deleteButtons()).toHaveLength(2);
    const question = await askToDelete(
      user,
      card("11:00–12:00"),
      "Vertretung löschen?",
    );
    await answer(user, question, "Löschen");

    expect(actions.deleteOwnVertretung).toHaveBeenCalledExactlyOnceWith(
      "of-block-2",
    );
  });

  it("offers no undo for a Vertretung an admin planned", () => {
    renderDay({
      substituteOn: MIA_BLOCKS.map((b) => ({ ...b, sbRequestId: null })),
    });

    expect(card("Mia Vertretungskind")).toHaveTextContent("08:00–10:00");
    expect(deleteButtons()).toHaveLength(0);
  });

  it("undoes nothing when the Schulbegleiter cancels the question", async () => {
    const user = userEvent.setup();
    renderDay({ substituteOn: MIA_BLOCKS });

    const question = await askToDelete(
      user,
      card("Mia Vertretungskind"),
      "Vertretung löschen?",
    );
    await answer(user, question, "Abbrechen");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(actions.deleteOwnVertretung).not.toHaveBeenCalled();
  });

  it("shows the server's message when undoing a Vertretung is refused", async () => {
    actions.deleteOwnVertretung.mockResolvedValue({
      ok: false,
      error: LOCKED_MESSAGE,
    });
    const user = userEvent.setup();
    renderDay({ substituteOn: MIA_BLOCKS });

    const question = await askToDelete(
      user,
      card("Mia Vertretungskind"),
      "Vertretung löschen?",
    );
    await answer(user, question, "Löschen");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(LOCKED_MESSAGE),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(question).toBeInTheDocument();
  });

  it("shows a Vertretung by a typed name as waiting for the admin, and withdraws it", async () => {
    const user = userEvent.setup();
    renderDay({
      pendingVertretungRequests: [
        {
          id: "vertretung-request",
          date: MONDAY,
          childNameText: "Max Muster",
          startTime: "08:00",
          endTime: "12:00",
          status: "PENDING",
        },
        // Resolved: it became a Vertretung and is shown as one.
        {
          id: "resolved-request",
          date: MONDAY,
          childNameText: "Erik Erledigt",
          startTime: "13:00",
          endTime: "14:00",
          status: "RESOLVED",
        },
      ],
    });

    expect(screen.queryByText("Erik Erledigt")).not.toBeInTheDocument();
    const request = card("Max Muster");
    expect(request).toHaveTextContent("VertretungMax Muster08:00–12:00");
    // The same words for every typed name, whether or not it is the name
    // of a child (decided 2026-12-23).
    expect(request).toHaveTextContent("Erfasst, die Verwaltung prüft");
    expect(request).not.toHaveTextContent("Noch keinem Kind zugeordnet");
    // The hand-over of the month waits for it (F11).
    expect(request).toHaveTextContent(
      "Die Verwaltung prüft den eingegebenen Namen und ordnet den Eintrag einem Kind zu. Bis dahin lässt sich der Monat nicht an die Lehrkraft übergeben. Haben Sie sich beim Namen vertippt, löschen Sie den Eintrag und erfassen Sie ihn neu.",
    );
    const question = await askToDelete(user, request, "Vertretung löschen?");

    // The name as the Schulbegleiter typed it, in quotes.
    expect(questionText(question)).toBe(
      "Vertretung bei „Max Muster“ am Mo 02.11.2026, 08:00–12:00 löschen?",
    );
    expect(actions.deleteOwnVertretungRequest).not.toHaveBeenCalled();
    await answer(user, question, "Löschen");

    expect(actions.deleteOwnVertretungRequest).toHaveBeenCalledWith(
      "vertretung-request",
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Antrag gelöscht."),
    );
  });

  it("shows indirect service by a typed name as waiting for the admin, and withdraws it", async () => {
    actions.deleteOwnVertretungRequest.mockResolvedValue({
      ok: false,
      error: "Antrag nicht gefunden.",
    });
    const user = userEvent.setup();
    renderDay({
      pendingIndirectRequests: [
        {
          id: "indirect-request",
          date: MONDAY,
          childNameText: "Max Muster",
          startTime: "14:00",
          endTime: "15:00",
          note: "Elterngespräch",
        },
      ],
    });
    const request = card("Max Muster");

    expect(request).toHaveTextContent(
      "Indirekte LeistungMax Muster14:00–15:00Elterngespräch",
    );
    expect(request).toHaveTextContent("Erfasst, die Verwaltung prüft");
    const question = await askToDelete(
      user,
      request,
      "Indirekte Leistung löschen?",
    );

    expect(questionText(question)).toBe(
      "Indirekte Leistung bei „Max Muster“ am Mo 02.11.2026, 14:00–15:00 löschen?",
    );
    await answer(user, question, "Löschen");

    expect(actions.deleteOwnVertretungRequest).toHaveBeenCalledWith(
      "indirect-request",
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Antrag nicht gefunden."),
    );
    expect(question).toBeInTheDocument();
  });

  it("withdraws no request when the Schulbegleiter cancels the question", async () => {
    const user = userEvent.setup();
    renderDay({
      pendingIndirectRequests: [
        {
          id: "indirect-request",
          date: MONDAY,
          childNameText: "Max Muster",
          startTime: "14:00",
          endTime: "15:00",
          note: null,
        },
      ],
    });

    const question = await askToDelete(
      user,
      card("Max Muster"),
      "Indirekte Leistung löschen?",
    );
    await answer(user, question, "Abbrechen");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(actions.deleteOwnVertretungRequest).not.toHaveBeenCalled();
  });
});

describe("TabDay: a child's sick report", () => {
  const OWN: ChildAbsenceItem = {
    id: "absence-own",
    childId: LINA.id,
    date: MONDAY,
    note: null,
    createdByUserId: USER_ID,
  };
  const COLLEAGUE: ChildAbsenceItem = {
    id: "absence-colleague",
    childId: TOM.id,
    date: MONDAY,
    note: null,
    createdByUserId: "user-2",
  };

  it("takes back the Schulbegleiter's own report, by the report's id, after asking", async () => {
    const user = userEvent.setup();
    renderDay({ childAbsences: [OWN, COLLEAGUE] });

    expect(
      screen.getByText("2 zugewiesene Kinder sind krank gemeldet"),
    ).toBeVisible();
    const withdraw = screen.getAllByRole("button", { name: "Zurücknehmen" });
    expect(withdraw).toHaveLength(1);
    expect(withdraw[0].parentElement).toHaveTextContent("Lina Beispielkind");

    await user.click(withdraw[0]);
    // The app's own dialog, naming the child and the day (decided
    // 2026-12-24).
    const question = await findQuestion("Krankmeldung zurücknehmen?");
    expect(questionText(question)).toBe("Lina Beispielkind, Mo 02.11.2026");
    expect(actions.cancelChildSick).not.toHaveBeenCalled();
    await answer(user, question, "Zurücknehmen");

    expect(actions.cancelChildSick).toHaveBeenCalledTimes(1);
    expect(actions.cancelChildSick).toHaveBeenCalledWith("absence-own");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Krankmeldung zurückgenommen.",
      ),
    );
    await waitFor(() => expect(question).not.toBeInTheDocument());
  });

  it("takes back nothing when the Schulbegleiter cancels the question", async () => {
    const user = userEvent.setup();
    renderDay({ childAbsences: [OWN] });

    await user.click(screen.getByRole("button", { name: "Zurücknehmen" }));
    const question = await findQuestion("Krankmeldung zurücknehmen?");
    await answer(user, question, "Abbrechen");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(actions.cancelChildSick).not.toHaveBeenCalled();
    expect(
      screen.getByText("Lina Beispielkind ist krank gemeldet"),
    ).toBeVisible();
  });

  it("shows the server's message when the report can no longer be taken back", async () => {
    actions.cancelChildSick.mockResolvedValue({
      ok: false,
      error: "Die Krankmeldung kann nicht mehr zurückgenommen werden.",
    });
    const user = userEvent.setup();
    renderDay({ childAbsences: [{ ...OWN, note: "Fieber" }] });

    expect(
      screen.getByText("Lina Beispielkind ist krank gemeldet"),
    ).toBeVisible();
    expect(screen.getByText("Fieber")).toBeVisible();
    const withdraw = screen.getByRole("button", { name: "Zurücknehmen" });
    await user.click(withdraw);
    const question = await findQuestion("Krankmeldung zurücknehmen?");
    await answer(user, question, "Zurücknehmen");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Die Krankmeldung kann nicht mehr zurückgenommen werden.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    // The question stays open, like every refused question in the app.
    expect(question).toBeInTheDocument();
    expect(
      within(question).getByRole("button", { name: "Zurücknehmen" }),
    ).toBeEnabled();
    expect(withdraw).toBeEnabled();
  });
});

// A handed-over month is locked for the Schulbegleiter's own changes. The key
// is the month without a leading zero, as the server lists them.
describe.each([
  ["November", MONDAY, "2026-11"],
  ["February", "2027-02-01", "2027-2"],
])("TabDay in a handed-over month (%s)", (_, date, monthKey) => {
  const ownEntries = (day: string) => ({
    date: day,
    events: [
      entry("work", { date: day }),
      entry("sick", { date: day, type: "SICK", times: null, child: null }),
    ],
    substituteOn: [
      {
        id: "block",
        date: day,
        childId: "mia",
        childName: "Mia Vertretungskind",
        startTime: "13:00",
        endTime: "14:00",
        vorviertelstunde: false,
        nachviertelstunde: false,
        sbRequestId: "request-1",
      },
    ],
  });

  it("offers no withdrawing, no undo and no new entry", () => {
    renderDay({ ...ownEntries(date), lockedMonths: [monthKey] });

    expect(screen.getByText(/gesperrt/)).toBeVisible();
    expect(screen.getByText("Krank · ganztägig")).toBeVisible();
    expect(card("Mia Vertretungskind")).toBeVisible();
    expect(deleteButtons()).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "Neuer Eintrag" }),
    ).not.toBeInTheDocument();
  });

  it("is not locked by another month's hand-over", () => {
    renderDay({ ...ownEntries(date), lockedMonths: ["2026-10", "2027-1"] });

    expect(screen.queryByText(/gesperrt/)).not.toBeInTheDocument();
    // The entry, the sick day and the Vertretung.
    expect(deleteButtons()).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Neuer Eintrag" })).toBeVisible();
  });
});

// The entries' dates and the Vertretungen are calendar dates (UTC midnight).
// Read in the device's time zone, they would move to the evening before in Los
// Angeles, or the Sunday entry would count for Monday on Kiritimati.
describe.each(NON_BERLIN_TIME_ZONES)("TabDay on a device in %s", (timeZone) => {
  runInTimeZone(timeZone);

  const vertretung = (date: string, childName: string): VertretungDay => ({
    id: `block-${date}`,
    date,
    childId: `child-${date}`,
    childName,
    startTime: "13:00",
    endTime: "14:00",
    vorviertelstunde: false,
    nachviertelstunde: false,
  });

  it("shows only the selected day's entries, Vertretungen and sick reports", () => {
    renderDay({
      events: [
        entry("sunday", { date: "2026-11-01", times: ["09:00", "10:00"] }),
        entry("monday", { times: ["08:00", "11:00"] }),
        entry("tuesday", { date: "2026-11-03", times: ["12:00", "13:00"] }),
      ],
      substituteOn: [
        vertretung("2026-11-01", "Sonja Sonntagskind"),
        vertretung(MONDAY, "Mia Vertretungskind"),
        vertretung("2026-11-03", "Dana Dienstagskind"),
      ],
      childAbsences: [
        {
          id: "sun",
          childId: TOM.id,
          date: "2026-11-01",
          note: null,
          createdByUserId: USER_ID,
        },
        {
          id: "tue",
          childId: TOM.id,
          date: "2026-11-03",
          note: null,
          createdByUserId: USER_ID,
        },
      ],
    });

    expect(card("Mia Vertretungskind")).toBeVisible();
    expect(screen.queryByText("Sonja Sonntagskind")).not.toBeInTheDocument();
    expect(screen.queryByText("Dana Dienstagskind")).not.toBeInTheDocument();
    expect(screen.queryByText(/krank gemeldet/)).not.toBeInTheDocument();

    expect(
      screen.getByRole("heading", { name: "Montag, 2. November" }),
    ).toBeVisible();
    expect(screen.getByText("08:00–11:00")).toBeVisible();
    expect(screen.queryByText("09:00–10:00")).not.toBeInTheDocument();
    expect(screen.queryByText("12:00–13:00")).not.toBeInTheDocument();
    // The entry's duration, and the day's total of only that entry.
    expect(
      screen.getAllByText("3h", { selector: "[data-slot='badge']" }),
    ).toHaveLength(2);
  });
});

// What the Schulbegleiter is planned for: the Stundenplan of the children they
// cover that day. A school holiday replaces a child's Stundenplan. The weekday
// is the calendar date's, also on devices in other time zones.
describe.each(NON_BERLIN_TIME_ZONES)(
  "TabDay: the day's Stundenplan and school holidays, on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    // The Stundenplan resolved per date, as the page hands it to the view.
    const TUESDAY = "2026-11-03";
    const block = (
      id: string,
      childId: string,
      date: string,
      startTime: string,
      endTime: string,
    ): DatedBlock => ({
      id,
      childId,
      date,
      weekday: date === MONDAY ? 0 : 1,
      startTime,
      endTime,
      source: "plan",
    });
    const SCHEDULES = [
      block("lina-afternoon", LINA.id, MONDAY, "12:00", "14:00"),
      block("lina-morning", LINA.id, MONDAY, "08:00", "11:00"),
      block("lina-tuesday", LINA.id, TUESDAY, "07:00", "09:00"),
      block("tom-monday", TOM.id, MONDAY, "09:00", "12:00"),
    ];
    // Lina is the Schulbegleiter's on Mondays, Tom only on Tuesdays.
    const WEEK = { mon: [LINA.id], tue: [LINA.id, TOM.id] };
    const ASSIGNMENTS = assignedOnWeekdays(WEEK);
    const stundenplan = () =>
      card("Stundenplan der Kinder").querySelectorAll("li");

    it("shows no Stundenplan on the own sick day, as in the week", () => {
      const plan = {
        schedules: SCHEDULES,
        assignedChildIdsByDate: ASSIGNMENTS,
      };
      renderDay(plan);
      expect(stundenplan()).toHaveLength(2);
      cleanup();
      renderDay({
        ...plan,
        events: [entry("sick", { type: "SICK", times: null, child: null })],
      });
      expect(screen.queryByText("Stundenplan der Kinder")).toBeNull();
    });

    it("lists the Monday blocks of the children assigned on Mondays, with the quarter hours once per day", () => {
      renderDay({ schedules: SCHEDULES, assignedChildIdsByDate: ASSIGNMENTS });

      const rows = Array.from(stundenplan()).map((li) => li.textContent);
      expect(rows).toEqual([
        "Lina Beispielkind08:00–11:00inkl. Vorviertelstunde · ab 07:45",
        "Lina Beispielkind12:00–14:00inkl. Nachviertelstunde · bis 14:15",
      ]);
    });

    it("shows a school holiday instead of the child's Stundenplan", () => {
      renderDay({
        schedules: SCHEDULES,
        assignedChildIdsByDate: assignedOnWeekdays({
          ...WEEK,
          mon: [LINA.id, TOM.id],
        }),
        childSchoolHolidays: [
          {
            childId: LINA.id,
            name: "Herbstferien",
            startDate: "2026-10-26",
            endDate: "2026-10-31",
          },
          {
            childId: LINA.id,
            name: "Herbstferien",
            startDate: "2026-10-26",
            endDate: "2026-11-06",
          },
          // Over already.
          {
            childId: TOM.id,
            name: "Brückentag",
            startDate: "2026-10-30",
            endDate: "2026-10-30",
          },
        ],
      });

      expect(card("Schulferien")).toHaveTextContent(
        "SchulferienLina Beispielkind · Herbstferien · bis 06.11.2026",
      );
      const rows = Array.from(stundenplan()).map((li) => li.textContent);
      expect(rows).toEqual(["Tom Testkind09:00–12:00"]);
    });

    it("lists every child on holiday", () => {
      renderDay({
        schedules: SCHEDULES,
        assignedChildIdsByDate: ASSIGNMENTS,
        childSchoolHolidays: [
          {
            childId: TOM.id,
            name: null,
            startDate: MONDAY,
            endDate: MONDAY,
          },
          {
            childId: LINA.id,
            name: "Herbstferien",
            startDate: "2026-10-26",
            endDate: "2026-11-06",
          },
        ],
      });

      const holidays = within(card("Schulferien")).getAllByRole("listitem");
      expect(holidays.map((li) => li.textContent)).toEqual([
        "Lina Beispielkind · Herbstferien · bis 06.11.2026",
        "Tom Testkind · bis 02.11.2026",
      ]);
      expect(
        screen.queryByText("Stundenplan der Kinder"),
      ).not.toBeInTheDocument();
    });
  },
);

// The end-to-end tests find the day's work entries by these roles (from the
// branch of the Playwright smoke tests).
describe("TabDay: the list of work entries the browser tests find", () => {
  it("lists the day's work and indirect entries as the list Arbeitseinträge, one item each", () => {
    renderDay({
      events: [
        entry("work"),
        entry("indirect", { type: "INDIRECT", times: ["13:00", "14:00"] }),
        entry("sick", { type: "SICK", times: null }),
      ],
    });

    const list = screen.getByRole("list", { name: "Arbeitseinträge" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    // The sick day has a card of its own, outside the list.
    expect(screen.getByText("Krank · ganztägig")).toBeInTheDocument();
    expect(within(list).queryByText("Krank · ganztägig")).toBeNull();
  });

  it("shows no list of work entries on a day without any", () => {
    renderDay();

    expect(screen.queryByRole("list", { name: "Arbeitseinträge" })).toBeNull();
  });
});
