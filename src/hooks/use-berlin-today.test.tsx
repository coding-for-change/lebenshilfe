import { act, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBerlinToday } from "./use-berlin-today";

function Today({ serverToday }: { serverToday: string }) {
  return <p data-testid="today">{useBerlinToday(serverToday)}</p>;
}

const shown = () => screen.getByTestId("today");

// Berlin is UTC+1 in winter: 22:30 UTC on 31 January is 23:30 there, 23:30
// UTC is already 00:30 on 1 February.
const SUNDAY_2330_BERLIN = "2027-01-31T22:30:00.000Z";
const MONDAY_0030_BERLIN = "2027-01-31T23:30:00.000Z";

describe("useBerlinToday", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is the server's date while the device has the same day", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(SUNDAY_2330_BERLIN) });
    render(<Today serverToday="2027-01-31" />);

    expect(shown()).toHaveTextContent("2027-01-31");
  });

  it("is the server's date when the device clock is behind", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(SUNDAY_2330_BERLIN) });
    render(<Today serverToday="2027-02-01" />);

    expect(shown()).toHaveTextContent("2027-02-01");
  });

  it.each([
    [
      "comes back into view",
      () => document.dispatchEvent(new Event("visibilitychange")),
    ],
    ["gets focus", () => window.dispatchEvent(new Event("focus"))],
    [
      "is restored from the back/forward cache",
      () => window.dispatchEvent(new Event("pageshow")),
    ],
  ])("moves on to the device's Berlin date when the page %s", (_, event) => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date(SUNDAY_2330_BERLIN),
    });
    render(<Today serverToday="2027-01-31" />);

    vi.setSystemTime(new Date(MONDAY_0030_BERLIN));
    act(event);

    expect(shown()).toHaveTextContent("2027-02-01");
  });

  it("moves on within a minute on a page that stays on screen", () => {
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval"],
      now: new Date(SUNDAY_2330_BERLIN),
    });
    render(<Today serverToday="2027-01-31" />);

    vi.setSystemTime(new Date(MONDAY_0030_BERLIN));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(shown()).toHaveTextContent("2027-02-01");
  });

  it("renders the server's date on the server, so the page hydrates without a mismatch", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(MONDAY_0030_BERLIN) });

    expect(renderToString(<Today serverToday="2027-01-31" />)).toContain(
      "2027-01-31",
    );
  });
});
