import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  // jsdom lacks these; Radix Select uses them when a list opens.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

/**
 * Loads the picker fresh at `loadedAt` (UTC), as when the page loads, and
 * renders it for `year`/`month`.
 */
async function renderPicker(loadedAt: string, year: number, month: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(loadedAt) });
  vi.resetModules();
  const { MonthYearPicker } = await import("./month-year-picker");
  render(
    <MonthYearPicker
      id="period"
      label="Monat"
      year={year}
      month={month}
      onYearChange={() => {}}
      onMonthChange={() => {}}
    />,
  );
  return { user: userEvent.setup() };
}

/** Opens the month list and returns the months it offers. */
async function offeredMonths(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText("Monat"));
  const offered = screen
    .getAllByRole("option")
    .filter((option) => option.getAttribute("aria-disabled") !== "true")
    .map((option) => option.textContent);
  await user.keyboard("{Escape}");
  return offered;
}

async function offeredYears(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("combobox", { name: "" }));
  const years = screen.getAllByRole("option").map((o) => o.textContent);
  await user.keyboard("{Escape}");
  return years;
}

const UNTIL_NOVEMBER = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
];

describe("MonthYearPicker: the current month is the Berlin month", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers December from 00:30 on 1 December in Berlin, before UTC has it", async () => {
    const { user } = await renderPicker("2026-11-30T23:30:00.000Z", 2026, 11);

    expect(await offeredMonths(user)).toEqual([...UNTIL_NOVEMBER, "Dezember"]);
  });

  it("does not offer December yet at 23:30 on 30 November in Berlin", async () => {
    const { user } = await renderPicker("2026-11-30T22:30:00.000Z", 2026, 11);

    expect(await offeredMonths(user)).toEqual(UNTIL_NOVEMBER);
  });

  it("offers July, not August, from 00:30 on 1 July in Berlin in summer time", async () => {
    const { user } = await renderPicker("2026-06-30T22:30:00.000Z", 2026, 6);

    expect(await offeredMonths(user)).toEqual(UNTIL_NOVEMBER.slice(0, 7));
  });

  it("offers the new year from 00:30 on New Year's Day in Berlin", async () => {
    const { user } = await renderPicker("2026-12-31T23:30:00.000Z", 2027, 1);

    expect(await offeredYears(user)).toEqual(["2027", "2026", "2025", "2024"]);
    expect(await offeredMonths(user)).toEqual(["Januar"]);
  });

  it("offers the new month on a page left open over midnight", async () => {
    // Loaded and shown at 23:30 on 30 November, opened at 00:30.
    const { user } = await renderPicker("2026-11-30T22:30:00.000Z", 2026, 11);
    vi.setSystemTime(new Date("2026-11-30T23:30:00.000Z"));

    expect(await offeredMonths(user)).toEqual([...UNTIL_NOVEMBER, "Dezember"]);
  });
});
