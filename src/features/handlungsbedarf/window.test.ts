import { describe, expect, it } from "vitest";
import { HandlungsbedarfFacade } from "./facade";
import { WINDOW_DAYS, upcomingWindow } from "./window";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("upcomingWindow", () => {
  it.each([
    // [what, now (UTC), first day, last day]
    [
      "the previous day until midnight in Berlin",
      "2026-11-30T22:30:00.000Z",
      "2026-11-30",
      "2026-12-06",
    ],
    [
      "the new day from midnight in Berlin, before UTC has it",
      "2026-11-30T23:30:00.000Z",
      "2026-12-01",
      "2026-12-07",
    ],
    [
      "the new day from midnight in Berlin in summer time",
      "2026-06-30T22:30:00.000Z",
      "2026-07-01",
      "2026-07-07",
    ],
    [
      "the new year from midnight in Berlin",
      "2026-12-31T23:30:00.000Z",
      "2027-01-01",
      "2027-01-07",
    ],
  ])("starts on %s", (_, now, from, to) => {
    expect(upcomingWindow(new Date(now))).toEqual({
      from: day(from),
      to: day(to),
    });
  });

  it("shows WINDOW_DAYS days, both ends counted as the facade filters", () => {
    // The page says "der nächsten 7 Tage": today and the 6 days after it.
    expect(WINDOW_DAYS).toBe(7);
    const { from, to } = upcomingWindow(new Date("2026-11-30T23:30:00.000Z"));

    const daysShown = (to.getTime() - from.getTime()) / 86_400_000 + 1;
    expect(daysShown).toBe(WINDOW_DAYS);
  });

  it("starts on the day summer time begins and shows WINDOW_DAYS days", () => {
    const { from, to } = upcomingWindow(new Date("2026-03-28T23:30:00.000Z"));

    expect(from).toEqual(day("2026-03-29"));
    expect(to).toEqual(day("2026-04-04"));
  });

  it("is the window the facade gives the page", () => {
    const now = new Date("2026-11-30T23:30:00.000Z");

    expect(HandlungsbedarfFacade.upcomingWindow(now)).toEqual(
      upcomingWindow(now),
    );
  });
});
