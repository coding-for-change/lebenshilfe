import { describe, expect, it } from "vitest";
import { buildSchoolAssistantWeek } from "./week";
import type { SerializedSchoolAssistantWeek } from "./serialize";

// The week model of the admin's read-only calendar of one Schulbegleiter:
// what is planned with which child (worked out by the shared cover rules, see
// src/lib/assignments.test.ts), what they recorded, and why a day
// has nothing planned.

type Child = SerializedSchoolAssistantWeek["children"][number];
type Entry = SerializedSchoolAssistantWeek["entries"][number];

// The week of Monday 14 December 2026; "now" is Saturday 19 December, 10:00.
const MONDAY = "2026-12-14";
const TUESDAY = "2026-12-15";
const NOW = { todayIso: "2026-12-19", nowMin: 10 * 60 };

/** A day this Schulbegleiter is planned with the child, 08–14 by default. */
function plannedOn(
  spans: [start: string, end: string, as?: "V"][] = [["08:00", "14:00"]],
  overrides: Partial<Child["days"][number]> = {},
): Child["days"][number] {
  return {
    date: MONDAY,
    planned: spans.map(([start, end, as]) => ({
      start,
      end,
      vertretung: as === "V",
    })),
    replaced: false,
    timeUnknown: false,
    ...overrides,
  };
}

function child(overrides: Partial<Child> = {}): Child {
  return {
    id: "lena",
    name: "Lena Fischer",
    schoolName: "Grundschule Nord",
    holidays: [],
    days: [],
    reported: [],
    absenceDates: [],
    ...overrides,
  };
}

function entry(
  date: string,
  startTime: string,
  endTime: string,
  overrides: Partial<Entry> = {},
): Entry {
  return {
    id: `entry-${date}-${startTime}`,
    childId: "lena",
    date,
    startTime,
    endTime,
    signed: true,
    indirect: false,
    note: null,
    ...overrides,
  };
}

function week(
  children: Child[],
  entries: Entry[] = [],
  sickDates: string[] = [],
  now = NOW,
) {
  return buildSchoolAssistantWeek(
    { weekStart: MONDAY, children, entries, sickDates },
    now,
  );
}

/** The planned spans of a day, "Vertretung" marked with a V. */
function planned(days: ReturnType<typeof week>, weekday = 0) {
  return days[weekday].planBoxes.map(
    (b) => `${b.plan.start}-${b.plan.end}${b.vertretung ? " V" : ""}`,
  );
}

const fills = (days: ReturnType<typeof week>, weekday = 0) =>
  days[weekday].planBoxes.flatMap((b) =>
    b.fills.map((f) => `${f.kind} ${f.start}-${f.end}`),
  );

describe("buildSchoolAssistantWeek", () => {
  it("covers Monday to Sunday of the week", () => {
    const days = week([]);
    expect(days.map((d) => [d.date, d.weekday])).toEqual([
      ["2026-12-14", 0],
      ["2026-12-15", 1],
      ["2026-12-16", 2],
      ["2026-12-17", 3],
      ["2026-12-18", 4],
      ["2026-12-19", 5],
      ["2026-12-20", 6],
    ]);
  });

  describe("planned time", () => {
    it("is one box per part of the day, a Vertretung marked", () => {
      const days = week([
        child({
          days: [
            plannedOn([
              ["10:30", "12:00", "V"],
              ["08:00", "10:00"],
            ]),
          ],
        }),
      ]);
      expect(planned(days)).toEqual(["08:00-10:00", "10:30-12:00 V"]);
      expect(days[0].planBoxes[0]).toMatchObject({
        childName: "Lena Fischer",
        schoolName: "Grundschule Nord",
      });
      expect(planned(days, 1)).toEqual([]);
    });

    it("says so when no Stundenplan tells the time", () => {
      const days = week([
        child({ days: [plannedOn([], { timeUnknown: true })] }),
      ]);
      expect(planned(days)).toEqual([]);
      expect(days[0].notes).toEqual([
        { kind: "time-unknown", text: "Lena Fischer: Zeit nicht bekannt" },
      ]);
    });

    describe("when someone else reported a Vertretung", () => {
      const lena = (endTime: string) =>
        child({
          days: [plannedOn([["08:00", "12:00"]])],
          reported: [{ date: MONDAY, startTime: "08:00", endTime }],
        });
      const notes = (days: ReturnType<typeof week>) =>
        days[0].notes.map((n) => n.text);

      it("is only the time they did not cover", () => {
        const days = week([lena("10:00")]);
        expect(planned(days)).toEqual(["10:00-12:00"]);
        expect(notes(days)).toEqual([]);
      });

      it("is nothing when they covered all of it, and says so", () => {
        const days = week([lena("12:00")]);
        expect(planned(days)).toEqual([]);
        expect(notes(days)).toEqual(["Lena Fischer: vertreten"]);
      });

      it("stays where the Schulbegleiter recorded the time as well", () => {
        const days = week([lena("12:00")], [entry(MONDAY, "08:00", "12:00")]);
        expect(planned(days)).toEqual(["08:00-12:00"]);
      });
    });
  });

  describe("days with nothing planned", () => {
    it("notes a holiday of the child and tints the day when it applies to every child", () => {
      const days = week([
        child({
          days: [plannedOn()],
          holidays: [
            { name: "Weihnachtsferien", startDate: MONDAY, endDate: TUESDAY },
          ],
        }),
      ]);
      expect(planned(days)).toEqual([]);
      expect(days[0].notes).toEqual([
        { kind: "holiday", text: "Ferien · Lena Fischer" },
      ]);
      expect(days[0].tint).toBe("holiday");
    });

    it("only notes a sick child: the day is not red, even when every child is sick", () => {
      const days = week([
        child({ days: [plannedOn()], absenceDates: [MONDAY] }),
        child({
          id: "tom",
          name: "Tom Berg",
          days: [plannedOn()],
        }),
      ]);
      expect(days[0].notes).toEqual([
        { kind: "sick", text: "Lena Fischer krank" },
      ]);
      expect(days[0].tint).toBeNull();
      expect(planned(days)).toEqual(["08:00-14:00"]);

      const allSick = week([
        child({ days: [plannedOn()], absenceDates: [MONDAY] }),
      ]);
      expect(allSick[0].notes).toEqual([
        { kind: "sick", text: "Lena Fischer krank" },
      ]);
      expect(allSick[0].tint).toBeNull();
    });

    it("notes when someone else covers all of their time that day", () => {
      const days = week([child({ days: [plannedOn([], { replaced: true })] })]);
      expect(planned(days)).toEqual([]);
      expect(days[0].notes).toEqual([
        { kind: "replaced", text: "Lena Fischer: vertreten" },
      ]);
    });

    it("keeps the blocks of a sick Schulbegleiter, greyed out on a red day", () => {
      const days = week([child({ days: [plannedOn()] })], [], [MONDAY]);
      expect(days[0].notes).toEqual([{ kind: "self-sick", text: "Krank" }]);
      expect(days[0].tint).toBe("sick");
      expect(fills(days)).toEqual(["greyedOut 08:00-14:00"]);
      expect(days[1].tint).toBeNull();
    });

    it("keeps the colour of time a sick Schulbegleiter recorded", () => {
      const days = week(
        [child({ days: [plannedOn()] })],
        [entry(MONDAY, "08:00", "10:00")],
        [MONDAY],
      );
      expect(fills(days)).toEqual([
        "planEntry 08:00-10:00",
        "greyedOut 10:00-14:00",
      ]);
    });

    it("is red for a sick Schulbegleiter with nothing planned, or in the holidays", () => {
      expect(week([], [], [MONDAY])[0].tint).toBe("sick");
      const holidays = week(
        [
          child({
            days: [plannedOn()],
            holidays: [{ name: null, startDate: MONDAY, endDate: MONDAY }],
          }),
        ],
        [],
        [MONDAY],
      );
      expect(holidays[0].tint).toBe("sick");
    });
  });

  describe("entries", () => {
    const lenaMonday = child({
      days: [plannedOn([["10:00", "12:00"]])],
    });

    it("fill the planned time; the rest is missed once the day is over", () => {
      const days = week([lenaMonday], [entry(MONDAY, "10:00", "11:00")]);
      expect(fills(days)).toEqual([
        "planEntry 10:00-11:00",
        "planMissing 11:00-12:00",
      ]);
      expect(days[0].planBoxes[0].entries.map((e) => e.id)).toEqual([
        "entry-2026-12-14-10:00",
      ]);
    });

    it("leave open time of a future day striped, not missed", () => {
      const days = week([lenaMonday], [], [], {
        todayIso: "2026-12-01",
        nowMin: 0,
      });
      expect(fills(days)).toEqual(["planAssigned 10:00-12:00"]);
    });

    it("join the planned box when they run on directly (Überstunden)", () => {
      const days = week([lenaMonday], [entry(MONDAY, "10:00", "13:00")]);
      expect(days[0].planBoxes).toHaveLength(1);
      expect(days[0].planBoxes[0]).toMatchObject({
        start: "10:00",
        end: "13:00",
        plan: { start: "10:00", end: "12:00" },
      });
      expect(fills(days)).toEqual([
        "planEntry 10:00-12:00",
        "entryOnly 12:00-13:00",
      ]);
      expect(days[0].extraBoxes).toEqual([]);
    });

    it("outside any planned time are boxes of their own", () => {
      const days = week([lenaMonday], [entry(MONDAY, "14:00", "15:00")]);
      expect(
        days[0].extraBoxes.map((b) => [b.childName, b.start, b.end]),
      ).toEqual([["Lena Fischer", "14:00", "15:00"]]);
    });

    it("for a child they are not planned with are boxes of their own", () => {
      const days = week([child()], [entry(MONDAY, "08:00", "10:00")]);
      expect(planned(days)).toEqual([]);
      expect(days[0].extraBoxes.map((b) => [b.start, b.end])).toEqual([
        ["08:00", "10:00"],
      ]);
    });
  });
});

describe("indirect services", () => {
  it("fill the planned time like work, and keep their kind", () => {
    const [monday] = week(
      [child({ days: [plannedOn([["08:00", "12:00"]])] })],
      [
        entry(MONDAY, "08:00", "11:00"),
        entry(MONDAY, "11:00", "12:00", { indirect: true }),
      ],
    );

    expect(monday.planBoxes[0].fills.map((f) => f.kind)).not.toContain(
      "planMissing",
    );
    expect(monday.planBoxes[0].entries.map((e) => e.indirect)).toEqual([
      false,
      true,
    ]);
  });
});
