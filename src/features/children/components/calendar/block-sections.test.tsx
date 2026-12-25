import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type { Fill } from "@/lib/calendar-fill";
import type { BlockSection, EntryView } from "../../child-day";
import type {
  SerializedAssignment,
  SerializedVertretung,
} from "../../serialize";

// The sections of a Stundenplan block in the child calendar (decided
// 2026-12-24): each section names who is there when, and a click opens what
// belongs to it. A Zuweisung opens "Zuweisung bearbeiten" with the person's
// entries of the day and "Löschen" (the admin's existing soft delete); a sick
// Schulbegleiter's section says nobody covers; time without Zuweisung opens a
// new Zuweisung for exactly that time; a Vertretung its form; a ghost of the
// weekly Zuweisung "Wieder hinzufügen". Sections under 30 minutes show
// initials, the full name in the label.

type Ok = ActionResult<{ success: true }>;
const ok: Ok = { ok: true, data: { success: true } };

const actions = vi.hoisted(() => ({
  changeAssignmentAction: vi.fn(),
  resetAssignmentDayAction:
    vi.fn<
      (
        childId: string,
        profileId: string,
        date: string,
        confirmed?: boolean,
      ) => Promise<Ok>
    >(),
  listAssignmentVersionsFromAction: vi.fn(),
  listPlanVersionsFromAction: vi.fn(),
  updateVertretungAction: vi.fn(),
  deleteVertretungAction: vi.fn(),
  createVertretungAction: vi.fn(),
  listBusyTimesAction: vi.fn(),
  listSickSchoolAssistantsAction: vi.fn(),
  deleteWorkEventAsAdminAction:
    vi.fn<(id: string) => Promise<ActionResult<{ success: true }>>>(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import {
  BlockSectionButton,
  BlockSectionRow,
  sectionBadges,
  sectionFills,
  sectionLabel,
  type DayContext,
} from "./block-sections";

const DATE = "2026-10-22"; // a Thursday
const LEA: SerializedAssignment = {
  id: "assignment-lea",
  profileId: "profile-lea",
  userId: "user-lea",
  userName: "Lea Hoffmann",
  weekday: 3,
  startTime: "08:00",
  endTime: "10:00",
  source: "plan",
};
const VERTRETUNG: SerializedVertretung = {
  id: "vertretung-1",
  substituteProfileId: "profile-mira",
  substituteUserId: "user-mira",
  substituteUserName: "Mira Albers",
  replacedProfileId: "profile-lea",
  replacedUserName: "Lea Hoffmann",
  date: DATE,
  startTime: null,
  endTime: null,
};
const ENTRY: EntryView = {
  id: "entry-1",
  start: "08:00",
  end: "10:00",
  userId: "user-lea",
  userName: "Lea Hoffmann",
  indirect: false,
  reported: false,
  signed: true,
  note: null,
};

function section(over: Partial<BlockSection>): BlockSection {
  return {
    key: "s",
    kind: "assigned",
    name: "Lea Hoffmann",
    profileId: "profile-lea",
    userId: "user-lea",
    assignmentId: LEA.id,
    vertretungId: null,
    sick: false,
    ghosts: [],
    lane: 0,
    lanes: 1,
    start: "08:00",
    end: "10:00",
    ...over,
  };
}

/** Lea's weekly Zuweisung a change for the day took away. */
const LEA_GHOST = {
  profileId: "profile-lea",
  name: "Lea Hoffmann",
  userId: "user-lea",
  start: "08:00",
  end: "10:00",
};

/** Time without Zuweisung where Lea is normally assigned. */
const gapWithGhost = (over: Partial<BlockSection> = {}) =>
  section({
    kind: "open",
    name: "",
    profileId: null,
    userId: null,
    assignmentId: null,
    ghosts: [LEA_GHOST],
    ...over,
  });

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
    assignments: [LEA],
    weeklyAssignments: [LEA],
    vertretungen: [VERTRETUNG],
    entries: [ENTRY],
    schoolAssistantOptions: [
      { id: "profile-lea", name: "Lea Hoffmann" },
      { id: "profile-mira", name: "Mira Albers" },
    ],
    onChanged: vi.fn(),
    ...over,
  };
}

function renderButton(s: BlockSection, ctx = context()) {
  const user = userEvent.setup();
  render(
    <div style={{ position: "relative", height: 400 }}>
      <BlockSectionButton
        section={s}
        boxStart="08:00"
        boxEnd="12:30"
        context={ctx}
      />
    </div>,
  );
  return { user, ctx };
}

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

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("a section's label", () => {
  it("names the kind, the person and the time", () => {
    expect(sectionLabel(section({}))).toBe(
      "Zuweisung Lea Hoffmann 08:00–10:00",
    );
    expect(sectionLabel(section({ kind: "sick" }))).toBe(
      "Schulbegleiter krank: Lea Hoffmann 08:00–10:00",
    );
    expect(
      sectionLabel(section({ kind: "substitute", name: "Mira Albers" })),
    ).toBe("Vertretung Mira Albers 08:00–10:00");
    expect(
      sectionLabel(
        section({ kind: "substitute", name: "Mira Albers", sick: true }),
      ),
    ).toBe("Vertretung Mira Albers 08:00–10:00, krank");
    expect(sectionLabel(section({ kind: "open", name: "" }))).toBe(
      "ohne Zuweisung, 08:00–10:00",
    );
    expect(sectionLabel(gapWithGhost())).toBe(
      "ohne Zuweisung, 08:00–10:00, Lea Hoffmann ist hier normalerweise eingeteilt (08:00–10:00)",
    );
  });

  it("shows initials in a section under 30 minutes, the full name in the label", () => {
    renderButton(section({ start: "08:00", end: "08:15" }));

    const button = screen.getByRole("button", {
      name: "Zuweisung Lea Hoffmann 08:00–08:15",
    });
    expect(button).toHaveTextContent("LH");
    expect(button).not.toHaveTextContent("Lea Hoffmann");
    expect(button).toHaveAttribute(
      "title",
      "Zuweisung Lea Hoffmann 08:00–08:15",
    );
  });
});

describe("a Zuweisung's section", () => {
  it("shows the person's entries of the day, and Zuweisung bearbeiten on “Bearbeiten”", async () => {
    const other: EntryView = {
      ...ENTRY,
      id: "entry-2",
      userId: "user-jonas",
      userName: "Jonas Vogel",
    };
    const { user } = renderButton(
      section({}),
      context({ entries: [ENTRY, other] }),
    );

    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    );

    const panel = await screen.findByRole("dialog");
    expect(panel).not.toHaveTextContent("Zuweisung bearbeiten");
    expect(panel).toHaveTextContent("Einträge an diesem Tag");
    expect(
      within(panel).getByRole("button", {
        name: "Eintrag 08:00–10:00 von Lea Hoffmann löschen",
      }),
    ).toBeInTheDocument();
    expect(panel).not.toHaveTextContent("Jonas Vogel");
    await user.click(within(panel).getByRole("button", { name: "Bearbeiten" }));
    expect(panel).toHaveTextContent("Zuweisung bearbeiten · Lea Hoffmann");
  });

  it("deletes an entry after asking in the app's own dialog, with the admin's soft delete", async () => {
    actions.deleteWorkEventAsAdminAction.mockResolvedValue(ok);
    const { user, ctx } = renderButton(section({}));

    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Eintrag 08:00–10:00 von Lea Hoffmann löschen",
      }),
    );

    const question = await screen.findByRole("dialog", {
      name: "Eintrag 08:00–10:00 von Lea Hoffmann löschen?",
    });
    expect(question).toHaveTextContent(
      "Er lässt sich in der Historie des Kindes wiederherstellen.",
    );
    expect(actions.deleteWorkEventAsAdminAction).not.toHaveBeenCalled();
    await user.click(within(question).getByRole("button", { name: "Löschen" }));
    await waitFor(() =>
      expect(actions.deleteWorkEventAsAdminAction).toHaveBeenCalledWith(
        "entry-1",
      ),
    );
    await waitFor(() => expect(ctx.onChanged).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith("Eintrag gelöscht.");
  });

  it("deletes nothing when the admin says no, and keeps the details open", async () => {
    const { user, ctx } = renderButton(section({}));

    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Eintrag 08:00–10:00 von Lea Hoffmann löschen",
      }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", {
          name: "Eintrag 08:00–10:00 von Lea Hoffmann löschen?",
        }),
      ).getByRole("button", { name: "Abbrechen" }),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /löschen\?$/ }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Einträge an diesem Tag")).toBeVisible();
    expect(actions.deleteWorkEventAsAdminAction).not.toHaveBeenCalled();
    expect(ctx.onChanged).not.toHaveBeenCalled();
  });

  it("says so when a deletion is refused, and keeps the entry", async () => {
    actions.deleteWorkEventAsAdminAction.mockResolvedValue({
      ok: false,
      error: "Der Monat ist abgeschlossen.",
    });
    const { user, ctx } = renderButton(section({}));

    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Eintrag 08:00–10:00 von Lea Hoffmann löschen",
      }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", {
          name: "Eintrag 08:00–10:00 von Lea Hoffmann löschen?",
        }),
      ).getByRole("button", { name: "Löschen" }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Der Monat ist abgeschlossen."),
    );
    expect(ctx.onChanged).not.toHaveBeenCalled();
  });

  it("puts no mark on a Zuweisung inside the Stundenplan", () => {
    renderButton(section({}));

    const button = screen.getByRole("button", {
      name: "Zuweisung Lea Hoffmann 08:00–10:00",
    });
    expect(button.querySelector("[data-badge]")).toBeNull();
  });

  // Decided by the developer 2026-12-24: each mark a solid circle in the
  // section's corner, side by side, its meaning in the label and tooltip.
  it("puts a short section's marks side by side, and names them", () => {
    const fills: Fill[] = [
      { start: "08:00", end: "10:00", kind: "planMissing" },
    ];
    expect(sectionBadges(section({ kind: "substitute" }), fills)).toEqual([
      "minus",
      "vertretung",
    ]);
    // The missing entry is someone else's: nobody waits for one of theirs.
    expect(
      sectionBadges(section({ kind: "substitute", sick: true }), fills),
    ).toEqual(["vertretung", "sbSick"]);
    const sick = section({ kind: "sick" });
    expect(sectionBadges(sick, fills)).toEqual(["sbSick"]);
    expect(sectionFills(sick, fills)).toEqual([
      { start: "08:00", end: "10:00", kind: "greyedOut" },
    ]);
    expect(sectionBadges(section({ kind: "open", name: "" }))).toEqual([
      "unassigned",
    ]);
    expect(
      sectionBadges(section({ start: "10:00", end: "12:00" }), fills),
    ).toEqual([]);
    expect(sectionLabel(section({}), fills)).toBe(
      "Zuweisung Lea Hoffmann 08:00–10:00, Minusstunden",
    );

    render(
      <div className="relative h-40">
        <BlockSectionButton
          section={section({
            kind: "substitute",
            sick: true,
            end: "08:45",
            sickEntryOf: ["Lea Hoffmann"],
          })}
          boxStart="08:00"
          boxEnd="12:00"
          fills={fills}
          context={context()}
        />
      </div>,
    );
    const button = screen.getByRole("button", {
      name: "Vertretung Lea Hoffmann 08:00–08:45, krank, Eintrag trotz Krankmeldung: Lea Hoffmann",
    });
    expect(button.querySelector("[data-note]")).toBeNull();
    expect(
      [...button.querySelectorAll("[data-badge]")].map((b) => [
        b.getAttribute("data-badge"),
        b.getAttribute("title"),
        b.textContent,
      ]),
    ).toEqual([
      ["vertretung", "Vertretung", ""],
      ["sbSick", "Schulbegleiter krank", ""],
      ["sickEntry", "Eintrag trotz Krankmeldung", ""],
    ]);
    // Solid, never red.
    for (const b of button.querySelectorAll("[data-badge]")) {
      expect(b.className).toMatch(/bg-(cal-(check|standin)|stone-600)/);
      expect(b.className).not.toMatch(/red/);
    }
  });

  // Reworked 2026-12-25: where there is room, words instead of marks.
  it("says its marks in words where it is long enough", () => {
    const fills: Fill[] = [
      { start: "08:00", end: "08:30", kind: "planEntry" },
      { start: "08:30", end: "10:00", kind: "planMissing" },
    ];
    const { container } = render(
      <BlockSectionButton
        section={section({})}
        boxStart="08:00"
        boxEnd="12:00"
        fills={fills}
        context={context()}
      />,
    );
    expect(container.querySelector('[data-note="minus"]')).toHaveTextContent(
      "−1:30 fehlt",
    );
    expect(container.querySelector("[data-badge]")).toBeNull();
  });

  it("gives each person their own rail, side by side only the missing hours", () => {
    // Someone else's entry fills the block; this person has none until 09:00.
    const s = section({
      lanes: 2,
      unrecorded: {
        spans: [{ start: "08:00", end: "09:00" }],
        by: ["Jonas Vogel"],
      },
    });
    const fills: Fill[] = [{ start: "08:00", end: "12:00", kind: "planEntry" }];
    expect(sectionFills(s, fills)).toEqual([
      { start: "08:00", end: "09:00", kind: "planMissing" },
      { start: "09:00", end: "10:00", kind: "planEntry" },
    ]);
    render(
      <BlockSectionButton
        section={s}
        boxStart="08:00"
        boxEnd="12:00"
        fills={fills}
        context={context()}
      />,
    );
    const button = screen.getByRole("button");
    expect(button).toHaveTextContent("Lea H.");
    expect(button).toHaveTextContent("bis 10:00");
    expect(button.querySelector('[data-note="minus"]')).toHaveTextContent(
      /^−1:00$/,
    );
  });

  it("puts a short section's mark beside its name, also side by side", () => {
    render(
      <BlockSectionButton
        section={section({ lanes: 2, end: "08:45" })}
        boxStart="08:00"
        boxEnd="12:00"
        fills={[{ start: "08:00", end: "08:45", kind: "planMissing" }]}
        context={context()}
      />,
    );
    const button = screen.getByRole("button");
    const line = screen.getByText("Lea H.").parentElement!;
    expect(line.querySelector('[data-badge="minus"]')).not.toBeNull();
    expect(button.querySelectorAll("[data-badge]")).toHaveLength(1);
  });

  it("says who stood in without a plan, who recorded while sick, and who has no account", () => {
    const show = (over: Partial<BlockSection>) => {
      const { container, unmount } = render(
        <BlockSectionButton
          section={section(over)}
          boxStart="08:00"
          boxEnd="12:00"
          fills={[{ start: "08:00", end: "12:00", kind: "planEntry" }]}
          context={context()}
        />,
      );
      const seen = {
        label: screen.getByRole("button").getAttribute("aria-label"),
        notes: [...container.querySelectorAll("[data-note]")].map(
          (n) => n.textContent,
        ),
      };
      unmount();
      return seen;
    };

    expect(show({ standIn: ["Anna Schmidt"] })).toEqual({
      label: "Zuweisung Lea Hoffmann 08:00–10:00, vertreten von Anna Schmidt",
      notes: ["vertreten von Anna S."],
    });
    expect(show({ kind: "sick", standIn: ["Anna Schmidt"] }).notes).toEqual([
      "vertreten von Anna S.",
      "krank",
    ]);
    expect(show({ sickEntryOf: ["Anna Schmidt"] })).toEqual({
      label:
        "Zuweisung Lea Hoffmann 08:00–10:00, Eintrag trotz Krankmeldung: Anna Schmidt",
      notes: ["Eintrag trotz Krankmeldung"],
    });
    expect(
      show({
        userId: null,
        unrecorded: {
          spans: [{ start: "08:00", end: "10:00" }],
          by: ["Anna Schmidt"],
          noAccount: true,
        },
      }).label,
    ).toBe(
      "Zuweisung Lea Hoffmann 08:00–10:00, kein Eintrag (noch kein Konto) – erfasst von Anna Schmidt",
    );
  });

  it("draws a sick person's rail grey, and none for a gap nobody recorded", () => {
    const fills: Fill[] = [
      { start: "08:00", end: "12:00", kind: "planUnassigned" },
    ];
    expect(sectionFills(section({ kind: "sick" }), fills)).toEqual([
      { start: "08:00", end: "10:00", kind: "greyedOut" },
    ]);
    expect(sectionFills(section({ kind: "open", name: "" }), fills)).toEqual(
      [],
    );
  });

  it("names a sick Schulbegleiter whom nobody covers", async () => {
    const { user } = renderButton(section({ kind: "sick" }));

    await user.click(
      screen.getByRole("button", {
        name: "Schulbegleiter krank: Lea Hoffmann 08:00–10:00",
      }),
    );

    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Lea Hoffmann ist krank gemeldet – niemand vertritt 08:00–10:00 Uhr.",
    );
  });

  it("asks to reload when the Zuweisung is gone meanwhile", async () => {
    const { user } = renderButton(section({}), context({ assignments: [] }));

    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    );

    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Das wurde inzwischen geändert. Bitte die Ansicht neu laden.",
    );
  });
});

describe("time without Zuweisung", () => {
  it("opens a new Zuweisung for exactly that time", async () => {
    const { user } = renderButton(
      section({
        kind: "open",
        name: "",
        profileId: null,
        userId: null,
        assignmentId: null,
        start: "10:00",
        end: "12:30",
      }),
    );

    await user.click(
      screen.getByRole("button", { name: "ohne Zuweisung, 10:00–12:30" }),
    );

    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent("Ohne Zuweisung: 10:00–12:30 Uhr");
    expect(panel).toHaveTextContent("Neue Zuweisung");
    expect(within(panel).getByLabelText("Von")).toHaveValue("10:00");
    expect(within(panel).getByLabelText("Bis")).toHaveValue("12:30");
  });
});

describe("a Vertretung's section", () => {
  it("opens the Vertretung's form", async () => {
    const { user } = renderButton(
      section({
        kind: "substitute",
        name: "Mira Albers",
        profileId: "profile-mira",
        userId: "user-mira",
        assignmentId: null,
        vertretungId: VERTRETUNG.id,
      }),
    );

    await user.click(
      screen.getByRole("button", {
        name: "Vertretung Mira Albers 08:00–10:00",
      }),
    );

    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent("Vertritt Lea Hoffmann");
    expect(panel).toHaveTextContent("Kein Eintrag an diesem Tag.");
    await user.click(within(panel).getByRole("button", { name: "Bearbeiten" }));
    expect(panel).toHaveTextContent("Vertretung bearbeiten");
  });

  it("asks “Wer springt ein?” and names whom it replaces in one line (decided 2026-12-24)", async () => {
    const { user } = renderButton(
      section({
        kind: "substitute",
        name: "Mira Albers",
        profileId: "profile-mira",
        userId: "user-mira",
        assignmentId: null,
        vertretungId: VERTRETUNG.id,
      }),
      context({ sickUserIds: new Set(["user-lea"]) }),
    );

    await user.click(
      screen.getByRole("button", {
        name: "Vertretung Mira Albers 08:00–10:00",
      }),
    );
    const panel = within(await screen.findByRole("dialog"));
    await user.click(panel.getByRole("button", { name: "Bearbeiten" }));
    expect(panel.getByText("Wer fällt aus?")).toBeInTheDocument();
    expect(
      panel.getByText("Lea Hoffmann (krank)").parentElement,
    ).toHaveTextContent("Lea Hoffmann (krank) · die ganze Zeit");
    expect(panel.getByText("Wer springt ein?")).toBeInTheDocument();
    expect(panel.getByRole("combobox")).toHaveTextContent("Mira Albers");
    expect(panel.queryByText("Vertreter")).toBeNull();
  });

  it("lists the substitute's entries under their own heading, apart from “Vertretung löschen”", async () => {
    const { user } = renderButton(
      section({
        kind: "substitute",
        name: "Mira Albers",
        profileId: "profile-mira",
        userId: "user-mira",
        assignmentId: null,
        vertretungId: VERTRETUNG.id,
      }),
      context({
        entries: [{ ...ENTRY, userId: "user-mira", userName: "Mira Albers" }],
      }),
    );

    await user.click(
      screen.getByRole("button", {
        name: "Vertretung Mira Albers 08:00–10:00",
      }),
    );
    const panel = within(await screen.findByRole("dialog"));
    expect(panel.getByText("Einträge an diesem Tag")).toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "Bearbeiten" }));
    expect(
      panel.getByRole("button", { name: "Vertretung löschen" }),
    ).toBeInTheDocument();
    expect(panel.getByText("Einträge an diesem Tag")).toBeInTheDocument();
  });

  it("asks to reload when the Vertretung is gone meanwhile", async () => {
    const { user } = renderButton(
      section({
        kind: "substitute",
        name: "Mira Albers",
        vertretungId: VERTRETUNG.id,
      }),
      context({ vertretungen: [] }),
    );

    await user.click(
      screen.getByRole("button", {
        name: "Vertretung Mira Albers 08:00–10:00",
      }),
    );

    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Das wurde inzwischen geändert. Bitte die Ansicht neu laden.",
    );
  });
});

// A ghost of the weekly Zuweisung (decided by the developer 2026-12-24): no
// column of its own; the gap at its time carries it, dashed, with the ↺
// mark next to the "!", and offers "Wieder hinzufügen" and "Zuweisung
// anlegen". Behind someone else's time only the dashed outline stays.
describe("a ghost of the weekly Zuweisung", () => {
  it("is carried by the gap at its time, dashed, with its own mark and words", async () => {
    const { user } = renderButton(gapWithGhost());

    const gap = screen.getByRole("button", {
      name: "ohne Zuweisung, 08:00–10:00, Lea Hoffmann ist hier normalerweise eingeteilt (08:00–10:00)",
    });
    expect(gap).toHaveClass("border-dashed");
    expect(
      [...gap.querySelectorAll("[data-note]")].map((n) => [
        n.getAttribute("data-note"),
        n.textContent,
      ]),
    ).toEqual([
      ["unassigned", "!ohne Zuweisung"],
      ["ghost", "sonst Lea H."],
    ]);

    await user.click(gap);
    const panel = within(await screen.findByRole("dialog"));
    expect(
      panel.getByRole("button", {
        name: "Wieder hinzufügen: Lea Hoffmann 08:00–10:00",
      }),
    ).toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "Zuweisung anlegen" }));
    expect(panel.getByLabelText("Von")).toHaveValue("08:00");
    expect(panel.getByLabelText("Bis")).toHaveValue("10:00");
  });

  it("stays only as a dashed outline behind someone else's time, and can be added back from there", async () => {
    const { user } = renderButton(
      section({
        name: "Mira Albers",
        profileId: "profile-mira",
        assignmentId: "a-mira",
        ghosts: [LEA_GHOST],
      }),
      context({
        assignments: [
          {
            ...LEA,
            id: "a-mira",
            profileId: "profile-mira",
            userName: "Mira Albers",
          },
        ],
      }),
    );

    const mira = screen.getByRole("button", {
      name: "Zuweisung Mira Albers 08:00–10:00, Lea Hoffmann ist hier normalerweise eingeteilt (08:00–10:00)",
    });
    expect(mira).toHaveClass("outline-dashed");
    expect(mira.querySelector("[data-badge]")).toBeNull();
    await user.click(mira);
    expect(
      await screen.findByRole("button", {
        name: "Wieder hinzufügen: Lea Hoffmann 08:00–10:00",
      }),
    ).toBeInTheDocument();
  });

  it("brings the weekly Zuweisung back when the day then has its time again", async () => {
    actions.resetAssignmentDayAction.mockResolvedValue(ok);
    const { user, ctx } = renderButton(gapWithGhost());

    await user.click(
      screen.getByRole("button", {
        name: "ohne Zuweisung, 08:00–10:00, Lea Hoffmann ist hier normalerweise eingeteilt (08:00–10:00)",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Wieder hinzufügen: Lea Hoffmann 08:00–10:00",
      }),
    );
    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent(
      "Laut Wochenplan ist Lea Hoffmann von 08:00 bis 10:00 Uhr da.",
    );
    expect(panel).toHaveTextContent(
      "Mit „Wieder hinzufügen“ gilt an diesem Tag wieder die wöchentliche Zuweisung (08:00–10:00).",
    );
    await user.click(
      within(panel).getByRole("button", {
        name: "Zuweisung Lea Hoffmann wieder hinzufügen",
      }),
    );

    await waitFor(() =>
      expect(actions.resetAssignmentDayAction).toHaveBeenCalledWith(
        "child-1",
        "profile-lea",
        DATE,
        undefined,
      ),
    );
    await waitFor(() => expect(ctx.onChanged).toHaveBeenCalled());
  });

  // Review of the calendar feedback: "Wieder hinzufügen" used to reset the
  // whole day, so other changes of the day were lost. Only the ghost's time
  // comes back; the panel says what is saved first.
  it("adds back only the ghost's time, keeping the day's other changes", async () => {
    const weekly = { ...LEA, startTime: "08:00", endTime: "12:00" };
    const ownWindow = (id: string, startTime: string, endTime: string) => ({
      ...LEA,
      id,
      startTime,
      endTime,
      source: "day" as const,
    });
    actions.changeAssignmentAction.mockResolvedValue(ok);
    const { user, ctx } = renderButton(
      gapWithGhost({
        start: "09:00",
        end: "11:00",
        ghosts: [{ ...LEA_GHOST, start: "09:00", end: "11:00" }],
      }),
      context({
        lessons: {
          day: [{ start: "08:00", end: "12:30" }],
          weekly: [{ start: "08:00", end: "12:00" }],
        },
        assignments: [
          ownWindow("day-1", "08:00", "09:00"),
          ownWindow("day-2", "11:00", "12:30"),
        ],
        weeklyAssignments: [weekly],
      }),
    );

    await user.click(
      screen.getByRole("button", {
        name: "ohne Zuweisung, 09:00–11:00, Lea Hoffmann ist hier normalerweise eingeteilt (09:00–11:00)",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Wieder hinzufügen: Lea Hoffmann 09:00–11:00",
      }),
    );
    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent(
      "Mit „Wieder hinzufügen“ kommt nur 09:00–11:00 dazu; an diesem Tag dann: 08:00–12:30.",
    );
    await user.click(
      within(panel).getByRole("button", {
        name: "Zuweisung Lea Hoffmann wieder hinzufügen",
      }),
    );

    await waitFor(() =>
      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        confirmed: undefined,
        childId: "child-1",
        profileId: "profile-lea",
        date: DATE,
        scope: "day",
        blocks: [{ startTime: "08:00", endTime: "12:30" }],
      }),
    );
    expect(actions.resetAssignmentDayAction).not.toHaveBeenCalled();
    await waitFor(() => expect(ctx.onChanged).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith("Zeit wieder hinzugefügt.", {
      description: "Nur am 22.10.2026: 08:00–12:30.",
    });
  });

  it("says why when the weekly Zuweisung can't come back, and changes nothing", async () => {
    actions.resetAssignmentDayAction.mockResolvedValue({
      ok: false,
      error: "Oktober 2026 ist schon an die Lehrkraft übergeben.",
    });
    const { user, ctx } = renderButton(gapWithGhost());

    await user.click(
      screen.getByRole("button", {
        name: "ohne Zuweisung, 08:00–10:00, Lea Hoffmann ist hier normalerweise eingeteilt (08:00–10:00)",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Wieder hinzufügen: Lea Hoffmann 08:00–10:00",
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Zuweisung Lea Hoffmann wieder hinzufügen",
      }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Oktober 2026 ist schon an die Lehrkraft übergeben.",
      ),
    );
    expect(ctx.onChanged).not.toHaveBeenCalled();
  });

  it("asks first when adding it back would leave a Vertretung with nothing to cover, and saves nothing on no", async () => {
    actions.resetAssignmentDayAction.mockResolvedValue({
      ok: true,
      data: {
        success: false,
        emptied: [
          {
            date: DATE,
            replacedName: "Lea Hoffmann",
            substituteName: "Mira Albers",
          },
        ],
      },
    } as unknown as Ok);
    const { user, ctx } = renderButton(gapWithGhost());

    await user.click(
      screen.getByRole("button", {
        name: "ohne Zuweisung, 08:00–10:00, Lea Hoffmann ist hier normalerweise eingeteilt (08:00–10:00)",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Wieder hinzufügen: Lea Hoffmann 08:00–10:00",
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Zuweisung Lea Hoffmann wieder hinzufügen",
      }),
    );

    const question = await screen.findByRole("dialog", {
      name: "Trotzdem speichern?",
    });
    expect(question).toHaveTextContent("Mira Albers für Lea Hoffmann");
    await user.click(
      within(question).getByRole("button", { name: "Abbrechen" }),
    );
    expect(actions.resetAssignmentDayAction).toHaveBeenCalledTimes(1);
    expect(ctx.onChanged).not.toHaveBeenCalled();
  });
});

describe("on the phone", () => {
  it("lists a section as a row with its time, and opens the same form", async () => {
    const user = userEvent.setup();
    render(
      <BlockSectionRow
        section={section({})}
        context={context()}
      />,
    );

    const row = screen.getByRole("button", {
      name: "Zuweisung Lea Hoffmann 08:00–10:00",
    });
    expect(row).toHaveTextContent("08:00–10:00");
    await user.click(row);

    const panel = await screen.findByRole("dialog");
    await user.click(within(panel).getByRole("button", { name: "Bearbeiten" }));
    expect(panel).toHaveTextContent("Zuweisung bearbeiten · Lea Hoffmann");
  });
});
