import { describe, expect, it } from "vitest";
import { buildSchoolAssistantWeek } from "./week";
import type { SerializedSchoolAssistantWeek } from "./serialize";

// The week model of the admin's read-only calendar of one Schulbegleiter:
// what is planned with which child (the child's Stundenplan within the
// Zuweisung, or a Vertretung they cover), what they recorded, and why a day
// has nothing planned.

type Child = SerializedSchoolAssistantWeek["children"][number];
type Entry = SerializedSchoolAssistantWeek["entries"][number];

// The week of Monday 14 December 2026; "now" is Saturday 19 December, 10:00.
const MONDAY = "2026-12-14";
const TUESDAY = "2026-12-15";
const NOW = { todayIso: "2026-12-19", nowMin: 10 * 60 };

// Zuweisung windows on Monday (resolved per date by the children feature).
const ZUWEISUNG_MO_08_14 = {
  date: MONDAY,
  startTime: "08:00",
  endTime: "14:00",
};
const ZUWEISUNG_MO_WHOLE_DAY = {
  date: MONDAY,
  startTime: "00:00",
  endTime: "23:59",
};

function child(overrides: Partial<Child> = {}): Child {
  return {
    id: "lena",
    name: "Lena Fischer",
    schoolName: "Grundschule Nord",
    holidays: [],
    scheduleDays: [],
    slots: [],
    vertretungen: [],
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
    it("is the child's Stundenplan of the date within the Zuweisung's window", () => {
      const days = week([
        child({
          slots: [{ date: MONDAY, startTime: "09:00", endTime: "12:00" }],
          scheduleDays: [
            {
              date: MONDAY,
              blocks: [
                { startTime: "08:00", endTime: "10:00" },
                { startTime: "10:30", endTime: "13:00" },
              ],
            },
          ],
        }),
      ]);
      expect(planned(days)).toEqual(["09:00-10:00", "10:30-12:00"]);
      expect(days[0].planBoxes[0]).toMatchObject({
        childName: "Lena Fischer",
        schoolName: "Grundschule Nord",
      });
    });

    it("is the whole Stundenplan for a whole-day Zuweisung", () => {
      const days = week([
        child({
          slots: [ZUWEISUNG_MO_WHOLE_DAY],
          scheduleDays: [
            {
              date: MONDAY,
              blocks: [{ startTime: "08:00", endTime: "13:00" }],
            },
          ],
        }),
      ]);
      expect(planned(days)).toEqual(["08:00-13:00"]);
    });

    describe("when someone else reported a Vertretung", () => {
      const lena = (endTime: string) =>
        child({
          slots: [{ date: MONDAY, startTime: "08:00", endTime: "12:00" }],
          scheduleDays: [
            {
              date: MONDAY,
              blocks: [{ startTime: "08:00", endTime: "12:00" }],
            },
          ],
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

    it("is nothing on a day without school, even with a Zuweisung", () => {
      const days = week([
        child({
          slots: [ZUWEISUNG_MO_08_14],
          scheduleDays: [{ date: MONDAY, blocks: [] }],
        }),
      ]);
      expect(planned(days)).toEqual([]);
      expect(fills(days)).toEqual([]);
    });

    it("falls back to the Zuweisung's window only without any Stundenplan", () => {
      expect(planned(week([child({ slots: [ZUWEISUNG_MO_08_14] })]))).toEqual([
        "08:00-14:00",
      ]);
      // The whole-day placeholder is no time at all.
      expect(
        planned(week([child({ slots: [ZUWEISUNG_MO_WHOLE_DAY] })])),
      ).toEqual([]);
    });

    it("is only on the Zuweisung's dates", () => {
      const days = week([child({ slots: [ZUWEISUNG_MO_08_14] })]);
      expect(planned(days, 1)).toEqual([]);
    });
  });

  describe("a Vertretung this Schulbegleiter covers", () => {
    const own = (startTime: string, endTime: string) => ({
      date: MONDAY,
      startTime,
      endTime,
      bySelf: true,
      replacesSelf: false,
    });

    it("plans the child's whole Stundenplan of the date, marked as Vertretung", () => {
      const days = week([
        child({
          vertretungen: [own("00:00", "23:59")],
          scheduleDays: [
            {
              date: MONDAY,
              blocks: [{ startTime: "08:00", endTime: "12:00" }],
            },
          ],
        }),
      ]);
      expect(planned(days)).toEqual(["08:00-12:00 V"]);
    });

    it("plans only its own times within the Stundenplan when it replaces one Schulbegleiter", () => {
      const days = week([
        child({
          vertretungen: [own("10:00", "12:00")],
          scheduleDays: [
            {
              date: MONDAY,
              blocks: [{ startTime: "08:00", endTime: "12:00" }],
            },
          ],
        }),
      ]);
      expect(planned(days)).toEqual(["10:00-12:00 V"]);
    });

    it("plans their own Zuweisung too when they stand in for a colleague of the child", () => {
      const days = week([
        child({
          slots: [{ date: MONDAY, startTime: "08:00", endTime: "10:00" }],
          vertretungen: [own("10:00", "12:00")],
          scheduleDays: [
            {
              date: MONDAY,
              blocks: [{ startTime: "08:00", endTime: "12:00" }],
            },
          ],
        }),
      ]);
      expect(planned(days)).toEqual(["08:00-10:00", "10:00-12:00 V"]);
    });

    it("takes the Vertretung's times only without any Stundenplan, never the whole day", () => {
      expect(
        planned(week([child({ vertretungen: [own("08:00", "13:00")] })])),
      ).toEqual(["08:00-13:00 V"]);
      expect(
        planned(week([child({ vertretungen: [own("00:00", "23:59")] })])),
      ).toEqual([]);
    });

    it("plans nothing on a day without school, whatever times it stored", () => {
      const days = week([
        child({
          vertretungen: [own("08:00", "13:00")],
          scheduleDays: [{ date: MONDAY, blocks: [] }],
        }),
      ]);
      expect(planned(days)).toEqual([]);
    });
  });

  describe("days with nothing planned", () => {
    it("notes a holiday of the child and tints the day when it applies to every child", () => {
      const days = week([
        child({
          slots: [ZUWEISUNG_MO_08_14],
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

    it("notes a sick child, and tints only when every child of the day is sick", () => {
      const days = week([
        child({ slots: [ZUWEISUNG_MO_08_14], absenceDates: [MONDAY] }),
        child({
          id: "tom",
          name: "Tom Berg",
          slots: [ZUWEISUNG_MO_08_14],
        }),
      ]);
      expect(days[0].notes).toEqual([
        { kind: "sick", text: "Lena Fischer krank" },
      ]);
      expect(days[0].tint).toBeNull();
      expect(planned(days)).toEqual(["08:00-14:00"]);

      const allSick = week([
        child({ slots: [ZUWEISUNG_MO_08_14], absenceDates: [MONDAY] }),
      ]);
      expect(allSick[0].tint).toBe("sick");
    });

    it("keeps the Zuweisung when someone else's Vertretung replaces a colleague", () => {
      const days = week([
        child({
          slots: [ZUWEISUNG_MO_08_14],
          vertretungen: [
            {
              date: MONDAY,
              startTime: "08:00",
              endTime: "14:00",
              bySelf: false,
              replacesSelf: false,
            },
          ],
        }),
      ]);
      expect(planned(days)).toEqual(["08:00-14:00"]);
      expect(days[0].notes).toEqual([]);
    });

    it("notes when someone else covers the child that day", () => {
      const days = week([
        child({
          slots: [ZUWEISUNG_MO_08_14],
          vertretungen: [
            {
              date: MONDAY,
              startTime: "08:00",
              endTime: "14:00",
              bySelf: false,
              replacesSelf: true,
            },
          ],
        }),
      ]);
      expect(planned(days)).toEqual([]);
      expect(days[0].notes).toEqual([
        { kind: "replaced", text: "Lena Fischer: vertreten" },
      ]);
    });

    it("keeps the blocks of a sick Schulbegleiter, without Zuweisung", () => {
      const days = week([child({ slots: [ZUWEISUNG_MO_08_14] })], [], [MONDAY]);
      expect(days[0].notes).toEqual([{ kind: "self-sick", text: "Krank" }]);
      expect(fills(days)).toEqual(["planUnassigned 08:00-14:00"]);
    });
  });

  describe("entries", () => {
    const lenaMonday = child({
      slots: [ZUWEISUNG_MO_08_14],
      scheduleDays: [
        { date: MONDAY, blocks: [{ startTime: "10:00", endTime: "12:00" }] },
      ],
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

    it("for a child on a day without school are boxes of their own", () => {
      const days = week(
        [child({ scheduleDays: [{ date: MONDAY, blocks: [] }] })],
        [entry(MONDAY, "08:00", "10:00")],
      );
      expect(planned(days)).toEqual([]);
      expect(days[0].extraBoxes.map((b) => [b.start, b.end])).toEqual([
        ["08:00", "10:00"],
      ]);
    });
  });
});
