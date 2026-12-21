import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import { GENERIC_ACTION_ERROR } from "@/lib/run-action";
import {
  DELETION_CONFIRMATION_MISMATCH,
  DELETION_CONFIRMATION_PHRASE,
  type SchoolAssistantDeletionSummary,
} from "../schemas";

// The Server Actions the dialog calls (through runAction), replaced by mocks
// the tests control. They return an ActionResult like the real ones.
const loadSummary = vi.hoisted(() =>
  vi.fn<
    (profileId: string) => Promise<ActionResult<SchoolAssistantDeletionSummary>>
  >(),
);
const deleteSchoolAssistant = vi.hoisted(() =>
  vi.fn<
    (
      profileId: string,
      input: { confirmation?: string },
    ) => Promise<ActionResult<{ success: boolean }>>
  >(),
);
vi.mock("../actions", () => ({
  getSchoolAssistantDeletionSummaryAction: loadSummary,
  deleteSchoolAssistantAction: deleteSchoolAssistant,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";
import { DeleteSchoolAssistantDialog } from "./delete-school-assistant-dialog";

const PROFILE_ID = "profile-1";
const NAME = "Testperson Eins";

const withAccount: SchoolAssistantDeletionSummary = {
  account: "deleted",
  requiresTypedConfirmation: true,
  entries: {
    total: 1234,
    signed: 1198,
    firstDate: "2025-09-03",
    lastDate: "2026-12-10",
    history: 4,
  },
  monthlyReports: 15,
  requests: { total: 2, open: 1 },
  assignedChildren: 3,
  vertretungen: 2,
  workshopAttendances: 1,
};

const empty = {
  entries: { total: 0, signed: 0, firstDate: null, lastDate: null, history: 0 },
  monthlyReports: 0,
  requests: { total: 0, open: 0 },
  assignedChildren: 0,
  vertretungen: 0,
  workshopAttendances: 0,
};

const pendingInvitation: SchoolAssistantDeletionSummary = {
  ...empty,
  account: "none",
  requiresTypedConfirmation: false,
  assignedChildren: 1,
};

const keptAdmin: SchoolAssistantDeletionSummary = {
  ...empty,
  account: "kept",
  requiresTypedConfirmation: false,
  vertretungen: 1,
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function summaryReturns(summary: SchoolAssistantDeletionSummary) {
  loadSummary.mockResolvedValue({
    ok: true,
    data: summary,
  });
}

function renderDialog() {
  const onOpenChange = vi.fn();
  const user = userEvent.setup();
  const view = render(
    <DeleteSchoolAssistantDialog
      open
      onOpenChange={onOpenChange}
      profileId={PROFILE_ID}
      name={NAME}
    />,
  );
  return { user, onOpenChange, ...view };
}

const deleteButton = () =>
  screen.getByRole("button", { name: "Endgültig löschen" });

async function listedItems() {
  const list = await screen.findByRole("list");
  return within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent);
}

beforeEach(() => {
  vi.clearAllMocks();
  deleteSchoolAssistant.mockResolvedValue({
    ok: true,
    data: { success: true },
  });
});

describe("DeleteSchoolAssistantDialog: what a deletion removes", () => {
  it("loads the summary for the profile and lists everything that goes with an account", async () => {
    const summary = deferred<ActionResult<SchoolAssistantDeletionSummary>>();
    loadSummary.mockReturnValue(summary.promise);
    renderDialog();

    expect(screen.getByRole("dialog")).toHaveTextContent(
      `Mit ${NAME} wird Folgendes gelöscht:`,
    );
    expect(screen.getByLabelText("Übersicht wird geladen")).toBeInTheDocument();
    // Nothing can be deleted before the summary is there.
    expect(deleteButton()).toBeDisabled();
    expect(loadSummary).toHaveBeenCalledWith(PROFILE_ID);

    summary.resolve({ ok: true, data: withAccount });

    expect(await listedItems()).toEqual([
      "1.234 Einträge (davon 1.198 unterschrieben), 03.09.2025 – 10.12.2026",
      "4 frühere Fassungen bearbeiteter oder entfernter Einträge",
      "15 Monatsberichte mit Unterschrift der Lehrkraft",
      "Zuordnungen zu 3 Kindern",
      "2 geplante Vertretungen",
      "2 Anträge auf Vertretung oder indirekte Leistung (davon 1 offen)",
      "1 Workshop-Teilnahme",
    ]);
    expect(
      screen.queryByLabelText("Übersicht wird geladen"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Die Anmeldung ist danach nicht mehr möglich/),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Das kann nicht rückgängig gemacht werden."),
    ).toBeInTheDocument();
  });

  it("uses the singular for one of each", async () => {
    summaryReturns({
      ...withAccount,
      entries: {
        total: 1,
        signed: 1,
        firstDate: "2026-11-02",
        lastDate: "2026-11-02",
        history: 1,
      },
      monthlyReports: 1,
      requests: { total: 1, open: 0 },
      assignedChildren: 1,
      vertretungen: 1,
      workshopAttendances: 0,
    });
    renderDialog();

    expect(await listedItems()).toEqual([
      "1 Eintrag (davon 1 unterschrieben), 02.11.2026 – 02.11.2026",
      "1 frühere Fassung bearbeiteter oder entfernter Einträge",
      "1 Monatsbericht mit Unterschrift der Lehrkraft",
      "Zuordnungen zu 1 Kind",
      "1 geplante Vertretung",
      "1 Antrag auf Vertretung oder indirekte Leistung (davon 0 offen)",
    ]);
  });

  it("says so when an account has nothing yet", async () => {
    summaryReturns({
      ...empty,
      account: "deleted",
      requiresTypedConfirmation: true,
    });
    renderDialog();

    expect(await listedItems()).toEqual([
      "Keine Einträge",
      "Keine Monatsberichte",
      "Keine Kinder-Zuordnungen",
      "Keine geplanten Vertretungen",
      "Keine Anträge auf Vertretung oder indirekte Leistung",
    ]);
  });

  it("lists only the assignments and the withdrawn invitation for a pending invitation", async () => {
    summaryReturns(pendingInvitation);
    renderDialog();

    expect(await listedItems()).toEqual([
      "Zuordnungen zu 1 Kind",
      "Keine geplanten Vertretungen",
    ]);
    expect(
      screen.getByText(/Die offene Einladung wird zurückgezogen/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Benutzerkonto/)).not.toBeInTheDocument();
  });

  it("says that an account which became an admin stays", async () => {
    summaryReturns(keptAdmin);
    renderDialog();

    expect(await listedItems()).toEqual([
      "Keine Kinder-Zuordnungen",
      "1 geplante Vertretung",
    ]);
    expect(screen.getByText(/Benutzerkonto bleibt:/)).toBeInTheDocument();
    expect(
      screen.getByText(/Das Konto mit seinen Einträgen und Monatsberichten/),
    ).toBeInTheDocument();
  });
});

describe("DeleteSchoolAssistantDialog: typed confirmation", () => {
  it("keeps the delete button disabled until the phrase is typed", async () => {
    summaryReturns(withAccount);
    const { user } = renderDialog();

    const input = await screen.findByLabelText(
      "Zum Bestätigen diesen Satz eintippen:",
    );
    expect(input).toHaveAccessibleDescription(DELETION_CONFIRMATION_PHRASE);
    expect(input).toHaveAttribute("autocapitalize", "off");
    expect(input).toHaveAttribute("spellcheck", "false");
    expect(deleteButton()).toBeDisabled();

    await user.type(input, NAME);
    expect(deleteButton()).toBeDisabled();

    await user.clear(input);
    await user.type(input, "Ich bestätige, dass alle Einträge mitgelöscht");
    expect(deleteButton()).toBeDisabled();
    expect(screen.queryByText("Satz stimmt überein.")).not.toBeInTheDocument();

    await user.clear(input);
    await user.type(input, DELETION_CONFIRMATION_PHRASE);
    expect(deleteButton()).toBeEnabled();
    expect(screen.getByText("Satz stimmt überein.")).toBeInTheDocument();

    // Deleting a character disables it again.
    await user.type(input, "{Backspace}");
    expect(deleteButton()).toBeDisabled();
    expect(deleteButton()).toHaveTextContent("Endgültig löschen");
  });

  it("accepts the phrase in lower case with ae/oe/ue", async () => {
    summaryReturns(withAccount);
    const { user } = renderDialog();

    await user.type(
      await screen.findByLabelText("Zum Bestätigen diesen Satz eintippen:"),
      "ich bestaetige dass alle eintraege des schulbegleiters mitgeloescht werden.",
    );

    expect(deleteButton()).toBeEnabled();
  });

  it("asks a pending invitation for no phrase", async () => {
    summaryReturns(pendingInvitation);
    renderDialog();

    await screen.findByRole("list");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(deleteButton()).toBeEnabled();
  });
});

describe("DeleteSchoolAssistantDialog: deleting", () => {
  it("sends the typed phrase, reports success and closes", async () => {
    summaryReturns(withAccount);
    const { user, onOpenChange } = renderDialog();
    const typed =
      "ich bestaetige dass alle eintraege des schulbegleiters mitgeloescht werden";

    await user.type(
      await screen.findByLabelText("Zum Bestätigen diesen Satz eintippen:"),
      typed,
    );
    await user.click(deleteButton());

    expect(deleteSchoolAssistant).toHaveBeenCalledTimes(1);
    expect(deleteSchoolAssistant).toHaveBeenCalledWith(PROFILE_ID, {
      confirmation: typed,
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(`${NAME} wurde gelöscht.`),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends no confirmation for a pending invitation", async () => {
    summaryReturns(pendingInvitation);
    const { user, onOpenChange } = renderDialog();

    await screen.findByRole("list");
    await user.click(deleteButton());

    expect(deleteSchoolAssistant).toHaveBeenCalledWith(PROFILE_ID, {
      confirmation: undefined,
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("does not delete on a submit while the phrase does not match", async () => {
    summaryReturns(withAccount);
    const { user } = renderDialog();

    const input = await screen.findByLabelText(
      "Zum Bestätigen diesen Satz eintippen:",
    );
    await user.type(input, "Ich bestätige{Enter}");
    // Also when the form is submitted without the (disabled) button.
    fireEvent.submit(input.closest("form")!);

    expect(deleteSchoolAssistant).not.toHaveBeenCalled();
  });

  it("blocks the dialog while the deletion runs", async () => {
    summaryReturns(pendingInvitation);
    const deletion = deferred<ActionResult<{ success: boolean }>>();
    deleteSchoolAssistant.mockReturnValue(deletion.promise);
    const { user, onOpenChange } = renderDialog();

    await screen.findByRole("list");
    await user.click(deleteButton());

    const busyButton = screen.getByRole("button", { name: "Bitte warten…" });
    expect(busyButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "Abbrechen" })).toBeDisabled();
    // Escape does not close it either.
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();

    deletion.resolve({ ok: true, data: { success: true } });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(deleteSchoolAssistant).toHaveBeenCalledTimes(1);
  });

  it("shows a refused deletion and stays open for another try", async () => {
    summaryReturns(withAccount);
    deleteSchoolAssistant.mockResolvedValue({
      ok: false,
      error: "Bitte geben Sie den Bestätigungssatz ein.",
    });
    const { user, onOpenChange } = renderDialog();

    await user.type(
      await screen.findByLabelText("Zum Bestätigen diesen Satz eintippen:"),
      DELETION_CONFIRMATION_PHRASE,
    );
    await user.click(deleteButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Bitte geben Sie den Bestätigungssatz ein.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    // The typed phrase is kept and the button works again.
    expect(
      screen.getByLabelText("Zum Bestätigen diesen Satz eintippen:"),
    ).toHaveValue(DELETION_CONFIRMATION_PHRASE);
    expect(deleteButton()).toBeEnabled();
  });

  it("loads the summary again when the server asks for the phrase the dialog did not show", async () => {
    // Opened for a pending invitation, which the person accepts meanwhile.
    summaryReturns(pendingInvitation);
    deleteSchoolAssistant.mockResolvedValue({
      ok: false,
      error: DELETION_CONFIRMATION_MISMATCH,
    });
    const { user, onOpenChange } = renderDialog();

    await screen.findByRole("list");
    expect(
      screen.queryByLabelText("Zum Bestätigen diesen Satz eintippen:"),
    ).toBeNull();
    summaryReturns(withAccount);
    await user.click(deleteButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(DELETION_CONFIRMATION_MISMATCH),
    );
    // Now with the account's numbers and the phrase field.
    expect(
      await screen.findByLabelText("Zum Bestätigen diesen Satz eintippen:"),
    ).toHaveValue("");
    expect(loadSummary).toHaveBeenCalledTimes(2);
    expect(await listedItems()).toContain(
      "1.234 Einträge (davon 1.198 unterschrieben), 03.09.2025 – 10.12.2026",
    );
    expect(deleteButton()).toBeDisabled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("shows the generic message when the server fails", async () => {
    summaryReturns(pendingInvitation);
    deleteSchoolAssistant.mockRejectedValue(new Error("database down"));
    const { user, onOpenChange } = renderDialog();

    await screen.findByRole("list");
    await user.click(deleteButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(GENERIC_ACTION_ERROR),
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("DeleteSchoolAssistantDialog: loading errors and cancel", () => {
  it("shows a refused summary and loads again on request", async () => {
    loadSummary
      .mockResolvedValueOnce({
        ok: false,
        error: "Schulbegleiter nicht gefunden.",
      })
      .mockResolvedValueOnce({ ok: true, data: pendingInvitation });
    const { user } = renderDialog();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Schulbegleiter nicht gefunden.",
    );
    expect(deleteButton()).toBeDisabled();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Erneut laden" }));

    expect(await listedItems()).toEqual([
      "Zuordnungen zu 1 Kind",
      "Keine geplanten Vertretungen",
    ]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(loadSummary).toHaveBeenCalledTimes(2);
    expect(deleteButton()).toBeEnabled();
  });

  it("shows the generic message when loading fails on the server", async () => {
    loadSummary.mockRejectedValue(new Error("database down"));
    renderDialog();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      GENERIC_ACTION_ERROR,
    );
  });

  it("closes on Abbrechen without deleting", async () => {
    summaryReturns(withAccount);
    const { user, onOpenChange } = renderDialog();

    await screen.findByRole("list");
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(deleteSchoolAssistant).not.toHaveBeenCalled();
  });

  it("ignores a summary that arrives after the dialog closed", async () => {
    const summary = deferred<ActionResult<SchoolAssistantDeletionSummary>>();
    loadSummary.mockReturnValue(summary.promise);
    const { rerender, onOpenChange } = renderDialog();

    rerender(
      <DeleteSchoolAssistantDialog
        open={false}
        onOpenChange={onOpenChange}
        profileId={PROFILE_ID}
        name={NAME}
      />,
    );
    summary.resolve({ ok: true, data: withAccount });
    await summary.promise;

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("ignores a loading error that arrives after the dialog closed", async () => {
    const summary = deferred<ActionResult<SchoolAssistantDeletionSummary>>();
    loadSummary.mockReturnValue(summary.promise);
    const { rerender, onOpenChange } = renderDialog();

    rerender(
      <DeleteSchoolAssistantDialog
        open={false}
        onOpenChange={onOpenChange}
        profileId={PROFILE_ID}
        name={NAME}
      />,
    );
    summary.reject(new Error("database down"));
    await summary.promise.catch(() => undefined);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
