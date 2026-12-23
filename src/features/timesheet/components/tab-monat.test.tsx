import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { todayBerlinUtcMidnight } from "@/lib/dates";
import { TabMonat } from "./tab-monat";
import { MONTH_TOO_FAR_BACK } from "../handover-as-shown";
import { loadedRange } from "../loaded-range";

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

function renderNovember(
  now: string,
  lockedMonths = new Set<string>(),
  viewDate = NOVEMBER,
) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  // As the page loads it, for the day the page was rendered.
  const { start } = loadedRange(todayBerlinUtcMidnight(new Date(now)));
  const month = (today: Date) => (
    <TabMonat
      viewDate={viewDate}
      today={today}
      selectedDate={viewDate}
      onViewDateChange={() => {}}
      onSelectDay={() => {}}
      events={[]}
      loadedFrom={start}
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

  // The page loads the entries from the first day of the month six months
  // back (loadedRange): on 15 December from 1 June. The dialog of an older
  // month would show none of its entries, and the server would refuse it.
  it("is not offered for a month before the page's entries, and says why", () => {
    renderNovember(
      "2026-12-15T12:00:00.000Z",
      new Set(),
      new Date("2026-05-01T00:00:00.000Z"),
    );

    const button = screen.getByRole("button", {
      name: "Übergabe hier nicht möglich",
    });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(MONTH_TOO_FAR_BACK);
  });

  it("is offered for the first month of the page's entries", () => {
    renderNovember(
      "2026-12-15T12:00:00.000Z",
      new Set(),
      new Date("2026-06-01T00:00:00.000Z"),
    );

    expect(
      screen.getByRole("button", { name: "An Lehrkraft übergeben" }),
    ).toBeEnabled();
    expect(screen.queryByText(MONTH_TOO_FAR_BACK)).not.toBeInTheDocument();
  });

  it("names a handed-over month as handed over, however far back", () => {
    renderNovember(
      "2026-12-15T12:00:00.000Z",
      new Set(["2026-5"]),
      new Date("2026-05-01T00:00:00.000Z"),
    );

    expect(
      screen.getByRole("button", { name: "Bereits an Lehrkraft übergeben" }),
    ).toBeDisabled();
    expect(screen.queryByText(MONTH_TOO_FAR_BACK)).not.toBeInTheDocument();
  });
});
