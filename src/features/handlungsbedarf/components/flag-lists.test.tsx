import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProblemFlag } from "../schemas";

// The Krankheitsfälle and Weitere Fälle of /admin/handlungsbedarf, since the
// page also shows days before today (decided 2026-12-21): what happened on
// an earlier day is told in the past tense and listed below today's and
// upcoming items; a Stundenplan block without a Schulbegleiter is one item
// with its open dates, checked from today to 365 days ahead, and the list
// says so when the period reaches past either end.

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

  it("lists past over-Stundenplan hours below today's items", () => {
    const over = (date: string): OtherFlag => ({
      kind: "BOOKED_HOURS_OVER_SCHEDULE",
      date,
      childId: "c2",
      childName: "Ben Muster",
      bookedMinutes: 300,
      scheduledMinutes: 240,
    });
    render(
      <OtherFlagsList
        flags={[
          unassigned(["2026-12-21"]),
          over("2026-12-15"),
          over("2026-12-17"),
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
      "17.12.2026",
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
