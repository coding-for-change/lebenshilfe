import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { SerializedChild } from "../../serialize";

// The Server Actions of the history tab. Loading answers like the server for
// a child without entries: the current month, nothing earlier to pick.
const listEntries = vi.hoisted(() => vi.fn());
vi.mock("../../actions", () => ({
  listWorkEventsForChildAction: listEntries,
  createWorkEventAsAdminAction: vi.fn(),
  updateWorkEventAsAdminAction: vi.fn(),
  deleteWorkEventAsAdminAction: vi.fn(),
  restoreWorkEventAsAdminAction: vi.fn(),
}));
// The export dialog has its own tests.
vi.mock("@/features/kostentraeger-export", () => ({
  CostBearerExportDialog: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  // jsdom lacks these; Radix Select uses them when a list opens.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

// Only what the history tab reads.
const CHILD = {
  id: "child-1",
  firstName: "Ben",
  lastName: "Beispiel",
  vertretungen: [],
} as unknown as SerializedChild;

/**
 * Shows the history of a child without entries at `now` (UTC), loaded fresh
 * at that time as when the page loads.
 */
async function showHistoryAt(now: string, year: number, month: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  vi.resetModules();
  const { TabHistory } = await import("./tab-history");
  listEntries.mockResolvedValue({
    ok: true,
    data: { year, month, earliest: null, events: [] },
  });
  const user = userEvent.setup();
  render(
    <TabHistory
      child={CHILD}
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
    const { TabHistory } = await import("./tab-history");
    listEntries.mockResolvedValue({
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
      <TabHistory
        child={CHILD}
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
