import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BlockSection } from "../../child-day";
import type {
  BusyTime,
  SerializedAssignment,
  SerializedVertretung,
} from "../../serialize";

// Choose, then tap (decided 2026-12-24). After "+" → Zuweisung or
// Vertretung and the choice of a person, the sections of that day's
// Stundenplan are tapped:
// - Zuweisung: any section with or without a Zuweisung; on someone else's
//   the card asks "ersetzen" (preselected) or "zusätzlich";
// - Vertretung: only the sections of the people assigned (sick ones
//   emphasised), never time without a Zuweisung;
// and "Vertretung eintragen" from a person's section asks only "Wer springt
// ein?", with those free at the time first and busy ones marked.

const ok = { ok: true as const, data: { success: true as const } };

const actions = vi.hoisted(() => ({
  changeAssignmentAction: vi.fn(),
  resetAssignmentDayAction: vi.fn(),
  listAssignmentVersionsFromAction: vi.fn(),
  listPlanVersionsFromAction: vi.fn(),
  createVertretungAction: vi.fn(),
  updateVertretungAction: vi.fn(),
  deleteVertretungAction: vi.fn(),
  listBusyTimesAction: vi.fn(),
  listSickSchoolAssistantsAction: vi.fn(),
  deleteWorkEventAsAdminAction: vi.fn(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import {
  BlockSectionButton,
  BlockSectionRow,
  type DayContext,
} from "./block-sections";
import {
  bannerText,
  isPlacingTarget,
  PlacementBanner,
  PlacingAnnouncer,
  PLACING_INSTRUCTION_ID,
  type Placing,
} from "./placing";
import { DetailSheet } from "@/components/detail-sheet";
import { useState } from "react";
import { busyHint, orderStandIns } from "./stand-in-picker";
import { nothingToTap } from "./child-placement";

const DATE = "2026-10-22"; // a Thursday
const CHILD = "child-1";

function slot(
  profileId: string,
  userName: string,
  userId: string,
  startTime: string,
  endTime: string,
): SerializedAssignment {
  return {
    id: `assignment-${profileId}`,
    profileId,
    userId,
    userName,
    weekday: 3,
    startTime,
    endTime,
    source: "plan",
  };
}
const LEA = slot("profile-lea", "Lea Hoffmann", "user-lea", "08:00", "10:00");
const OPTIONS = [
  { id: "profile-lea", name: "Lea Hoffmann" },
  { id: "profile-mira", name: "Mira Albers" },
  { id: "profile-jonas", name: "Jonas Vogel" },
  { id: "profile-ida", name: "Ida Busy" },
];
const MIRA = { id: "profile-mira", name: "Mira Albers" };
const JONAS = { id: "profile-jonas", name: "Jonas Vogel" };

const LEA_SECTION: BlockSection = {
  key: "lea",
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
};
const OPEN_SECTION: BlockSection = {
  ...LEA_SECTION,
  key: "open",
  kind: "open",
  name: "",
  profileId: null,
  userId: null,
  assignmentId: null,
  start: "10:00",
  end: "12:30",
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

function context(over: Partial<DayContext> = {}): DayContext {
  return {
    childId: CHILD,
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
    vertretungen: [],
    entries: [],
    schoolAssistantOptions: OPTIONS,
    onChanged: vi.fn(),
    ...over,
  };
}

function placingOf(
  kind: Placing["kind"],
  person: { id: string; name: string },
): Placing {
  return { kind, date: DATE, person, onDone: vi.fn() };
}

function renderSection(s: BlockSection, ctx: DayContext) {
  const user = userEvent.setup();
  render(
    <div style={{ position: "relative", height: 400 }}>
      <BlockSectionButton
        section={s}
        boxStart="08:00"
        boxEnd="12:30"
        headerSpace={15}
        context={ctx}
      />
    </div>,
  );
  return { user };
}

beforeEach(() => {
  actions.changeAssignmentAction.mockResolvedValue(ok);
  actions.createVertretungAction.mockResolvedValue(ok);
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
});

describe("what can be tapped", () => {
  it("is every section with or without a Zuweisung for a Zuweisung, never a Vertretung's", () => {
    const placing = { kind: "assignment" as const, person: JONAS };
    expect(isPlacingTarget(LEA_SECTION, placing)).toBe(true);
    expect(isPlacingTarget({ ...LEA_SECTION, kind: "sick" }, placing)).toBe(
      true,
    );
    expect(isPlacingTarget(OPEN_SECTION, placing)).toBe(true);
    expect(
      isPlacingTarget({ ...LEA_SECTION, kind: "substitute" }, placing),
    ).toBe(false);
  });

  it("is only someone else's assigned time for a Vertretung, never time without a Zuweisung", () => {
    const placing = { kind: "vertretung" as const, person: MIRA };
    expect(isPlacingTarget(LEA_SECTION, placing)).toBe(true);
    expect(isPlacingTarget({ ...LEA_SECTION, kind: "sick" }, placing)).toBe(
      true,
    );
    expect(isPlacingTarget(OPEN_SECTION, placing)).toBe(false);
    expect(
      isPlacingTarget(
        { ...LEA_SECTION, profileId: "profile-mira", name: "Mira Albers" },
        placing,
      ),
    ).toBe(false);
  });

  it("knows a day with nothing to tap, also when the only person assigned has no place in a block", () => {
    const none = { assignments: [], vertretungen: [] };
    expect(nothingToTap({ kind: "assignment", person: JONAS }, [], none)).toBe(
      true,
    );
    expect(
      nothingToTap({ kind: "assignment", person: JONAS }, [OPEN_SECTION], none),
    ).toBe(false);
    expect(
      nothingToTap({ kind: "vertretung", person: MIRA }, [OPEN_SECTION], none),
    ).toBe(true);
    expect(
      nothingToTap({ kind: "vertretung", person: MIRA }, [], {
        assignments: [{ ...LEA, reason: "kein Stundenplan" }],
        vertretungen: [],
      }),
    ).toBe(false);
  });

  it("disables a section that is no target while placing, and leaves other days alone", () => {
    render(
      <div style={{ position: "relative", height: 400 }}>
        <BlockSectionButton
          section={OPEN_SECTION}
          boxStart="08:00"
          boxEnd="12:30"
          headerSpace={15}
          context={context({ placing: placingOf("vertretung", MIRA) })}
        />
        <BlockSectionButton
          section={LEA_SECTION}
          boxStart="08:00"
          boxEnd="12:30"
          headerSpace={15}
          context={context({
            placing: { ...placingOf("vertretung", MIRA), date: "2026-10-23" },
          })}
        />
      </div>,
    );
    expect(
      screen.getByRole("button", { name: "ohne Zuweisung, 10:00–12:30" }),
    ).toBeDisabled();
    // Another day's placing: the section works as always.
    expect(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    ).toBeEnabled();
  });
});

describe("tapping while placing a Zuweisung", () => {
  it("opens the card with the section's time and the person, and saves it for this day", async () => {
    const placing = placingOf("assignment", JONAS);
    const ctx = context({ placing });
    const { user } = renderSection(OPEN_SECTION, ctx);

    const target = screen.getByRole("button", {
      name: "ohne Zuweisung, 10:00–12:30: hier eintragen",
    });
    expect(target).toHaveAttribute("data-placing-target");
    await user.click(target);
    const card = within(await screen.findByRole("dialog"));
    expect(card.getByText("Neue Zuweisung · Jonas Vogel")).toBeInTheDocument();
    expect(card.getByLabelText("Von")).toHaveValue("10:00");
    expect(card.getByLabelText("Bis")).toHaveValue("12:30");
    expect(card.queryByRole("combobox")).toBeNull();
    expect(card.queryByText(/ersetzen/)).toBeNull();
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        confirmed: undefined,
        childId: CHILD,
        profileId: "profile-jonas",
        date: DATE,
        scope: "day",
        blocks: [{ startTime: "10:00", endTime: "12:30" }],
        extendSchedule: undefined,
        replace: undefined,
      }),
    );
    expect(placing.onDone).toHaveBeenCalled();
    expect(ctx.onChanged).toHaveBeenCalled();
  });

  it("replaces Lea for the time tapped by default, in the same save", async () => {
    const lea = slot(
      "profile-lea",
      "Lea Hoffmann",
      "user-lea",
      "08:00",
      "12:30",
    );
    const { user } = renderSection(
      { ...LEA_SECTION, end: "12:30" },
      context({
        assignments: [lea],
        weeklyAssignments: [lea],
        placing: placingOf("assignment", JONAS),
      }),
    );

    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–12:30: hier eintragen",
      }),
    );
    const card = within(await screen.findByRole("dialog"));
    expect(
      card.getByRole("radio", { name: /Lea Hoffmann ersetzen/ }),
    ).toBeChecked();
    // Jonas takes 10:00–12:30 only: Lea keeps 08:00–10:00.
    await user.clear(card.getByLabelText("Von"));
    await user.type(card.getByLabelText("Von"), "10:00");
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: "profile-jonas",
          scope: "day",
          blocks: [{ startTime: "10:00", endTime: "12:30" }],
          replace: {
            profileId: "profile-lea",
            blocks: [{ startTime: "08:00", endTime: "10:00" }],
          },
        }),
      ),
    );
  });

  it("replaces Lea from the date on in her weekly Zuweisung when “Ab diesem Datum” is chosen", async () => {
    const { user } = renderSection(
      LEA_SECTION,
      context({ placing: placingOf("assignment", JONAS) }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00: hier eintragen",
      }),
    );
    const card = within(await screen.findByRole("dialog"));
    await user.click(card.getByRole("radio", { name: /Ab diesem Datum/ }));
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: "from",
          blocks: [{ startTime: "08:00", endTime: "10:00" }],
          replace: { profileId: "profile-lea", blocks: [] },
        }),
      ),
    );
  });

  it("says that Lea's planned change stays when Jonas replaces her from the date on", async () => {
    actions.listAssignmentVersionsFromAction.mockImplementation(
      async (_child: string, profileId: string) => ({
        ok: true,
        data: profileId === "profile-lea" ? ["2026-11-05"] : [],
      }),
    );
    const { user } = renderSection(
      LEA_SECTION,
      context({ placing: placingOf("assignment", JONAS) }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00: hier eintragen",
      }),
    );
    const card = within(await screen.findByRole("dialog"));
    const hint =
      "Die geplante Zuweisung von Lea Hoffmann ab 05.11.2026 bleibt; ersetzt wird nur die Zeit bis dahin.";
    expect(card.queryByText(hint)).toBeNull();

    await user.click(card.getByRole("radio", { name: /Ab diesem Datum/ }));
    expect(await card.findByText(hint)).toBeInTheDocument();
    // Jonas's own later versions are what "Ab diesem Datum" replaces.
    expect(card.queryByText(/Ersetzt die bereits geplante/)).toBeNull();

    await user.click(
      card.getByRole("radio", { name: /zusätzlich zu Lea Hoffmann/ }),
    );
    expect(card.queryByText(hint)).toBeNull();
  });

  it("warns before replacing Lea for time she has recorded already, and keeps her entry", async () => {
    const entry = {
      id: "entry-lea",
      start: "08:00",
      end: "09:00",
      userId: "user-lea",
      userName: "Lea Hoffmann",
      indirect: false,
      reported: false,
      signed: true,
      note: null,
    };
    const other = { ...entry, id: "entry-jonas", userId: "user-jonas" };
    const { user } = renderSection(
      LEA_SECTION,
      context({
        entries: [entry, other],
        placing: placingOf("assignment", JONAS),
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00: hier eintragen",
      }),
    );
    const card = within(await screen.findByRole("dialog"));
    const warning =
      "Lea Hoffmann hat an diesem Tag schon 08:00–09:00 erfasst. Der Eintrag bleibt und zählt dann als Überstunden.";
    expect(card.getByText(warning)).toBeInTheDocument();

    // Not for time she keeps, nor when Jonas only comes in addition.
    await user.clear(card.getByLabelText("Von"));
    await user.type(card.getByLabelText("Von"), "09:00");
    expect(card.queryByText(warning)).toBeNull();
    await user.clear(card.getByLabelText("Von"));
    await user.type(card.getByLabelText("Von"), "08:00");
    expect(card.getByText(warning)).toBeInTheDocument();
    await user.click(
      card.getByRole("radio", { name: /zusätzlich zu Lea Hoffmann/ }),
    );
    expect(card.queryByText(warning)).toBeNull();
    await user.click(
      card.getByRole("radio", { name: /Lea Hoffmann ersetzen/ }),
    );

    await user.click(card.getByRole("button", { name: "Anlegen" }));
    await waitFor(() =>
      expect(actions.changeAssignmentAction).toHaveBeenCalledTimes(1),
    );
    // Entries are never part of the plan change.
    expect(actions.deleteWorkEventAsAdminAction).not.toHaveBeenCalled();
  });

  it("adds Jonas next to Lea when “zusätzlich” is chosen, and leaves Lea alone", async () => {
    const { user } = renderSection(
      LEA_SECTION,
      context({ placing: placingOf("assignment", JONAS) }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00: hier eintragen",
      }),
    );
    const card = within(await screen.findByRole("dialog"));
    await user.click(
      card.getByRole("radio", { name: /zusätzlich zu Lea Hoffmann/ }),
    );
    expect(card.getByText(/Handlungsbedarf/)).toBeInTheDocument();
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: "profile-jonas",
          replace: undefined,
        }),
      ),
    );
  });

  it("opens the person's own Zuweisung to change when they tap their own section", async () => {
    const { user } = renderSection(
      LEA_SECTION,
      context({
        placing: placingOf("assignment", {
          id: "profile-lea",
          name: "Lea Hoffmann",
        }),
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00: hier eintragen",
      }),
    );
    const card = within(await screen.findByRole("dialog"));
    expect(
      card.getByText("Zuweisung bearbeiten · Lea Hoffmann"),
    ).toBeInTheDocument();
    expect(card.queryByText(/ersetzen/)).toBeNull();
  });
});

describe("tapping while placing a Vertretung", () => {
  it("names who stands in for whom, and saves it for the section's time", async () => {
    const placing = placingOf("vertretung", MIRA);
    const ctx = context({
      sickUserIds: new Set(["user-lea"]),
      placing,
    });
    const { user } = renderSection({ ...LEA_SECTION, kind: "sick" }, ctx);

    await user.click(screen.getByRole("button", { name: /hier eintragen$/ }));
    const card = within(await screen.findByRole("dialog"));
    expect(
      card.getByText("Mira Albers vertritt Lea Hoffmann · 08:00–10:00"),
    ).toBeInTheDocument();
    expect(card.getByText("Lea Hoffmann (krank)")).toBeInTheDocument();
    // No question about replacing or adding: that is the Zuweisung's.
    expect(card.queryByText(/ersetzen/)).toBeNull();
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(actions.createVertretungAction).toHaveBeenCalledWith({
        childId: CHILD,
        substituteProfileId: "profile-mira",
        replacedProfileId: "profile-lea",
        date: DATE,
        startTime: "08:00",
        endTime: "10:00",
      }),
    );
    expect(placing.onDone).toHaveBeenCalled();
  });

  it("refuses a time outside the absent person's time and saves nothing", async () => {
    const { user } = renderSection(
      LEA_SECTION,
      context({ placing: placingOf("vertretung", MIRA) }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00: hier eintragen",
      }),
    );
    const card = within(await screen.findByRole("dialog"));
    await user.clear(card.getByLabelText("Bis"));
    await user.type(card.getByLabelText("Bis"), "11:00");
    await user.click(card.getByRole("button", { name: "Anlegen" }));

    expect(
      await card.findByText(
        "Die Zeit liegt außerhalb der Zeit von Lea Hoffmann (08:00–10:00).",
      ),
    ).toBeInTheDocument();
    expect(actions.createVertretungAction).not.toHaveBeenCalled();
  });
});

describe("“Vertretung eintragen” from a person's section", () => {
  it("asks only “Wer springt ein?”, with the free first and the busy marked, and saves", async () => {
    const busy: BusyTime[] = [
      {
        profileId: "profile-ida",
        childName: "Ida Winter",
        start: "08:00",
        end: "10:00",
      },
      {
        profileId: "profile-jonas",
        childName: "Tom Test",
        start: "13:00",
        end: "14:00",
      },
    ];
    actions.listBusyTimesAction.mockResolvedValue({ ok: true, data: busy });
    const { user } = renderSection(LEA_SECTION, context());

    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    );
    const panel = within(await screen.findByRole("dialog"));
    await user.click(
      panel.getByRole("button", { name: "Vertretung eintragen" }),
    );
    expect(actions.listBusyTimesAction).toHaveBeenCalledWith(CHILD, DATE);
    expect(panel.getByText("Wer fällt aus?")).toBeInTheDocument();
    expect(
      panel.getByText("Lea Hoffmann", { selector: "span" }).parentElement,
    ).toHaveTextContent("Lea Hoffmann · 08:00–10:00");
    // Only one person assigned: nothing to change.
    expect(panel.queryByRole("button", { name: /ändern/ })).toBeNull();

    await user.click(panel.getByRole("combobox"));
    await waitFor(() =>
      expect(screen.getByText("Schon eingeplant")).toBeInTheDocument(),
    );
    const options = screen.getAllByRole("option");
    // Lea is out, so not offered; Jonas is busy only later, so free.
    expect(options.map((o) => o.textContent)).toEqual([
      "Mira Albers",
      "Jonas Vogel",
      "Ida Busyhat 08:00–10:00 bei Ida Winter",
    ]);
    expect(screen.getByText("Frei")).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: /Mira Albers/ }));
    await user.click(panel.getByRole("button", { name: "Anlegen" }));

    await waitFor(() =>
      expect(actions.createVertretungAction).toHaveBeenCalledWith({
        childId: CHILD,
        substituteProfileId: "profile-mira",
        replacedProfileId: "profile-lea",
        date: DATE,
        startTime: "08:00",
        endTime: "10:00",
      }),
    );
  });

  it("asks for the substitute when none is chosen, and saves nothing", async () => {
    const { user } = renderSection(LEA_SECTION, context());
    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    );
    const panel = within(await screen.findByRole("dialog"));
    await user.click(
      panel.getByRole("button", { name: "Vertretung eintragen" }),
    );
    await user.click(panel.getByRole("button", { name: "Anlegen" }));
    expect(
      await panel.findByText("Bitte den Vertreter wählen."),
    ).toBeInTheDocument();
    expect(actions.createVertretungAction).not.toHaveBeenCalled();
  });

  it("lets “ändern” pick another absent person when two are assigned, the sick one marked", async () => {
    const jonas = slot(
      "profile-jonas",
      "Jonas Vogel",
      "user-jonas",
      "10:00",
      "12:30",
    );
    const user = userEvent.setup();
    render(
      <BlockSectionRow
        section={LEA_SECTION}
        context={context({
          assignments: [LEA, jonas],
          weeklyAssignments: [LEA, jonas],
          sickUserIds: new Set(["user-lea"]),
        })}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: /Lea Hoffmann 08:00–10:00$/ }),
    );
    const panel = within(await screen.findByRole("dialog"));
    await user.click(
      panel.getByRole("button", { name: "Vertretung eintragen" }),
    );
    await user.click(
      panel.getByRole("button", {
        name: "Wer fällt aus? Lea Hoffmann ändern",
      }),
    );
    const radios = panel.getAllByRole("radio");
    expect(radios.map((r) => r.closest("label")!.textContent)).toEqual([
      "Lea Hoffmann · 08:00–10:00 · krank",
      "Jonas Vogel · 10:00–12:30",
    ]);
    await user.click(panel.getByRole("radio", { name: /Jonas Vogel/ }));
    expect(
      panel.getByText("Jonas Vogel", { selector: "span" }).parentElement,
    ).toHaveTextContent("Jonas Vogel · 10:00–12:30");
  });

  // Found while reusing the card in Handlungsbedarf (2026-12-24): "Die
  // ganze Zeit" for someone partly covered sent one Vertretung over the
  // whole day, which the server refuses as it overlaps the covered part.
  it("covers all of the time still open, one Vertretung each in one call, when someone covers a part already", async () => {
    const lea = slot(
      "profile-lea",
      "Lea Hoffmann",
      "user-lea",
      "08:00",
      "12:00",
    );
    const { user } = renderSection(
      { ...LEA_SECTION, end: "09:00" },
      context({
        assignments: [lea],
        weeklyAssignments: [lea],
        vertretungen: [{ ...VERTRETUNG, startTime: "09:00", endTime: "10:00" }],
      }),
    );
    await user.click(
      screen.getByRole("button", { name: /Lea Hoffmann 08:00–09:00$/ }),
    );
    const panel = within(await screen.findByRole("dialog"));
    await user.click(
      panel.getByRole("button", { name: "Vertretung eintragen" }),
    );
    await user.click(panel.getByRole("combobox"));
    await user.click(
      await screen.findByRole("option", { name: /Jonas Vogel/ }),
    );
    await user.click(
      panel.getByRole("checkbox", {
        name: "Die ganze Zeit von Lea Hoffmann",
      }),
    );
    await user.click(panel.getByRole("button", { name: "Anlegen" }));

    // One call for both times, saved together or not at all (review
    // 2026-12-24).
    await waitFor(() =>
      expect(actions.createVertretungAction).toHaveBeenCalledTimes(1),
    );
    expect(actions.createVertretungAction.mock.calls[0][0]).toMatchObject({
      replacedProfileId: lea.profileId,
      times: [
        { startTime: "08:00", endTime: "09:00" },
        { startTime: "10:00", endTime: "12:00" },
      ],
    });
    expect(actions.createVertretungAction.mock.calls[0][0]).not.toHaveProperty(
      "startTime",
    );
  });

  it("is offered on a sick person's section instead of pointing to the “+”", async () => {
    const { user } = renderSection(
      { ...LEA_SECTION, kind: "sick" },
      context({ sickUserIds: new Set(["user-lea"]) }),
    );
    await user.click(
      screen.getByRole("button", { name: /Lea Hoffmann 08:00–10:00$/ }),
    );
    const panel = within(await screen.findByRole("dialog"));
    expect(panel.queryByText(/über „\+“/)).toBeNull();
    expect(
      panel.getByRole("button", { name: "Vertretung eintragen" }),
    ).toBeInTheDocument();
  });
});

describe("the order of “Wer springt ein?”", () => {
  const busy = (
    profileId: string,
    start: string | null,
    end: string | null,
  ): BusyTime => ({ profileId, childName: "Ida Winter", start, end });

  it("puts those planned elsewhere at the time last, marked, and keeps the rest in order", () => {
    const ordered = orderStandIns(
      OPTIONS,
      [
        busy("profile-lea", "08:00", "09:00"),
        busy("profile-mira", "11:00", "12:00"),
      ],
      [{ start: "08:00", end: "10:00" }],
    );
    expect(ordered.map((o) => [o.name, o.group, o.hint])).toEqual([
      ["Mira Albers", "Frei", undefined],
      ["Jonas Vogel", "Frei", undefined],
      ["Ida Busy", "Frei", undefined],
      ["Lea Hoffmann", "Schon eingeplant", "hat 08:00–09:00 bei Ida Winter"],
    ]);
  });

  it("counts a Zuweisung without known times as planned, and any planned time when the time is the whole day", () => {
    expect(busyHint([busy("x", null, null)])).toBe(
      "hat eine Zuweisung bei Ida Winter (Zeit nicht bekannt)",
    );
    const ordered = orderStandIns(
      OPTIONS.slice(0, 2),
      [busy("profile-mira", "13:00", "14:00")],
      null,
    );
    expect(ordered.map((o) => o.group)).toEqual(["Frei", "Schon eingeplant"]);
  });

  it("keeps the plain list while the busy times are not there", () => {
    expect(orderStandIns(OPTIONS, null, null)).toBe(OPTIONS);
  });

  // Decided by the developer (2026-12-24): those reported sick that day come
  // last, listed but disabled, also when they are planned elsewhere.
  it("lists those reported sick that day last, disabled, with the reason", () => {
    const ordered = orderStandIns(
      OPTIONS,
      [busy("profile-lea", "08:00", "09:00")],
      [{ start: "08:00", end: "10:00" }],
      ["profile-lea", "profile-mira"],
    );
    expect(
      ordered.map((o) => [o.name, o.group, o.hint, o.disabled ?? false]),
    ).toEqual([
      ["Jonas Vogel", "Frei", undefined, false],
      ["Ida Busy", "Frei", undefined, false],
      ["Lea Hoffmann", "Krank gemeldet", "an diesem Tag krank gemeldet", true],
      ["Mira Albers", "Krank gemeldet", "an diesem Tag krank gemeldet", true],
    ]);
    // While the busy times load, the others keep their order.
    expect(
      orderStandIns(OPTIONS, null, null, ["profile-mira"]).map((o) => o.name),
    ).toEqual(["Lea Hoffmann", "Jonas Vogel", "Ida Busy", "Mira Albers"]);
  });

  it("offers someone reported sick that day, but they can't be chosen", async () => {
    actions.listSickSchoolAssistantsAction.mockResolvedValue({
      ok: true,
      data: ["profile-jonas"],
    });
    const { user } = renderSection(LEA_SECTION, context());
    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    );
    const panel = within(await screen.findByRole("dialog"));
    await user.click(
      panel.getByRole("button", { name: "Vertretung eintragen" }),
    );
    expect(actions.listSickSchoolAssistantsAction).toHaveBeenCalledWith(DATE);
    await user.click(panel.getByRole("combobox"));
    await waitFor(() =>
      expect(screen.getByText("Krank gemeldet")).toBeInTheDocument(),
    );
    const jonas = screen.getByRole("option", { name: /Jonas Vogel/ });
    expect(jonas).toHaveTextContent("Jonas Vogelan diesem Tag krank gemeldet");
    expect(jonas).toHaveAttribute("aria-disabled", "true");
    expect(screen.getAllByRole("option").at(-1)).toBe(jonas);

    await user.click(jonas);
    await user.click(panel.getByRole("button", { name: "Anlegen" }));
    expect(
      await panel.findByText("Bitte den Vertreter wählen."),
    ).toBeInTheDocument();
    expect(actions.createVertretungAction).not.toHaveBeenCalled();
  });

  it("says when it can't load who is reported sick, and still offers everyone", async () => {
    actions.listSickSchoolAssistantsAction.mockResolvedValue({
      ok: false,
      error: "Fehler",
    });
    const { user } = renderSection(LEA_SECTION, context());
    await user.click(
      screen.getByRole("button", {
        name: "Zuweisung Lea Hoffmann 08:00–10:00",
      }),
    );
    const panel = within(await screen.findByRole("dialog"));
    await user.click(
      panel.getByRole("button", { name: "Vertretung eintragen" }),
    );
    expect(
      await panel.findByText(
        "Wer krank gemeldet ist, konnte nicht geladen werden.",
      ),
    ).toBeInTheDocument();
    await user.click(panel.getByRole("combobox"));
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });
});

describe("the banner", () => {
  it("says what to tap, is announced, and cancels with “Abbrechen” or Esc", async () => {
    const onCancel = vi.fn();
    const user = userEvent.setup();
    const { text, hint } = bannerText("assignment", "Jonas Vogel", false);
    const instruction =
      "Zuweisung für Jonas Vogel: Tippen Sie auf den Abschnitt im Stundenplan, für den sie gilt.";
    // The live region is there, empty, before the text arrives: screen
    // readers announce a change of a region that exists.
    const { rerender } = render(<PlacingAnnouncer />);
    const live = screen.getByRole("status");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toBeEmptyDOMElement();

    rerender(
      <>
        <PlacingAnnouncer />
        <PlacementBanner
          text={text}
          hint={hint}
          onCancel={onCancel}
        />
        <button data-placing-target="">Ziel</button>
      </>,
    );
    expect(screen.getByRole("status")).toBe(live);
    expect(live).toHaveTextContent(instruction);
    // The section the focus lands on is described by the instruction.
    expect(document.getElementById(PLACING_INSTRUCTION_ID)).toHaveTextContent(
      instruction,
    );

    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(onCancel).toHaveBeenCalledTimes(2);

    rerender(<PlacingAnnouncer />);
    expect(live).toBeEmptyDOMElement();
  });

  describe("Esc inside the detail sheet", () => {
    /** The calendar's sheet with the banner while placing, as in the app. */
    function SheetWithBanner({
      onSheet,
    }: {
      onSheet: (open: boolean) => void;
    }) {
      const [placing, setPlacing] = useState(true);
      const [sheet, setSheet] = useState(true);
      const [card, setCard] = useState(false);
      return (
        <DetailSheet
          open={sheet}
          onOpenChange={(open) => {
            setSheet(open);
            onSheet(open);
          }}
          title="Finn Sommer"
        >
          {placing ? (
            <PlacementBanner
              text="Zuweisung für Jonas Vogel: Tippen Sie auf den Abschnitt im Stundenplan, für den sie gilt."
              onCancel={() => setPlacing(false)}
            />
          ) : (
            <p>Kein Platzieren</p>
          )}
          <button
            type="button"
            onClick={() => setCard(true)}
          >
            Karte öffnen
          </button>
          {card ? (
            <div
              role="dialog"
              aria-label="Karte"
            >
              <button
                type="button"
                onClick={() => setCard(false)}
              >
                Karte schließen
              </button>
            </div>
          ) : null}
        </DetailSheet>
      );
    }

    it("ends the placing on the first Esc, and only the second closes the sheet", async () => {
      const user = userEvent.setup();
      const onSheet = vi.fn();
      render(<SheetWithBanner onSheet={onSheet} />);
      expect(screen.getByRole("dialog", { name: "Finn Sommer" })).toBeVisible();

      await user.keyboard("{Escape}");
      expect(screen.getByText("Kein Platzieren")).toBeInTheDocument();
      expect(onSheet).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: "Finn Sommer" })).toBeVisible();

      await user.keyboard("{Escape}");
      expect(onSheet).toHaveBeenCalledWith(false);
    });

    it("leaves an Esc in a dialog open on top to that dialog", async () => {
      const user = userEvent.setup();
      render(<SheetWithBanner onSheet={vi.fn()} />);
      await user.click(screen.getByRole("button", { name: "Karte öffnen" }));
      expect(screen.getByRole("dialog", { name: "Karte" })).toBeInTheDocument();

      await user.keyboard("{Escape}");
      // Still placing: the Esc was the card's.
      expect(screen.queryByText("Kein Platzieren")).toBeNull();
    });
  });

  // Found by the browser test: an Esc right after "Weiter" met the "+"
  // menu still fading out (Radix keeps it, data-state="closed", until its
  // animation ends), counted it as a dialog on top and left the placing on.
  it("ends the placing on Esc while a closed menu is still fading out", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(
      <>
        <div
          role="dialog"
          aria-label="Hinzufügen"
          data-state="closed"
        />
        <PlacementBanner
          text="x"
          onCancel={onCancel}
        />
      </>,
    );

    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("moves the focus to the first tappable section and back when it ends", () => {
    const before = document.createElement("button");
    document.body.appendChild(before);
    before.focus();
    const { unmount } = render(
      <>
        <PlacementBanner
          text="x"
          onCancel={() => {}}
        />
        <button data-placing-target="">Ziel</button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Ziel" })).toHaveFocus();
    unmount();
    expect(before).toHaveFocus();
    before.remove();
  });

  it("words a Vertretung's banner, and says when nothing can be tapped", () => {
    expect(bannerText("vertretung", "Mira Albers", false)).toEqual({
      text: "Vertretung durch Mira Albers: Tippen Sie auf den Abschnitt der Person, die ausfällt.",
      hint: "Zeit ohne Zuweisung tragen Sie mit einer Zuweisung ein.",
    });
    expect(bannerText("assignment", "Jonas Vogel", true).hint).toBe(
      "Mit „Zeit eingeben“ legen Sie die Zeit selbst fest.",
    );
    expect(bannerText("vertretung", "Mira Albers", true).text).toBe(
      "Vertretung durch Mira Albers: An diesem Tag ist niemand zugewiesen, der ausfallen könnte.",
    );
  });
});

describe("a saved Vertretung's form", () => {
  it("keeps whom it replaces as one line and asks “Wer springt ein?”", async () => {
    const { user } = renderSection(
      {
        ...LEA_SECTION,
        kind: "substitute",
        name: "Mira Albers",
        profileId: "profile-mira",
        userId: "user-mira",
        assignmentId: null,
        vertretungId: VERTRETUNG.id,
      },
      context({ vertretungen: [VERTRETUNG] }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Vertretung Mira Albers 08:00–10:00",
      }),
    );
    const panel = within(await screen.findByRole("dialog"));
    expect(panel.getByText("Wer springt ein?")).toBeInTheDocument();
    expect(panel.queryByRole("radio")).toBeNull();
  });
});
