import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { todayBerlinUtcMidnight } from "@/lib/dates";
import { TabMonat } from "./tab-monat";

// The hand-over dialog calls this Server Action; the button tests never open
// the dialog, so it only needs to exist.
vi.mock("../actions", () => ({ submitMonthlyReportAction: vi.fn() }));
// The hand-over dialog loads the page again with router.refresh() when the
// month changed since it was shown (#524).
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const NOVEMBER = new Date("2026-11-01T00:00:00.000Z");

function renderNovember(now: string, lockedMonths = new Set<string>()) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  const month = (today: Date) => (
    <TabMonat
      viewDate={NOVEMBER}
      today={today}
      selectedDate={NOVEMBER}
      onViewDateChange={() => {}}
      onSelectDay={() => {}}
      events={[]}
      lockedMonths={lockedMonths}
    />
  );
  // As TimesheetShell computes it.
  const today = todayBerlinUtcMidnight(new Date(now));
  const { rerender } = render(month(today));
  // A render at a later time with the same `today`: the page's "today" has
  // not moved on to the new day (yet).
  return (later: string) => {
    vi.setSystemTime(new Date(later));
    rerender(month(today));
  };
}

describe("TabMonat hand-over button", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Berlin is UTC+1 in November: 22:30 UTC is 23:30 in Berlin on the 30th,
  // 23:30 UTC is already 00:30 on 1 December.
  it("stays disabled until midnight in Berlin", () => {
    renderNovember("2026-11-30T22:30:00.000Z");

    const button = screen.getByRole("button", {
      name: "Monat noch nicht abgeschlossen",
    });
    expect(button).toBeDisabled();
  });

  it("offers the hand-over from midnight in Berlin, before UTC has the new month", () => {
    renderNovember("2026-11-30T23:30:00.000Z");

    expect(
      screen.getByRole("button", { name: "An Lehrkraft übergeben" }),
    ).toBeEnabled();
  });

  it("offers the hand-over after midnight in Berlin on a page whose today is still the evening before", () => {
    const renderLater = renderNovember("2026-11-30T22:30:00.000Z");
    expect(
      screen.getByRole("button", { name: "Monat noch nicht abgeschlossen" }),
    ).toBeDisabled();

    renderLater("2026-11-30T23:30:00.000Z");

    expect(
      screen.getByRole("button", { name: "An Lehrkraft übergeben" }),
    ).toBeEnabled();
  });

  it("stays disabled once the month was handed over", () => {
    renderNovember("2026-12-15T12:00:00.000Z", new Set(["2026-11"]));

    expect(
      screen.getByRole("button", { name: "Bereits an Lehrkraft übergeben" }),
    ).toBeDisabled();
  });
});
