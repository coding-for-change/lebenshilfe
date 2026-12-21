import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProblemFlag } from "../schemas";

// The Krankheitsfälle and Weitere Fälle of /admin/handlungsbedarf, since the
// page also shows days before today (decided 2026-12-21): what happened on
// an earlier day is told in the past tense, and a period that reaches past the
// Stundenplan check's horizon says how far it is checked.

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
