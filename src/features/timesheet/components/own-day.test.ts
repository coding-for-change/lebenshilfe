import { describe, expect, it } from "vitest";
import { ownDay, type OwnDayEntry, type OwnWeekPlan } from "./own-day";
import type { ChildSchoolHolidayItem } from "./timesheet-shell";

// A day of the Schulbegleiter's own week (decided by the developer
// 2026-12-25): what they recorded, and the children's Stundenplan where
// nothing is recorded yet. Never "missing": the app doesn't know which part
// of the Stundenplan is theirs.

const MONDAY = "2026-12-14" as const;
const child = (id: string, firstName: string) => ({
  id,
  firstName,
  lastName: "Beispiel",
  vorviertelstunde: false,
  nachviertelstunde: false,
});
const entry = (over: Partial<OwnDayEntry> = {}): OwnDayEntry => ({
  id: "e1",
  date: new Date(`${MONDAY}T00:00:00.000Z`),
  type: "WORK",
  startTime: "08:00",
  endTime: "10:00",
  childId: "ben",
  ...over,
});
const lesson = (childId: string, startTime: string, endTime: string) => ({
  id: `${childId}-${startTime}`,
  childId,
  date: MONDAY,
  weekday: 0,
  startTime,
  endTime,
  source: "plan" as const,
});
const vertretung = (over = {}) => ({
  id: "v1",
  date: MONDAY,
  childId: "mia",
  childName: "Mia Neu",
  startTime: "11:00",
  endTime: "12:00",
  vorviertelstunde: false,
  nachviertelstunde: false,
  sbRequestId: null,
  ...over,
});
const plan = (over: Partial<OwnWeekPlan> = {}): OwnWeekPlan => ({
  assignedChildren: [child("ben", "Ben"), child("lina", "Lina")],
  events: [],
  schedules: [
    lesson("ben", "08:00", "12:00"),
    lesson("lina", "13:00", "14:00"),
  ],
  childSchoolHolidays: [],
  assignedChildIdsByDate: { [MONDAY]: ["ben", "lina"] },
  substituteOn: [],
  pendingVertretungRequests: [],
  pendingIndirectRequests: [],
  ...over,
});
const brief = (p: OwnWeekPlan, shows?: (id: string) => boolean) =>
  ownDay(MONDAY, p, shows).lines.map((l) =>
    [
      l.kind,
      l.name,
      l.time ? `${l.time.start}-${l.time.end}` : "?",
      l.vertretung ? "Vertretung" : "",
    ]
      .filter(Boolean)
      .join(" "),
  );

describe("ownDay", () => {
  it("shows the Stundenplan until something is recorded with that child then", () => {
    expect(brief(plan())).toEqual([
      "planned Ben Beispiel 08:00-12:00",
      "planned Lina Beispiel 13:00-14:00",
    ]);
    expect(brief(plan({ events: [entry()] }))).toEqual([
      "recorded Ben Beispiel 08:00-10:00",
      "planned Lina Beispiel 13:00-14:00",
    ]);
  });

  it("leaves out a child not assigned that day, and one on holiday, whose holidays it names once", () => {
    const holiday = (childId: string): ChildSchoolHolidayItem => ({
      childId,
      startDate: MONDAY,
      endDate: MONDAY,
      name: "Winterferien",
    });
    expect(
      brief(plan({ assignedChildIdsByDate: { [MONDAY]: ["lina"] } })),
    ).toEqual(["planned Lina Beispiel 13:00-14:00"]);
    const off = ownDay(
      MONDAY,
      plan({ childSchoolHolidays: [holiday("ben"), holiday("lina")] }),
    );
    expect(off.holidays).toEqual(["Winterferien"]);
    expect(off.lines).toEqual([]);
  });

  it("plans nothing on the own sick day, but keeps what was recorded", () => {
    const day = ownDay(
      MONDAY,
      plan({
        events: [
          entry(),
          entry({
            id: "sick",
            type: "SICK",
            childId: null,
            startTime: null,
            endTime: null,
          }),
        ],
        substituteOn: [vertretung()],
      }),
    );
    expect(day.sick).toBe(true);
    expect(day.lines.map((l) => l.key)).toEqual(["entry-e1"]);
  });

  it("shows a Vertretung once: planned, then as the entry recorded for it", () => {
    const only = { schedules: [], substituteOn: [vertretung()] };
    expect(brief(plan(only))).toEqual([
      "planned Mia Neu 11:00-12:00 Vertretung",
    ]);
    expect(
      brief(
        plan({
          ...only,
          events: [
            entry({ childId: "mia", startTime: "11:00", endTime: "12:00" }),
          ],
        }),
      ),
    ).toEqual(["recorded Mia Neu 11:00-12:00 Vertretung"]);
    expect(
      brief(
        plan({
          schedules: [],
          substituteOn: [vertretung({ startTime: null, endTime: null })],
        }),
      ),
    ).toEqual(["planned Mia Neu ? Vertretung"]);
  });

  it("filters by child, but always shows hours without one", () => {
    const indirect = entry({ id: "e2", type: "INDIRECT", childId: null });
    expect(
      brief(plan({ events: [entry(), indirect] }), (id) => id === "lina"),
    ).toEqual(["recorded 08:00-10:00", "planned Lina Beispiel 13:00-14:00"]);
  });
});
