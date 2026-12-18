import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
