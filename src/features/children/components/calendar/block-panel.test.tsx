import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Fill } from "@/lib/calendar-fill";
import type { BlockPerson, BlockSection } from "../../child-day";
import type { SerializedAssignment } from "../../serialize";

// One panel per Stundenplan block (decided by the developer 2026-12-24):
// wherever the block is clicked, the same panel opens. On top the block's
// overview, below one card per person, at the bottom "Stundenplan bearbeiten"
// and "Block an diesem Tag entfernen". The section clicked only decides
// which card is open; the others are collapsed. Missing entries are violet
// with the "−", like the calendar, and a span that runs until now says
// "(bis jetzt)".

const actions = vi.hoisted(() => ({
  changeAssignmentAction: vi.fn(),
  resetAssignmentDayAction: vi.fn(),
  listAssignmentVersionsFromAction: vi.fn(),
  listPlanVersionsFromAction: vi.fn(),
  updateVertretungAction: vi.fn(),
  deleteVertretungAction: vi.fn(),
  createVertretungAction: vi.fn(),
  listBusyTimesAction: vi.fn(),
  listSickSchoolAssistantsAction: vi.fn(),
  deleteWorkEventAsAdminAction: vi.fn(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import {
  BlockPanel,
  PersonMissingLines,
  cardKey,
  missingTimes,
  type PanelBlock,
} from "./block-panel";
import type { DayContext } from "./block-sections";

const DATE = "2026-10-22"; // a Thursday
const assignment = (
  id: string,
  profileId: string,
  userName: string,
  startTime: string,
  endTime: string,
): SerializedAssignment => ({
  id,
  profileId,
  userId: `user-${profileId}`,
  userName,
  weekday: 3,
  startTime,
  endTime,
  source: "plan",
});
const LEA = assignment("a-lea", "lea", "Lea Hoffmann", "08:00", "10:00");
const JONAS = assignment("a-jonas", "jonas", "Jonas Vogel", "10:00", "12:30");

const section = (a: SerializedAssignment, lane = 0): BlockSection => ({
  key: a.id,
  kind: "assigned",
  name: a.userName,
  profileId: a.profileId,
  userId: a.userId,
  assignmentId: a.id,
  vertretungId: null,
  sick: false,
  ghosts: [],
  lane,
  lanes: 1,
  start: a.startTime!,
  end: a.endTime!,
});
const LEA_SECTION = section(LEA);
const JONAS_SECTION = section(JONAS);

const person = (
  name: string,
  spans: BlockPerson["spans"],
  missing: BlockPerson["missing"] = [],
): BlockPerson => ({ name, vertretung: false, spans, out: null, missing });

const MISSING: Fill[] = [{ kind: "planMissing", start: "10:00", end: "10:59" }];

const BOX: PanelBlock = {
  block: { start: "08:00", end: "12:30" },
  fills: MISSING,
  sections: [LEA_SECTION, JONAS_SECTION],
  people: [
    person("Lea Hoffmann", [{ start: "08:00", end: "10:00" }]),
    person(
      "Jonas Vogel",
      [{ start: "10:00", end: "12:30" }],
      [{ start: "10:00", end: "10:59", running: true }],
    ),
  ],
  unassigned: [],
  sickOpen: [],
  entries: [
    {
      id: "entry-lea",
      start: "08:00",
      end: "10:00",
      userId: "user-lea",
      userName: "Lea Hoffmann",
      signed: true,
      note: null,
    },
  ],
};

function context(over: Partial<DayContext> = {}): DayContext {
  return {
    childId: "child-1",
    childName: "Finn Sommer",
    isoDate: DATE,
    lessons: {
      day: [{ start: "08:00", end: "12:30" }],
      weekly: [{ start: "08:00", end: "12:30" }],
    },
    hasPlan: true,
    blocks: [{ start: "08:00", end: "12:30" }],
    assignments: [LEA, JONAS],
    weeklyAssignments: [LEA, JONAS],
    vertretungen: [],
    entries: [
      {
        id: "entry-lea",
        start: "08:00",
        end: "10:00",
        userId: "user-lea",
        userName: "Lea Hoffmann",
        indirect: false,
        reported: false,
        signed: true,
        note: null,
      },
    ],
    schoolAssistantOptions: [
      { id: "lea", name: "Lea Hoffmann" },
      { id: "jonas", name: "Jonas Vogel" },
    ],
    onChanged: vi.fn(),
    ...over,
  };
}

function renderPanel(props: Partial<Parameters<typeof BlockPanel>[0]> = {}) {
  const user = userEvent.setup();
  const handlers = {
    onResetDay: vi.fn(),
    onEditSchedule: vi.fn(),
    onDelete: vi.fn(),
    onClose: vi.fn(),
  };
  render(
    <BlockPanel
      box={BOX}
      dayChanged={false}
      context={context()}
      focus={null}
      {...handlers}
      {...props}
    />,
  );
  return { user, ...handlers };
}

const card = (name: RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  actions.listBusyTimesAction.mockResolvedValue({ ok: true, data: [] });
  actions.listSickSchoolAssistantsAction.mockResolvedValue({
    ok: true,
    data: [],
  });
  actions.listPlanVersionsFromAction.mockResolvedValue({ ok: true, data: [] });
  actions.listAssignmentVersionsFromAction.mockResolvedValue({
    ok: true,
    data: [],
  });
});

describe("BlockPanel", () => {
  it("shows the block's overview and one card per person, the clicked one open", async () => {
    const { user } = renderPanel({ focus: cardKey(JONAS_SECTION) });

    expect(screen.getByText("08:00–12:30")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Stundenplan bearbeiten" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Block an diesem Tag entfernen" }),
    ).toBeInTheDocument();

    const lea = card(/^Lea Hoffmann · 08:00–10:00/);
    const jonas = card(/^Jonas Vogel · 10:00–12:30/);
    // What changes the block itself comes last.
    expect(
      screen
        .getAllByRole("button")
        .slice(-2)
        .map((b) => b.textContent),
    ).toEqual(["Stundenplan bearbeiten", "Block an diesem Tag entfernen"]);
    expect(lea).toHaveAttribute("aria-expanded", "false");
    expect(jonas).toHaveAttribute("aria-expanded", "true");
    // Jonas's card: what is there; his Zuweisung opens with "Bearbeiten"
    // (decided by the developer 2026-12-25).
    expect(screen.queryByLabelText("Von")).toBeNull();
    expect(screen.getByText("Kein Eintrag an diesem Tag.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));
    expect(screen.getByLabelText("Von")).toHaveValue("10:00");
    // His card carries his marks.
    expect(jonas.querySelector('[data-badge="minus"]')).not.toBeNull();

    // Another card opens, the first one closes.
    await user.click(lea);
    expect(lea).toHaveAttribute("aria-expanded", "true");
    expect(jonas).toHaveAttribute("aria-expanded", "false");
    // Lea's card lists her entries, with "Löschen".
    expect(screen.getByText("Einträge an diesem Tag")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));
    expect(screen.getByLabelText("Von")).toHaveValue("08:00");
    // Back to what is there, without saving.
    await user.click(screen.getByRole("button", { name: "Zurück" }));
    expect(screen.queryByLabelText("Von")).toBeNull();
    expect(screen.getByText("Einträge an diesem Tag")).toBeInTheDocument();
  });

  it("keeps every card collapsed when the block's time was clicked", () => {
    renderPanel();

    expect(card(/^Lea Hoffmann/)).toHaveAttribute("aria-expanded", "false");
    expect(card(/^Jonas Vogel/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Von")).toBeNull();
  });

  it("lists each person's entries in their card, not once more on top", () => {
    renderPanel();

    // Lea has a card: her entry is not listed in the overview.
    expect(screen.queryByText("Einträge an diesem Tag")).toBeNull();
    expect(screen.queryByRole("button", { name: /Löschen/ })).toBeNull();
  });

  it("names a Vertretung reported by the substitute, an entry made while sick, and a missing account", () => {
    const anna = {
      id: "entry-anna",
      start: "08:00",
      end: "12:00",
      userId: "user-anna",
      userName: "Anna Schmidt",
      indirect: false,
      reported: true,
      signed: true,
      note: null,
    };
    renderPanel({
      box: {
        ...BOX,
        people: [
          {
            ...person(
              "Daniela Huber",
              [{ start: "11:00", end: "12:30" }],
              [{ start: "11:00", end: "12:30" }],
            ),
            filledBy: ["Anna Schmidt"],
            noAccount: true,
          },
        ],
      },
      context: context({
        entries: [
          anna,
          { ...anna, id: "sick", reported: false, whileSick: true },
          // Another block's entry is not named here.
          {
            ...anna,
            id: "later",
            userName: "Ben Krause",
            start: "13:00",
            end: "14:00",
          },
        ],
      }),
    });

    const text = document.body.textContent;
    expect(text).toContain(
      "Vertretung selbst gemeldet: Anna Schmidt, 08:00–12:00 Uhr",
    );
    expect(text).toContain(
      "Anna Schmidt ist krank gemeldet, hat aber einen Eintrag 08:00–12:00 Uhr",
    );
    expect(text).toContain(
      "Ohne Eintrag von Daniela Huber (hat noch kein Konto): 11:00–12:30 Uhr – erfasst von Anna Schmidt",
    );
    expect(text).not.toContain("Ben Krause");
  });

  it('opens the block\'s times and closes itself on "Stundenplan bearbeiten"', async () => {
    const { user, onEditSchedule, onClose } = renderPanel();

    await user.click(
      screen.getByRole("button", { name: "Stundenplan bearbeiten" }),
    );

    expect(onEditSchedule).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("removes the block for the day, and goes back to the weekly Stundenplan where the day was changed", async () => {
    const { user, onDelete, onResetDay } = renderPanel({ dayChanged: true });

    expect(screen.getByText("Nur für diesen Tag geändert.")).toBeVisible();
    await user.click(
      screen.getByRole("button", {
        name: "Wieder den Wochenstundenplan verwenden",
      }),
    );
    expect(onResetDay).toHaveBeenCalledTimes(1);
    await user.click(
      screen.getByRole("button", { name: "Block an diesem Tag entfernen" }),
    );
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("is the tapped section's card for the new Zuweisung while placing", () => {
    renderPanel({
      context: context({
        placing: {
          kind: "assignment",
          date: DATE,
          person: { id: "mira", name: "Mira Albers" },
          onDone: vi.fn(),
        },
      }),
      placing: JONAS_SECTION,
    });

    // No overview and no cards: only what the tap is for.
    expect(
      screen.queryByRole("button", { name: "Block an diesem Tag entfernen" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Lea Hoffmann/ })).toBeNull();
    expect(screen.getByText(/Mira Albers/)).toBeInTheDocument();
  });
});

describe("missing entries in the panel", () => {
  it('are amber with the "−", like the calendar, and say "(bis jetzt)" for a span that runs until now', () => {
    render(<PersonMissingLines people={BOX.people} />);

    const line = screen.getByText(/^Ohne Eintrag von Jonas Vogel:/);
    expect(line).toHaveTextContent(
      "Ohne Eintrag von Jonas Vogel: 10:00–10:59 (bis jetzt)",
    );
    const row = line.parentElement!;
    expect(row).toHaveClass("text-cal-check-text");
    expect(row.querySelector('[data-badge="minus"]')).toHaveTextContent("−");
  });

  it('end with "Uhr" when they are over, and name only the running span', () => {
    expect(missingTimes([{ start: "08:00", end: "10:00" }])).toBe(
      "08:00–10:00 Uhr",
    );
    expect(
      missingTimes([
        { start: "08:00", end: "09:00" },
        { start: "10:00", end: "10:59", running: true },
      ]),
    ).toBe("08:00–09:00, 10:00–10:59 (bis jetzt)");
  });
});

describe("cardKey", () => {
  it("gives one card per person, per Vertretung and per gap", () => {
    expect(cardKey(LEA_SECTION)).toBe(cardKey({ ...LEA_SECTION, key: "x" }));
    expect(cardKey({ ...LEA_SECTION, kind: "sick" })).toBe(
      cardKey(LEA_SECTION),
    );
    expect(
      cardKey({ ...LEA_SECTION, kind: "substitute", vertretungId: "v-1" }),
    ).toBe("v:v-1");
    expect(cardKey({ ...LEA_SECTION, kind: "open", key: "gap-1" })).not.toBe(
      cardKey({ ...LEA_SECTION, kind: "open", key: "gap-2" }),
    );
  });
});
