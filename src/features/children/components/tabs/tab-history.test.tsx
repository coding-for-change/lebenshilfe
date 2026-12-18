import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionData, ActionResult } from "@/lib/action-result";
import type { SerializedChild } from "../../serialize";

// The Server Actions the history calls (through runAction), replaced by mocks
// the tests control. They return an ActionResult like the real ones.
const listEvents = vi.hoisted(() => vi.fn());
const restoreEntry = vi.hoisted(() =>
  vi.fn<(id: string) => Promise<ActionResult<{ success: true }>>>(),
);
vi.mock("../../actions", () => ({
  listWorkEventsForChildAction: listEvents,
  createWorkEventAsAdminAction: vi.fn(),
  updateWorkEventAsAdminAction: vi.fn(),
  deleteWorkEventAsAdminAction: vi.fn(),
  restoreWorkEventAsAdminAction: restoreEntry,
}));
vi.mock("@/features/kostentraeger-export", () => ({
  CostBearerExportDialog: () => null,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";
import type { listWorkEventsForChildAction } from "../../actions";
import { TabHistory } from "./tab-history";

type History = ActionData<typeof listWorkEventsForChildAction>;
type HistoryEvent = History["events"][number];

const child = {
  id: "child-1",
  firstName: "Mia",
  lastName: "Beispiel",
  vertretungen: [],
} as unknown as SerializedChild;

function deletedEntry(overrides: Partial<HistoryEvent>): HistoryEvent {
  return {
    id: "entry",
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
    ...overrides,
  };
}

function showHistory(events: HistoryEvent[]) {
  listEvents.mockResolvedValue({
    ok: true,
    data: { year: 2026, month: 11, earliest: null, events },
  });
  render(
    <TabHistory
      child={child}
      schoolAssistantOptions={[]}
    />,
  );
}

describe("TabHistory: restoring a deleted entry", () => {
  let confirmSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    restoreEntry.mockResolvedValue({ ok: true, data: { success: true } });
    confirmSpy = vi.spyOn(window, "confirm");
  });
  afterEach(() => {
    confirmSpy.mockRestore();
  });

  it("says that a signed entry comes back without its signature, and restores it once confirmed", async () => {
    confirmSpy.mockReturnValue(true);
    showHistory([deletedEntry({ id: "signed-entry", signed: true })]);

    await userEvent.click(
      await screen.findByRole("button", {
        name: "Wiederherstellen (ohne Unterschrift)",
      }),
    );

    const question = confirmSpy.mock.calls[0][0] as string;
    expect(question).toContain("Die Unterschrift wird dabei entfernt.");
    expect(question).toContain(
      "erst wieder abgerechnet, wenn Sam Muster ihn in der App neu bestätigt hat",
    );
    await waitFor(() =>
      expect(restoreEntry).toHaveBeenCalledWith("signed-entry"),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Eintrag wiederhergestellt. Er wird abgerechnet, sobald die Schulbegleitung ihn bestätigt hat.",
      ),
    );
  });

  it("restores nothing when the admin cancels", async () => {
    confirmSpy.mockReturnValue(false);
    showHistory([deletedEntry({ signed: true })]);

    await userEvent.click(
      await screen.findByRole("button", {
        name: "Wiederherstellen (ohne Unterschrift)",
      }),
    );

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(restoreEntry).not.toHaveBeenCalled();
  });

  it("restores an unsigned entry without asking, and says it still needs the confirmation", async () => {
    showHistory([deletedEntry({ id: "admin-entry", signed: false })]);

    await userEvent.click(
      await screen.findByRole("button", { name: "Wiederherstellen" }),
    );

    expect(confirmSpy).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(restoreEntry).toHaveBeenCalledWith("admin-entry"),
    );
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

    expect(confirmSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(restoreEntry).toHaveBeenCalledWith("sick-day"));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Eintrag wiederhergestellt."),
    );
  });

  it("shows the server's refusal", async () => {
    confirmSpy.mockReturnValue(true);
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

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Dieser Eintrag ist nicht gelöscht.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });
});
