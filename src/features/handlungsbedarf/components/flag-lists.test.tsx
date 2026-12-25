import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProblemFlag } from "../schemas";
import {
  answer,
  findQuestion,
  questionText,
} from "../../../../tests/confirm-dialog";

// The Krankheitsfälle and Weitere Fälle of /admin/handlungsbedarf, since the
// page also shows days before today (decided 2026-12-21): what happened on
// an earlier day is told in the past tense and listed below today's and
// upcoming items; a Stundenplan block without a Schulbegleiter is one item
// with its open dates, checked from today to 365 days ahead, and the list
// says so when the period reaches past either end. Work outside the
// Stundenplan and two Schulbegleiter at once (decided 2026-12-21) name the
// Schulbegleiter, the day with its weekday, the times, and the plan compared
// with: today's, as the Stundenplan keeps no history.

// The Server Action that deletes an entry: a mock that returns an
// ActionResult like the real one.
const deleteWorkEvent = vi.hoisted(() => vi.fn());
const createVertretung = vi.hoisted(() => vi.fn());
const updateVertretung = vi.hoisted(() => vi.fn());
const getChildDay = vi.hoisted(() => vi.fn());
const listBusyTimes = vi.hoisted(() => vi.fn());
const listSick = vi.hoisted(() => vi.fn());
vi.mock("@/features/children/actions", () => ({
  createVertretungAction: createVertretung,
  updateVertretungAction: updateVertretung,
  deleteVertretungAction: vi.fn(),
  deleteWorkEventAsAdminAction: deleteWorkEvent,
  getChildDayAction: getChildDay,
  listBusyTimesAction: listBusyTimes,
  listSickSchoolAssistantsAction: listSick,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { toast } from "sonner";
import type { SerializedChildDay } from "@/features/children/serialize";
import { SickFlagsList } from "./sick-flags-list";
import { OtherFlagsList } from "./other-flags-list";

const TODAY = "2026-12-21";

type SickFlag = Parameters<typeof SickFlagsList>[0]["flags"][number];
type OtherFlag = Parameters<typeof OtherFlagsList>[0]["flags"][number];

function sickFlags(date: string): SickFlag[] {
  const child = { childId: "c1", childName: "Mia Beispiel", date };
  return [
    {
      kind: "SB_SICK_NO_SUBSTITUTE",
      ...child,
      sbUserId: "u1",
      sbName: "Anna Adler",
      sbProfileId: "p1",
      open: null,
    },
    {
      kind: "SUBSTITUTE_ALSO_SICK",
      ...child,
      substituteUserId: "u2",
      substituteName: "Ben Kurz",
      vertretungId: "v1",
      replacedProfileId: "p1",
      replacedName: "Anna Adler",
      startTime: "08:00",
      endTime: "10:00",
    },
    {
      kind: "CHILD_ABSENT_BUT_WORK_BOOKED",
      ...child,
      workEventId: "e1",
      workUserId: "u3",
      workUserName: "Cem Demir",
      workStart: "08:00",
      workEnd: "12:00",
      absenceNote: null,
    },
    { kind: "CHILD_ABSENT_INFO", ...child, absenceNote: "Fieber" },
  ] satisfies ProblemFlag[];
}

function hints(): string[] {
  return screen
    .getAllByRole("listitem")
    .map((item) => item.querySelector("p")?.textContent ?? "");
}

describe("SickFlagsList", () => {
  it("tells a day before today in the past tense", () => {
    render(
      <SickFlagsList
        flags={sickFlags("2026-12-18")}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );

    expect(hints()).toEqual([
      "Schulbegleiter Anna Adler war krank — keine Vertretung eingetragen.",
      "Vertretung für Anna Adler durch Ben Kurz – Ben Kurz war an diesem Tag selbst krank gemeldet.",
      "Kind war krank gemeldet, aber Cem Demir hat 08:00–12:00 gebucht.",
      "Kind war krank gemeldet. Notiz: „Fieber“.",
    ]);
  });

  it.each([
    ["today", TODAY],
    ["a later day", "2026-12-22"],
  ])("tells %s in the present tense", (_, date) => {
    render(
      <SickFlagsList
        flags={sickFlags(date)}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );

    expect(hints()).toEqual([
      "Schulbegleiter Anna Adler ist krank — noch keine Vertretung eingetragen.",
      "Vertretung für Anna Adler durch Ben Kurz – Ben Kurz ist an diesem Tag selbst krank gemeldet.",
      "Kind ist als krank markiert, aber Cem Demir hat 08:00–12:00 gebucht.",
      "Kind ist krank gemeldet. Notiz: „Fieber“.",
    ]);
  });

  it.each([
    [
      "a day before today",
      "2026-12-18",
      "Schulbegleiter Anna Adler war krank — nur teilweise vertreten, offen: 09:00–10:00 Uhr.",
    ],
    [
      "today",
      TODAY,
      "Schulbegleiter Anna Adler ist krank — nur teilweise vertreten, noch offen: 09:00–10:00 Uhr.",
    ],
  ])(
    "names the time still open on %s when a Vertretung covers a part",
    (_, date, hint) => {
      const [first] = sickFlags(date);
      render(
        <SickFlagsList
          flags={[
            { ...first, open: [{ start: "09:00", end: "10:00" }] } as SickFlag,
          ]}
          schoolAssistantOptions={[]}
          today={TODAY}
        />,
      );

      expect(hints()).toEqual([hint]);
    },
  );

  it("says when the period has none", () => {
    render(
      <SickFlagsList
        flags={[]}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );

    expect(
      screen.getByText("Keine Krankheitsfälle im gewählten Zeitraum."),
    ).toBeInTheDocument();
  });
});

describe("SickFlagsList with past days", () => {
  it("lists today's and upcoming cases first, then the past ones, most recent first", () => {
    const flags: SickFlag[] = [
      ...sickFlags("2026-12-15").slice(0, 1),
      ...sickFlags("2026-12-18").slice(0, 1),
      ...sickFlags("2026-12-22").slice(0, 1),
      ...sickFlags("2026-12-16").slice(3),
      ...sickFlags("2026-12-21").slice(3),
    ];
    render(
      <SickFlagsList
        flags={flags}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );

    const current = screen.getByRole("heading", {
      name: "Heute und demnächst (2)",
    }).parentElement as HTMLElement;
    const past = screen.getByRole("heading", { name: "Vergangene Tage (3)" })
      .parentElement as HTMLElement;
    const dates = (group: HTMLElement) =>
      within(group)
        .getAllByRole("listitem")
        .map((item) => item.textContent?.match(/\d\d\.\d\d\.\d{4}/)?.[0]);
    // By kind as the facade lists them, then by date.
    expect(dates(current)).toEqual(["22.12.2026", "21.12.2026"]);
    expect(dates(past)).toEqual(["18.12.2026", "15.12.2026", "16.12.2026"]);
  });

  it("has no group headings without past cases", () => {
    render(
      <SickFlagsList
        flags={sickFlags(TODAY)}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );

    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
  });

  it("shows only the past group when there are only past cases", () => {
    render(
      <SickFlagsList
        flags={sickFlags("2026-12-18")}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );

    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
      "Vergangene Tage (4)",
    ]);
  });
});

// "Vertretung eintragen" and "Vertretung ändern" open the calendar's
// Vertretung card (decided by the developer 2026-12-24): the person who is
// out preselected as one line, "Wer springt ein?" with those free first,
// then those planned elsewhere, then those reported sick, disabled.
describe("SickFlagsList: arranging a Vertretung", () => {
  const PEOPLE = [
    { id: "p1", name: "Anna Adler" },
    { id: "p2", name: "Ben Kurz" },
    { id: "p3", name: "Cem Demir" },
    { id: "p4", name: "Dora Engel" },
  ];
  const ANNA = {
    id: "a1",
    profileId: "p1",
    userId: "u1",
    userName: "Anna Adler",
    weekday: 0,
    startTime: null,
    endTime: null,
    source: "plan" as const,
  };
  const BEN_FOR_ANNA = {
    id: "v1",
    substituteProfileId: "p2",
    substituteUserId: "u2",
    substituteUserName: "Ben Kurz",
    replacedProfileId: "p1",
    replacedUserName: "Anna Adler",
    date: TODAY,
    startTime: "08:00",
    endTime: "10:00",
  };
  /** Mia's Monday: at school 08:00–12:30, Anna there all of it, and sick. */
  function day(over: Partial<SerializedChildDay> = {}): SerializedChildDay {
    return {
      childId: "c1",
      childName: "Mia Beispiel",
      blocks: [{ id: "b1", startTime: "08:00", endTime: "12:30" }],
      weeklyBlocks: null,
      hasPlan: true,
      lessons: { day: null, weekly: [{ start: "08:00", end: "12:30" }] },
      assignments: [ANNA],
      weeklyAssignments: [ANNA],
      vertretungen: [],
      sickUserIds: ["u1"],
      absent: false,
      holiday: false,
      ...over,
    };
  }

  beforeEach(() => {
    createVertretung.mockReset().mockResolvedValue({ ok: true, data: {} });
    updateVertretung.mockReset().mockResolvedValue({ ok: true, data: {} });
    getChildDay.mockReset().mockResolvedValue({ ok: true, data: day() });
    // Ben is with another child until 10:00; Dora is sick that day.
    listBusyTimes.mockReset().mockResolvedValue({
      ok: true,
      data: [
        {
          profileId: "p2",
          childName: "Ida Winter",
          start: "08:00",
          end: "10:00",
        },
      ],
    });
    listSick.mockReset().mockResolvedValue({ ok: true, data: ["p4"] });
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  async function openAction(name: string, flags = sickFlags(TODAY)) {
    const user = userEvent.setup();
    render(
      <SickFlagsList
        flags={flags}
        schoolAssistantOptions={PEOPLE}
        today={TODAY}
      />,
    );
    await user.click(screen.getByRole("button", { name }));
    const card = within(await screen.findByRole("dialog"));
    return { user, card };
  }

  async function pick(
    user: ReturnType<typeof userEvent.setup>,
    card: ReturnType<typeof within>,
    name: string,
  ) {
    await user.click(await card.findByRole("combobox"));
    await waitFor(() =>
      expect(screen.getByText("Krank gemeldet")).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("option", { name: new RegExp(name) }));
  }

  it("preselects the sick person and covers all of their time, offering the free first and the sick disabled", async () => {
    const { user, card } = await openAction("Vertretung eintragen");

    expect(getChildDay).toHaveBeenCalledWith("c1", TODAY);
    expect(card.getByText("Mia Beispiel, Mo 21.12.2026")).toBeInTheDocument();
    expect(
      (await card.findByText("Wer fällt aus?")).parentElement,
    ).toHaveTextContent("Wer fällt aus?Anna Adler (krank) · 08:00–12:30");
    expect(
      card.getByRole("checkbox", { name: "Die ganze Zeit von Anna Adler" }),
    ).toBeChecked();

    await user.click(card.getByRole("combobox"));
    await waitFor(() =>
      expect(screen.getByText("Krank gemeldet")).toBeInTheDocument(),
    );
    // Anna is out, so not offered.
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Cem Demir",
      "Ben Kurzhat 08:00–10:00 bei Ida Winter",
      "Dora Engelan diesem Tag krank gemeldet",
    ]);
    expect(screen.getByRole("option", { name: /Dora Engel/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("option", { name: /Cem Demir/ }));
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(createVertretung).toHaveBeenCalledExactlyOnceWith({
        childId: "c1",
        date: TODAY,
        replacedProfileId: "p1",
        substituteProfileId: "p3",
        startTime: null,
        endTime: null,
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("Vertretung gespeichert.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("covers only the time still open when a part is covered already", async () => {
    getChildDay.mockResolvedValue({
      ok: true,
      data: day({
        vertretungen: [
          { ...BEN_FOR_ANNA, startTime: "09:00", endTime: "10:00" },
        ],
      }),
    });
    const { user, card } = await openAction("Vertretung eintragen");

    expect(
      (await card.findByText("Wer fällt aus?")).parentElement,
    ).toHaveTextContent("Anna Adler (krank) · 08:00–09:00, 10:00–12:30");
    await pick(user, card, "Cem Demir");
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    // One call for both times, saved together or not at all.
    await waitFor(() =>
      expect(createVertretung).toHaveBeenCalledExactlyOnceWith({
        childId: "c1",
        date: TODAY,
        replacedProfileId: "p1",
        substituteProfileId: "p3",
        times: [
          { startTime: "08:00", endTime: "09:00" },
          { startTime: "10:00", endTime: "12:30" },
        ],
      }),
    );
  });

  it("hands a sick substitute's Vertretung to someone else, for the same time", async () => {
    getChildDay.mockResolvedValue({
      ok: true,
      data: day({ vertretungen: [BEN_FOR_ANNA], sickUserIds: ["u1", "u2"] }),
    });
    listSick.mockResolvedValue({ ok: true, data: ["p2", "p4"] });
    const { user, card } = await openAction("Vertretung ändern");

    expect(await card.findByText("Vertretung bearbeiten")).toBeInTheDocument();
    expect(card.getByText("Wer fällt aus?").parentElement).toHaveTextContent(
      "Anna Adler (krank) · 08:00–10:00",
    );
    await user.click(card.getByRole("combobox"));
    await waitFor(() =>
      expect(screen.getByText("Krank gemeldet")).toBeInTheDocument(),
    );
    // Ben, sick himself, is offered last and disabled, as Dora.
    expect(
      screen
        .getAllByRole("option")
        .map((o) => [o.textContent, o.getAttribute("aria-disabled")]),
    ).toEqual([
      ["Cem Demir", "false"],
      ["Ben Kurzan diesem Tag krank gemeldet", "true"],
      ["Dora Engelan diesem Tag krank gemeldet", "true"],
    ]);
    await user.click(screen.getByRole("option", { name: /Cem Demir/ }));
    await user.click(card.getByRole("button", { name: "Speichern" }));

    await waitFor(() =>
      expect(updateVertretung).toHaveBeenCalledExactlyOnceWith("v1", {
        substituteProfileId: "p3",
        startTime: "08:00",
        endTime: "10:00",
      }),
    );
    expect(createVertretung).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Vertretung aktualisiert.");
  });

  it("shows the server's refusal in the card, and keeps it open", async () => {
    createVertretung.mockResolvedValue({ ok: false, error: "Schon weg." });
    const { user, card } = await openAction("Vertretung eintragen");

    await pick(user, card, "Cem Demir");
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    expect(await card.findByText("Schon weg.")).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says why the child's day could not be loaded", async () => {
    getChildDay.mockResolvedValue({ ok: false, error: "Kind nicht gefunden." });
    const { card } = await openAction("Vertretung eintragen");

    expect(await card.findByText("Kind nicht gefunden.")).toBeInTheDocument();
  });

  it("says when the Vertretung to change is gone", async () => {
    const { card } = await openAction("Vertretung ändern");

    expect(
      await card.findByText(
        "Diese Vertretung gibt es nicht mehr. Bitte die Seite neu laden.",
      ),
    ).toBeInTheDocument();
  });
});

// Work booked on a day the child is reported sick: the page names the entry
// "Arbeitszeit", as the data-subject export does, never by the code of its
// type in the database (WORK).
describe("SickFlagsList: Arbeitszeit on a child's sick day", () => {
  const remove = deleteWorkEvent;

  beforeEach(() => {
    remove.mockReset().mockResolvedValue({ ok: true, data: { success: true } });
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  /** Cem Demir's work for Mia on her sick day, with times or without. */
  function workOnSickDay(
    date: string,
    times: { workStart: string | null; workEnd: string | null },
  ): Extract<SickFlag, { kind: "CHILD_ABSENT_BUT_WORK_BOOKED" }> {
    return {
      kind: "CHILD_ABSENT_BUT_WORK_BOOKED",
      date,
      childId: "c1",
      childName: "Mia Beispiel",
      workEventId: "e1",
      workUserId: "u3",
      workUserName: "Cem Demir",
      absenceNote: null,
      ...times,
    };
  }

  it.each([
    ["a day before today", "2026-12-18"],
    ["today", TODAY],
  ])("calls the entry Arbeitszeit on %s, also without times", (_, date) => {
    render(
      <SickFlagsList
        flags={[
          ...sickFlags(date),
          workOnSickDay(date, { workStart: null, workEnd: null }),
        ]}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );

    // Cem Demir's two items: 08:00–12:00 (from sickFlags), and no times.
    const work = screen
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.includes("Cem Demir"));
    expect(work.map((item) => item.querySelector("p")?.textContent)).toEqual(
      date < TODAY
        ? [
            "Kind war krank gemeldet, aber Cem Demir hat 08:00–12:00 gebucht.",
            "Kind war krank gemeldet, aber Cem Demir hat Arbeitszeit gebucht.",
          ]
        : [
            "Kind ist als krank markiert, aber Cem Demir hat 08:00–12:00 gebucht.",
            "Kind ist als krank markiert, aber Cem Demir hat Arbeitszeit gebucht.",
          ],
    );
    for (const item of work) {
      expect(
        within(item).getByText("Arbeitszeit trotz Krankheit"),
      ).toBeInTheDocument();
      expect(
        within(item).getByRole("button", { name: "Arbeitszeit löschen" }),
      ).toBeInTheDocument();
    }
    expect(document.body.textContent).not.toMatch(/WORK/);
  });

  // The question is the app's own dialog, never the browser's box (decided
  // 2026-12-24).
  const QUESTION = "Arbeitszeit löschen?";

  it("deletes the entry after asking, and says so", async () => {
    const user = userEvent.setup();
    render(
      <SickFlagsList
        flags={[workOnSickDay(TODAY, { workStart: "08:00", workEnd: "12:00" })]}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "Arbeitszeit löschen" }),
    );

    const question = await findQuestion(QUESTION);
    expect(questionText(question)).toBe(
      "Arbeitszeit von Cem Demir bei Mia Beispiel am Mo 21.12.2026, 08:00–12:00 wirklich löschen?",
    );
    expect(remove).not.toHaveBeenCalled();
    await answer(user, question, "Löschen");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Arbeitszeit gelöscht."),
    );
    expect(remove).toHaveBeenCalledWith("e1");
    expect(toast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(question).not.toBeInTheDocument());
  });

  // Decided 2026-12-22: the question names whose entry it is, the child, the
  // day and the time, so an admin sees which of two similar items they
  // delete. The items themselves stay as they are.
  it("asks about the entry of the item clicked: Schulbegleiter, child, day and time", async () => {
    const user = userEvent.setup();
    const friday = "2026-12-18";
    render(
      <SickFlagsList
        flags={[
          workOnSickDay(friday, { workStart: "08:00", workEnd: "12:00" }),
          {
            ...workOnSickDay(friday, { workStart: "13:00", workEnd: "15:30" }),
            workEventId: "e2",
            workUserId: "u4",
            workUserName: "Dora Engel",
            childId: "c2",
            childName: "Leo Probe",
          },
        ]}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );

    const [, second] = screen.getAllByRole("listitem");
    await user.click(
      within(second).getByRole("button", { name: "Arbeitszeit löschen" }),
    );

    const question = await findQuestion(QUESTION);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(questionText(question)).toBe(
      "Arbeitszeit von Dora Engel bei Leo Probe am Fr 18.12.2026, 13:00–15:30 wirklich löschen?",
    );
    await answer(user, question, "Löschen");
    await waitFor(() => expect(remove).toHaveBeenCalledWith("e2"));
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no times", { workStart: null, workEnd: null }],
    ["no end", { workStart: "08:00", workEnd: null }],
  ])(
    "asks without times for an entry with %s, as its item says Arbeitszeit",
    async (_, times) => {
      const user = userEvent.setup();
      render(
        <SickFlagsList
          flags={[workOnSickDay(TODAY, times)]}
          schoolAssistantOptions={[]}
          today={TODAY}
        />,
      );

      await user.click(
        screen.getByRole("button", { name: "Arbeitszeit löschen" }),
      );

      expect(questionText(await findQuestion(QUESTION))).toBe(
        "Arbeitszeit von Cem Demir bei Mia Beispiel am Mo 21.12.2026 wirklich löschen?",
      );
      expect(remove).not.toHaveBeenCalled();
    },
  );

  it("deletes nothing when the admin cancels, and shows a refusal with the question still open", async () => {
    const user = userEvent.setup();
    render(
      <SickFlagsList
        flags={[workOnSickDay(TODAY, { workStart: "08:00", workEnd: "12:00" })]}
        schoolAssistantOptions={[]}
        today={TODAY}
      />,
    );
    const button = screen.getByRole("button", { name: "Arbeitszeit löschen" });

    await user.click(button);
    const cancelled = await findQuestion(QUESTION);
    await answer(user, cancelled, "Abbrechen");
    await waitFor(() => expect(cancelled).not.toBeInTheDocument());
    expect(remove).not.toHaveBeenCalled();

    remove.mockResolvedValue({ ok: false, error: "Nein." });
    await user.click(button);
    const refused = await findQuestion(QUESTION);
    await answer(user, refused, "Löschen");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nein."));
    expect(toast.success).not.toHaveBeenCalled();
    expect(refused).toBeInTheDocument();
  });
});

describe("OtherFlagsList", () => {
  /** An unstaffed Monday block of Mia's with the given open dates. */
  function unassigned(
    dates: string[],
  ): Extract<OtherFlag, { kind: "SCHEDULE_BLOCK_UNASSIGNED" }> {
    return {
      kind: "SCHEDULE_BLOCK_UNASSIGNED",
      date: dates[0],
      dates,
      weekday: 0,
      childId: "c1",
      childName: "Mia Beispiel",
      startTime: "08:00",
      endTime: "12:00",
    };
  }
  const NEXT_WEEK = { periodFrom: TODAY, periodTo: "2026-12-28" } as const;

  it.each([
    [
      "one date",
      ["2026-12-21"],
      "21.12.2026",
      "Stundenplan montags 08:00–12:00: kein Schulbegleiter zugewiesen und keine Vertretung eingetragen, am 21.12.2026.",
    ],
    [
      "up to three dates",
      ["2026-12-21", "2027-01-04", "2027-01-11"],
      "ab 21.12.2026",
      "Stundenplan montags 08:00–12:00: kein Schulbegleiter zugewiesen und keine Vertretung eingetragen, am 21.12.2026, 04.01.2027 und 11.01.2027.",
    ],
    [
      "more dates",
      Array.from({ length: 53 }, (_, i) =>
        new Date(Date.UTC(2026, 11, 21 + 7 * i)).toISOString().slice(0, 10),
      ),
      "ab 21.12.2026",
      "Stundenplan montags 08:00–12:00: kein Schulbegleiter zugewiesen und keine Vertretung eingetragen, 53 Termine im Zeitraum, vom 21.12.2026 bis 20.12.2027.",
    ],
  ])("shows an unstaffed block once, with %s", (_, dates, shownDate, hint) => {
    render(
      <OtherFlagsList
        flags={[unassigned(dates)]}
        {...NEXT_WEEK}
        today={TODAY}
      />,
    );

    const item = screen.getByRole("listitem");
    expect(within(item).getByText(shownDate)).toBeInTheDocument();
    expect(item.querySelector("p")).toHaveTextContent(hint);
  });

  it.each([
    ["sonntags", 6],
    ["mittwochs", 2],
  ])("names the weekday: %s", (adverb, weekday) => {
    render(
      <OtherFlagsList
        flags={[{ ...unassigned(["2026-12-27"]), weekday }]}
        {...NEXT_WEEK}
        today={TODAY}
      />,
    );

    expect(screen.getByRole("listitem")).toHaveTextContent(
      `Stundenplan ${adverb} 08:00–12:00`,
    );
  });

  it.each([
    [
      "the period starts before today",
      "2026-12-14",
      "2026-12-28",
      "Stundenplan-Blöcke ohne Schulbegleiter werden ab heute geprüft, nicht für vergangene Tage.",
    ],
    [
      "the period reaches 365 days ahead",
      TODAY,
      "2027-12-21",
      "Stundenplan-Blöcke ohne Schulbegleiter werden bis zum 21.12.2027 geprüft, 365 Tage im Voraus.",
    ],
    [
      "both",
      "2025-03-03",
      "2028-01-01",
      "Stundenplan-Blöcke ohne Schulbegleiter werden ab heute bis zum 21.12.2027 geprüft, 365 Tage im Voraus, nicht für vergangene Tage.",
    ],
  ] as const)(
    "says which days Stundenplan blocks are checked on when %s",
    (_, periodFrom, periodTo, note) => {
      render(
        <OtherFlagsList
          flags={[unassigned(["2026-12-21"])]}
          periodFrom={periodFrom}
          periodTo={periodTo}
          today={TODAY}
        />,
      );

      expect(screen.getByText(note)).toBeInTheDocument();
    },
  );

  it("says nothing about it for a period from today to before the horizon", () => {
    render(
      <OtherFlagsList
        flags={[unassigned(["2026-12-21"])]}
        periodFrom={TODAY}
        periodTo="2027-12-20"
        today={TODAY}
      />,
    );

    expect(screen.queryByText(/Stundenplan-Blöcke/)).not.toBeInTheDocument();
  });

  it("lists past work outside the Stundenplan below today's items", () => {
    const outside = (date: string): OtherFlag => ({
      kind: "WORK_OUTSIDE_SCHEDULE",
      date,
      childId: "c2",
      childName: "Ben Muster",
      workEventId: `e-${date}`,
      sbUserId: "u1",
      sbName: "Anna Schmidt",
      startTime: "08:00",
      endTime: "13:00",
      minutesOutside: 60,
      plan: {
        kind: "blocks",
        blocks: [{ startTime: "08:00", endTime: "12:00" }],
      },
    });
    render(
      <OtherFlagsList
        flags={[
          unassigned(["2026-12-21"]),
          outside("2026-12-15"),
          outside("2026-12-17"),
          { kind: "MISSING_SCHWEIGEPFLICHT", childId: "c3", childName: "Lea" },
        ]}
        periodFrom="2026-12-14"
        periodTo="2026-12-28"
        today={TODAY}
      />,
    );

    const current = screen.getByRole("heading", {
      name: "Heute und demnächst (2)",
    }).parentElement as HTMLElement;
    const past = screen.getByRole("heading", { name: "Vergangene Tage (2)" })
      .parentElement as HTMLElement;
    expect(
      within(current)
        .getAllByRole("listitem")
        .map((item) => item.querySelector(".font-medium")?.textContent),
    ).toEqual(["Mia Beispiel", "Lea"]);
    expect(within(past).getAllByRole("listitem")).toHaveLength(2);
    expect(within(past).getAllByRole("listitem")[0]).toHaveTextContent(
      "Do 17.12.2026",
    );
  });

  it("says when the period has none, with the note if it applies", () => {
    render(
      <OtherFlagsList
        flags={[]}
        periodFrom="2026-12-14"
        periodTo="2026-12-28"
        today={TODAY}
      />,
    );

    expect(
      screen.getByText(
        "Keine weiteren problematischen Fälle im gewählten Zeitraum.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/ab heute geprüft/)).toBeInTheDocument();
  });
});

describe("OtherFlagsList: work outside the Stundenplan and two at once", () => {
  const day = { date: "2026-12-14", childId: "c1", childName: "Mia Testkind" };
  const outside = {
    kind: "WORK_OUTSIDE_SCHEDULE",
    ...day,
    workEventId: "e1",
    sbUserId: "u1",
    sbName: "Anna Schmidt",
  } as const;
  const early = {
    ...outside,
    startTime: "07:45",
    endTime: "10:00",
    minutesOutside: 15,
    plan: {
      kind: "blocks",
      blocks: [{ startTime: "08:00", endTime: "12:00" }],
    },
  } satisfies OtherFlag;
  const together = {
    kind: "TWO_SCHULBEGLEITER_AT_ONCE",
    ...day,
    schulbegleiter: [
      { userId: "u1", name: "Anna Schmidt" },
      { userId: "u2", name: "Ben Kurz" },
    ],
    sharedTime: [
      { startTime: "09:00", endTime: "10:00" },
      { startTime: "11:00", endTime: "12:00" },
    ],
  } satisfies OtherFlag;
  const flags: OtherFlag[] = [
    early,
    {
      ...outside,
      startTime: "08:00",
      endTime: "15:00",
      minutesOutside: 60,
      plan: {
        kind: "blocks",
        blocks: [
          { startTime: "08:00", endTime: "12:00" },
          { startTime: "13:00", endTime: "15:00" },
        ],
      },
    },
    {
      ...outside,
      startTime: "08:00",
      endTime: "12:00",
      minutesOutside: 240,
      plan: { kind: "none" },
    },
    {
      ...outside,
      startTime: "08:00",
      endTime: "09:15",
      minutesOutside: 75,
      plan: { kind: "holiday", name: "Herbstferien" },
    },
    {
      ...outside,
      startTime: "08:00",
      endTime: "08:01",
      minutesOutside: 1,
      plan: { kind: "holiday", name: null },
    },
    together,
  ];

  it("names the Schulbegleiter, the times, the minutes outside and the plan compared with", () => {
    render(
      <OtherFlagsList
        flags={flags}
        periodFrom="2026-12-14"
        periodTo={TODAY}
        today={TODAY}
      />,
    );

    expect(hints()).toEqual([
      "Anna Schmidt · 07:45–10:00 · 15 Min. außerhalb (aktueller Plan 08:00–12:00)",
      "Anna Schmidt · 08:00–15:00 · 1 Std. außerhalb (aktueller Plan 08:00–12:00, 13:00–15:00)",
      "Anna Schmidt · 08:00–12:00 · 4 Std. außerhalb (aktuell kein Stundenplan)",
      "Anna Schmidt · 08:00–09:15 · 1 Std. 15 Min. außerhalb, schulfrei (Herbstferien)",
      "Anna Schmidt · 08:00–08:01 · 1 Min. außerhalb, schulfrei",
      "Anna Schmidt und Ben Kurz · gleichzeitig 09:00–10:00, 11:00–12:00",
    ]);
  });

  it("lists today's items first, then the past days, the most recent first", () => {
    render(
      <OtherFlagsList
        flags={[
          { ...early, date: "2026-12-15", childName: "Ben Muster" },
          { ...early, date: TODAY },
          { ...together, date: "2026-12-15" },
          { ...together, date: "2026-12-18" },
        ]}
        periodFrom="2026-12-14"
        periodTo="2026-12-28"
        today={TODAY}
      />,
    );

    const group = (name: string) =>
      within(screen.getByRole("heading", { name }).parentElement as HTMLElement)
        .getAllByRole("listitem")
        .map((item) => item.querySelector(".tabular-nums")?.textContent);
    expect(group("Heute und demnächst (1)")).toEqual(["Mo 21.12.2026"]);
    expect(group("Vergangene Tage (3)")).toEqual([
      "Di 15.12.2026",
      "Fr 18.12.2026",
      "Di 15.12.2026",
    ]);
  });

  it("gives the weekday to these items only: an unstaffed block keeps its own dates", () => {
    render(
      <OtherFlagsList
        flags={[
          {
            kind: "SCHEDULE_BLOCK_UNASSIGNED",
            date: TODAY,
            dates: [TODAY, "2026-12-28"],
            weekday: 0,
            childId: "c2",
            childName: "Ben Muster",
            startTime: "08:00",
            endTime: "12:00",
          },
          {
            kind: "SCHEDULE_BLOCK_UNASSIGNED",
            date: "2026-12-23",
            dates: ["2026-12-23"],
            weekday: 2,
            childId: "c3",
            childName: "Lea Probe",
            startTime: "08:00",
            endTime: "12:00",
          },
          { ...early, date: TODAY },
          { ...together, date: TODAY },
        ]}
        periodFrom={TODAY}
        periodTo="2026-12-28"
        today={TODAY}
      />,
    );

    expect(
      screen
        .getAllByRole("listitem")
        .map((item) => item.querySelector(".tabular-nums")?.textContent),
    ).toEqual([
      "ab 21.12.2026",
      "23.12.2026",
      "Mo 21.12.2026",
      "Mo 21.12.2026",
    ]);
  });

  it("shows the child, the day with its weekday and what kind of item it is", () => {
    render(
      <OtherFlagsList
        flags={flags}
        periodFrom="2026-12-14"
        periodTo={TODAY}
        today={TODAY}
      />,
    );

    const [first] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent("Mia Testkind");
    expect(first).toHaveTextContent("Mo 14.12.2026");
    expect(screen.getAllByText("Außerhalb Stundenplan")).toHaveLength(5);
    expect(screen.getAllByText("Zwei SB gleichzeitig")).toHaveLength(1);
    expect(screen.queryAllByRole("link")).toEqual([]);
  });
});
