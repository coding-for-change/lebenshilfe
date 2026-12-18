import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { todayBerlinUtcMidnight } from "@/lib/dates";
import { TabMonat } from "./tab-monat";

// The hand-over dialog calls this Server Action; the button tests never open
// the dialog, so it only needs to exist.
vi.mock("../actions", () => ({ submitMonthlyReportAction: vi.fn() }));

const NOVEMBER = new Date("2026-11-01T00:00:00.000Z");

function renderNovember(now: string, lockedMonths = new Set<string>()) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  render(
    <TabMonat
      viewDate={NOVEMBER}
      // As TimesheetShell computes it.
      today={todayBerlinUtcMidnight(new Date(now))}
      selectedDate={NOVEMBER}
      onViewDateChange={() => {}}
      onSelectDay={() => {}}
      events={[]}
      lockedMonths={lockedMonths}
    />,
  );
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

  it("stays disabled once the month was handed over", () => {
    renderNovember("2026-12-15T12:00:00.000Z", new Set(["2026-11"]));

    expect(
      screen.getByRole("button", { name: "Bereits an Lehrkraft übergeben" }),
    ).toBeDisabled();
  });
});
