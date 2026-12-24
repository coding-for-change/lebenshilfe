import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, {
  PointerEventsCheckLevel,
} from "@testing-library/user-event";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ActionData, ActionResult } from "@/lib/action-result";
import type { SerializedChild } from "../../serialize";
import type { RestoreWithdrawal } from "../../restore-question";
import type { UpdateWorkEventInput, WorkEventInput } from "../../schemas";
import type { SchoolAssistantOption } from "../calendar/school-assistant-combobox";
import {
  NON_BERLIN_TIME_ZONES,
  runInTimeZone,
} from "../../../../../tests/time-zone";
import {
  answer,
  findQuestion,
  questionText,
} from "../../../../../tests/confirm-dialog";

// The Server Actions the history calls (through runAction), replaced by mocks
// the tests control. They return an ActionResult like the real ones.
const listEvents = vi.hoisted(() => vi.fn());
const restoreEntry = vi.hoisted(() =>
  vi.fn<
    (
      id: string,
      expected?: RestoreWithdrawal[],
    ) => Promise<ActionResult<{ success: true }>>
  >(),
);
// What a restore would withdraw (#396); nothing unless a test says so.
const previewRestore = vi.hoisted(() =>
  vi.fn<
    (id: string) => Promise<
      ActionResult<{
        withdrawals: RestoreWithdrawal[];
        handedOverMonth?: { year: number; month: number } | null;
      }>
    >
  >(),
);
const takeBackCorrection = vi.hoisted(() =>
  vi.fn<(id: string) => Promise<ActionResult<{ success: true }>>>(),
);
const updateEntry = vi.hoisted(() =>
  vi.fn<
    (
      id: string,
      input: UpdateWorkEventInput,
    ) => Promise<ActionResult<{ success: true }>>
  >(),
);
const createEntry = vi.hoisted(() =>
  vi.fn<(input: WorkEventInput) => Promise<ActionResult<{ success: true }>>>(),
);
const deleteEntry = vi.hoisted(() =>
  vi.fn<(id: string) => Promise<ActionResult<{ success: true }>>>(),
);
vi.mock("../../actions", () => ({
  listWorkEventsForChildAction: listEvents,
  createWorkEventAsAdminAction: createEntry,
  updateWorkEventAsAdminAction: updateEntry,
  deleteWorkEventAsAdminAction: deleteEntry,
  previewRestoreWorkEventAsAdminAction: previewRestore,
  restoreWorkEventAsAdminAction: restoreEntry,
  takeBackCorrectionAsAdminAction: takeBackCorrection,
}));
// The export dialog has its own tests.
vi.mock("@/features/kostentraeger-export", () => ({
  CostBearerExportDialog: () => null,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";
import type { listWorkEventsForChildAction } from "../../actions";
import { TabHistory } from "./tab-history";
import { weekVersions } from "../../../../../tests/plan-versions";

beforeAll(() => {
  // jsdom lacks these; Radix Select uses them when a list opens.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

type History = ActionData<typeof listWorkEventsForChildAction>;
type HistoryEvent = History["events"][number];

const child = {
  id: "child-1",
  firstName: "Mia",
  lastName: "Beispiel",
  assignmentSources: [],
  schedulePlans: [],
  scheduleDays: [],
  vertretungen: [],
} as unknown as SerializedChild;

function deletedEntry(overrides: Partial<HistoryEvent>): HistoryEvent {
  return {
    id: "entry",
    version: "2026-11-02T13:00:00.000Z",
    date: "2026-11-02",
    startTime: "08:00",
    endTime: "12:00",
    note: null,
    type: "WORK",
    userName: "Sam Muster",
    userId: "sb-1",
    deleted: true,
    signed: false,
    signatureBase64: null,
    canTakeBackCorrection: false,
    isOpenCorrection: false,
    hasCorrectionToTakeBack: false,
    correctionToTakeBackMonth: null,
    ...overrides,
  };
}

/** A live entry, e.g. an admin's correction waiting for its confirmation. */
function liveEntry(overrides: Partial<HistoryEvent>): HistoryEvent {
  return deletedEntry({ deleted: false, ...overrides });
}

function showHistory(
  events: HistoryEvent[],
  schoolAssistantOptions: SchoolAssistantOption[] = [],
) {
  listEvents.mockResolvedValue({
    ok: true,
    data: { year: 2026, month: 11, earliest: null, events },
  });
  render(
    <TabHistory
      child={child}
      schoolAssistantOptions={schoolAssistantOptions}
    />,
  );
}

// #399: the month's summary counts like the export. An entry that ends
// before it starts, or at an impossible time, counts no hours, never
// negative or inflated ones.
describe("TabHistory: the month's hours", () => {
  it("counts an entry that is not a real span as 0 hours", async () => {
    showHistory([
      liveEntry({ id: "a", signed: true }),
      liveEntry({
        id: "b",
        date: "2026-11-03",
        startTime: "14:00",
        endTime: "08:00",
        signed: true,
      }),
      liveEntry({
        id: "c",
        date: "2026-11-04",
        startTime: "08:00",
        endTime: "25:00",
        signed: true,
      }),
    ]);

    // 08:00–12:00 = 4,00 h. 14:00–08:00 would be −6 h, 08:00–25:00 17 h.
    expect(await screen.findByText("3 Einträge · 4,00 h")).toBeInTheDocument();
  });
});

// The signature status reads as everywhere ("Unterschrieben" or
// "Unterschrift ausstehend", decided 2026-12-24). An unsigned row also says
// that the Verwaltung made it: a Schulbegleiter signs on saving, so only an
// admin's new entry, correction or restore is unsigned.
describe("TabHistory: each row's signature status", () => {
  const row = async (time: string) =>
    (await screen.findByText(time)).closest("li") as HTMLElement;

  it("shows a signed row as signed, and an unsigned one as made by the Verwaltung with its signature outstanding", async () => {
    showHistory([
      liveEntry({ id: "signed", signed: true }),
      liveEntry({
        id: "unsigned",
        date: "2026-11-03",
        startTime: "13:00",
        endTime: "15:00",
      }),
      deletedEntry({
        id: "gone",
        date: "2026-11-04",
        startTime: "09:00",
        endTime: "10:00",
      }),
    ]);

    const signed = await row("08:00 – 12:00");
    expect(signed).toHaveTextContent("Unterschrieben");
    expect(signed).not.toHaveTextContent("Von der Verwaltung");
    expect(signed).not.toHaveTextContent("Unterschrift ausstehend");

    const unsigned = await row("13:00 – 15:00");
    expect(unsigned).toHaveTextContent("Von der Verwaltung");
    expect(unsigned).toHaveTextContent("Unterschrift ausstehend");
    expect(unsigned).not.toHaveTextContent("Admin");

    // A deleted version waits for nothing.
    const gone = await row("09:00 – 10:00");
    expect(gone).toHaveTextContent("Von der VerwaltungGelöscht/Bearbeitet");
    expect(gone).not.toHaveTextContent("Unterschrift ausstehend");
  });
});

// An entry's note may hold line breaks: the Schulbegleiter writes it in a
// textarea, and notes stored before #401 may be longer than an admin's change
// may make them. The dialog shows the note in a textarea and sends it back as
// it was unless the admin changes it, so a change of the time is not refused
// as a changed, too long note, and an edited note keeps its line breaks.
describe("TabHistory: editing an entry with a note", () => {
  const LONG_NOTE = `Elterngespräch mit der Lehrkraft.\r\nAbsprache zum Förderplan.\n${"Ablauf der Woche besprochen. ".repeat(12)}`;

  beforeEach(() => {
    vi.clearAllMocks();
    updateEntry.mockResolvedValue({ ok: true, data: { success: true } });
  });

  async function openEdit(note: string) {
    showHistory(
      [liveEntry({ id: "entry", note, signed: true })],
      [{ id: "sb-1", name: "Sam Muster" }],
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Eintrag bearbeiten" }),
    );
    return screen.getByLabelText("Hinweis (optional)");
  }

  it("sends a long note with line breaks back unchanged when only the time changes", async () => {
    expect(LONG_NOTE.length).toBeGreaterThan(191);
    await openEdit(LONG_NOTE);

    fireEvent.change(screen.getByDisplayValue("12:00"), {
      target: { value: "13:00" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(updateEntry).toHaveBeenCalledTimes(1));
    const [id, input] = updateEntry.mock.calls[0];
    expect(id).toBe("entry");
    expect(input.endTime).toBe("13:00");
    expect(input.note).toBe(LONG_NOTE);
  });

  it("shows the note in a textarea, which keeps its line breaks when the admin edits it", async () => {
    // A text input would drop them (browsers strip line breaks from its
    // value); jsdom does not, so the field's kind is checked as well.
    const note = "Elterngespräch.\r\nAbsprache zum Förderplan.\nTermin folgt";
    const field = await openEdit(note);
    expect(field.tagName).toBe("TEXTAREA");

    await userEvent.type(field, "!");
    await userEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(updateEntry).toHaveBeenCalledTimes(1));
    // A textarea may give \r\n back as \n; the breaks stay.
    const lf = (text: string | null | undefined) =>
      text?.replace(/\r\n/g, "\n");
    expect(lf(updateEntry.mock.calls[0][1].note)).toBe(`${lf(note)}!`);
  });

  it("takes no more characters than the limit in the note", async () => {
    const field = await openEdit("Kurz");

    expect(field).toHaveAttribute("maxLength", "191");
  });
});

// The questions before a delete, a restore and a take-back are the app's own
// dialog (ConfirmDialog), never the browser's box (decided 2026-12-24).
const RESTORE_QUESTION = "Eintrag wiederherstellen?";

describe("TabHistory: deleting an entry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deleteEntry.mockResolvedValue({ ok: true, data: { success: true } });
  });

  async function askToDelete() {
    showHistory([liveEntry({ id: "entry", signed: true })]);
    await userEvent.click(
      await screen.findByRole("button", { name: "Eintrag löschen" }),
    );
    return findQuestion("Eintrag löschen?");
  }

  it("asks in the app's own dialog, then deletes and loads the history again", async () => {
    const question = await askToDelete();

    // Signed: a restore brings it back without its signature.
    expect(questionText(question)).toBe(
      "Eintrag von Sam Muster am Mo 02.11.2026, 08:00–12:00 löschen? Er lässt sich hier wiederherstellen, kommt dann aber ohne Unterschrift zurück und muss erneut unterschrieben werden.",
    );
    expect(deleteEntry).not.toHaveBeenCalled();
    await answer(userEvent, question, "Löschen");

    await waitFor(() => expect(deleteEntry).toHaveBeenCalledWith("entry"));
    expect(toast.success).toHaveBeenCalledWith("Eintrag gelöscht.");
    await waitFor(() => expect(listEvents).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(question).not.toBeInTheDocument());
  });

  it("names the row the admin clicked: whose entry, the day and the time", async () => {
    showHistory([
      liveEntry({ id: "monday", date: "2026-11-02" }),
      liveEntry({
        id: "tuesday",
        date: "2026-11-03",
        startTime: "13:00",
        endTime: "15:30",
      }),
    ]);
    const deleteButtons = await screen.findAllByRole("button", {
      name: "Eintrag löschen",
    });
    expect(deleteButtons).toHaveLength(2);

    await userEvent.click(deleteButtons[1]);
    const question = await findQuestion("Eintrag löschen?");

    expect(questionText(question)).toBe(
      "Eintrag von Sam Muster am Di 03.11.2026, 13:00–15:30 löschen? Er lässt sich hier wiederherstellen.",
    );
    await answer(userEvent, question, "Löschen");
    await waitFor(() => expect(deleteEntry).toHaveBeenCalledWith("tuesday"));
  });

  it("says that deleting an open correction leaves the original withdrawn, and points to the take-back", async () => {
    showHistory([
      liveEntry({
        id: "correction",
        endTime: "13:00",
        isOpenCorrection: true,
        canTakeBackCorrection: true,
      }),
    ]);
    await userEvent.click(
      await screen.findByRole("button", { name: "Eintrag löschen" }),
    );
    const question = await findQuestion("Korrektur löschen?");

    expect(questionText(question)).toBe(
      "Korrektur von Sam Muster am Mo 02.11.2026, 08:00–13:00 löschen? Der ursprüngliche Eintrag bleibt dabei zurückgezogen. Stellen Sie ihn wieder her, kommt er ohne Unterschrift zurück. Soll er mit seiner Unterschrift wieder gelten, nehmen Sie die Korrektur stattdessen zurück („Korrektur zurücknehmen“).",
    );
    await answer(userEvent, question, "Löschen");
    await waitFor(() => expect(deleteEntry).toHaveBeenCalledWith("correction"));
  });

  it("warns without the take-back on an open correction that can't be taken back", async () => {
    showHistory([
      liveEntry({
        endTime: "13:00",
        isOpenCorrection: true,
        canTakeBackCorrection: false,
      }),
    ]);
    await userEvent.click(
      await screen.findByRole("button", { name: "Eintrag löschen" }),
    );

    expect(questionText(await findQuestion("Korrektur löschen?"))).toBe(
      "Korrektur von Sam Muster am Mo 02.11.2026, 08:00–13:00 löschen? Der ursprüngliche Eintrag bleibt dabei zurückgezogen. Stellen Sie ihn wieder her, kommt er ohne Unterschrift zurück.",
    );
  });

  it("names no time for an entry without one", async () => {
    showHistory([liveEntry({ startTime: null, endTime: null })]);
    await userEvent.click(
      await screen.findByRole("button", { name: "Eintrag löschen" }),
    );

    expect(questionText(await findQuestion("Eintrag löschen?"))).toBe(
      "Eintrag von Sam Muster am Mo 02.11.2026 löschen? Er lässt sich hier wiederherstellen.",
    );
  });

  it("deletes nothing when the admin cancels", async () => {
    const question = await askToDelete();

    await answer(userEvent, question, "Abbrechen");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(deleteEntry).not.toHaveBeenCalled();
    expect(listEvents).toHaveBeenCalledTimes(1);
  });

  it("shows the server's refusal and keeps the question open", async () => {
    deleteEntry.mockResolvedValue({
      ok: false,
      error: "Dieser Eintrag wurde inzwischen geändert.",
    });
    const question = await askToDelete();

    await answer(userEvent, question, "Löschen");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Dieser Eintrag wurde inzwischen geändert.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(question).toBeInTheDocument();
  });
});

describe("TabHistory: restoring a deleted entry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    restoreEntry.mockResolvedValue({ ok: true, data: { success: true } });
    previewRestore.mockResolvedValue({ ok: true, data: { withdrawals: [] } });
  });

  it("says that a signed entry comes back without its signature, and restores it once confirmed", async () => {
    showHistory([deletedEntry({ id: "signed-entry", signed: true })]);

    await userEvent.click(
      await screen.findByRole("button", {
        name: "Wiederherstellen (ohne Unterschrift)",
      }),
    );

    const question = await findQuestion(RESTORE_QUESTION);
    expect(questionText(question)).toContain(
      "Die Unterschrift wird dabei entfernt.",
    );
    expect(questionText(question)).toContain(
      "erst wieder abgerechnet, wenn Sam Muster ihn in der App neu bestätigt hat",
    );
    expect(restoreEntry).not.toHaveBeenCalled();
    await answer(userEvent, question, "Wiederherstellen");
    await waitFor(() =>
      expect(restoreEntry).toHaveBeenCalledWith("signed-entry", []),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Eintrag wiederhergestellt. Er wird abgerechnet, sobald die Schulbegleitung ihn bestätigt hat.",
      ),
    );
  });

  it("restores nothing when the admin cancels", async () => {
    showHistory([deletedEntry({ signed: true })]);

    await userEvent.click(
      await screen.findByRole("button", {
        name: "Wiederherstellen (ohne Unterschrift)",
      }),
    );
    const question = await findQuestion(RESTORE_QUESTION);
    await answer(userEvent, question, "Abbrechen");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(restoreEntry).not.toHaveBeenCalled();
  });

  it("restores an unsigned entry without asking, and says it still needs the confirmation", async () => {
    showHistory([deletedEntry({ id: "admin-entry", signed: false })]);

    await userEvent.click(
      await screen.findByRole("button", { name: "Wiederherstellen" }),
    );

    await waitFor(() =>
      expect(restoreEntry).toHaveBeenCalledWith("admin-entry", []),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Eintrag wiederhergestellt. Er wird abgerechnet, sobald die Schulbegleitung ihn bestätigt hat.",
      ),
    );
  });

  it("restores a signed sick day as it was: no warning, plain wording", async () => {
    showHistory([
      deletedEntry({
        id: "sick-day",
        type: "SICK",
        startTime: null,
        endTime: null,
        signed: true,
      }),
    ]);

    await userEvent.click(
      await screen.findByRole("button", { name: "Wiederherstellen" }),
    );

    await waitFor(() =>
      expect(restoreEntry).toHaveBeenCalledWith("sick-day", []),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Eintrag wiederhergestellt."),
    );
  });

  it("shows the server's refusal and keeps the question open", async () => {
    restoreEntry.mockResolvedValue({
      ok: false,
      error: "Dieser Eintrag ist nicht gelöscht.",
    });
    showHistory([deletedEntry({ signed: true })]);

    await userEvent.click(
      await screen.findByRole("button", {
        name: "Wiederherstellen (ohne Unterschrift)",
      }),
    );
    const question = await findQuestion(RESTORE_QUESTION);
    await answer(userEvent, question, "Wiederherstellen");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Dieser Eintrag ist nicht gelöscht.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(question).toBeInTheDocument();
  });

  it("shows the server's refusal of a restore it did not ask about", async () => {
    restoreEntry.mockResolvedValue({
      ok: false,
      error: "Dieser Eintrag ist nicht gelöscht.",
    });
    showHistory([deletedEntry({ signed: false })]);

    await userEvent.click(
      await screen.findByRole("button", { name: "Wiederherstellen" }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Dieser Eintrag ist nicht gelöscht.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

// An admin's edit is saved only if the entry is still as the dialog showed
// it: the Schulbegleiter may have withdrawn or confirmed it in the meantime,
// or someone else changed it (updateWorkEventAsAdmin).
describe("TabHistory: editing an entry", () => {
  const SAM = { id: "sb-1", name: "Sam Muster" };
  const SHOWN = "2026-11-02T13:00:00.123Z";

  beforeEach(() => {
    vi.clearAllMocks();
    updateEntry.mockResolvedValue({ ok: true, data: { success: true } });
  });

  async function editEndTime(endTime: string) {
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Eintrag bearbeiten" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Eintrag bearbeiten" });
    // The entry's end time, 12:00.
    const end = within(dialog).getByDisplayValue("12:00");
    await user.clear(end);
    await user.type(end, endTime);
    await user.click(within(dialog).getByRole("button", { name: "Speichern" }));
  }

  it("sends the version of the entry the dialog showed", async () => {
    showHistory([liveEntry({ id: "correction", version: SHOWN })], [SAM]);

    await editEndTime("13:00");

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Eintrag aktualisiert."),
    );
    // No userId: an edit keeps the entry's Schulbegleiter.
    expect(updateEntry).toHaveBeenCalledWith("correction", {
      version: SHOWN,
      date: "2026-11-02",
      startTime: "08:00",
      endTime: "13:00",
      note: undefined,
    });
    expect(updateEntry.mock.calls[0][1]).not.toHaveProperty("userId");
  });

  // Decided 2026-12-21: an edit never gives the entry to another
  // Schulbegleiter, who would have to confirm work they did not do. The
  // dialog shows whose entry it is; only a new entry offers the choice.
  it("shows the entry's Schulbegleiter without a choice, and a new entry still offers one", async () => {
    const user = userEvent.setup();
    const ALEX = { id: "sb-2", name: "Alex Anders" };
    showHistory([liveEntry({ id: "correction" })], [SAM, ALEX]);

    await user.click(
      await screen.findByRole("button", { name: "Eintrag bearbeiten" }),
    );
    const edit = screen.getByRole("dialog", { name: "Eintrag bearbeiten" });
    expect(within(edit).queryByRole("combobox")).toBeNull();
    const person = within(edit).getByLabelText("Mitarbeiter");
    expect(person).toHaveValue("Sam Muster");
    expect(person).toHaveAttribute("readonly");
    expect(person).toHaveAccessibleDescription(
      "Die Schulbegleitung eines Eintrags lässt sich nicht ändern. Ist es die falsche Person, löschen Sie den Eintrag und legen ihn für die richtige Person neu an.",
    );
    await user.click(within(edit).getByRole("button", { name: "Abbrechen" }));

    await user.click(screen.getByRole("button", { name: "Eintrag" }));
    const add = screen.getByRole("dialog", {
      name: "Neuen Eintrag hinzufügen",
    });
    const choice = within(add).getByRole("combobox", { name: "Mitarbeiter" });
    await user.click(choice);
    await user.click(
      await screen.findByRole("option", { name: "Alex Anders" }),
    );
    expect(choice).toHaveTextContent("Alex Anders");
  });

  it("shows the refusal when the entry changed since, and keeps the dialog open", async () => {
    const changed =
      "Der Eintrag wurde inzwischen zurückgezogen oder geändert. Bitte die Ansicht neu laden.";
    updateEntry.mockResolvedValue({ ok: false, error: changed });
    showHistory([liveEntry({ id: "correction", version: SHOWN })], [SAM]);

    await editEndTime("14:00");

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(changed));
    expect(toast.success).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: "Eintrag bearbeiten" }),
    ).toBeVisible();
  });
});

// "Eintrag": the "Mitarbeiter" list offers every Schulbegleiter by their
// profile, as the children page passes them for the assignment form too (a
// Schulbegleiter whose invitation is open has a profile, but no account yet).
// The new entry names the person picked there as `profileId`; the server
// finds their account (createWorkEventAsAdmin).
describe("TabHistory: adding an entry", () => {
  const SAM = { id: "profile-sam", name: "Sam Muster" };
  const ALEX = { id: "profile-alex", name: "Alex Anders" };

  beforeEach(() => {
    vi.clearAllMocks();
    createEntry.mockResolvedValue({ ok: true, data: { success: true } });
  });

  async function addEntry() {
    const user = userEvent.setup();
    showHistory([], [SAM, ALEX]);
    await screen.findByText("Keine Einträge in diesem Zeitraum.");
    await user.click(screen.getByRole("button", { name: "Eintrag" }));
    const add = screen.getByRole("dialog", {
      name: "Neuen Eintrag hinzufügen",
    });
    await user.click(
      within(add).getByRole("combobox", { name: "Mitarbeiter" }),
    );
    await user.click(await screen.findByRole("option", { name: ALEX.name }));
    fireEvent.change(within(add).getByLabelText("Datum"), {
      target: { value: "2026-11-03" },
    });
    fireEvent.change(within(add).getByLabelText("Von"), {
      target: { value: "14:00" },
    });
    fireEvent.change(within(add).getByLabelText("Bis"), {
      target: { value: "15:00" },
    });
    await user.click(within(add).getByRole("button", { name: "Speichern" }));
    return add;
  }

  it("sends the picked Schulbegleiter by their profile", async () => {
    const add = await addEntry();

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Eintrag hinzugefügt."),
    );
    expect(createEntry).toHaveBeenCalledTimes(1);
    expect(createEntry).toHaveBeenCalledWith({
      childId: "child-1",
      profileId: ALEX.id,
      date: "2026-11-03",
      startTime: "14:00",
      endTime: "15:00",
      note: undefined,
    });
    expect(createEntry.mock.calls[0][0]).not.toHaveProperty("userId");
    await waitFor(() => expect(add).not.toBeInTheDocument());
  });

  it("shows the server's refusal and keeps the dialog open", async () => {
    const refusal = "Schulbegleitung nicht gefunden oder Einladung noch offen.";
    createEntry.mockResolvedValue({ ok: false, error: refusal });

    const add = await addEntry();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(refusal));
    expect(toast.success).not.toHaveBeenCalled();
    expect(add).toBeVisible();
  });

  // Decided 2026-12-22: a Schulbegleiter whose invitation is open (no
  // account yet, so nobody could confirm the entry) is listed, greyed out
  // with "(Einladung offen)", and can't be picked, by pointer or keyboard.
  it("lists a Schulbegleiter whose invitation is open as disabled, and picks a registered one", async () => {
    const PAT = { id: "profile-pat", name: "Pat Neu", invitationOpen: true };
    const user = userEvent.setup();
    showHistory([], [SAM, PAT, ALEX]);
    await screen.findByText("Keine Einträge in diesem Zeitraum.");
    await user.click(screen.getByRole("button", { name: "Eintrag" }));
    const add = screen.getByRole("dialog", {
      name: "Neuen Eintrag hinzufügen",
    });
    const person = within(add).getByRole("combobox", { name: "Mitarbeiter" });
    await user.click(person);

    const pending = await screen.findByRole("option", {
      name: "Pat Neu (Einladung offen)",
    });
    expect(pending).toHaveAttribute("aria-disabled", "true");
    for (const registered of [SAM, ALEX]) {
      expect(
        screen.getByRole("option", { name: registered.name }),
      ).not.toHaveAttribute("aria-disabled", "true");
    }

    // A click on them picks nobody, and the list stays open.
    await user.click(pending);
    expect(pending).toBeInTheDocument();
    expect(person).toHaveTextContent("Bitte wählen...");

    // The keyboard passes over them: Sam is highlighted first, then Alex.
    const highlighted = () =>
      screen
        .getAllByRole("option")
        .filter((option) => option.getAttribute("aria-selected") === "true")
        .map((option) => option.textContent);
    expect(highlighted()).toEqual([SAM.name]);
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toEqual([ALEX.name]);
    await user.keyboard("{Enter}");
    expect(person).toHaveTextContent(ALEX.name);

    fireEvent.change(within(add).getByLabelText("Datum"), {
      target: { value: "2026-11-03" },
    });
    fireEvent.change(within(add).getByLabelText("Von"), {
      target: { value: "14:00" },
    });
    fireEvent.change(within(add).getByLabelText("Bis"), {
      target: { value: "15:00" },
    });
    await user.click(within(add).getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(createEntry).toHaveBeenCalledTimes(1));
    expect(createEntry.mock.calls[0][0]).toMatchObject({
      profileId: ALEX.id,
    });
  });
});

// Decided 2026-12-22: a new entry starts with the Schulbegleiter the child's
// plan names for its day (plannedSchoolAssistant, whose own tests cover each
// rule), and follows the day until the admin picks a person by hand.
describe("TabHistory: a new entry starts with the planned Schulbegleiter", () => {
  const ANNA = { id: "profile-anna", name: "Anna Beispiel" };
  const BEN = { id: "profile-ben", name: "Ben Muster" };
  const CEM = { id: "profile-cem", name: "Cem Probe" };
  const OFFERED = [ANNA, BEN, CEM];

  // Monday 2 November 2026 and the days after it.
  const MON = "2026-11-02";
  const TUE = "2026-11-03";
  const WED = "2026-11-04";
  const THU = "2026-11-05";

  /** A Zuweisung of `profileId` on `weekdays`, from 1900 on. */
  function weekly(profileId: string, weekdays: number[]) {
    return {
      childId: child.id,
      profileId,
      versions: weekVersions(
        `version-${profileId}`,
        "1900-01-01",
        weekdays.map((weekday) => ({
          id: `${profileId}-${weekday}`,
          weekday,
          startTime: "08:00",
          endTime: "12:00",
        })),
      ),
      days: [],
    };
  }

  // Anna on Mondays, Ben on Tuesdays, both on Wednesdays (a morning and an
  // afternoon), and Cem covers Thursday 5 November by a Vertretung.
  const plannedChild = {
    ...child,
    assignmentSources: [weekly(ANNA.id, [0, 2]), weekly(BEN.id, [1, 2])],
    vertretungen: [
      {
        id: "vertretung-1",
        substituteProfileId: CEM.id,
        replacedProfileId: null,
        substituteUserId: "user-cem",
        substituteUserName: CEM.name,
        date: THU,
        startTime: "08:00",
        endTime: "12:00",
      },
    ],
  } as unknown as SerializedChild;

  beforeEach(() => {
    vi.clearAllMocks();
    createEntry.mockResolvedValue({ ok: true, data: { success: true } });
    updateEntry.mockResolvedValue({ ok: true, data: { success: true } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Opens "Eintrag" of `plan` (by default `plannedChild`) at noon in Berlin
   * on `today` (a new entry starts on today's date) and returns the dialog.
   */
  async function openAdd(
    today: string,
    {
      offered = OFFERED,
      events = [],
      plan = plannedChild,
    }: {
      offered?: SchoolAssistantOption[];
      events?: HistoryEvent[];
      plan?: SerializedChild;
    } = {},
  ) {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date(`${today}T11:00:00.000Z`),
    });
    const user = userEvent.setup();
    listEvents.mockResolvedValue({
      ok: true,
      data: { year: 2026, month: 11, earliest: null, events },
    });
    render(
      <TabHistory
        child={plan}
        schoolAssistantOptions={offered}
      />,
    );
    if (events.length === 0) {
      await screen.findByText("Keine Einträge in diesem Zeitraum.");
    } else {
      await screen.findAllByRole("button", { name: "Eintrag bearbeiten" });
    }
    await user.click(screen.getByRole("button", { name: "Eintrag" }));
    const add = screen.getByRole("dialog", {
      name: "Neuen Eintrag hinzufügen",
    });
    return { user, add };
  }

  const person = (dialog: HTMLElement) =>
    within(dialog).getByRole("combobox", { name: "Mitarbeiter" });

  function pickDate(dialog: HTMLElement, value: string) {
    fireEvent.change(within(dialog).getByLabelText("Datum"), {
      target: { value },
    });
  }

  async function pickPerson(
    user: ReturnType<typeof userEvent.setup>,
    dialog: HTMLElement,
    name: string,
  ) {
    await user.click(person(dialog));
    await user.click(await screen.findByRole("option", { name }));
  }

  async function save(
    user: ReturnType<typeof userEvent.setup>,
    dialog: HTMLElement,
  ) {
    fireEvent.change(within(dialog).getByLabelText("Von"), {
      target: { value: "08:00" },
    });
    fireEvent.change(within(dialog).getByLabelText("Bis"), {
      target: { value: "12:00" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(createEntry).toHaveBeenCalledTimes(1));
    return createEntry.mock.calls[0][0];
  }

  it("opens with the person the plan names for today, and saves the entry for them", async () => {
    const { user, add } = await openAdd(MON);

    expect(within(add).getByLabelText("Datum")).toHaveValue(MON);
    expect(person(add)).toHaveTextContent(ANNA.name);
    expect(await save(user, add)).toMatchObject({
      profileId: ANNA.id,
      date: MON,
    });
  });

  it("opens with the substitute on a day with a Vertretung", async () => {
    const { add } = await openAdd(THU);

    expect(person(add)).toHaveTextContent(CEM.name);
  });

  // The field is required, but no native control stands behind it: the
  // form's own check refuses the save.
  it("opens with nobody when several people are planned that day, and saves nothing until one is picked", async () => {
    const { user, add } = await openAdd(WED);

    expect(person(add)).toHaveTextContent("Bitte wählen...");
    expect(person(add)).toBeRequired();
    fireEvent.change(within(add).getByLabelText("Von"), {
      target: { value: "08:00" },
    });
    fireEvent.change(within(add).getByLabelText("Bis"), {
      target: { value: "12:00" },
    });
    await user.click(within(add).getByRole("button", { name: "Speichern" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Benutzer auswählen."),
    );
    expect(createEntry).not.toHaveBeenCalled();
    expect(add).toBeVisible();
  });

  // A pool's Schulbegleiter don't count, and its Zuweisungen are not kept on
  // the child: a pool child without its own starts with nobody, on any day.
  it("opens with nobody for a pool child without Zuweisungen of its own", async () => {
    const poolChild = {
      ...child,
      pool: { id: "pool-1", name: "Pool Nord" },
      assignmentSources: [],
      vertretungen: [],
    } as unknown as SerializedChild;
    const { add } = await openAdd(MON, { plan: poolChild });

    expect(person(add)).toHaveTextContent("Bitte wählen...");
    pickDate(add, TUE);
    expect(person(add)).toHaveTextContent("Bitte wählen...");
  });

  it("opens with nobody when the planned person's invitation is open", async () => {
    const pendingAnna = { ...ANNA, invitationOpen: true };
    const { add } = await openAdd(MON, { offered: [pendingAnna, BEN, CEM] });

    expect(person(add)).toHaveTextContent("Bitte wählen...");
  });

  it("follows the date while nobody picked a person by hand", async () => {
    const { user, add } = await openAdd(MON);

    pickDate(add, TUE);
    expect(person(add)).toHaveTextContent(BEN.name);
    pickDate(add, WED);
    expect(person(add)).toHaveTextContent("Bitte wählen...");
    pickDate(add, THU);
    expect(person(add)).toHaveTextContent(CEM.name);
    // Nobody planned, and the child has two Schulbegleiter: nobody.
    pickDate(add, "2026-11-07");
    expect(person(add)).toHaveTextContent("Bitte wählen...");
    pickDate(add, MON);
    expect(person(add)).toHaveTextContent(ANNA.name);

    expect(await save(user, add)).toMatchObject({
      profileId: ANNA.id,
      date: MON,
    });
  });

  it("keeps a person picked by hand when the date changes", async () => {
    const { user, add } = await openAdd(MON);

    await pickPerson(user, add, CEM.name);
    pickDate(add, TUE);
    expect(person(add)).toHaveTextContent(CEM.name);
    pickDate(add, WED);
    expect(person(add)).toHaveTextContent(CEM.name);

    expect(await save(user, add)).toMatchObject({
      profileId: CEM.id,
      date: WED,
    });
  });

  // A click on the person already shown is a choice too: they stay, and the
  // field is not cleared.
  it("keeps the planned person when the admin picks them by hand", async () => {
    const { user, add } = await openAdd(MON);

    await pickPerson(user, add, ANNA.name);
    expect(person(add)).toHaveTextContent(ANNA.name);
    pickDate(add, TUE);

    expect(person(add)).toHaveTextContent(ANNA.name);
  });

  // Decided 2026-12-22: only a click or Enter on a name is a choice.
  // Opening the list and closing it without one is none, so the person
  // still follows the date.
  it("still follows the date after the list was opened and closed with Escape", async () => {
    const { user, add } = await openAdd(MON);

    await user.click(person(add));
    await screen.findByRole("option", { name: BEN.name });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("option")).toBeNull();
    expect(person(add)).toHaveTextContent(ANNA.name);
    pickDate(add, TUE);

    expect(person(add)).toHaveTextContent(BEN.name);
  });

  it("still follows the date after the list was closed by a click outside it", async () => {
    const { add } = await openAdd(MON);
    // The open list blocks the pointer on the rest of the page, as a
    // select's does: a click there only closes the list.
    const user = userEvent.setup({
      pointerEventsCheck: PointerEventsCheckLevel.Never,
    });

    await user.click(person(add));
    await screen.findByRole("option", { name: BEN.name });
    // The dialog is hidden from the accessibility tree while the list is
    // open, so its title is found by its text.
    await user.click(within(add).getByText("Neuen Eintrag hinzufügen"));
    await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
    pickDate(add, TUE);

    expect(person(add)).toHaveTextContent(BEN.name);
  });

  // The list keeps the focus while it is open, as a select's does: Tab
  // neither chooses nor leaves it.
  it("still follows the date after Tab and Escape in the open list", async () => {
    const { user, add } = await openAdd(MON);

    await user.click(person(add));
    const search = await screen.findByPlaceholderText("Suchen…");
    await user.tab();
    expect(search).toHaveFocus();
    await user.keyboard("{Escape}");
    pickDate(add, TUE);

    expect(person(add)).toHaveTextContent(BEN.name);
  });

  // The list opens on the person shown, not on the first name (Anna), so
  // Enter confirms them.
  it("keeps the person shown once the admin confirms them with Enter", async () => {
    const { user, add } = await openAdd(TUE);

    await user.click(person(add));
    expect(
      await screen.findByRole("option", { name: BEN.name, selected: true }),
    ).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("option")).toBeNull();
    expect(person(add)).toHaveTextContent(BEN.name);
    pickDate(add, MON);

    expect(person(add)).toHaveTextContent(BEN.name);
  });

  it("keeps another person the admin highlights and chooses with Enter", async () => {
    const { user, add } = await openAdd(MON);

    await user.click(person(add));
    await screen.findByRole("option", { name: ANNA.name, selected: true });
    // Anna, Ben, Cem: one down is Ben.
    await user.keyboard("{ArrowDown}{Enter}");
    expect(person(add)).toHaveTextContent(BEN.name);
    pickDate(add, THU);

    expect(person(add)).toHaveTextContent(BEN.name);
    expect(await save(user, add)).toMatchObject({
      profileId: BEN.id,
      date: THU,
    });
  });

  it("finds a person by name in the list's search", async () => {
    const { user, add } = await openAdd(MON);

    await user.click(person(add));
    await user.type(await screen.findByPlaceholderText("Suchen…"), "cem");
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([CEM.name]);
    await user.keyboard("{Enter}");
    pickDate(add, TUE);

    expect(person(add)).toHaveTextContent(CEM.name);
  });

  it("still follows the date after the list was closed with nobody shown", async () => {
    const { user, add } = await openAdd(WED);

    await user.click(person(add));
    await screen.findByRole("option", { name: BEN.name });
    await user.keyboard("{Escape}");
    pickDate(add, TUE);

    expect(person(add)).toHaveTextContent(BEN.name);
  });

  it("starts with the planned person again when the dialog opens again", async () => {
    const { user, add } = await openAdd(MON);
    await pickPerson(user, add, CEM.name);
    await user.click(within(add).getByRole("button", { name: "Abbrechen" }));

    await user.click(screen.getByRole("button", { name: "Eintrag" }));
    const again = screen.getByRole("dialog", {
      name: "Neuen Eintrag hinzufügen",
    });

    expect(person(again)).toHaveTextContent(ANNA.name);
  });

  it("keeps an edited entry's own person, whoever the plan names", async () => {
    const { user, add } = await openAdd(MON, {
      events: [liveEntry({ id: "sams-entry", date: MON })],
    });
    await user.click(within(add).getByRole("button", { name: "Abbrechen" }));

    await user.click(
      screen.getByRole("button", { name: "Eintrag bearbeiten" }),
    );
    const edit = screen.getByRole("dialog", { name: "Eintrag bearbeiten" });
    expect(within(edit).getByLabelText("Mitarbeiter")).toHaveValue(
      "Sam Muster",
    );
    pickDate(edit, TUE);
    expect(within(edit).getByLabelText("Mitarbeiter")).toHaveValue(
      "Sam Muster",
    );
    await user.click(within(edit).getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(updateEntry).toHaveBeenCalledTimes(1));
    expect(updateEntry.mock.calls[0][0]).toBe("sams-entry");
    expect(updateEntry.mock.calls[0][1]).toMatchObject({ date: TUE });
    expect(updateEntry.mock.calls[0][1]).not.toHaveProperty("profileId");
    expect(updateEntry.mock.calls[0][1]).not.toHaveProperty("userId");
  });

  // "Today" is the Berlin date: shortly after midnight in Berlin, a device
  // elsewhere may still have the day before, whose weekday has another
  // person.
  describe.each(NON_BERLIN_TIME_ZONES)("on a device in %s", (zone) => {
    runInTimeZone(zone);

    it.each([
      // [what, now (UTC), the new entry's day, the person planned]
      [
        "at 00:30 on Tuesday in Berlin (23:30 UTC on Monday)",
        "2026-11-02T23:30:00.000Z",
        TUE,
        BEN,
      ],
      ["at 23:30 on Monday in Berlin", "2026-11-02T22:30:00.000Z", MON, ANNA],
      [
        "at 00:30 on Monday 30 March 2026 in Berlin, the day after summer time started",
        "2026-03-29T22:30:00.000Z",
        "2026-03-30",
        ANNA,
      ],
      [
        "at 00:30 on Monday 26 October 2026 in Berlin, the day after summer time ended",
        "2026-10-25T23:30:00.000Z",
        "2026-10-26",
        ANNA,
      ],
    ])("%s", async (_, now, day, planned) => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
      const user = userEvent.setup();
      listEvents.mockResolvedValue({
        ok: true,
        data: { year: 2026, month: 11, earliest: null, events: [] },
      });
      render(
        <TabHistory
          child={plannedChild}
          schoolAssistantOptions={OFFERED}
        />,
      );
      await screen.findByText("Keine Einträge in diesem Zeitraum.");
      await user.click(screen.getByRole("button", { name: "Eintrag" }));
      const add = screen.getByRole("dialog", {
        name: "Neuen Eintrag hinzufügen",
      });

      expect(within(add).getByLabelText("Datum")).toHaveValue(day);
      expect(person(add)).toHaveTextContent(planned.name);
    });
  });
});

/** Another live version of the entry, as the server reports it (#396). */
function withdrawal(overrides: Partial<RestoreWithdrawal>): RestoreWithdrawal {
  return {
    id: "correction",
    userName: "Sam Muster",
    date: "2026-11-02",
    startTime: "08:00",
    endTime: "13:00",
    confirmed: true,
    isCorrection: true,
    ...overrides,
  };
}

// #396: a restore withdraws every other live version of the entry, even a
// correction the Schulbegleiter already confirmed. The question names each
// one, and what that means for the bill, before the admin confirms.
describe("TabHistory: what a restore withdraws", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    restoreEntry.mockResolvedValue({ ok: true, data: { success: true } });
  });

  /** Clicks the restore and returns the question it asks. */
  async function restore(
    entry: HistoryEvent,
    withdrawals: RestoreWithdrawal[],
  ) {
    previewRestore.mockResolvedValue({ ok: true, data: { withdrawals } });
    showHistory([entry]);
    await userEvent.click(
      await screen.findByRole("button", { name: /^Wiederherstellen/ }),
    );
    const question = await findQuestion(RESTORE_QUESTION);
    expect(previewRestore).toHaveBeenCalledWith(entry.id);
    return question;
  }

  it("warns that the month is handed over when the server says so", async () => {
    previewRestore.mockResolvedValue({
      ok: true,
      data: { withdrawals: [], handedOverMonth: { year: 2026, month: 11 } },
    });
    showHistory([deletedEntry({ id: "original" })]);
    await userEvent.click(
      await screen.findByRole("button", { name: /^Wiederherstellen/ }),
    );
    const question = await findQuestion(RESTORE_QUESTION);
    expect(questionText(question)).toBe(
      "Der November 2026 ist bereits an die Lehrkraft übergeben. Der wiederhergestellte Eintrag ist in der unterschriebenen Monatssumme nicht enthalten.",
    );
    // A warning only: confirming restores.
    await answer(userEvent, question, "Wiederherstellen");
    await waitFor(() => expect(restoreEntry).toHaveBeenCalled());
  });

  it("names a confirmed correction it withdraws, and that the original must be confirmed again", async () => {
    const confirmed = withdrawal({ confirmed: true });

    const question = await restore(
      deletedEntry({ id: "original", signed: true }),
      [confirmed],
    );

    expect(questionText(question)).toBe(
      "Die von Sam Muster bereits unterschriebene Korrektur (08:00–13:00) wird zurückgenommen.\n\n" +
        "Die Unterschrift des wiederhergestellten Eintrags wird entfernt.\n\n" +
        "Sam Muster muss den wiederhergestellten Eintrag erneut bestätigen; bis dahin wird er nicht abgerechnet.",
    );
    await answer(userEvent, question, "Wiederherstellen");
    // The restore gets what the admin was told, to refuse if it changed.
    await waitFor(() =>
      expect(restoreEntry).toHaveBeenCalledWith("original", [confirmed]),
    );
  });

  it("names a correction not confirmed yet, and asks also for an unsigned entry", async () => {
    // The admin restores a deleted correction; a later one is still open.
    const open = withdrawal({
      id: "later",
      endTime: "14:00",
      confirmed: false,
    });

    const question = await restore(
      deletedEntry({ id: "first-correction", signed: false }),
      [open],
    );

    expect(questionText(question)).toBe(
      "Die von Sam Muster noch nicht unterschriebene Korrektur (08:00–14:00) wird zurückgenommen.\n\n" +
        "Sam Muster muss den wiederhergestellten Eintrag bestätigen; bis dahin wird er nicht abgerechnet.",
    );
    await answer(userEvent, question, "Wiederherstellen");
    await waitFor(() =>
      expect(restoreEntry).toHaveBeenCalledWith("first-correction", [open]),
    );
  });

  it("lists several versions, with the day when it is another one, each on its own line", async () => {
    const question = await restore(
      deletedEntry({ id: "first-correction", signed: false }),
      [
        withdrawal({
          id: "original",
          isCorrection: false,
          endTime: "12:00",
        }),
        withdrawal({
          id: "moved",
          date: "2026-11-03",
          userName: "Alex Beispiel",
          confirmed: false,
        }),
      ],
    );

    expect(questionText(question)).toBe(
      "Dabei werden zurückgenommen:\n" +
        "– der von Sam Muster unterschriebene Eintrag (08:00–12:00)\n" +
        "– die von Alex Beispiel noch nicht unterschriebene Korrektur (03.11.2026, 08:00–13:00)\n\n" +
        "Sam Muster muss den wiederhergestellten Eintrag bestätigen; bis dahin wird er nicht abgerechnet.",
    );
    // The dialog shows the line breaks of its text (white-space: pre-line).
    expect(
      document.getElementById(question.getAttribute("aria-describedby")!),
    ).toHaveClass("whitespace-pre-line");
  });

  it("restores nothing when the admin cancels", async () => {
    const question = await restore(deletedEntry({ signed: true }), [
      withdrawal({}),
    ]);

    await answer(userEvent, question, "Abbrechen");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(restoreEntry).not.toHaveBeenCalled();
  });

  it("keeps the old question when nothing else is withdrawn", async () => {
    const question = await restore(deletedEntry({ signed: true }), []);

    expect(questionText(question)).toBe(
      "Die Unterschrift wird dabei entfernt. Der Eintrag wird erst wieder abgerechnet, wenn Sam Muster ihn in der App neu bestätigt hat.",
    );
  });

  it("restores nothing and shows why when the server cannot say what it would withdraw", async () => {
    previewRestore.mockResolvedValue({
      ok: false,
      error: "Etwas ist schiefgelaufen.",
    });
    showHistory([deletedEntry({ signed: true })]);

    await userEvent.click(
      await screen.findByRole("button", { name: /^Wiederherstellen/ }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Etwas ist schiefgelaufen."),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(restoreEntry).not.toHaveBeenCalled();
  });
});

describe("TabHistory: taking back a correction", () => {
  const TAKE_BACK = { name: "Korrektur zurücknehmen" };
  const TAKE_BACK_QUESTION = "Korrektur zurücknehmen?";

  beforeEach(() => {
    vi.clearAllMocks();
    takeBackCorrection.mockResolvedValue({ ok: true, data: { success: true } });
  });

  it("offers it only on a live correction that is not confirmed yet", async () => {
    showHistory([
      liveEntry({
        id: "open-correction",
        startTime: "09:00",
        canTakeBackCorrection: true,
      }),
      // The server would not take these back: a confirmed correction, the
      // deleted original, a plain admin entry.
      liveEntry({
        id: "confirmed-correction",
        signed: true,
        canTakeBackCorrection: true,
      }),
      deletedEntry({
        id: "original",
        signed: true,
        canTakeBackCorrection: true,
      }),
      liveEntry({ id: "admin-entry", startTime: "13:00" }),
    ]);

    const buttons = await screen.findAllByRole("button", TAKE_BACK);
    expect(buttons).toHaveLength(1);
    // The one button sits in the row of the open correction.
    expect(buttons[0].closest("li")).toHaveTextContent("09:00 – 12:00");
    // The other cases keep the unsigned restore.
    expect(
      screen.getByRole("button", {
        name: "Wiederherstellen (ohne Unterschrift)",
      }),
    ).toBeInTheDocument();
  });

  it("offers no restore on an original whose correction can be taken back", async () => {
    // The rows as the server sends them (see take-back-correction.test.ts):
    // one original with an open correction, one whose correction the
    // Schulbegleiter already confirmed.
    showHistory([
      deletedEntry({
        id: "original-open",
        signed: true,
        hasCorrectionToTakeBack: true,
      }),
      liveEntry({
        id: "open-correction",
        endTime: "13:00",
        canTakeBackCorrection: true,
      }),
      deletedEntry({
        id: "original-confirmed",
        date: "2026-11-03",
        startTime: "07:00",
        endTime: "11:00",
        signed: true,
      }),
      liveEntry({
        id: "confirmed-correction",
        date: "2026-11-03",
        startTime: "07:00",
        endTime: "10:00",
        signed: true,
      }),
    ]);

    // The open correction is taken back on its own row.
    expect(
      (await screen.findByRole("button", TAKE_BACK)).closest("li"),
    ).toHaveTextContent("08:00 – 13:00");
    // Only the original of the confirmed correction can be restored.
    const restores = screen.getAllByRole("button", {
      name: /^Wiederherstellen/,
    });
    expect(restores).toHaveLength(1);
    expect(restores[0]).toHaveAccessibleName(
      "Wiederherstellen (ohne Unterschrift)",
    );
    expect(restores[0].closest("li")).toHaveTextContent("07:00 – 11:00");
  });

  it("points from an original to its correction in another month", async () => {
    // The rows as the server sends them (see take-back-correction.test.ts).
    showHistory([
      // The admin moved the correction to October.
      deletedEntry({
        id: "moved",
        signed: true,
        hasCorrectionToTakeBack: true,
        correctionToTakeBackMonth: { year: 2026, month: 10 },
      }),
      // A correction in the same month: the button is right there.
      deletedEntry({
        id: "same-month",
        date: "2026-11-30",
        startTime: "07:00",
        signed: true,
        hasCorrectionToTakeBack: true,
        correctionToTakeBackMonth: { year: 2026, month: 11 },
      }),
      liveEntry({
        id: "open-correction",
        date: "2026-11-30",
        startTime: "07:00",
        endTime: "13:00",
        canTakeBackCorrection: true,
      }),
      // November a year earlier is another month, too.
      deletedEntry({
        id: "moved-a-year",
        date: "2026-11-01",
        startTime: "09:00",
        signed: true,
        hasCorrectionToTakeBack: true,
        correctionToTakeBackMonth: { year: 2025, month: 11 },
      }),
      // The Schulbegleiter confirmed the correction: nothing to take back.
      deletedEntry({ id: "confirmed", startTime: "10:00", signed: true }),
    ]);

    const hints = await screen.findAllByRole("button", {
      name: /dort zurücknehmen$/,
    });
    expect(hints.map((h) => h.textContent)).toEqual([
      "Korrektur im Oktober 2026 – dort zurücknehmen",
      "Korrektur im November 2025 – dort zurücknehmen",
    ]);
    expect(hints[0].closest("li")).toHaveTextContent("08:00 – 12:00");
    expect(hints[1].closest("li")).toHaveTextContent("09:00 – 12:00");
    // The same-month original has no hint and no restore: its correction is
    // taken back right there. The confirmed one keeps its restore.
    const sameMonth = screen.getByText("07:00 – 12:00").closest("li")!;
    expect(within(sameMonth).queryByRole("button")).toBeNull();
    expect(
      screen.getByRole("button", TAKE_BACK).closest("li"),
    ).toHaveTextContent("07:00 – 13:00");
    const restores = screen.getAllByRole("button", {
      name: /^Wiederherstellen/,
    });
    expect(restores).toHaveLength(1);
    expect(restores[0].closest("li")).toHaveTextContent("10:00 – 12:00");
  });

  it("opens the month of the correction from the hint", async () => {
    showHistory([
      deletedEntry({
        id: "moved",
        signed: true,
        hasCorrectionToTakeBack: true,
        correctionToTakeBackMonth: { year: 2026, month: 10 },
      }),
    ]);

    await userEvent.click(
      await screen.findByRole("button", {
        name: "Korrektur im Oktober 2026 – dort zurücknehmen",
      }),
    );

    await waitFor(() => expect(listEvents).toHaveBeenCalledTimes(2));
    expect(listEvents).toHaveBeenLastCalledWith("child-1", {
      year: 2026,
      month: 10,
      order: "desc",
    });
  });

  it("asks first, then takes the correction back", async () => {
    showHistory([
      liveEntry({ id: "open-correction", canTakeBackCorrection: true }),
    ]);

    await userEvent.click(await screen.findByRole("button", TAKE_BACK));

    const question = await findQuestion(TAKE_BACK_QUESTION);
    expect(questionText(question)).toBe(
      "Die Korrektur wird zurückgenommen. Der ursprüngliche, unterschriebene Eintrag gilt wieder; Sam Muster muss nichts neu bestätigen.",
    );
    expect(takeBackCorrection).not.toHaveBeenCalled();
    await answer(userEvent, question, "Zurücknehmen");
    await waitFor(() =>
      expect(takeBackCorrection).toHaveBeenCalledWith("open-correction"),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Korrektur zurückgenommen. Der ursprüngliche, unterschriebene Eintrag gilt wieder.",
      ),
    );
    expect(restoreEntry).not.toHaveBeenCalled();
    // The history is loaded again, to show the original as current.
    await waitFor(() => expect(listEvents).toHaveBeenCalledTimes(2));
  });

  it("takes nothing back when the admin cancels", async () => {
    showHistory([
      liveEntry({ id: "open-correction", canTakeBackCorrection: true }),
    ]);

    await userEvent.click(await screen.findByRole("button", TAKE_BACK));
    const question = await findQuestion(TAKE_BACK_QUESTION);
    await answer(userEvent, question, "Abbrechen");

    await waitFor(() => expect(question).not.toBeInTheDocument());
    expect(takeBackCorrection).not.toHaveBeenCalled();
  });

  it("shows the server's refusal and keeps the question open", async () => {
    takeBackCorrection.mockResolvedValue({
      ok: false,
      error:
        "Die Korrektur kann nicht zurückgenommen werden: Die Schulbegleitung hat sie schon bestätigt.",
    });
    showHistory([
      liveEntry({ id: "open-correction", canTakeBackCorrection: true }),
    ]);

    await userEvent.click(await screen.findByRole("button", TAKE_BACK));
    const question = await findQuestion(TAKE_BACK_QUESTION);
    await answer(userEvent, question, "Zurücknehmen");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Die Korrektur kann nicht zurückgenommen werden: Die Schulbegleitung hat sie schon bestätigt.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(question).toBeInTheDocument();
  });
});

/**
 * Shows the history of a child without entries at `now` (UTC), loaded fresh
 * at that time as when the page loads.
 */
async function showHistoryAt(now: string, year: number, month: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  // Loaded fresh, so that it reads "today" at the faked time.
  vi.resetModules();
  const { TabHistory: FreshTabHistory } = await import("./tab-history");
  listEvents.mockResolvedValue({
    ok: true,
    data: { year, month, earliest: null, events: [] },
  });
  const user = userEvent.setup();
  render(
    <FreshTabHistory
      child={child}
      schoolAssistantOptions={[{ id: "user-1", name: "Testperson Eins" }]}
    />,
  );
  await screen.findByText("Keine Einträge in diesem Zeitraum.");
  return user;
}

async function offeredMonths(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText("Zeitraum"));
  const offered = screen
    .getAllByRole("option")
    .filter((option) => option.getAttribute("aria-disabled") !== "true")
    .map((option) => option.textContent);
  await user.keyboard("{Escape}");
  return offered;
}

async function newEntryDate(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Eintrag" }));
  // The date field has no accessible name.
  return screen
    .getByRole("dialog")
    .querySelector<HTMLInputElement>('input[type="date"]')!.value;
}

describe("TabHistory: today is the Berlin date", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("at 00:30 on 1 December in Berlin (23:30 UTC on 30 November)", () => {
    const now = "2026-11-30T23:30:00.000Z";

    it("starts a new entry on 1 December", async () => {
      const user = await showHistoryAt(now, 2026, 12);

      expect(await newEntryDate(user)).toBe("2026-12-01");
    });

    it("offers December, and nothing before it, for a child without entries", async () => {
      const user = await showHistoryAt(now, 2026, 12);

      expect(await offeredMonths(user)).toEqual(["Alle Monate", "Dezember"]);
    });
  });

  describe("at 23:30 on 30 November in Berlin", () => {
    const now = "2026-11-30T22:30:00.000Z";

    it("starts a new entry on 30 November", async () => {
      const user = await showHistoryAt(now, 2026, 11);

      expect(await newEntryDate(user)).toBe("2026-11-30");
    });

    it("offers November, not yet December, for a child without entries", async () => {
      const user = await showHistoryAt(now, 2026, 11);

      expect(await offeredMonths(user)).toEqual(["Alle Monate", "November"]);
    });
  });

  it("starts a new entry on 1 July at 00:30 in Berlin in summer time", async () => {
    const user = await showHistoryAt("2026-06-30T22:30:00.000Z", 2026, 7);

    expect(await newEntryDate(user)).toBe("2026-07-01");
  });
});

describe("TabHistory on a device set to New York time", () => {
  // Calendar dates are shown in UTC, so every device shows the same days.
  beforeAll(() => {
    vi.stubEnv("TZ", "America/New_York");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const entry = (id: string, date: string) => ({
    id,
    date,
    startTime: "08:00",
    endTime: "12:00",
    note: null,
    type: "WORK",
    userName: "Testperson Eins",
    userId: "user-1",
    deleted: false,
    signed: false,
    signatureBase64: null,
  });

  it("groups the entries by their month and shows their own dates", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T12:00Z") });
    vi.resetModules();
    const { TabHistory: FreshTabHistory } = await import("./tab-history");
    listEvents.mockResolvedValue({
      ok: true,
      data: {
        year: 2026,
        month: null,
        earliest: { year: 2026, month: 11 },
        events: [
          entry("event-2", "2026-12-01"),
          entry("event-1", "2026-11-30"),
        ],
      },
    });
    render(
      <FreshTabHistory
        child={child}
        schoolAssistantOptions={[{ id: "user-1", name: "Testperson Eins" }]}
      />,
    );

    const months = await screen.findAllByRole("heading", { level: 4 });
    expect(months.map((month) => month.textContent)).toEqual([
      "Dezember 2026",
      "November 2026",
    ]);
    expect(screen.getByText("Di., 01.12.")).toBeInTheDocument();
    expect(screen.getByText("Mo., 30.11.")).toBeInTheDocument();
  });
});

// The hint names the correction's month from its year and month alone. The
// month formatter takes only a calendar date (UTC midnight), so the month must
// not be built in the device's time zone: 1 October 00:00 in Berlin is still
// 30 September in UTC.
describe.each(["Europe/Berlin", ...NON_BERLIN_TIME_ZONES])(
  "TabHistory: the correction hint on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    it("names the month of the correction", async () => {
      showHistory([
        deletedEntry({
          id: "moved",
          signed: true,
          hasCorrectionToTakeBack: true,
          correctionToTakeBackMonth: { year: 2026, month: 10 },
        }),
      ]);

      expect(
        await screen.findByRole("button", {
          name: "Korrektur im Oktober 2026 – dort zurücknehmen",
        }),
      ).toBeInTheDocument();
    });
  },
);

// No direct work on a day the child's school is off (#424). The dialog says
// so at the date before anything is saved: for a new entry, and for a work
// entry moved to such a day. An entry that already lies on such a day can
// still be corrected there, and indirect service can be moved onto it.
describe("TabHistory: a day the child's school is off", () => {
  const OFF = "Am 19. Oktober ist schulfrei (Herbstferien).";
  const childWithHolidays = {
    ...child,
    school: {
      id: "school-1",
      name: "Schule am Deich",
      address: null,
      placeId: null,
      lat: null,
      lng: null,
      holidays: [
        {
          name: "Herbstferien",
          startDate: "2026-10-19",
          endDate: "2026-10-30",
        },
      ],
    },
  } as unknown as SerializedChild;

  function showWithHolidays(events: HistoryEvent[]) {
    listEvents.mockResolvedValue({
      ok: true,
      data: { year: 2026, month: 11, earliest: null, events },
    });
    render(
      <TabHistory
        child={childWithHolidays}
        schoolAssistantOptions={[{ id: "sb-1", name: "Sam Muster" }]}
      />,
    );
  }

  const dateField = () =>
    screen
      .getByRole("dialog")
      .querySelector<HTMLInputElement>('input[type="date"]')!;
  const saveButton = () =>
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Speichern",
    });

  function pickDate(value: string) {
    fireEvent.change(dateField(), { target: { value } });
  }

  it("says that a new entry's day is off, and saves nothing", async () => {
    const user = userEvent.setup();
    showWithHolidays([]);
    await screen.findByText("Keine Einträge in diesem Zeitraum.");
    await user.click(screen.getByRole("button", { name: "Eintrag" }));

    pickDate("2026-10-19");

    expect(dateField()).toHaveAccessibleDescription(OFF);
    expect(saveButton()).toBeDisabled();

    pickDate("2026-11-02");

    expect(screen.queryByText(OFF)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  it("says so for a work entry moved to such a day, not for one that lies there already", async () => {
    const user = userEvent.setup();
    showWithHolidays([
      liveEntry({ id: "school-day", date: "2026-11-02", signed: true }),
      liveEntry({ id: "holiday", date: "2026-10-20", signed: true }),
    ]);
    const [onSchoolDay, onHoliday] = await screen.findAllByRole("button", {
      name: "Eintrag bearbeiten",
    });

    await user.click(onSchoolDay);
    pickDate("2026-10-19");
    expect(screen.getByText(OFF)).toBeVisible();
    expect(saveButton()).toBeDisabled();
    await user.keyboard("{Escape}");

    await user.click(onHoliday);
    expect(dateField()).toHaveValue("2026-10-20");
    expect(screen.queryByText(/ist schulfrei/)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  it("lets indirect service move onto such a day", async () => {
    const user = userEvent.setup();
    showWithHolidays([
      liveEntry({ id: "indirect", type: "INDIRECT", date: "2026-11-02" }),
    ]);
    await user.click(
      await screen.findByRole("button", { name: "Eintrag bearbeiten" }),
    );

    pickDate("2026-10-19");

    expect(screen.queryByText(OFF)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });
});
