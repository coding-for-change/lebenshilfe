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
}));
vi.mock("../../actions", () => actions);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { DayQuickAddSection } from "./day-quick-add";

const CHILD_ID = "child-1";
// Thursday 22 Oct 2026; "today" is the day before unless a test says so.
const DATE = "2026-10-22";
const WEEKDAY = 3;
const TODAY = "2026-10-21T08:00:00Z";
const ADD = "Zuweisung, Vertretung oder Krankheit hinzufügen";
const SCHOOL_ASSISTANTS = [
  { id: "profile-1", name: "Testperson Eins" },
  { id: "profile-2", name: "Testperson Zwei" },
  { id: "profile-3", name: "Testperson Drei" },
];

function renderDay(
  data: {
    assignments?: SerializedAssignment[];
    absence?: SerializedAbsence | null;
    vertretungen?: SerializedVertretung[];
    daySchedules?: SerializedSchedule[];
    sickUserIds?: Set<string>;
    schoolAssistantOptions?: { id: string; name: string }[];
  } = {},
) {
  const onChanged = vi.fn();
  const user = userEvent.setup();
  render(
    <DayQuickAddSection
      isoDate={DATE}
      childId={CHILD_ID}
      assignments={data.assignments ?? []}
      absence={data.absence ?? null}
      vertretungen={data.vertretungen ?? []}
      daySchedules={data.daySchedules ?? []}
      sickUserIds={data.sickUserIds}
      schoolAssistantOptions={data.schoolAssistantOptions ?? SCHOOL_ASSISTANTS}
      onChanged={onChanged}
    />,
  );
  return { user, onChanged };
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
 * A Vertretung row of the day by Testperson Zwei, replacing `replaced`
 * (none = everyone, as older Vertretungen do).
 */
function vertretungBlock(
  startTime: string,
  endTime: string,
  replaced: { id: string; name: string } | null = null,
): SerializedVertretung {
  return {
    id: `vertretung-${startTime}`,
    substituteProfileId: "profile-2",
    substituteUserId: null,
    substituteUserName: "Testperson Zwei",
    replacedProfileId: replaced?.id ?? null,
    replacedUserName: replaced?.name ?? null,
    date: DATE,
    startTime,
    endTime,
  };
}

/** The remove button of the chip that shows `label`. */
function removeButton(label: string) {
  return within(screen.getByText(label).parentElement!).getByRole("button", {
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
  startTime: string,
  endTime: string,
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
        blocks: [{ startTime: "00:00", endTime: "23:59" }],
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

    it("offers “Ab diesem Datum” only from today on", async () => {
      vi.setSystemTime(new Date("2026-10-23T08:00:00Z"));
      const { user } = renderDay();

      await choose(user, "Zuweisung");
      const form = await assignmentForm("Neue Zuweisung");

      expect(
        form.getByRole("radio", { name: /Ab diesem Datum/ }),
      ).toBeDisabled();
      expect(form.getByText("Nicht für vergangene Tage")).toBeInTheDocument();
      expect(actions.listAssignmentVersionsFromAction).not.toHaveBeenCalled();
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
          slot("a1", "profile-1", "Testperson Eins", "00:00", "23:59"),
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
    const EINS = { id: "profile-1", name: "Testperson Eins" };
    /** Eins and Drei are assigned that day, Eins all day, Drei 10–12. */
    const assigned = [
      slot("a1", "profile-1", "Testperson Eins", "00:00", "23:59"),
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
      });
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
        vertretungen: [vertretungBlock("08:00", "12:00", EINS)],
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
      ["an older Vertretung replaces everyone", assigned, [null]],
    ])("is not offered when %s", async (_why, assignments, replaced) => {
      const { user } = renderDay({
        assignments,
        vertretungen: replaced.map((id, i) =>
          vertretungBlock(`0${i}:00`, `0${i}:30`, id ? { id, name: id } : null),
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
        vertretungen: [vertretungBlock("08:00", "12:00", EINS)],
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

    it("changes the substitute of one Vertretung, showing whom it replaces and its times", async () => {
      const { user, onChanged } = renderDay({
        assignments: assigned,
        vertretungen: [
          vertretungBlock("08:00", "10:00", EINS),
          vertretungBlock("11:00", "13:00", EINS),
        ],
      });

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      expect(
        await screen.findByText("Vertretung bearbeiten"),
      ).toBeInTheDocument();
      expect(screen.getByText("Vertritt: Testperson Eins")).toBeInTheDocument();
      expect(
        screen.getByText("Zeit: 08:00–10:00, 11:00–13:00"),
      ).toBeInTheDocument();
      await pick(user, "Testperson Drei");
      await user.click(screen.getByRole("button", { name: "Speichern" }));

      expect(actions.updateVertretungAction).toHaveBeenCalledTimes(1);
      expect(actions.updateVertretungAction).toHaveBeenCalledWith(
        CHILD_ID,
        DATE,
        { substituteProfileId: "profile-3" },
        "profile-1",
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung aktualisiert.");
    });

    it("keeps the Vertretung's popover open with the server's refusal", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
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

    it.each([
      ["one Schulbegleiter", EINS, "profile-1", "Vertritt: Testperson Eins"],
      ["everyone (older data)", null, null, "Vertritt: alle Zugewiesenen"],
    ])(
      "deletes a Vertretung replacing %s from its popover",
      async (_who, replaced, replacedId, text) => {
        const { user, onChanged } = renderDay({
          vertretungen: [vertretungBlock("08:00", "12:00", replaced)],
        });

        await user.click(
          screen.getByRole("button", { name: "Testperson Zwei" }),
        );
        expect(await screen.findByText(text)).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Löschen" }));

        expect(actions.deleteVertretungAction).toHaveBeenCalledWith(
          CHILD_ID,
          DATE,
          replacedId,
        );
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith("Vertretung entfernt.");
        expect(actions.updateVertretungAction).not.toHaveBeenCalled();
      },
    );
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
      startTime: "00:00",
      endTime: "23:59",
      source: "plan",
    };
    const absence: SerializedAbsence = {
      id: "absence-1",
      date: DATE,
      note: null,
    };

    it.each([
      [
        "a sick day, by its id",
        "Krank",
        () =>
          expect(actions.deleteAbsenceAction).toHaveBeenCalledWith("absence-1"),
        "Krankheitstag entfernt.",
      ],
      [
        "a Vertretung, by child, date and whom it replaces",
        "Testperson Zwei",
        () =>
          expect(actions.deleteVertretungAction).toHaveBeenCalledWith(
            CHILD_ID,
            DATE,
            null,
          ),
        "Vertretung entfernt.",
      ],
    ])("removes %s", async (_name, label, expectCall, message) => {
      const { user, onChanged } = renderDay({
        assignments: [assignment],
        absence,
        vertretungen: [vertretungBlock("08:00", "12:00")],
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
      ["a sick day", "Krank", actions.deleteAbsenceAction],
      ["a Vertretung", "Testperson Zwei", actions.deleteVertretungAction],
    ])(
      "shows the server's refusal to remove %s and reports no change",
      async (_name, label, action) => {
        const { user, onChanged } = renderDay({
          assignments: [assignment],
          absence,
          vertretungen: [vertretungBlock("08:00", "12:00")],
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
