import { afterEach, describe, expect, it, vi } from "vitest";
import { render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { BrowserPrefsProvider } from "@/lib/browser-prefs";
import {
  HourExpander,
  clampToRange,
  hourTop,
  hoursOf,
  useHourExpanders,
  visibleHourRange,
} from "./visible-hours";
import { HOUR_HEIGHT } from "./week-utils";

// Which hours the week grids show (decided by the developer 2026-12-24).

const CLOSED = { earlier: false, later: false };

afterEach(() => localStorage.clear());

describe("visibleHourRange", () => {
  it("is 06:00–17:00 for a week inside it, and 00:00–24:00 with both open", () => {
    const inside = [{ start: "08:00", end: "12:30" }];
    expect(visibleHourRange(inside, CLOSED)).toEqual({ start: 6, end: 17 });
    expect(visibleHourRange([], { earlier: true, later: true })).toEqual({
      start: 0,
      end: 24,
    });
  });

  it("widens to the full hours around anything outside", () => {
    expect(
      visibleHourRange(
        [
          { start: "05:45", end: "07:00" },
          { start: "16:30", end: "17:15" },
        ],
        CLOSED,
      ),
    ).toEqual({ start: 5, end: 18 });
    // A time on the full hour needs no extra hour.
    expect(
      visibleHourRange([{ start: "15:00", end: "19:00" }], CLOSED),
    ).toEqual({ start: 6, end: 19 });
    expect(
      visibleHourRange([{ start: "00:15", end: "24:00" }], CLOSED),
    ).toEqual({ start: 0, end: 24 });
  });
});

describe("the helpers of the grid", () => {
  const range = { start: 5, end: 18 };

  it("lists the hour rows, keeps a time inside and places it", () => {
    expect(hoursOf({ start: 6, end: 9 })).toEqual([6, 7, 8]);
    expect(clampToRange(4.5, range)).toBe(5);
    expect(clampToRange(12.25, range)).toBe(12.25);
    expect(clampToRange(19, range)).toBe(18);
    expect(hourTop(6.5, range)).toBe(1.5 * HOUR_HEIGHT);
  });
});

describe("useHourExpanders", () => {
  const asAdmin = ({ children }: { children: ReactNode }) => (
    <BrowserPrefsProvider userId="admin-1">{children}</BrowserPrefsProvider>
  );

  it.each([
    ['{"earlier":true,"later":"yes"}', { earlier: true, later: false }],
    ["null", CLOSED],
    ['"later"', CLOSED],
  ])("reads the stored %s as %o", (raw, expected) => {
    localStorage.setItem("lebenshilfe:admin-1:calendar-hours", raw);
    expect(
      renderHook(useHourExpanders, { wrapper: asAdmin }).result.current[0],
    ).toEqual(expected);
  });
});

describe("HourExpander", () => {
  it("offers the hidden hours, and „ausblenden“ once open", async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <HourExpander
        edge="later"
        range={{ start: 6, end: 19 }}
        open={CLOSED}
        onChange={onChange}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Später (19:00–24:00)" }),
    );
    expect(onChange).toHaveBeenCalledWith({ earlier: false, later: true });

    rerender(
      <HourExpander
        edge="later"
        range={{ start: 6, end: 24 }}
        open={{ earlier: true, later: true }}
        onChange={onChange}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Später ausblenden" }),
    );
    expect(onChange).toHaveBeenLastCalledWith({ earlier: true, later: false });
  });

  it("shows nothing where the week reaches 00:00 or 24:00 by itself", () => {
    const { container } = render(
      <>
        <HourExpander
          edge="earlier"
          range={{ start: 0, end: 24 }}
          open={CLOSED}
          onChange={() => {}}
        />
        <HourExpander
          edge="later"
          range={{ start: 0, end: 24 }}
          open={CLOSED}
          onChange={() => {}}
        />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
