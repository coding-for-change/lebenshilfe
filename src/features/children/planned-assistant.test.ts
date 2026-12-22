import { describe, expect, it } from "vitest";
import { describeInEachTimeZone } from "../../../tests/time-zone";
import { plannedSchoolAssistant, type ChildPlan } from "./planned-assistant";

// Decided 2026-12-22: an admin's new entry for a child starts with the
// Schulbegleiter the child's plan names for the entry's day. Weekdays as
// ChildAssignment stores them: Monday = 0 … Sunday = 6.
const MONDAY = 0;
const TUESDAY = 1;
const WEDNESDAY = 2;

// Monday 2 November 2026, and the days after it.
const MON = "2026-11-02";
const TUE = "2026-11-03";
const WED = "2026-11-04";
const SAT = "2026-11-07";

const ANNA = { id: "profile-anna", name: "Anna Beispiel" };
const BEN = { id: "profile-ben", name: "Ben Muster" };
const CEM = { id: "profile-cem", name: "Cem Probe" };
const OFFERED = [ANNA, BEN, CEM];

function assignment(profileId: string, weekday: number) {
  return { profileId, weekday };
}

function vertretung(substituteProfileId: string, date: string) {
  return { substituteProfileId, date };
}

function plan(overrides: Partial<ChildPlan>): ChildPlan {
  return { assignments: [], vertretungen: [], ...overrides };
}

// Anna on Monday and Tuesday, Ben on Wednesday.
const WEEK = plan({
  assignments: [
    assignment(ANNA.id, MONDAY),
    assignment(ANNA.id, TUESDAY),
    assignment(BEN.id, WEDNESDAY),
  ],
});

describe("plannedSchoolAssistant", () => {
  describe("1. a Vertretung on the day", () => {
    it("names its substitute instead of the Zuweisung of that weekday", () => {
      const child = { ...WEEK, vertretungen: [vertretung(CEM.id, MON)] };

      expect(plannedSchoolAssistant(child, MON, OFFERED)).toBe(CEM.id);
      // Only on its own date: the Monday after is Anna's again.
      expect(plannedSchoolAssistant(child, "2026-11-09", OFFERED)).toBe(
        ANNA.id,
      );
    });

    it("names the substitute of a Vertretung with several blocks", () => {
      const child = {
        ...WEEK,
        vertretungen: [vertretung(CEM.id, MON), vertretung(CEM.id, MON)],
      };

      expect(plannedSchoolAssistant(child, MON, OFFERED)).toBe(CEM.id);
    });

    it("names it also on a day without a Zuweisung", () => {
      const child = { ...WEEK, vertretungen: [vertretung(CEM.id, SAT)] };

      expect(plannedSchoolAssistant(child, SAT, OFFERED)).toBe(CEM.id);
    });
  });

  describe("2. the Zuweisung of the day's weekday", () => {
    it("names the person assigned on that weekday", () => {
      expect(plannedSchoolAssistant(WEEK, MON, OFFERED)).toBe(ANNA.id);
      expect(plannedSchoolAssistant(WEEK, TUE, OFFERED)).toBe(ANNA.id);
      expect(plannedSchoolAssistant(WEEK, WED, OFFERED)).toBe(BEN.id);
    });

    it("names the person of a day with a morning and an afternoon block", () => {
      const child = plan({
        assignments: [
          assignment(BEN.id, MONDAY),
          assignment(BEN.id, MONDAY),
          assignment(ANNA.id, TUESDAY),
        ],
      });

      expect(plannedSchoolAssistant(child, MON, OFFERED)).toBe(BEN.id);
    });
  });

  describe("3. several people that day: nobody", () => {
    it("names nobody when two people share the weekday", () => {
      const child = plan({
        assignments: [assignment(ANNA.id, MONDAY), assignment(BEN.id, MONDAY)],
      });

      expect(plannedSchoolAssistant(child, MON, OFFERED)).toBeNull();
    });

    it("names nobody when two substitutes cover the day, and no Zuweisung instead", () => {
      const child = {
        ...WEEK,
        vertretungen: [vertretung(BEN.id, MON), vertretung(CEM.id, MON)],
      };

      expect(plannedSchoolAssistant(child, MON, OFFERED)).toBeNull();
    });

    it("does not fall back to the child's only person: the day has a plan", () => {
      // Anna and Ben on Monday; Anna is the only one on the other days.
      const child = plan({
        assignments: [
          assignment(ANNA.id, MONDAY),
          assignment(BEN.id, MONDAY),
          assignment(ANNA.id, TUESDAY),
        ],
      });

      expect(plannedSchoolAssistant(child, MON, OFFERED)).toBeNull();
    });
  });

  describe("4. no date, or nobody planned that day", () => {
    const ONLY_ANNA = plan({
      assignments: [assignment(ANNA.id, MONDAY), assignment(ANNA.id, TUESDAY)],
    });

    it.each([
      ["no date", ""],
      ["a date not typed in full", "2026-11"],
      ["a day that doesn't exist", "2026-02-30"],
      ["a day before 1900", "1899-12-31"],
    ])("names the child's only Schulbegleiter for %s", (_, date) => {
      expect(plannedSchoolAssistant(ONLY_ANNA, date, OFFERED)).toBe(ANNA.id);
    });

    it("names the child's only Schulbegleiter on a day nobody is planned", () => {
      expect(plannedSchoolAssistant(ONLY_ANNA, SAT, OFFERED)).toBe(ANNA.id);
      expect(plannedSchoolAssistant(ONLY_ANNA, WED, OFFERED)).toBe(ANNA.id);
    });

    it("names nobody when the child has several Schulbegleiter", () => {
      expect(plannedSchoolAssistant(WEEK, "", OFFERED)).toBeNull();
      expect(plannedSchoolAssistant(WEEK, SAT, OFFERED)).toBeNull();
    });

    it("names nobody for a child without Zuweisungen", () => {
      expect(plannedSchoolAssistant(plan({}), "", OFFERED)).toBeNull();
      expect(plannedSchoolAssistant(plan({}), MON, OFFERED)).toBeNull();
    });

    it("counts only Zuweisungen, not a substitute on another day", () => {
      const child = {
        ...ONLY_ANNA,
        vertretungen: [vertretung(CEM.id, MON)],
      };

      expect(plannedSchoolAssistant(child, SAT, OFFERED)).toBe(ANNA.id);
    });
  });

  describe("6. only a person the admin may pick", () => {
    it("names nobody whose invitation is open, and nobody instead", () => {
      const pending = { ...CEM, invitationOpen: true };
      const child = { ...WEEK, vertretungen: [vertretung(CEM.id, MON)] };

      expect(plannedSchoolAssistant(child, MON, [ANNA, pending])).toBeNull();
    });

    it("names nobody the list doesn't offer", () => {
      expect(plannedSchoolAssistant(WEEK, MON, [BEN, CEM])).toBeNull();
      expect(plannedSchoolAssistant(WEEK, MON, [])).toBeNull();
    });

    it("names a person whose invitation is accepted", () => {
      const accepted = { ...ANNA, invitationOpen: false };

      expect(plannedSchoolAssistant(WEEK, MON, [accepted])).toBe(ANNA.id);
    });
  });
});

// The weekday is the calendar date's, whatever the device's time zone: a
// device behind UTC that reads the local day would take Monday for Sunday.
describeInEachTimeZone("plannedSchoolAssistant: the weekday of a date", () => {
  // One person for each weekday, Monday (0) to Sunday (6).
  const DAYS = Array.from({ length: 7 }, (_, weekday) => ({
    id: `profile-${weekday}`,
    name: `Person ${weekday}`,
  }));
  const EVERY_DAY = plan({
    assignments: DAYS.map((d, weekday) => assignment(d.id, weekday)),
  });

  it.each([
    ["Monday 2 November 2026", "2026-11-02", 0],
    ["Sunday 1 November 2026, the day before", "2026-11-01", 6],
    ["Thursday 31 December 2026, the last day of the year", "2026-12-31", 3],
    ["Friday 1 January 2027", "2027-01-01", 4],
    ["Sunday 29 March 2026, when summer time starts", "2026-03-29", 6],
    ["Monday 30 March 2026, after summer time started", "2026-03-30", 0],
    ["Sunday 25 October 2026, when summer time ends", "2026-10-25", 6],
    ["Monday 26 October 2026, after summer time ended", "2026-10-26", 0],
    ["Monday 1 January 1900", "1900-01-01", 0],
  ])("%s", (_, date, weekday) => {
    expect(plannedSchoolAssistant(EVERY_DAY, date, DAYS)).toBe(
      DAYS[weekday].id,
    );
  });
});
