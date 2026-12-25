import { describe, expect, it, vi } from "vitest";
import { addDays, parseIsoDate } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import { describeInEachTimeZone } from "../../../tests/time-zone";
import {
  currentWeekStart,
  dayMonthLabel,
  dayOfMonthLabel,
  germanWeekRangeLabel,
  weekTitle,
  weekIsoDates,
} from "./week-utils";

// The admin week calendar (#398) works with German calendar dates: the same
// columns, labels and saved dates on every device, whatever its time zone.
// Before the fix it kept the week as local midnight and moved it by 7 × 24
// hours, so in German time the week after the end of summer time started on
// a Sunday (header "25.10. – 31.10.") and a click on "Mo" saved the Sunday.

const MONDAY_TO_SUNDAY = [1, 2, 3, 4, 5, 6, 0];

describeInEachTimeZone("week calendar dates", () => {
  describe("currentWeekStart: the week of today's date in Berlin", () => {
    it.each([
      [
        "Wed 21 Oct 2026, 10:00 in Berlin",
        "2026-10-19",
        "2026-10-21T08:00:00Z",
      ],
      // In Tokyo it is already Monday 26 Oct, 00:30.
      [
        "Sun 25 Oct 2026, 16:30 in Berlin (summer time has ended)",
        "2026-10-19",
        "2026-10-25T15:30:00Z",
      ],
      // UTC and New York still have Sunday.
      [
        "Mon 26 Oct 2026, 00:30 in Berlin",
        "2026-10-26",
        "2026-10-25T23:30:00Z",
      ],
      [
        "Sun 28 Mar 2027, 23:59 in Berlin (summer time has started)",
        "2027-03-22",
        "2027-03-28T21:59:00Z",
      ],
      [
        "Mon 29 Mar 2027, 00:00 in Berlin",
        "2027-03-29",
        "2027-03-28T22:00:00Z",
      ],
      [
        "Thu 31 Dec 2026, 23:30 in Berlin",
        "2026-12-28",
        "2026-12-31T22:30:00Z",
      ],
    ])("%s is in the week of Monday %s", (_, monday, now) => {
      const weekStart = currentWeekStart(new Date(now));
      expect(formatIsoDateUtc(weekStart)).toBe(monday);
      // A calendar date: UTC midnight.
      expect(weekStart.toISOString()).toBe(`${monday}T00:00:00.000Z`);
    });

    it("uses the current time by default", () => {
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-10-25T23:30:00Z"),
      });
      try {
        expect(formatIsoDateUtc(currentWeekStart())).toBe("2026-10-26");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('"Nächste Woche" from the week of 19 Oct 2026 shows 26 Oct to 1 Nov (summer time ends on 25 Oct)', () => {
    const week = addDays(currentWeekStart(new Date("2026-10-21T08:00:00Z")), 7);

    expect(weekIsoDates(week)).toEqual([
      "2026-10-26", // Mo
      "2026-10-27",
      "2026-10-28",
      "2026-10-29",
      "2026-10-30",
      "2026-10-31",
      "2026-11-01", // So
    ]);
    expect(germanWeekRangeLabel(week)).toBe("26.10. – 01.11.");
  });

  it('"Vorherige Woche" from the week of 29 Mar 2027 shows 22 to 28 Mar (summer time starts on 28 Mar)', () => {
    const week = addDays(
      currentWeekStart(new Date("2027-03-31T08:00:00Z")),
      -7,
    );

    expect(weekIsoDates(week)).toEqual([
      "2027-03-22", // Mo
      "2027-03-23",
      "2027-03-24",
      "2027-03-25",
      "2027-03-26",
      "2027-03-27",
      "2027-03-28", // So
    ]);
    expect(germanWeekRangeLabel(week)).toBe("22.03. – 28.03.");
  });

  it("keeps every week Monday to Sunday over a year of navigating forward and back", () => {
    const start = parseIsoDate("2026-10-05");
    let week = start;
    const seen: string[] = [];
    for (let i = 0; i < 60; i++) {
      const dates = weekIsoDates(week);
      expect(dates.map((d) => parseIsoDate(d).getUTCDay())).toEqual(
        MONDAY_TO_SUNDAY,
      );
      // Consecutive days, and each week follows the last one.
      for (let wd = 1; wd < 7; wd++) {
        expect(dates[wd]).toBe(formatIsoDateUtc(addDays(week, wd)));
      }
      if (seen.length > 0) {
        expect(dates[0]).toBe(
          formatIsoDateUtc(addDays(parseIsoDate(seen.at(-1)!), 7)),
        );
      }
      seen.push(dates[0]);
      week = addDays(week, 7);
    }
    // Back again, through both changes of summer time.
    for (let i = 59; i >= 0; i--) {
      week = addDays(week, -7);
      expect(weekIsoDates(week)[0]).toBe(seen[i]);
    }
    expect(week).toEqual(start);
  });

  describe("labels", () => {
    it("formats the week range across months and years", () => {
      expect(weekTitle(parseIsoDate("2026-12-21"))).toBe(
        "21.–27. Dezember 2026",
      );
      expect(weekTitle(parseIsoDate("2026-10-26"))).toBe(
        "26. Oktober – 1. November 2026",
      );
      expect(weekTitle(parseIsoDate("2026-12-28"))).toBe(
        "28. Dezember 2026 – 3. Januar 2027",
      );
      expect(germanWeekRangeLabel(parseIsoDate("2026-10-26"))).toBe(
        "26.10. – 01.11.",
      );
      expect(germanWeekRangeLabel(parseIsoDate("2027-03-22"))).toBe(
        "22.03. – 28.03.",
      );
      expect(germanWeekRangeLabel(parseIsoDate("2026-12-28"))).toBe(
        "28.12. – 03.01.",
      );
    });

    it("formats a day's date", () => {
      expect(dayOfMonthLabel("2026-11-01")).toBe("01");
      expect(dayOfMonthLabel("2026-10-26")).toBe("26");
      expect(dayMonthLabel("2026-10-26")).toBe("26.10.");
      expect(dayMonthLabel("2027-03-28")).toBe("28.03.");
    });
  });
});
