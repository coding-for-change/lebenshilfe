import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type {
  SerializedAbsence,
  SerializedAssignment,
  SerializedSchedule,
  SerializedVertretung,
} from "../../serialize";

// The "+" menu and the chips in a day of the admin week calendar: Zuweisung,
// Vertretung and sick day of one child on one day. The calendar passes the
// day's date and weekday (week-calendar.test.tsx checks which ones, also
// around a change of summer time); this section saves exactly those, shows a
// refusal where the admin is looking, and saves nothing when the admin goes
// back or closes the menu.

type Ok = ActionResult<{ success: true }>;
const ok: Ok = { ok: true, data: { success: true } };

const actions = vi.hoisted(() => ({
  createAssignmentAction:
    vi.fn<
      (input: {
        childId: string;
        profileId: string;
        weekday: number;
        startTime: string;
        endTime: string;
      }) => Promise<Ok>
    >(),
  deleteAssignmentAction: vi.fn<(id: string) => Promise<Ok>>(),
  createVertretungAction:
    vi.fn<
      (input: {
        childId: string;
        substituteProfileId: string;
        date: string;
      }) => Promise<Ok>
    >(),
  updateVertretungAction:
    vi.fn<
      (
        childId: string,
        date: string,
        input: { substituteProfileId: string },
      ) => Promise<Ok>
    >(),
  deleteVertretungAction:
    vi.fn<(childId: string, date: string) => Promise<Ok>>(),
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
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { DayQuickAddSection } from "./day-quick-add";
import type { SchoolAssistantOption } from "./school-assistant-combobox";

const CHILD_ID = "child-1";
// Thursday 22 Oct 2026.
const DATE = "2026-10-22";
const WEEKDAY = 3;
const ADD = "Zuweisung, Vertretung oder Krankheit hinzufügen";
const SCHOOL_ASSISTANTS: SchoolAssistantOption[] = [
  { id: "profile-1", name: "Testperson Eins" },
  { id: "profile-2", name: "Testperson Zwei" },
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
    absence?: SerializedAbsence | null;
    vertretungen?: SerializedVertretung[];
    daySchedules?: SerializedSchedule[];
    schoolAssistantOptions?: SchoolAssistantOption[];
  } = {},
) {
  const onChanged = vi.fn();
  const user = userEvent.setup();
  const day = (
    absence: SerializedAbsence | null,
    vertretungen: SerializedVertretung[] = data.vertretungen ?? [],
  ) => (
    <DayQuickAddSection
      weekday={WEEKDAY}
      isoDate={DATE}
      childId={CHILD_ID}
      assignments={data.assignments ?? []}
      absence={absence}
      vertretungen={vertretungen}
      daySchedules={data.daySchedules ?? []}
      schoolAssistantOptions={data.schoolAssistantOptions ?? SCHOOL_ASSISTANTS}
      onChanged={onChanged}
    />
  );
  const { rerender } = render(day(data.absence ?? null));
  /** The calendar after it loaded the day again, with this sick day. */
  const reload = (absence: SerializedAbsence | null) => rerender(day(absence));
  /** The calendar after it loaded the day again, with these Vertretungen. */
  const reloadVertretungen = (vertretungen: SerializedVertretung[]) =>
    rerender(day(data.absence ?? null, vertretungen));
  return { user, onChanged, reload, reloadVertretungen };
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

function vertretungBlock(startTime: string, endTime: string) {
  return {
    id: `vertretung-${startTime}`,
    substituteProfileId: "profile-2",
    substituteUserId: null,
    substituteUserName: "Testperson Zwei",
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
  for (const action of Object.values(actions)) {
    (action as (typeof actions)["deleteAbsenceAction"]).mockResolvedValue(ok);
  }
});

describe("DayQuickAddSection", () => {
  describe("Zuweisung", () => {
    it("assigns the picked Schulbegleiter for the whole weekday", async () => {
      const { user, onChanged } = renderDay();

      await choose(user, "Zuweisung");
      expect(screen.getByText("Neue Zuweisung")).toBeInTheDocument();
      await pick(user, "Testperson Zwei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createAssignmentAction).toHaveBeenCalledTimes(1);
      expect(actions.createAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-2",
        weekday: WEEKDAY,
        startTime: "00:00",
        endTime: "23:59",
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.");
      // The menu closes.
      await waitFor(() =>
        expect(screen.queryByText("Neue Zuweisung")).toBeNull(),
      );
    });

    // Decided 2026-12-22: the Schulbegleiter field starts empty, so nobody is
    // assigned just for being first in the list.
    it("starts with no Schulbegleiter picked, refuses to save until one is chosen, then saves the choice", async () => {
      const { user, onChanged } = renderDay();

      await choose(user, "Zuweisung");
      const field = screen.getByRole("combobox");
      expect(field).toHaveTextContent("Schulbegleiter wählen…");
      expect(field).not.toHaveTextContent("Testperson Eins");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        screen.getByText("Bitte Schulbegleiter wählen."),
      ).toBeInTheDocument();
      expect(actions.createAssignmentAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();

      await pick(user, "Testperson Eins");
      expect(field).toHaveTextContent("Testperson Eins");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createAssignmentAction).toHaveBeenCalledTimes(1);
      expect(actions.createAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-1",
        weekday: WEEKDAY,
        startTime: "00:00",
        endTime: "23:59",
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    // Decided 2026-12-22: only the Historie's new entry offers a Schulbegleiter
    // whose invitation is open disabled; a Zuweisung can be planned for them.
    it("lets the admin pick a Schulbegleiter whose invitation is open, and assigns them", async () => {
      const { user, onChanged } = renderDay({
        schoolAssistantOptions: [...SCHOOL_ASSISTANTS, INVITED],
      });

      await choose(user, "Zuweisung");
      await user.click(screen.getByRole("combobox"));
      const invited = await screen.findByRole("option", {
        name: "Testperson Drei",
      });
      expect(invited).not.toHaveAttribute("aria-disabled", "true");
      await user.click(invited);
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Drei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createAssignmentAction).toHaveBeenCalledTimes(1);
      expect(actions.createAssignmentAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        profileId: "profile-3",
        weekday: WEEKDAY,
        startTime: "00:00",
        endTime: "23:59",
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Zuweisung gespeichert.");
    });

    it("asks only for the Schulbegleiter, with no Tandem checkbox (#453)", async () => {
      const { user } = renderDay();

      await choose(user, "Zuweisung");

      expect(screen.getByText("Neue Zuweisung")).toBeInTheDocument();
      expect(screen.getByRole("combobox")).toBeInTheDocument();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(screen.queryByText(/Tandem/)).toBeNull();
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
      expect(actions.createAssignmentAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("keeps the form open with the server's refusal, and reports no change", async () => {
      const { user, onChanged } = renderDay();
      actions.createAssignmentAction.mockResolvedValueOnce({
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
  });

  describe("Vertretung", () => {
    it("books the picked substitute on the day's date, for the times of the day's Stundenplan", async () => {
      const { user, onChanged } = renderDay({
        daySchedules: [
          {
            id: "schedule-2",
            weekday: WEEKDAY,
            startTime: "11:00",
            endTime: "13:00",
          },
          {
            id: "schedule-1",
            weekday: WEEKDAY,
            startTime: "08:00",
            endTime: "10:00",
          },
        ],
      });

      await choose(user, "Vertretung");
      expect(
        screen.getByText("Zeit: 08:00–10:00, 11:00–13:00 (laut Stundenplan)"),
      ).toBeInTheDocument();
      await pick(user, "Testperson Zwei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createVertretungAction).toHaveBeenCalledTimes(1);
      expect(actions.createVertretungAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        substituteProfileId: "profile-2",
        date: DATE,
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung gespeichert.");
    });

    // Decided 2026-12-22: the Vertreter field starts empty, so nobody is booked
    // as substitute just for being first in the list.
    it("starts with no substitute picked, refuses to save until one is chosen, then saves the choice", async () => {
      const { user, onChanged } = renderDay();

      await choose(user, "Vertretung");
      const field = screen.getByRole("combobox");
      expect(field).toHaveTextContent("Wer vertritt?");
      expect(field).not.toHaveTextContent("Testperson Eins");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        screen.getByText("Bitte den Vertreter wählen."),
      ).toBeInTheDocument();
      expect(actions.createVertretungAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();

      await pick(user, "Testperson Eins");
      expect(field).toHaveTextContent("Testperson Eins");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createVertretungAction).toHaveBeenCalledTimes(1);
      expect(actions.createVertretungAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        substituteProfileId: "profile-1",
        date: DATE,
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    // Decided 2026-12-22: only the Historie's new entry offers a Schulbegleiter
    // whose invitation is open disabled; a Vertretung can be planned for them.
    it("lets the admin pick a substitute whose invitation is open, and books them", async () => {
      const { user, onChanged } = renderDay({
        schoolAssistantOptions: [...SCHOOL_ASSISTANTS, INVITED],
      });

      await choose(user, "Vertretung");
      await user.click(screen.getByRole("combobox"));
      const invited = await screen.findByRole("option", {
        name: "Testperson Drei",
      });
      expect(invited).not.toHaveAttribute("aria-disabled", "true");
      await user.click(invited);
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Drei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(actions.createVertretungAction).toHaveBeenCalledTimes(1);
      expect(actions.createVertretungAction).toHaveBeenCalledWith({
        childId: CHILD_ID,
        substituteProfileId: "profile-3",
        date: DATE,
      });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung gespeichert.");
    });

    it("says the whole day is booked when the day has no Stundenplan", async () => {
      const { user } = renderDay();

      await choose(user, "Vertretung");

      expect(
        screen.getByText("Zeit: 00:00–23:59 (laut Stundenplan)"),
      ).toBeInTheDocument();
    });

    it("asks for a substitute when there is none to pick, and saves nothing", async () => {
      const { user, onChanged } = renderDay({ schoolAssistantOptions: [] });

      await choose(user, "Vertretung");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        screen.getByText("Bitte den Vertreter wählen."),
      ).toBeInTheDocument();
      expect(actions.createVertretungAction).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("keeps the form open with the server's refusal, and reports no change", async () => {
      const { user, onChanged } = renderDay();
      actions.createVertretungAction.mockResolvedValueOnce({
        ok: false,
        error: "Kind nicht gefunden.",
      });

      await choose(user, "Vertretung");
      await pick(user, "Testperson Zwei");
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(
        await screen.findByText("Kind nicht gefunden."),
      ).toBeInTheDocument();
      expect(screen.getByText("Vertretung eintragen")).toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it("is not offered again on a day that already has one", async () => {
      const { user } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
      });

      await user.click(screen.getByRole("button", { name: ADD }));

      expect(
        await screen.findByRole("button", { name: "Zuweisung" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Krankheit" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Vertretung" })).toBeNull();
    });

    it("changes the substitute of the day's Vertretung, showing its times", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [
          vertretungBlock("08:00", "10:00"),
          vertretungBlock("11:00", "13:00"),
        ],
      });

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      expect(
        await screen.findByText("Vertretung bearbeiten"),
      ).toBeInTheDocument();
      expect(
        screen.getByText("Zeit: 08:00–10:00, 11:00–13:00 (laut Stundenplan)"),
      ).toBeInTheDocument();
      await pick(user, "Testperson Eins");
      await user.click(screen.getByRole("button", { name: "Speichern" }));

      expect(actions.updateVertretungAction).toHaveBeenCalledTimes(1);
      expect(actions.updateVertretungAction).toHaveBeenCalledWith(
        CHILD_ID,
        DATE,
        { substituteProfileId: "profile-1" },
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung aktualisiert.");
    });

    // Clicking the chosen person in the field deselects them, so the field of
    // an existing Vertretung can be emptied.
    it("asks for the substitute when the admin empties the field, sends nothing, then saves the new choice", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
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

      await pick(user, "Testperson Eins");
      await user.click(screen.getByRole("button", { name: "Speichern" }));

      expect(actions.updateVertretungAction).toHaveBeenCalledTimes(1);
      expect(actions.updateVertretungAction).toHaveBeenCalledWith(
        CHILD_ID,
        DATE,
        { substituteProfileId: "profile-1" },
      );
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Vertretung aktualisiert.");
    });

    // Each opening of the popover starts from the saved substitute (#538).
    it("drops a substitute picked but not saved when the popover opens again", async () => {
      const { user } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
      });

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      await screen.findByText("Vertretung bearbeiten");
      await pick(user, "Testperson Eins");
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Eins");
      await user.keyboard("{Escape}");
      expect(screen.queryByText("Vertretung bearbeiten")).toBeNull();

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      await screen.findByText("Vertretung bearbeiten");

      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Zwei");
      expect(actions.updateVertretungAction).not.toHaveBeenCalled();
    });

    it("opens again without the error of the last opening", async () => {
      const { user } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
      });

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      await screen.findByText("Vertretung bearbeiten");
      await pick(user, "Testperson Zwei");
      await user.click(screen.getByRole("button", { name: "Speichern" }));
      expect(screen.getByText("Bitte den Vertreter wählen.")).toBeVisible();
      await user.keyboard("{Escape}");

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      await screen.findByText("Vertretung bearbeiten");

      expect(screen.queryByText("Bitte den Vertreter wählen.")).toBeNull();
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Zwei");
    });

    it("shows the substitute the calendar loaded since, also while the popover is open", async () => {
      const { user, reloadVertretungen } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
      });
      const byEins = {
        ...vertretungBlock("08:00", "12:00"),
        substituteProfileId: "profile-1",
        substituteUserName: "Testperson Eins",
      };

      reloadVertretungen([byEins]);
      await user.click(screen.getByRole("button", { name: "Testperson Eins" }));
      await screen.findByText("Vertretung bearbeiten");
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Eins");

      reloadVertretungen([vertretungBlock("08:00", "12:00")]);
      expect(screen.getByRole("combobox")).toHaveTextContent("Testperson Zwei");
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

    it("deletes the day's Vertretung from its popover, by child and date", async () => {
      const { user, onChanged } = renderDay({
        vertretungen: [vertretungBlock("08:00", "12:00")],
      });

      await user.click(screen.getByRole("button", { name: "Testperson Zwei" }));
      await user.click(await screen.findByRole("button", { name: "Löschen" }));

      expect(actions.deleteVertretungAction).toHaveBeenCalledWith(
        CHILD_ID,
        DATE,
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
        userName: "Testperson Eins",
        weekday: WEEKDAY,
        startTime: "00:00",
        endTime: "23:59",
      };
      renderDay({ assignments: [assignment] });

      expect(screen.getByText("Testperson Eins")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Notiz bearbeiten/ }),
      ).toBeNull();
    });
  });

  it("saves nothing when the admin goes back or closes the menu, and opens it again at the choice", async () => {
    const { user, onChanged } = renderDay();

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
      userName: "Testperson Eins",
      weekday: WEEKDAY,
      startTime: "00:00",
      endTime: "23:59",
    };
    const absence: SerializedAbsence = {
      id: "absence-1",
      version: "2026-10-01T08:00:00.000Z",
      date: DATE,
      note: null,
    };

    it.each([
      [
        "a Zuweisung, by its id",
        "Testperson Eins",
        () =>
          expect(actions.deleteAssignmentAction).toHaveBeenCalledWith(
            "assignment-1",
          ),
        "Zuweisung entfernt.",
      ],
      [
        "a Vertretung, by child and date",
        "Testperson Zwei",
        () =>
          expect(actions.deleteVertretungAction).toHaveBeenCalledWith(
            CHILD_ID,
            DATE,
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
        [
          actions.deleteAssignmentAction,
          actions.deleteAbsenceAction,
          actions.deleteVertretungAction,
        ].reduce((calls, action) => calls + action.mock.calls.length, 0),
      ).toBe(1);
    });

    it.each([
      ["a Zuweisung", "Testperson Eins", actions.deleteAssignmentAction],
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
