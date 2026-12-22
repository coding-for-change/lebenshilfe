import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeInEachTimeZone } from "../../../../tests/time-zone";
import type { Period } from "../period";

// The period picker of /admin/handlungsbedarf (decided 2026-12-21): presets
// with one tap, or a start and an end day in the calendar. Each choice goes
// into the URL, which the page reads (period.ts).

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/admin/handlungsbedarf",
}));

// The picker pushes the new URL in a transition and shows "Lädt…" until the
// page has loaded it. Here the transition runs at once, unless a test sets
// `pending` to see the loading state.
const transition = vi.hoisted(() => ({ pending: false }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useTransition: () =>
      [transition.pending, (callback: () => void) => callback()] as const,
  };
});

import { PeriodPicker, calendarYears } from "./period-picker";

const TODAY = "2026-12-21";
const DEFAULT: Period = {
  preset: "around-7",
  from: "2026-12-14",
  to: "2026-12-28",
};

function renderPicker(period: Period = DEFAULT) {
  return render(
    <PeriodPicker
      period={period}
      today={TODAY}
    />,
  );
}

/** The paragraph that names the period on the page. */
function periodLine() {
  return screen.getByText((_, element) =>
    Boolean(
      element?.tagName === "P" && element.textContent?.startsWith("Zeitraum: "),
    ),
  );
}

async function openPicker(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /Zeitraum ändern/ }));
  return screen.getByRole("dialog");
}

/** The calendar's button for a day (YYYY-MM-DD). */
function day(iso: string): HTMLElement {
  const button = document.querySelector<HTMLElement>(
    `button[data-day="${iso}"]`,
  );
  if (!button) throw new Error(`No day button for ${iso}`);
  return button;
}

beforeEach(() => {
  push.mockClear();
  transition.pending = false;
});

describe("PeriodPicker", () => {
  it("names the period and its preset", () => {
    renderPicker();

    expect(periodLine()).toHaveTextContent("Zeitraum: 14.12.2026 – 28.12.2026");
    expect(
      screen.getByRole("button", {
        name: "Zeitraum ändern: Letzte und nächste 7 Tage",
      }),
    ).toBeInTheDocument();
  });

  it("calls a period of its own 'Eigener Zeitraum'", () => {
    renderPicker({ preset: null, from: "2026-09-01", to: "2026-11-30" });

    expect(periodLine()).toHaveTextContent("Zeitraum: 01.09.2026 – 30.11.2026");
    expect(
      screen.getByRole("button", {
        name: "Zeitraum ändern: Eigener Zeitraum",
      }),
    ).toBeInTheDocument();
  });

  it("offers every preset and marks the current one", async () => {
    const user = userEvent.setup();
    renderPicker({ preset: "last-30", from: "2026-11-21", to: "2026-12-21" });

    const presets = within(await openPicker(user)).getByRole("group", {
      name: "Vorauswahl",
    });
    const buttons = within(presets).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Letzte und nächste 7 Tage",
      "Letzte 30 Tage",
      "Nächste 30 Tage",
      "Letzte 365 Tage",
      "Nächste 365 Tage",
      "Gesamter Zeitraum",
    ]);
    expect(
      buttons.filter((b) => b.getAttribute("aria-pressed") === "true"),
    ).toEqual([
      within(presets).getByRole("button", { name: "Letzte 30 Tage" }),
    ]);
  });

  it.each([
    ["Letzte 30 Tage", "/admin/handlungsbedarf?period=last-30"],
    ["Nächste 30 Tage", "/admin/handlungsbedarf?period=next-30"],
    ["Letzte 365 Tage", "/admin/handlungsbedarf?period=last-365"],
    ["Nächste 365 Tage", "/admin/handlungsbedarf?period=next-365"],
    ["Gesamter Zeitraum", "/admin/handlungsbedarf?period=all"],
  ])("puts the preset %s into the URL", async (label, url) => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(
      within(await openPicker(user)).getByRole("button", { name: label }),
    );

    expect(push).toHaveBeenCalledExactlyOnceWith(url, { scroll: false });
    // The picker closes.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("goes back to the plain URL for the default", async () => {
    const user = userEvent.setup();
    renderPicker({ preset: "all", from: "2025-03-03", to: "2027-06-01" });

    await user.click(
      within(await openPicker(user)).getByRole("button", {
        name: "Letzte und nächste 7 Tage",
      }),
    );

    expect(push).toHaveBeenCalledExactlyOnceWith("/admin/handlungsbedarf", {
      scroll: false,
    });
  });

  it("starts with the period shown, and applies nothing on its own", async () => {
    const user = userEvent.setup();
    renderPicker();

    const dialog = await openPicker(user);

    expect(dialog).toHaveTextContent("14.12.2026 – 28.12.2026");
    expect(day("2026-12-14")).toHaveAttribute("data-range-start", "true");
    expect(day("2026-12-28")).toHaveAttribute("data-range-end", "true");
    expect(
      within(dialog).getByRole("button", { name: "Übernehmen" }),
    ).toBeEnabled();
    expect(push).not.toHaveBeenCalled();
  });

  describeInEachTimeZone("a period picked in the calendar", () => {
    it("puts the start and the end day into the URL", async () => {
      const user = userEvent.setup();
      renderPicker();
      const dialog = await openPicker(user);
      const apply = within(dialog).getByRole("button", { name: "Übernehmen" });

      await user.click(day("2026-12-03"));
      expect(dialog).toHaveTextContent("Ab 03.12.2026: Enddatum wählen");
      expect(apply).toBeDisabled();

      await user.click(day("2027-01-08"));
      expect(dialog).toHaveTextContent("03.12.2026 – 08.01.2027");
      await user.click(apply);

      expect(push).toHaveBeenCalledExactlyOnceWith(
        "/admin/handlungsbedarf?from=2026-12-03&to=2027-01-08",
        { scroll: false },
      );
    });

    it("takes an end day before the start as the start", async () => {
      const user = userEvent.setup();
      renderPicker();
      const dialog = await openPicker(user);

      await user.click(day("2026-12-10"));
      await user.click(day("2026-12-01"));
      await user.click(
        within(dialog).getByRole("button", { name: "Übernehmen" }),
      );

      expect(push).toHaveBeenCalledExactlyOnceWith(
        "/admin/handlungsbedarf?from=2026-12-01&to=2026-12-10",
        { scroll: false },
      );
    });

    it("takes a single day", async () => {
      const user = userEvent.setup();
      renderPicker();
      const dialog = await openPicker(user);

      await user.click(day("2026-12-24"));
      await user.click(day("2026-12-24"));
      await user.click(
        within(dialog).getByRole("button", { name: "Übernehmen" }),
      );

      expect(push).toHaveBeenCalledExactlyOnceWith(
        "/admin/handlungsbedarf?from=2026-12-24&to=2026-12-24",
        { scroll: false },
      );
    });

    it("marks today's Berlin date as today", async () => {
      const user = userEvent.setup();
      renderPicker();
      await openPicker(user);

      expect(day("2026-12-21")).toHaveAccessibleName(/^Heute, /);
      expect(day("2026-12-22")).not.toHaveAccessibleName(/^Heute, /);
    });
  });

  it("starts the calendar a month early when the period begins there", async () => {
    const user = userEvent.setup();
    renderPicker({ preset: "last-30", from: "2026-11-21", to: "2026-12-21" });

    const dialog = await openPicker(user);

    expect(
      within(dialog)
        .getAllByRole("grid")
        .map((grid) => grid.getAttribute("aria-label")),
    ).toEqual(["November 2026", "Dezember 2026"]);
  });

  it("shows the month of a period that lies wholly in the future", async () => {
    const user = userEvent.setup();
    renderPicker({ preset: null, from: "2027-03-01", to: "2027-03-31" });

    const dialog = await openPicker(user);

    expect(
      within(dialog)
        .getAllByRole("grid")
        .map((grid) => grid.getAttribute("aria-label")),
    ).toEqual(["März 2027", "April 2027"]);
  });

  it("shows that the new period is loading", () => {
    transition.pending = true;
    renderPicker();

    const trigger = screen.getByRole("button", {
      name: "Zeitraum ändern: Letzte und nächste 7 Tage",
    });
    expect(trigger).toHaveTextContent("Lädt…");
    expect(trigger).toHaveAttribute("aria-busy", "true");
  });

  it("is not busy otherwise", () => {
    renderPicker();

    const trigger = screen.getByRole("button", { name: /Zeitraum ändern/ });
    expect(trigger).toHaveTextContent("Letzte und nächste 7 Tage");
    expect(trigger).toHaveAttribute("aria-busy", "false");
  });

  it("offers the years around the period in the calendar, not thousands", async () => {
    const user = userEvent.setup();
    renderPicker({ preset: null, from: "1900-01-01", to: "9999-12-31" });

    const dialog = await openPicker(user);
    const [years] = within(dialog).getAllByRole("combobox", {
      name: "Jahr auswählen",
    });
    const options = within(years)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options[0]).toBe("1976");
    expect(options.at(-1)).toBe("2076");
    expect(options).toHaveLength(101);
  });

  describe("on a phone", () => {
    let width: number;
    beforeEach(() => {
      width = window.innerWidth;
      window.innerWidth = 390;
    });
    afterEach(() => {
      window.innerWidth = width;
    });

    it("shows one month", async () => {
      const user = userEvent.setup();
      renderPicker();

      const dialog = await openPicker(user);

      expect(
        within(dialog)
          .getAllByRole("grid")
          .map((grid) => grid.getAttribute("aria-label")),
      ).toEqual(["Dezember 2026"]);
    });
  });
});

describe("calendarYears", () => {
  it.each([
    // [what, from, to, first year, last year] with today in 2026
    ["the default", "2026-12-14", "2026-12-28", 2021, 2031],
    ["a period in the past", "2019-03-01", "2019-06-30", 2014, 2031],
    ["a period ahead", "2029-01-01", "2030-12-31", 2021, 2035],
    ["far years from a URL", "1900-01-01", "9999-12-31", 1976, 2076],
    ["a typo year in the data", "0202-09-01", "2027-12-21", 1976, 2032],
  ] as const)("covers %s", (_, from, to, first, last) => {
    expect(calendarYears({ from, to }, TODAY)).toEqual({ first, last });
  });

  it("never starts before 1900", () => {
    expect(
      calendarYears({ from: "1900-01-01", to: "1900-12-31" }, "1930-06-01"),
    ).toEqual({ first: 1900, last: 1935 });
  });
});
