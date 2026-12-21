import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProblemFlag } from "../schemas";

// The Krankheitsfälle and Weitere Fälle of /admin/handlungsbedarf, since the
// page also shows days before today (decided 2026-12-21): what happened on
// an earlier day is told in the past tense, and a period that reaches past the
// Stundenplan check's horizon says how far it is checked. Work outside the
// Stundenplan and two Schulbegleiter at once (decided 2026-12-21) name the
// Schulbegleiter, the day with its weekday, the times, and the plan compared
// with: today's, as the Stundenplan keeps no history.

vi.mock("@/features/children/actions", () => ({
  createVertretungAction: vi.fn(),
  deleteWorkEventAsAdminAction: vi.fn(),
}));
vi.mock("@/features/children", () => ({
  SchoolAssistantCombobox: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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
    },
    {
      kind: "SUBSTITUTE_ALSO_SICK",
      ...child,
      substituteUserId: "u2",
      substituteName: "Ben Kurz",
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
      "Vertretung durch Ben Kurz, der/die selbst am gleichen Tag krank war.",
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
      "Vertretung durch Ben Kurz, der/die selbst am gleichen Tag krank ist.",
      "Kind ist als krank markiert, aber Cem Demir hat 08:00–12:00 gebucht.",
      "Kind ist krank gemeldet. Notiz: „Fieber“.",
    ]);
  });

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

describe("OtherFlagsList", () => {
  const unassigned: OtherFlag = {
    kind: "SCHEDULE_BLOCK_UNASSIGNED",
    date: "2026-12-14",
    childId: "c1",
    childName: "Mia Beispiel",
    startTime: "08:00",
    endTime: "12:00",
  };
  const HORIZON_NOTE =
    "Stundenplan-Blöcke ohne Schulbegleiter werden bis zum 21.12.2027 geprüft, 365 Tage im Voraus.";

  it("says how far ahead Stundenplan blocks are checked when the period reaches further", () => {
    render(
      <OtherFlagsList
        flags={[unassigned]}
        periodTo="2027-12-22"
        today={TODAY}
      />,
    );

    expect(screen.getByText(HORIZON_NOTE)).toBeInTheDocument();
    expect(screen.getByText("Mia Beispiel")).toBeInTheDocument();
  });

  it("says nothing about it up to the end of 'Nächste 365 Tage'", () => {
    render(
      <OtherFlagsList
        flags={[unassigned]}
        periodTo="2027-12-21"
        today={TODAY}
      />,
    );

    expect(screen.queryByText(HORIZON_NOTE)).not.toBeInTheDocument();
  });

  it("says when the period has none, with the note if it applies", () => {
    render(
      <OtherFlagsList
        flags={[]}
        periodTo="2030-01-01"
        today={TODAY}
      />,
    );

    expect(
      screen.getByText(
        "Keine weiteren problematischen Fälle im gewählten Zeitraum.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(HORIZON_NOTE)).toBeInTheDocument();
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
  const flags: OtherFlag[] = [
    {
      ...outside,
      startTime: "07:45",
      endTime: "10:00",
      minutesOutside: 15,
      plan: {
        kind: "blocks",
        blocks: [{ startTime: "08:00", endTime: "12:00" }],
      },
    },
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
    {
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
    },
  ];

  it("names the Schulbegleiter, the times, the minutes outside and the plan compared with", () => {
    render(
      <OtherFlagsList
        flags={flags}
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

  it("shows the child, the day with its weekday and what kind of item it is", () => {
    render(
      <OtherFlagsList
        flags={flags}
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
