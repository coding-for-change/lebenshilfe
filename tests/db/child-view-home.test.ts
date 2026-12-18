import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import LandingPage from "@/app/page";
import { ChildrenFacade } from "@/features/children/facade";
import { TimesheetFacade } from "@/features/timesheet/facade";
import type { SchoolAssistantApp } from "@/features/timesheet/components/timesheet-shell";
import { getAssignedChildrenForUser } from "@/use-cases/get-assigned-children";
import { actAs, type TestUser } from "../session";
import {
  asText,
  assign,
  createAbsence,
  createChild,
  createEntry,
  createHolidayPlan,
  createSchedule,
  createSchool,
  createSchoolAssistant,
  createVertretung,
  dateOnly,
  describeDb,
  resetDatabase,
} from "./helpers";

// What the Schulbegleiter's home page (/) loads: their children (regular and
// substitute-only), the children's sick days, Vertretungen and Stundenplan,
// and their own entries. A Schulbegleiter sees only the children in their
// care, and of those only the name and the ±15 flags; a substitute sees no
// Stundenplan and no reason for a sick day.

// The page hands its data to client components. Only the props matter here,
// so the components the page reaches through the feature index files are
// stubs: the test checks what is passed, and the UI modules stay unloaded
// (importing them would count as coverage without testing them).
vi.mock("@/features/timesheet/components/timesheet-shell", () => ({
  SchoolAssistantApp: () => null,
}));
vi.mock("@/features/children/components/children-table", () => ({
  ChildrenTable: () => null,
}));
vi.mock(
  "@/features/school-assistants/components/school-assistants-table",
  () => ({
    SchoolAssistantsTable: () => null,
  }),
);

const BESCHEID = "Bescheid mit Diagnose";
const BEMERKUNG = "Bemerkung zur Förderung";

/** The ids of a list, in its order. */
const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

describeDb("the Schulbegleiter's home page", () => {
  let sb: TestUser;
  let sbProfileId: string;
  let other: TestUser;
  let otherProfileId: string;
  // The caller's child on Mondays, with sensitive fields filled in.
  let child: Awaited<ReturnType<typeof createChild>>;
  // Another Schulbegleiter's child on Mondays.
  let otherChild: Awaited<ReturnType<typeof createChild>>;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    ({
      user: sb,
      profile: { id: sbProfileId },
    } = await createSchoolAssistant());
    ({
      user: other,
      profile: { id: otherProfileId },
    } = await createSchoolAssistant());
    child = await createChild({
      firstName: "Ben",
      lastName: "Beispiel",
      bescheid: BESCHEID,
      bemerkung: BEMERKUNG,
      schweigepflichtsentbindung: true,
      approvedDirectHours: 20,
      vorviertelstunde: true,
    });
    await assign(child.id, sbProfileId, 0);
    otherChild = await createChild({
      firstName: "Lena",
      lastName: "Muster",
      bescheid: BESCHEID,
      bemerkung: BEMERKUNG,
      nachviertelstunde: true,
    });
    await assign(otherChild.id, otherProfileId, 0);
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  describe("getAssignedChildrenForUser", () => {
    it("adds substitute-only children with their dates, and only names and ±15 flags", async () => {
      // otherChild only through two Vertretungen, one with two blocks; the
      // caller's own child also has a Vertretung and stays a regular child.
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-04",
        startTime: "08:00",
        endTime: "10:00",
      });
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-04",
        startTime: "10:30",
        endTime: "12:00",
      });
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-11",
      });
      await createVertretung(child.id, sbProfileId, { date: "2026-11-05" });

      const result = await getAssignedChildrenForUser(
        sb.id,
        dateOnly("2026-11-01"),
        dateOnly("2026-12-01"),
      );

      expect(result.children).toEqual([
        {
          id: child.id,
          firstName: "Ben",
          lastName: "Beispiel",
          vorviertelstunde: true,
          nachviertelstunde: false,
        },
        {
          id: otherChild.id,
          firstName: "Lena",
          lastName: "Muster",
          vorviertelstunde: false,
          nachviertelstunde: true,
        },
      ]);
      expect(result.substituteOnlyDays).toEqual(
        new Map([[otherChild.id, new Set(["2026-11-04", "2026-11-11"])]]),
      );
      expect(result.vertretungen).toHaveLength(4);
      expect(asText(result)).not.toMatch(/Bescheid|Bemerkung/);
    });

    it("takes Vertretungen in [from, to) and leaves out other people's", async () => {
      const unrelated = await createChild({ firstName: "Max" });
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-10-26",
      });
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-02",
      });
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-09",
      });
      // Someone else covers a child the caller has nothing to do with.
      await createVertretung(unrelated.id, otherProfileId, {
        date: "2026-11-03",
      });

      const result = await getAssignedChildrenForUser(
        sb.id,
        dateOnly("2026-11-02"),
        dateOnly("2026-11-09"),
      );

      expect(ids(result.children)).toEqual([child.id, otherChild.id]);
      expect(result.substituteOnlyDays).toEqual(
        new Map([[otherChild.id, new Set(["2026-11-02"])]]),
      );
      expect(result.vertretungen.map((v) => v.date)).toEqual([
        dateOnly("2026-11-02"),
      ]);
    });
  });

  describe("ChildrenFacade readers", () => {
    it("lists the sick days of the given children within the range, by date", async () => {
      const late = await createAbsence(child.id, { date: "2026-11-20" });
      const early = await createAbsence(child.id, { date: "2026-11-02" });
      await createAbsence(child.id, { date: "2026-10-30" });
      await createAbsence(child.id, { date: "2026-12-05" });
      await createAbsence(otherChild.id, { date: "2026-11-03" });

      const absences = await ChildrenFacade.listAbsencesForChildrenInRange(
        [child.id],
        dateOnly("2026-11-01"),
        dateOnly("2026-12-01"),
      );

      expect(ids(absences)).toEqual([early.id, late.id]);
      expect(
        await ChildrenFacade.listAbsencesForChildrenInRange(
          [],
          dateOnly("2026-11-01"),
          dateOnly("2026-12-01"),
        ),
      ).toEqual([]);
    });

    it("lists only the caller's own Vertretungen, by date, with the child's name and ±15 flags", async () => {
      const later = await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-10",
      });
      const earlier = await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-03",
      });
      await createVertretung(child.id, otherProfileId, { date: "2026-11-04" });

      const vertretungen =
        await ChildrenFacade.listVertretungenForUserAsSubstitute(
          sb.id,
          dateOnly("2026-11-01"),
          dateOnly("2026-12-01"),
        );

      expect(ids(vertretungen)).toEqual([earlier.id, later.id]);
      expect(vertretungen[0].child).toEqual({
        id: otherChild.id,
        firstName: "Lena",
        lastName: "Muster",
        vorviertelstunde: false,
        nachviertelstunde: true,
      });
      expect(asText(vertretungen)).not.toMatch(/Bescheid|Bemerkung/);
    });
  });

  describe("TimesheetFacade loaders", () => {
    it("returns the caller's live entries in [start, end), by date and time, with the child's name only", async () => {
      const second = await createEntry({
        userId: sb.id,
        childId: child.id,
        date: "2026-11-02",
        startTime: "10:00",
        endTime: "12:00",
      });
      const first = await createEntry({
        userId: sb.id,
        childId: child.id,
        date: "2026-11-02",
        startTime: "07:30",
        endTime: "09:00",
      });
      const last = await createEntry({ userId: sb.id, date: "2026-11-30" });
      await createEntry({ userId: sb.id, date: "2026-11-03", deleted: true });
      await createEntry({ userId: sb.id, date: "2026-10-31" });
      await createEntry({ userId: sb.id, date: "2026-12-01" });
      await createEntry({ userId: other.id, date: "2026-11-02" });

      const events = await TimesheetFacade.getEventsInRange(
        sb.id,
        dateOnly("2026-11-01"),
        dateOnly("2026-12-01"),
      );

      expect(ids(events)).toEqual([first.id, second.id, last.id]);
      expect(events[0].child).toEqual({
        id: child.id,
        firstName: "Ben",
        lastName: "Beispiel",
      });
      expect(events[2].child).toBeNull();
    });

    it("maps assignments to weekday keys, Monday to mon and Sunday to sun, once per day", async () => {
      const sundayChild = await createChild({ firstName: "Sara" });
      await assign(child.id, sbProfileId, 0); // a second Monday block
      await assign(child.id, sbProfileId, 2);
      await assign(sundayChild.id, sbProfileId, 6);
      await assign(sundayChild.id, sbProfileId, 7); // no such weekday

      expect(await TimesheetFacade.getAssignmentsByWeekday(sb.id)).toEqual({
        mon: [child.id],
        tue: [],
        wed: [child.id],
        thu: [],
        fri: [],
        sat: [],
        sun: [sundayChild.id],
      });
    });

    it("lists each assigned child once, by first name, without other people's children", async () => {
      const anna = await createChild({ firstName: "Anna" });
      await assign(child.id, sbProfileId, 1);
      await assign(child.id, sbProfileId, 2);
      await assign(anna.id, sbProfileId, 3);

      const children = await TimesheetFacade.listAssignedChildren(sb.id);

      expect(ids(children)).toEqual([anna.id, child.id]);
    });

    it("returns the Stundenplan of the given children only, by weekday and start time", async () => {
      const tuesday = await createSchedule(child.id, {
        weekday: 1,
        startTime: "13:00",
        endTime: "15:00",
      });
      const mondayLate = await createSchedule(child.id, {
        startTime: "10:00",
        endTime: "12:00",
      });
      const mondayEarly = await createSchedule(child.id, {
        startTime: "08:00",
        endTime: "09:30",
      });
      await createSchedule(otherChild.id);

      expect(
        ids(await TimesheetFacade.getSchedulesForChildren([child.id])),
      ).toEqual([mondayEarly.id, mondayLate.id, tuesday.id]);
      expect(await TimesheetFacade.getSchedulesForChildren([])).toEqual([]);
    });
  });

  describe("the page", () => {
    type View = ComponentProps<typeof SchoolAssistantApp>;
    let stranger: Awaited<ReturnType<typeof createChild>>;

    beforeEach(async () => {
      // The page loads six months back and two ahead of "today".
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-14T10:00:00.000Z"));

      // The caller covers otherChild on one Wednesday.
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-04",
      });
      // A child the caller has nothing to do with.
      stranger = await createChild({
        firstName: "Tom",
        lastName: "Fremdling",
        bescheid: BESCHEID,
        bemerkung: BEMERKUNG,
      });
      await assign(stranger.id, otherProfileId, 0);
      await createAbsence(stranger.id, { date: "2026-11-02", note: "x" });

      // School holidays: the regular child's school is closed in autumn;
      // the substitute child's holiday does not touch the Vertretung date.
      const autumn = await createHolidayPlan({
        holidays: [
          {
            name: "Herbstferien",
            startDate: "2026-10-19",
            endDate: "2026-10-30",
          },
        ],
      });
      const winter = await createHolidayPlan({
        holidays: [
          {
            name: "Winterferien",
            startDate: "2026-12-21",
            endDate: "2027-01-01",
          },
        ],
      });
      const childSchool = await createSchool({ holidayPlanId: autumn.id });
      const otherSchool = await createSchool({ holidayPlanId: winter.id });
      await prisma.child.update({
        where: { id: child.id },
        data: { schoolId: childSchool.id },
      });
      await prisma.child.update({
        where: { id: otherChild.id },
        data: { schoolId: otherSchool.id },
      });
    });

    it("passes the client only names, ±15 flags, and sick-day reasons for the regular team", async () => {
      const regularSick = await createAbsence(child.id, {
        date: "2026-11-02",
        note: "Grund für das eigene Kind",
      });
      const substituteSick = await createAbsence(otherChild.id, {
        date: "2026-11-04",
        note: "Grund nur für das Stammteam",
      });
      // The substitute child's sick day outside the Vertretung is not shown.
      await createAbsence(otherChild.id, { date: "2026-11-05" });
      // A substitute gets no Stundenplan for the child they cover.
      const ownPlan = await createSchedule(child.id);
      await createSchedule(otherChild.id, { weekday: 2 });
      actAs(sb);

      const view = (await LandingPage()).props as View;

      expect(view.assignedChildren).toEqual([
        {
          id: child.id,
          firstName: "Ben",
          lastName: "Beispiel",
          vorviertelstunde: true,
          nachviertelstunde: false,
        },
        {
          id: otherChild.id,
          firstName: "Lena",
          lastName: "Muster",
          vorviertelstunde: false,
          nachviertelstunde: true,
        },
      ]);
      expect(view.childAbsences).toEqual([
        {
          id: regularSick.id,
          childId: child.id,
          date: "2026-11-02",
          note: "Grund für das eigene Kind",
          createdByUserId: null,
        },
        {
          id: substituteSick.id,
          childId: otherChild.id,
          date: "2026-11-04",
          note: null,
          createdByUserId: null,
        },
      ]);
      expect(view.childSchoolHolidays).toEqual([
        {
          childId: child.id,
          name: "Herbstferien",
          startDate: "2026-10-19",
          endDate: "2026-10-30",
        },
      ]);
      expect(ids(view.schedules)).toEqual([ownPlan.id]);

      const text = asText(view);
      for (const hidden of [
        "Bescheid",
        "Bemerkung",
        "Stammteam",
        "Winterferien",
        stranger.id,
        "Fremdling",
      ]) {
        expect(text).not.toContain(hidden);
      }
    });

    // Known bug C11: the home page reads the full record of every child on the server, not only the children in the caller's care. Remove .fails when fixed.
    it.fails(
      "reads no record of a child outside the caller's care",
      async () => {
        const list = vi.spyOn(ChildrenFacade, "list");
        try {
          actAs(sb);

          await LandingPage();

          const loaded = (
            await Promise.all(list.mock.results.map((call) => call.value))
          ).flat();
          expect(ids(loaded)).not.toContain(stranger.id);
        } finally {
          list.mockRestore();
        }
      },
    );
  });
});
