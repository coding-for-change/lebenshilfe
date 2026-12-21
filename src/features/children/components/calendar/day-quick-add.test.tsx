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

const CHILD_ID = "child-1";
// Thursday 22 Oct 2026.
const DATE = "2026-10-22";
const WEEKDAY = 3;
const ADD = "Zuweisung, Vertretung oder Krankheit hinzufügen";
const SCHOOL_ASSISTANTS = [
  { id: "profile-1", name: "Testperson Eins" },
  { id: "profile-2", name: "Testperson Zwei" },
];

function renderDay(
  data: {
    assignments?: SerializedAssignment[];
    absence?: SerializedAbsence | null;
    vertretungen?: SerializedVertretung[];
    daySchedules?: SerializedSchedule[];
    schoolAssistantOptions?: { id: string; name: string }[];
  } = {},
) {
  const onChanged = vi.fn();
  const user = userEvent.setup();
  render(
    <DayQuickAddSection
      weekday={WEEKDAY}
      isoDate={DATE}
      childId={CHILD_ID}
      assignments={data.assignments ?? []}
      absence={data.absence ?? null}
      vertretungen={data.vertretungen ?? []}
      daySchedules={data.daySchedules ?? []}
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

  // "Notiz bearbeiten" (decided 2026-12-21): the note of the day's sick day,
  // with the version the calendar showed, so the server can refuse a save
  // after someone else's change (tests/db/child-absence-note.test.ts).
  describe("sick-day note", () => {
    const VERSION = "2026-10-22T06:30:00.000Z";
    const sickDay: SerializedAbsence = {
      id: "absence-1",
      version: VERSION,
      date: DATE,
      note: "Fieber",
    };
    const EDIT = "Notiz bearbeiten";

    async function openNote(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole("button", { name: EDIT }));
      return screen.findByRole("dialog", { name: EDIT });
    }

    it("shows the stored note and saves the changed one, trimmed, with the version it showed", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });

      const dialog = await openNote(user);
      expect(
        within(dialog).getByText("Krankheitstag am 22.10.2026"),
      ).toBeInTheDocument();
      const note = within(dialog).getByLabelText("Notiz");
      expect(note).toHaveValue("Fieber");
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

    it("keeps the dialog open with the server's refusal, and reports no change", async () => {
      const { user, onChanged } = renderDay({ absence: sickDay });
      const refusal =
        "Die Notiz wurde inzwischen geändert. Bitte die Ansicht neu laden.";
      actions.updateAbsenceNoteAction.mockResolvedValueOnce({
        ok: false,
        error: refusal,
      });

      const dialog = await openNote(user);
      await user.type(within(dialog).getByLabelText("Notiz"), ", Husten");
      await user.click(
        within(dialog).getByRole("button", { name: "Speichern" }),
      );

      expect(await within(dialog).findByText(refusal)).toBeInTheDocument();
      expect(within(dialog).getByLabelText("Notiz")).toHaveValue(
        "Fieber, Husten",
      );
      expect(onChanged).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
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

    it("is offered on the sick day only, not on a Zuweisung or a day without a sick day", async () => {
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
      expect(screen.queryByRole("button", { name: EDIT })).toBeNull();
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
        "a sick day, by its id",
        "Krank",
        () =>
          expect(actions.deleteAbsenceAction).toHaveBeenCalledWith("absence-1"),
        "Krankheitstag entfernt.",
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
