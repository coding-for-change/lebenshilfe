import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type {
  SerializedAbsence,
  SerializedAssignment,
  SerializedSchedule,
  SerializedVertretung,
} from "../../serialize";

// The "+" menu and the chips in a day of the admin week calendar: Zuweisung,
// Vertretung and sick day of one child on one day. The calendar passes the
// day's date (week-calendar.test.tsx checks which one, also around a change
// of summer time); this section saves exactly that, shows a refusal where the
// admin is looking, and saves nothing when the admin goes back or closes the
// menu. A Zuweisung is saved as the Schulbegleiter's complete windows of the
// date, for that date only or from it on.

type Ok = ActionResult<{ success: true }>;
const ok: Ok = { ok: true, data: { success: true } };

const actions = vi.hoisted(() => ({
  changeAssignmentAction:
    vi.fn<
      (input: {
        childId: string;
        profileId: string;
        date: string;
        scope: "day" | "from";
        blocks: { startTime: string; endTime: string }[];
      }) => Promise<Ok>
    >(),
  resetAssignmentDayAction:
    vi.fn<(childId: string, profileId: string, date: string) => Promise<Ok>>(),
  listAssignmentVersionsFromAction:
    vi.fn<
      (
        childId: string,
        profileId: string,
        date: string,
      ) => Promise<ActionResult<string[]>>
    >(),
  createVertretungAction:
    vi.fn<
      (input: {
        childId: string;
        substituteProfileId: string;
        replacedProfileId?: string | null;
        date: string;
      }) => Promise<Ok>
    >(),
  updateVertretungAction:
    vi.fn<
      (
        childId: string,
        date: string,
        input: { substituteProfileId: string },
        replacedProfileId?: string | null,
      ) => Promise<Ok>
    >(),
  deleteVertretungAction:
    vi.fn<
      (
        childId: string,
        date: string,
        replacedProfileId?: string | null,
      ) => Promise<Ok>
    >(),
  saveAbsenceAction:
    vi.fn<
      (input: {
        childId: string;
        date: string;
        note: string | null;
      }) => Promise<Ok>
    >(),
  deleteAbsenceAction: vi.fn<(id: string) => Promise<Ok>>(),
  updateAbsenceNoteAction:
    vi.fn<
      (
        id: string,
        input: { version: string; note: string | null },
      ) => Promise<Ok>
    >(),
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { DayQuickAddSection } from "./day-quick-add";
import { PAST_START_HINT } from "./past-start-hint";
import type { SchoolAssistantOption } from "./school-assistant-combobox";

const CHILD_ID = "child-1";
// Thursday 22 Oct 2026; "today" is the day before unless a test says so.
const DATE = "2026-10-22";
const WEEKDAY = 3;
const TODAY = "2026-10-21T08:00:00Z";
const ADD = "Zuweisung, Vertretung oder Krankheit hinzufügen";
const SCHOOL_ASSISTANTS: SchoolAssistantOption[] = [
  { id: "profile-1", name: "Testperson Eins" },
  { id: "profile-2", name: "Testperson Zwei" },
  { id: "profile-3", name: "Testperson Drei" },
];
/** A Schulbegleiter whose invitation is open: a profile, no account yet. */
const INVITED: SchoolAssistantOption = {
  id: "profile-3",
  name: "Testperson Drei",
  invitationOpen: true,
};

function renderDay(
  data: {
    assignments?: SerializedAssignment[];
    /** The weekly windows; left out, the day follows them. */
    weeklyAssignments?: SerializedAssignment[];
    /** Left out: the day has a Stundenplan when it has blocks. */
    hasPlan?: boolean;
    absence?: SerializedAbsence | null;
    vertretungen?: SerializedVertretung[];
    daySchedules?: SerializedSchedule[];
    sickUserIds?: Set<string>;
    schoolAssistantOptions?: SchoolAssistantOption[];
  } = {},
) {
  const onChanged = vi.fn();
  const user = userEvent.setup();
  const day = (absence: SerializedAbsence | null) => (
    <DayQuickAddSection
      isoDate={DATE}
      childId={CHILD_ID}
      assignments={data.assignments ?? []}
      weeklyAssignments={data.weeklyAssignments ?? data.assignments ?? []}
      hasPlan={data.hasPlan ?? (data.daySchedules ?? []).length > 0}
      absence={absence}
      vertretungen={data.vertretungen ?? []}
      daySchedules={data.daySchedules ?? []}
      sickUserIds={data.sickUserIds}
      schoolAssistantOptions={data.schoolAssistantOptions ?? SCHOOL_ASSISTANTS}
      onChanged={onChanged}
    />
  );
  const { rerender } = render(day(data.absence ?? null));
  /** The calendar after it loaded the day again, with this sick day. */
  const reload = (absence: SerializedAbsence | null) => rerender(day(absence));
  return { user, onChanged, reload };
}

/** Opens the "+" menu and picks a kind of entry. */
async function choose(
  user: ReturnType<typeof userEvent.setup>,
  kind: "Zuweisung" | "Vertretung" | "Krankheit",
) {
  await user.click(screen.getByRole("button", { name: ADD }));
  await user.click(await screen.findByRole("button", { name: kind }));
}

/** Picks a Schulbegleiter in the open form's combobox. */
async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name }));
}

/**
 * A Vertretung of the day by Testperson Zwei for `replaced`; without times
 * for all of their time.
 */
function vertretungBlock(
  startTime: string | null = null,
  endTime: string | null = null,
  replaced = { id: "profile-1", name: "Testperson Eins" },
): SerializedVertretung {
  return {
    id: `vertretung-${replaced.id}-${startTime ?? "whole"}`,
    substituteProfileId: "profile-2",
    substituteUserId: null,
    substituteUserName: "Testperson Zwei",
    replacedProfileId: replaced.id,
    replacedUserName: replaced.name,
    date: DATE,
    startTime,
    endTime,
  };
}

/** The remove button of the chip that shows `label`. */
function removeButton(label: string) {
  const chip = screen.getByText(label).closest<HTMLElement>("[title]")!;
  return within(chip).getByRole("button", {
    name: "Entfernen",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(TODAY) });
  for (const action of Object.values(actions)) {
    (action as (typeof actions)["deleteAbsenceAction"]).mockResolvedValue(ok);
  }
  actions.listAssignmentVersionsFromAction.mockResolvedValue({
    ok: true,
    data: [],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

/** A Zuweisung window of the day. */
function slot(
  id: string,
  profileId: string,
  userName: string,
  startTime: string | null,
  endTime: string | null,
  source: "day" | "plan" = "plan",
): SerializedAssignment {
  return {
    id,
    profileId,
    userId: null,
    userName,
    weekday: WEEKDAY,
    startTime,
    endTime,
    source,
  };
}

/** The open Zuweisung form (its title is its first line). */
async function assignmentForm(title: string) {
  return within((await screen.findByText(title)).parentElement!);
}

describe("DayQuickAddSection", () => {
  describe("Zuweisung", () => {
    it("assigns the picked Schulbegleiter on this date only, for the whole Stundenplan", async () => {
      const { user, onChanged } = renderDay();

      await choose(user, "Zuweisung");
      const form = await assignmentForm("Neue Zuweisung");
      expect(form.getByRole("checkbox", { name: /Ganzer Tag/ })).toBeChecked();
      expect(form.getByRole("radio", { name: /Nur dieser Tag/ })).toBeChecked();
      await pick(user, "Testperson Zwei");
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledTimes(1);
      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-2",
        date: DATE,
        scope: "day",
        blocks: [{ startTime: null, endTime: null }],
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.", {
        description: "Nur am 22.10.2026 – andere Tage bleiben unverändert.",
      });
      // The menu closes.
      await waitFor(() =>
        expect(screen.queryByText("Neue Zuweisung")).toBeNull(),
      );
    });

    // Decided on main 2026-12-22: the Schulbegleiter field starts empty, so
    // nobody is assigned just for being first in the list.
    it("starts with no Schulbegleiter picked, refuses to save until one is chosen, then saves the choice", async () => {
      const { user, onChanged } = renderDay();

      await choose(user, "Zuweisung");
      const form = await assignmentForm("Neue Zuweisung");
      const field = form.getByRole("combobox");
      expect(field).not.toHaveTextContent("Testperson");
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(
        form.getByText("Bitte Schulbegleiter wählen."),
      ).toBeInTheDocument();
      expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();

      await pick(user, "Testperson Eins");
      expect(field).toHaveTextContent("Testperson Eins");
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-1",
        date: DATE,
        scope: "day",
        blocks: [{ startTime: null, endTime: null }],
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    // Decided on main 2026-12-22: only the Historie's new entry offers a
    // Schulbegleiter whose invitation is open disabled; a Zuweisung can be
    // planned for them.
    it("lets the admin pick a Schulbegleiter whose invitation is open, and assigns them", async () => {
      const { user, onChanged } = renderDay({
        schoolAssistantOptions: [...SCHOOL_ASSISTANTS.slice(0, 2), INVITED],
      });

      await choose(user, "Zuweisung");
      await user.click(screen.getByRole("combobox"));
      const invited = await screen.findByRole("option", {
        name: "Testperson Drei",
      });
      expect(invited).not.toHaveAttribute("aria-disabled", "true");
      await user.click(invited);
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
        expect.objectContaining({ profileId: "profile-3" }),
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    it("assigns with times from the date on, warning about the later Zuweisung it replaces", async () => {
      actions.listAssignmentVersionsFromAction.mockResolvedValue({
        ok: true,
        data: [DATE, "2026-11-05"],
      });
      const { user } = renderDay();

      await choose(user, "Zuweisung");
      const form = await assignmentForm("Neue Zuweisung");
      await pick(user, "Testperson Zwei");
      await user.click(form.getByRole("checkbox", { name: /Ganzer Tag/ }));
      fireEvent.change(form.getByLabelText("Von"), {
        target: { value: "09:00" },
      });
      fireEvent.change(form.getByLabelText("Bis"), {
        target: { value: "11:30" },
      });
      await user.click(form.getByRole("radio", { name: /Ab diesem Datum/ }));

      expect(form.getByText("Jeden Donnerstag ab 22.10.2026")).toBeVisible();
      expect(
        await form.findByText(
          "Ersetzt die bereits geplante Zuweisung ab 05.11.2026.",
        ),
      ).toBeInTheDocument();
      expect(actions.listAssignmentVersionsFromAction).toHaveBeenCalledWith(
        CHILD_ID,
        "profile-2",
        DATE,
      );
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-2",
        date: DATE,
        scope: "from",
        blocks: [{ startTime: "09:00", endTime: "11:30" }],
      });
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.", {
          description: "Jeden Donnerstag ab 22.10.2026.",
        }),
      );
    });

    it("adds the window to the Schulbegleiter's other windows of the date, and leaves the others' alone", async () => {
      const { user } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
          slot("b1", "profile-2", "Testperson Zwei", "10:00", "12:00"),
        ],
      });

      await choose(user, "Zuweisung");
      await pick(user, "Testperson Eins");
      const form = await assignmentForm("Neue Zuweisung");
      await user.click(form.getByRole("checkbox", { name: /Ganzer Tag/ }));
      fireEvent.change(form.getByLabelText("Von"), {
        target: { value: "11:00" },
      });
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: "profile-1",
          blocks: [
            { startTime: "08:00", endTime: "10:00" },
            { startTime: "11:00", endTime: "12:00" },
          ],
        }),
      );
    });

    it("says when the server cut the times down to the Stundenplan", async () => {
      actions.changeAssignmentAction.mockResolvedValueOnce({
        ok: true,
        data: {
          success: true,
          trimmed: true,
          effective: [{ start: "08:00", end: "09:00" }],
        },
      } as Ok);
      const { user } = renderDay();

      await choose(user, "Zuweisung");
      await pick(user, "Testperson Eins");
      const form = await assignmentForm("Neue Zuweisung");
      await user.click(form.getByRole("checkbox", { name: /Ganzer Tag/ }));
      fireEvent.change(form.getByLabelText("Von"), {
        target: { value: "07:00" },
      });
      fireEvent.change(form.getByLabelText("Bis"), {
        target: { value: "09:00" },
      });
      await user.click(form.getByRole("button", { name: "Anlegen" }));

      await waitFor(() =>
        expect(toast.info).toHaveBeenCalledWith(
          "Zuweisung auf den Stundenplan gekürzt.",
          { description: "Gilt 08:00–09:00." },
        ),
      );
      expect(toast.success).toHaveBeenCalledTimes(1);
    });

    it("says nothing more when nothing was cut", async () => {
      const { user } = renderDay();

      await choose(user, "Zuweisung");
      await pick(user, "Testperson Eins");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
      expect(toast.info).not.toHaveBeenCalled();
    });

    it("greys out a window with no time in the day's Stundenplan", () => {
      renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "14:00", "15:00"),
          slot("a2", "profile-2", "Testperson Zwei", "08:00", "10:00"),
        ],
        daySchedules: [
          { id: "s1", weekday: WEEKDAY, startTime: "08:00", endTime: "12:00" },
        ],
      });

      const outside = screen.getByRole("button", {
        name: "Testperson Eins 14:00–15:00",
      });
      expect(outside).toHaveAttribute(
        "title",
        "Testperson Eins, 14:00–15:00 – außerhalb des Stundenplans",
      );
      expect(outside).toHaveClass("text-muted-foreground/60");
      expect(
        screen.getByRole("button", { name: "Testperson Zwei 08:00–10:00" }),
      ).not.toHaveClass("text-muted-foreground/60");
    });

    it("offers “Ab diesem Datum” for a past day too, and says what that changes", async () => {
      vi.setSystemTime(new Date("2026-10-23T08:00:00Z"));
      const { user } = renderDay();

      await choose(user, "Zuweisung");
      const form = await assignmentForm("Neue Zuweisung");

      expect(form.queryByText(PAST_START_HINT)).not.toBeInTheDocument();
      await user.click(form.getByRole("radio", { name: /Ab diesem Datum/ }));
      expect(form.getByText(PAST_START_HINT)).toBeInTheDocument();
    });

    it("asks for a Schulbegleiter when there is none to pick, and saves nothing", async () => {
      const { user, onChanged } = renderDay({ schoolAssistantOptions: [] });

      await choose(user, "Zuweisung");
      expect(screen.getByRole("combobox")).toHaveTextContent(
        "Keine Schulbegleiter.",
      );
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        screen.getByText("Bitte Schulbegleiter wählen."),
      ).toBeInTheDocument();
      expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("keeps the form open with the server's refusal, and reports no change", async () => {
      const { user, onChanged } = renderDay();
      actions.changeAssignmentAction.mockResolvedValueOnce({
        ok: false,
        error: "Kind nicht gefunden.",
      });

      await choose(user, "Zuweisung");
      await pick(user, "Testperson Zwei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        await screen.findByText("Kind nicht gefunden."),
      ).toBeInTheDocument();
      expect(screen.getByText("Neue Zuweisung")).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("shows each window on its chip, with its times unless it is the whole day", () => {
      renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", null, null),
          slot("b1", "profile-2", "Testperson Zwei", "10:00", "12:00", "day"),
        ],
      });

      expect(
        screen.getByRole("button", { name: "Testperson Eins" }),
      ).toHaveAttribute("title", "Testperson Eins, Ganzer Tag");
      expect(
        screen.getByRole("button", { name: "Testperson Zwei 10:00–12:00" }),
      ).toHaveAttribute(
        "title",
        "Testperson Zwei, 10:00–12:00 – nur an diesem Tag",
      );
    });

    it("changes a window from its chip, keeping the Schulbegleiter's other windows", async () => {
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
          slot("a2", "profile-1", "Testperson Eins", "11:00", "12:00"),
        ],
      });

      await user.click(
        screen.getByRole("button", { name: "Testperson Eins 08:00–10:00" }),
      );
      const form = await assignmentForm("Zuweisung Testperson Eins");
      expect(form.queryByRole("combobox")).toBeNull();
      expect(form.getByLabelText("Von")).toHaveValue("08:00");
      fireEvent.change(form.getByLabelText("Bis"), {
        target: { value: "09:00" },
      });
      await user.click(form.getByRole("radio", { name: /Ab diesem Datum/ }));
      await user.click(form.getByRole("button", { name: "Speichern" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-1",
        date: DATE,
        scope: "from",
        blocks: [
          { startTime: "11:00", endTime: "12:00" },
          { startTime: "08:00", endTime: "09:00" },
        ],
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    it("removes a window from its chip, for the chosen days", async () => {
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
          slot("a2", "profile-1", "Testperson Eins", "11:00", "12:00"),
        ],
      });

      await user.click(
        screen.getByRole("button", { name: "Testperson Eins 11:00–12:00" }),
      );
      const form = await assignmentForm("Zuweisung Testperson Eins");
      await user.click(form.getByRole("button", { name: "Entfernen" }));

      expect(actions.changeAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-1",
        date: DATE,
        scope: "day",
        blocks: [{ startTime: "08:00", endTime: "10:00" }],
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Zuweisung entfernt.", {
        description: "Nur am 22.10.2026 – andere Tage bleiben unverändert.",
      });
    });

    it("keeps the chip's form open with the server's refusal", async () => {
      actions.changeAssignmentAction.mockResolvedValueOnce({
        ok: false,
        error: "Blöcke überschneiden sich.",
      });
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
        ],
      });

      await user.click(
        screen.getByRole("button", { name: "Testperson Eins 08:00–10:00" }),
      );
      const form = await assignmentForm("Zuweisung Testperson Eins");
      await user.click(form.getByRole("button", { name: "Speichern" }));

      expect(
        await form.findByText("Blöcke überschneiden sich."),
      ).toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("resets a date's own Zuweisung to the weekly one, offered only there", async () => {
      const { user, onChanged } = renderDay({
        assignments: [
          slot("a1", "profile-1", "Testperson Eins", "08:00", "10:00"),
          slot("b1", "profile-2", "Testperson Zwei", "10:00", "12:00", "day"),
        ],
      });

      await user.click(
        screen.getByRole("button", { name: "Testperson Eins 08:00–10:00" }),
      );
      expect(
        (await assignmentForm("Zuweisung Testperson Eins")).queryByRole(
          "button",
          { name: "Zurücksetzen" },
        ),
      ).toBeNull();
      await user.keyboard("{Escape}");

      await user.click(
        screen.getByRole("button", { name: "Testperson Zwei 10:00–12:00" }),
      );
      const form = await assignmentForm("Zuweisung Testperson Zwei");
      await user.click(form.getByRole("button", { name: "Zurücksetzen" }));

      expect(actions.resetAssignmentDayAction).toHaveBeenCalledWith(
        CHILD_ID,
        "profile-2",
        DATE,
        undefined,
      );
      expect(actions.changeAssignmentAction).not.toHaveBeenCalled();
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith(
        "Wöchentliche Zuweisung gilt wieder.",
        { description: "Für 22.10.2026." },
      );
    });
  });

  describe("Vertretung", () => {
    /** Eins and Drei are assigned that day, Eins all day, Drei 10–12. */
    const assigned = [
      slot("a1", "profile-1", "Testperson Eins", null, null),
      slot("a3", "profile-3", "Testperson Drei", "10:00", "12:00"),
    ];
    const withAccounts = assigned.map((a, i) => ({
      ...a,
      userId: `user-${i + 1}`,
    }));
    const schedule = (startTime: string, endTime: string) => ({
      id: `schedule-${startTime}`,
      weekday: WEEKDAY,
      startTime,
      endTime,
    });

    it("replaces the picked Schulbegleiter, for their Zuweisung within the day's Stundenplan", async () => {
      const { user, onChanged } = renderDay({
        assignments: assigned,
        daySchedules: [schedule("11:00", "13:00"), schedule("08:00", "10:00")],
      });

      await choose(user, "Vertretung");
      expect(
        screen.getByRole("radio", { name: "Testperson Eins" }),
      ).toBeChecked();
      expect(
        screen.getByText(
          "Zeit: 08:00–10:00, 11:00–13:00 (Zuweisung im Stundenplan)",
        ),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("radio", { name: "Testperson Drei" }));
      expect(
        screen.getByText("Zeit: 11:00–12:00 (Zuweisung im Stundenplan)"),
      ).toBeInTheDocument();
      // Another assigned Schulbegleiter may stand in too.
      await pick(user, "Testperson Eins");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createVertretungAction).toHaveBeenCalledTimes(1);
      expect(actions.createVertretungAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        substituteProfileId: "profile-1",
        replacedProfileId: "profile-3",
        date: DATE,
        startTime: null,
        endTime: null,
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung gespeichert.");
    });

    // Decided on main 2026-12-22: the Vertreter field starts empty, so nobody
    // is booked as substitute just for being first in the list.
    it("starts with no substitute picked, refuses to save until one is chosen, then saves the choice", async () => {
      const { user, onChanged } = renderDay({ assignments: assigned });

      await choose(user, "Vertretung");
      const field = screen.getByRole("combobox");
      expect(field).not.toHaveTextContent("Testperson");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        screen.getByText("Bitte den Vertreter wählen."),
      ).toBeInTheDocument();
      expect(actions.createVertretungAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();

      await pick(user, "Testperson Zwei");
      expect(field).toHaveTextContent("Testperson Zwei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createVertretungAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        substituteProfileId: "profile-2",
        replacedProfileId: "profile-1",
        date: DATE,
        startTime: null,
        endTime: null,
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    // Decided on main 2026-12-22: a Vertretung can be planned for a
    // Schulbegleiter whose invitation is open.
    it("lets the admin pick a substitute whose invitation is open, and books them", async () => {
      const invited = { ...INVITED, id: "profile-4", name: "Testperson Vier" };
      const { user, onChanged } = renderDay({
        assignments: assigned,
        schoolAssistantOptions: [...SCHOOL_ASSISTANTS, invited],
      });

      await choose(user, "Vertretung");
      await user.click(screen.getByRole("combobox"));
      const option = await screen.findByRole("option", {
        name: "Testperson Vier",
      });
      expect(option).not.toHaveAttribute("aria-disabled", "true");
      await user.click(option);
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createVertretungAction).toHaveBeenCalledWith(
        expect.objectContaining({ substituteProfileId: "profile-4" }),
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung gespeichert.");
    });

    it("picks a sick Schulbegleiter first and marks them, and never offers them as their own substitute", async () => {
      const { user } = renderDay({
        assignments: withAccounts,
        sickUserIds: new Set(["user-2"]),
      });

      await choose(user, "Vertretung");

      const drei = screen.getByRole("radio", { name: /Testperson Drei/ });
      expect(drei).toBeChecked();
      expect(within(drei.closest("label")!).getByText("krank")).toBeVisible();
      await user.click(screen.getByRole("combobox"));
      expect(
        (await screen.findAllByRole("option")).map((o) => o.textContent),
      ).toEqual(["Testperson Eins", "Testperson Zwei"]);
    });

    it("greys out a Schulbegleiter already replaced that day", async () => {
      const { user } = renderDay({
        assignments: assigned,
        vertretungen: [vertretungBlock()],
      });

      await choose(user, "Vertretung");

      const eins = screen.getByRole("radio", { name: /Testperson Eins/ });
      expect(eins).toBeDisabled();
      expect(
        within(eins.closest("label")!).getByText("schon vertreten"),
      ).toBeVisible();
      expect(
        screen.getByRole("radio", { name: "Testperson Drei" }),
      ).toBeChecked();
    });

    it.each([
      ["nobody is assigned", [], []],
      ["everyone assigned is replaced", assigned, ["profile-1", "profile-3"]],
    ])("is not offered when %s", async (_why, assignments, replaced) => {
      const { user } = renderDay({
        assignments,
        vertretungen: replaced.map((id) =>
          vertretungBlock(null, null, { id, name: id }),
        ),
      });

      await user.click(screen.getByRole("button", { name: ADD }));

      expect(
        await screen.findByRole("button", { name: "Zuweisung" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Vertretung" })).toBeNull();
    });

    it.each([
      [
        "the Zuweisung lies outside the Stundenplan",
        [schedule("13:00", "15:00")],
        "Zeit: nichts laut Stundenplan (Zuweisung im Stundenplan)",
      ],
      [
        "the day has no Stundenplan",
        [],
        "Zeit: 10:00–12:00 (Zuweisung im Stundenplan)",
      ],
    ])("says what is covered when %s", async (_why, daySchedules, text) => {
      const { user } = renderDay({ assignments: assigned, daySchedules });

      await choose(user, "Vertretung");
      await user.click(screen.getByRole("radio", { name: "Testperson Drei" }));

      expect(screen.getByText(text)).toBeInTheDocument();
    });

    it("asks for a substitute when there is none to pick, and saves nothing", async () => {
      const { user, onChanged } = renderDay({
        assignments: assigned,
        schoolAssistantOptions: [],
      });

      await choose(user, "Vertretung");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        screen.getByText("Bitte den Vertreter wählen."),
      ).toBeInTheDocument();
      expect(actions.createVertretungAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("keeps the form open with the server's refusal, and reports no change", async () => {
      const { user, onChanged } = renderDay({ assignments: assigned });
      actions.createVertretungAction.mockResolvedValueOnce({
        ok: false,
        error: "Laut Stundenplan gibt es an diesem Tag nichts zu vertreten.",
      });

      await choose(user, "Vertretung");
      await pick(user, "Testperson Zwei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        await screen.findByText(
          "Laut Stundenplan gibt es an diesem Tag nichts zu vertreten.",
        ),
      ).toBeInTheDocument();
      expect(screen.getByText("Vertretung eintragen")).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("shows one chip per Vertretung and strikes through only the replaced Schulbegleiter", () => {
      renderDay({
        assignments: assigned,
        vertretungen: [vertretungBlock()],
      });

      expect(
        within(
          screen.getByRole("button", { name: "Testperson Eins" }),
        ).getByText("Testperson Eins"),
      ).toHaveClass("line-through");
      expect(
        within(
          screen.getByRole("button", { name: "Testperson Drei 10:00–12:00" }),
        ).getByText("Testperson Drei 10:00–12:00"),
      ).not.toHaveClass("line-through");
      expect(
        screen.getByTitle("Testperson Zwei vertritt Testperson Eins"),
      ).toBeInTheDocument();
    });

    it("shows a sick Schulbegleiter once: red, struck through, still to be changed", async () => {
      const sick = { ...assigned[0], userId: "user-sick" };
      const { user } = renderDay({
        assignments: [sick, ...assigned.slice(1)],
        sickUserIds: new Set(["user-sick"]),
      });

      const name = screen.getByText(sick.userName);
      expect(name).toHaveClass("line-through");
      const chip = screen.getByRole("button", {
        name: `${sick.userName} krank`,
      });
      expect(chip).toHaveClass("bg-red-500/15");
      expect(screen.getAllByText("krank")).toHaveLength(1);

      await user.click(chip);
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    });

    it("shows a sick substitute in red and struck through as well", () => {
      renderDay({
        assignments: assigned,
        vertretungen: [{ ...vertretungBlock(), substituteUserId: "user-sick" }],
        sickUserIds: new Set(["user-sick"]),
      });

      expect(screen.getByText("Testperson Zwei")).toHaveClass("line-through");
      expect(
        screen.getByTitle(/Testperson Zwei ist krank gemeldet/),
      ).toHaveClass("bg-red-500/15");
    });

    // Clara 08–10 and Dan 10–12 may share a day.
    it("offers the rest of the day when a part is covered, and saves it with its times", async () => {
      const { user } = renderDay({
        assignments: assigned,
        daySchedules: [schedule("08:00", "12:00")],
        vertretungen: [vertretungBlock("08:00", "10:00")],
      });
      expect(screen.getByTitle(/Testperson Eins, Ganzer Tag/)).toHaveAttribute(
        "title",
        "Testperson Eins, Ganzer Tag – vertreten 08:00–10:00",
      );

      await choose(user, "Vertretung");
      expect(
        screen.getByRole("radio", { name: "Testperson Eins" }),
      ).toBeChecked();
      expect(
        screen.getByText("Noch offen: 10:00–12:00 (Zuweisung im Stundenplan)"),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("Von")).toHaveValue("10:00");
      expect(screen.getByLabelText("Bis")).toHaveValue("12:00");
      await pick(user, "Testperson Drei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createVertretungAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        substituteProfileId: "profile-3",
        replacedProfileId: "profile-1",
        date: DATE,
        startTime: "10:00",
        endTime: "12:00",
      });
    });

    it("says when the time is not known", async () => {
      const { user } = renderDay({ assignments: assigned });

      await choose(user, "Vertretung");

      expect(
        screen.getByText("Zeit nicht bekannt (kein Stundenplan)"),
      ).toBeInTheDocument();
    });

    it("greys out a Vertretung with nothing left to cover, and says so", async () => {
      const { user } = renderDay({
        assignments: assigned,
        daySchedules: [schedule("13:00", "15:00")],
        vertretungen: [
          vertretungBlock(null, null, {
            id: "profile-3",
            name: "Testperson Drei",
          }),
        ],
      });

      expect(
        screen.getByTitle(
          "Testperson Zwei vertritt Testperson Drei – an diesem Tag gibt es nichts zu vertreten",
        ),
      ).toHaveClass("text-muted-foreground/60");
      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      expect(
        await screen.findByText(
          "An diesem Tag gibt es nichts mehr zu vertreten.",
        ),
      ).toBeInTheDocument();
    });

    it("changes the substitute and the time of one Vertretung, showing whom it replaces", async () => {
      const { user, onChanged } = renderDay({
        assignments: assigned,
        vertretungen: [
          vertretungBlock("08:00", "10:00"),
          vertretungBlock("11:00", "13:00"),
        ],
      });

      await user.click(
        screen.getByRole("button", { name: "Testperson Zwei 11:00–13:00" }),
      );
      expect(
        await screen.findByText("Vertretung bearbeiten"),
      ).toBeInTheDocument();
      expect(screen.getByText("Vertritt: Testperson Eins")).toBeInTheDocument();
      expect(screen.getByLabelText("Von")).toHaveValue("11:00");
      await pick(user, "Testperson Drei");
      fireEvent.change(screen.getByLabelText("Bis"), {
        target: { value: "12:00" },
      });
      await user.click(screen.getByRole("button", { name: "Speichern" }));

      expect(actions.updateVertretungAction).toHaveBeenCalledExactlyOnceWith(
        "vertretung-profile-1-11:00",
        {
          substituteProfileId: "profile-3",
          startTime: "11:00",
          endTime: "12:00",
        },
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung aktualisiert.");
    });

    // Clicking the chosen person in the field deselects them, so the field of
    // an existing Vertretung can be emptied.
    it("asks for the substitute when the admin empties the field, sends nothing, then saves the new choice", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [vertretungBlock()],
      });

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      await screen.findByText("Vertretung bearbeiten");
      const field = screen.getByRole("combobox");
      expect(field).toHaveTextContent("Testperson Zwei");
      await pick(user, "Testperson Zwei");
      expect(field).toHaveTextContent("Wer vertritt?");
      await user.click(screen.getByRole("button", { name: "Speichern" }));

      expect(
        screen.getByText("Bitte den Vertreter wählen."),
      ).toBeInTheDocument();
      expect(screen.getByText("Vertretung bearbeiten")).toBeInTheDocument();
      expect(actions.updateVertretungAction).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();

      await pick(user, "Testperson Drei");
      await user.click(screen.getByRole("button", { name: "Speichern" }));

      expect(actions.updateVertretungAction).toHaveBeenCalledTimes(1);
      expect(actions.updateVertretungAction).toHaveBeenCalledWith(
        "vertretung-profile-1-whole",
        { substituteProfileId: "profile-3", startTime: null, endTime: null },
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung aktualisiert.");
    });

    it("keeps the Vertretung's popover open with the server's refusal", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [vertretungBlock()],
      });
      actions.updateVertretungAction.mockResolvedValueOnce({
        ok: false,
        error: "Vertretung nicht gefunden.",
      });

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      await user.click(
        await screen.findByRole("button", { name: "Speichern" }),
      );

      expect(
        await screen.findByText("Vertretung nicht gefunden."),
      ).toBeInTheDocument();
      expect(screen.getByText("Vertretung bearbeiten")).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("deletes a Vertretung from its popover", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [vertretungBlock()],
      });

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      await user.click(await screen.findByRole("button", { name: "Löschen" }));

      expect(actions.deleteVertretungAction).toHaveBeenCalledWith(
        "vertretung-profile-1-whole",
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung entfernt.");
      expect(actions.updateVertretungAction).not.toHaveBeenCalled();
    });
  });

  describe("sick day", () => {
    it("saves the day's date with the trimmed note", async () => {
      const { user, onChanged } = renderDay();

      await choose(user, "Krankheit");
      await user.type(
        screen.getByPlaceholderText("Notiz (optional)…"),
        "  Arzttermin  ",
      );
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.saveAbsenceAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        date: DATE,
        note: "Arzttermin",
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Krankheitstag gespeichert.");
    });

    it("keeps the form open with the server's refusal, and reports no change", async () => {
      const { user, onChanged } = renderDay();
      actions.saveAbsenceAction.mockResolvedValueOnce({
        ok: false,
        error: "Kind nicht gefunden.",
      });

      await choose(user, "Krankheit");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        await screen.findByText("Kind nicht gefunden."),
      ).toBeInTheDocument();
      expect(screen.getByText("Krankheitstag")).toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
    });
  });

  // The day's sick day (decided 2026-12-21): its "Krank" label opens
  // "Notiz bearbeiten", which sends the note with the version the calendar
  // showed, so the server can refuse a save after someone else's change
  // (tests/db/child-absence-note.test.ts). Its delete button is a separate
  // control and asks first. Both name the day: the week shows up to seven.
  describe("sick day: note and delete", () => {
    const VERSION = "2026-10-22T06:30:00.000Z";
    const sickDay: SerializedAbsence = {
      id: "absence-1",
      version: VERSION,
      date: DATE,
      note: "Fieber",
    };
    const EDIT = "Krank – Notiz bearbeiten (Donnerstag, 22.10.)";
    const DELETE = "Krankheitstag löschen (Donnerstag, 22.10.)";
    const CHANGED_SINCE =
      "Die Notiz wurde inzwischen geändert. Bitte die Ansicht neu laden.";

    async function openNote(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole("button", { name: EDIT }));
      return screen.findByRole("dialog", { name: "Notiz bearbeiten" });
    }

    it("opens the note from the Krank label, and names both buttons with the day", async () => {
      const { user } = renderDay({ absence: sickDay });

      const label = screen.getByRole("button", { name: EDIT });
      expect(label).toHaveTextContent("Krank");
      expect(screen.getByRole("button", { name: DELETE })).toBeInTheDocument();
      // Two separate controls, not one inside the other.
      expect(label).not.toContainElement(
        screen.getByRole("button", { name: DELETE }),
      );

      const dialog = await openNote(user);
      expect(
        within(dialog).getByText("Krankheitstag am 22.10.2026"),
      ).toBeInTheDocument();
      expect(within(dialog).getByLabelText("Notiz")).toHaveValue("Fieber");
      expect(actions.deleteAbsenceAction).not.toHaveBeenCalled();
    });

    it("saves the changed note, trimmed, with the version it showed", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });

      const dialog = await openNote(user);
      const note = within(dialog).getByLabelText("Notiz");
      await user.clear(note);
      await user.type(note, "  Arzttermin  ");
      await user.click(
        within(dialog).getByRole("button", { name: "Speichern" }),
      );

      expect(actions.updateAbsenceNoteAction).toHaveBeenCalledWith(
        "absence-1",
        { version: VERSION, note: "Arzttermin" },
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Notiz gespeichert.");
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("clears the note when the text is removed", async () => {
      const { user } = renderDay({ absence: sickDay });

      const dialog = await openNote(user);
      await user.clear(within(dialog).getByLabelText("Notiz"));
      await user.type(within(dialog).getByLabelText("Notiz"), "   ");
      await user.click(
        within(dialog).getByRole("button", { name: "Speichern" }),
      );

      expect(actions.updateAbsenceNoteAction).toHaveBeenCalledWith(
        "absence-1",
        { version: VERSION, note: null },
      );
    });

    it("keeps the dialog open with the server's refusal and loads the calendar again", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });
      actions.updateAbsenceNoteAction.mockResolvedValueOnce({
        ok: false,
        error: CHANGED_SINCE,
      });

      const dialog = await openNote(user);
      await user.type(within(dialog).getByLabelText("Notiz"), ", Husten");
      await user.click(
        within(dialog).getByRole("button", { name: "Speichern" }),
      );

      expect(
        await within(dialog).findByText(CHANGED_SINCE),
      ).toBeInTheDocument();
      expect(within(dialog).getByLabelText("Notiz")).toHaveValue(
        "Fieber, Husten",
      );
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("never saves the open text over the newer note the calendar loaded, and shows that note when opened again", async () => {
      const { user, reload } = renderDay({ absence: sickDay });
      actions.updateAbsenceNoteAction.mockResolvedValue({
        ok: false,
        error: CHANGED_SINCE,
      });
      const save = (dialog: HTMLElement) =>
        user.click(within(dialog).getByRole("button", { name: "Speichern" }));

      let dialog = await openNote(user);
      await user.type(within(dialog).getByLabelText("Notiz"), ", Husten");
      await save(dialog);
      await within(dialog).findByText(CHANGED_SINCE);
      // The calendar has loaded the newer note.
      const newer = {
        ...sickDay,
        version: "2026-10-22T07:00:00.000Z",
        note: "Arzttermin",
      };
      reload(newer);
      await save(dialog);

      // Both saves send the version the dialog opened with.
      expect(
        actions.updateAbsenceNoteAction.mock.calls.map(([, input]) => input),
      ).toEqual([
        { version: VERSION, note: "Fieber, Husten" },
        { version: VERSION, note: "Fieber, Husten" },
      ]);

      await user.click(
        within(dialog).getByRole("button", { name: "Abbrechen" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      dialog = await openNote(user);
      expect(within(dialog).getByLabelText("Notiz")).toHaveValue("Arzttermin");
    });

    it("saves nothing when cancelled, and starts again from the stored note", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });

      let dialog = await openNote(user);
      await user.type(within(dialog).getByLabelText("Notiz"), " und Husten");
      await user.click(
        within(dialog).getByRole("button", { name: "Abbrechen" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      dialog = await openNote(user);
      expect(within(dialog).getByLabelText("Notiz")).toHaveValue("Fieber");
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      expect(actions.updateAbsenceNoteAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("opens with an empty note for a sick day without one", async () => {
      const { user } = renderDay({ absence: { ...sickDay, note: null } });

      const dialog = await openNote(user);

      expect(within(dialog).getByLabelText("Notiz")).toHaveValue("");
    });

    it("asks before deleting the sick day, and deletes it by its id once confirmed", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });

      await user.click(screen.getByRole("button", { name: DELETE }));
      const question = await screen.findByRole("dialog", {
        name: "Krankheitstag löschen?",
      });
      expect(question).toHaveTextContent(
        "Der Krankheitstag am Donnerstag, 22.10. wird mit seiner Notiz gelöscht.",
      );
      expect(actions.deleteAbsenceAction).not.toHaveBeenCalled();

      await user.click(
        within(question).getByRole("button", { name: "Löschen" }),
      );

      expect(actions.deleteAbsenceAction).toHaveBeenCalledWith("absence-1");
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Krankheitstag entfernt.");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("deletes nothing when the question is cancelled", async () => {
      const { user, onChanged } = renderDay({
        absence: { ...sickDay, note: null },
      });

      await user.click(screen.getByRole("button", { name: DELETE }));
      const question = await screen.findByRole("dialog", {
        name: "Krankheitstag löschen?",
      });
      expect(question).toHaveTextContent(
        "Der Krankheitstag am Donnerstag, 22.10. wird gelöscht.",
      );
      await user.click(
        within(question).getByRole("button", { name: "Abbrechen" }),
      );

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(actions.deleteAbsenceAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("shows the server's refusal to delete, keeps the question open and reports no change", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });
      actions.deleteAbsenceAction.mockResolvedValueOnce({
        ok: false,
        error: "Schon gelöscht.",
      });

      await user.click(screen.getByRole("button", { name: DELETE }));
      const question = await screen.findByRole("dialog", {
        name: "Krankheitstag löschen?",
      });
      await user.click(
        within(question).getByRole("button", { name: "Löschen" }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Schon gelöscht."),
      );
      expect(question).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("is not offered on a Zuweisung", async () => {
      const assignment: SerializedAssignment = {
        id: "assignment-1",
        profileId: "profile-1",
        userId: null,
        userName: "Testperson Eins",
        weekday: WEEKDAY,
        startTime: null,
        endTime: null,
        source: "plan",
      };
      renderDay({ assignments: [assignment] });

      expect(screen.getByText("Testperson Eins")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Notiz bearbeiten/ }),
      ).toBeNull();
    });
  });

  it("saves nothing when the admin goes back or closes the menu, and opens it again at the choice", async () => {
    const { user, onChanged } = renderDay({
      assignments: [
        slot("a1", "profile-1", "Testperson Eins", "08:00", "12:00"),
      ],
    });

    await choose(user, "Krankheit");
    await user.type(screen.getByPlaceholderText("Notiz (optional)…"), "Test");
    await user.click(screen.getByRole("button", { name: "Zurück" }));
    expect(
      screen.getByRole("button", { name: "Zuweisung" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText("Vertretung eintragen")).toBeNull(),
    );

    await user.click(screen.getByRole("button", { name: ADD }));
    expect(
      await screen.findByRole("button", { name: "Zuweisung" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Vertretung eintragen")).toBeNull();

    for (const action of Object.values(actions)) {
      expect(action).not.toHaveBeenCalled();
    }
    expect(onChanged).not.toHaveBeenCalled();
  });

  describe("removing", () => {
    const assignment: SerializedAssignment = {
      id: "assignment-1",
      profileId: "profile-1",
      userId: null,
      userName: "Testperson Eins",
      weekday: WEEKDAY,
      startTime: null,
      endTime: null,
      source: "plan",
    };
    const absence: SerializedAbsence = {
      id: "absence-1",
      version: "2026-10-01T08:00:00.000Z",
      date: DATE,
      note: null,
    };

    it.each([
      [
        "a Vertretung",
        "Testperson Zwei",
        () =>
          expect(actions.deleteVertretungAction).toHaveBeenCalledWith(
            "vertretung-profile-1-whole",
          ),
        "Vertretung entfernt.",
      ],
    ])("removes %s", async (_name, label, expectCall, message) => {
      const { user, onChanged } = renderDay({
        assignments: [assignment],
        absence,
        vertretungen: [vertretungBlock()],
      });

      await user.click(removeButton(label));

      expectCall();
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith(message);
      expect(
        [actions.deleteAbsenceAction, actions.deleteVertretungAction].reduce(
          (calls, action) => calls + action.mock.calls.length,
          0,
        ),
      ).toBe(1);
    });

    it.each([
      ["a Vertretung", "Testperson Zwei", actions.deleteVertretungAction],
    ])(
      "shows the server's refusal to remove %s and reports no change",
      async (_name, label, action) => {
        const { user, onChanged } = renderDay({
          assignments: [assignment],
          absence,
          vertretungen: [vertretungBlock()],
        });
        (
          action as (typeof actions)["deleteAbsenceAction"]
        ).mockResolvedValueOnce({
          ok: false,
          error: "Schon gelöscht.",
        });

        await user.click(removeButton(label));

        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith("Schon gelöscht."),
        );
        expect(toast.success).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
      },
    );
  });
});

describe("a Zuweisung from a day that was changed on its own", () => {
  const window = (
    id: string,
    startTime: string,
    endTime: string,
    source: "day" | "plan",
  ): SerializedAssignment => ({
    id,
    profileId: "profile-1",
    userId: null,
    userName: "Testperson Eins",
    weekday: WEEKDAY,
    startTime,
    endTime,
    source,
  });

  async function fillInTimes(
    user: ReturnType<typeof userEvent.setup>,
    from: string,
    to: string,
  ) {
    const whole = screen.getByRole("checkbox", { name: /Ganzer Tag/ });
    if (whole.getAttribute("aria-checked") === "true") await user.click(whole);
    fireEvent.change(screen.getByLabelText("Von"), { target: { value: from } });
    fireEvent.change(screen.getByLabelText("Bis"), { target: { value: to } });
  }

  it("keeps the weekly times when one is added from the date on, and names them", async () => {
    const { user } = renderDay({
      assignments: [],
      weeklyAssignments: [window("w1", "08:00", "10:00", "plan")],
    });
    await choose(user, "Zuweisung");
    await pick(user, "Testperson Eins");
    await fillInTimes(user, "10:00", "12:00");
    await user.click(screen.getByRole("radio", { name: /Ab diesem Datum/ }));

    expect(
      screen.getByText(/weicht von der wöchentlichen Zuweisung ab/),
    ).toHaveTextContent("gilt jeden Donnerstag: 08:00–10:00, 10:00–12:00.");
    await user.click(screen.getByRole("button", { name: "Anlegen" }));

    expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "from",
        blocks: [
          { startTime: "08:00", endTime: "10:00" },
          { startTime: "10:00", endTime: "12:00" },
        ],
      }),
    );
  });

  it("replaces only the weekly time the changed one stands for", async () => {
    const { user } = renderDay({
      assignments: [window("d1", "08:00", "09:00", "day")],
      weeklyAssignments: [
        window("w1", "08:00", "10:00", "plan"),
        window("w2", "11:00", "12:00", "plan"),
      ],
    });
    await user.click(screen.getByText("Testperson Eins 08:00–09:00"));
    await user.click(
      await screen.findByRole("radio", { name: /Ab diesem Datum/ }),
    );
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    expect(actions.changeAssignmentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "from",
        blocks: [
          { startTime: "11:00", endTime: "12:00" },
          { startTime: "08:00", endTime: "09:00" },
        ],
      }),
    );
  });
});

describe("a day without lessons", () => {
  it("greys out who is assigned", async () => {
    renderDay({
      hasPlan: true,
      daySchedules: [],
      assignments: [
        {
          id: "a1",
          profileId: "profile-1",
          userId: null,
          userName: "Testperson Eins",
          weekday: WEEKDAY,
          startTime: "08:00",
          endTime: "12:00",
          source: "plan",
        },
      ],
    });
    expect(
      screen.getByText("Testperson Eins 08:00–12:00").closest("[title]"),
    ).toHaveAttribute(
      "title",
      expect.stringMatching(/außerhalb des Stundenplans/),
    );
  });
});

describe("a Vertretung whose substitute turns out to be the one replaced", () => {
  it("asks for the substitute again instead of taking someone else", async () => {
    const person = (n: string, name: string): SerializedAssignment => ({
      id: `a${n}`,
      profileId: `profile-${n}`,
      userId: null,
      userName: name,
      weekday: WEEKDAY,
      startTime: null,
      endTime: null,
      source: "plan",
    });
    const { user } = renderDay({
      assignments: [
        person("1", "Testperson Eins"),
        person("2", "Testperson Zwei"),
      ],
      daySchedules: [
        { id: "s", weekday: WEEKDAY, startTime: "08:00", endTime: "12:00" },
      ],
    });
    await choose(user, "Vertretung");
    await user.click(screen.getByRole("radio", { name: /Testperson Eins/ }));
    await pick(user, "Testperson Zwei");
    await user.click(screen.getByRole("radio", { name: /Testperson Zwei/ }));

    expect(screen.getByRole("combobox")).toHaveTextContent("Wer vertritt?");
    await user.click(screen.getByRole("button", { name: "Anlegen" }));
    expect(actions.createVertretungAction).not.toHaveBeenCalled();
  });
});
