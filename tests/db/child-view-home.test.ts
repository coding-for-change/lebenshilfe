import type { ComponentProps } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { prisma } from "@/lib/prisma";
import { Prisma, Role } from "@/generated/prisma";
import LandingPage from "@/app/page";
import { ChildrenFacade } from "@/features/children/facade";
import { TimesheetFacade } from "@/features/timesheet/facade";
import type { SchoolAssistantApp } from "@/features/timesheet/components/timesheet-shell";
import { actAs, type TestUser } from "../session";
import {
  asText,
  assign,
  createAbsence,
  createChild,
  createEntry,
  createHolidayPlan,
  createSchedule,
  signedEntry,
  createSchool,
  createSchoolAssistant,
  createUser,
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

const READS = [
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
] as const;

/** Raw SQL, which bypasses the model reads. */
const RAW_READS = ["$queryRaw", "$queryRawUnsafe"] as const;

type Client = Record<string, Record<string, (...args: unknown[]) => unknown>>;

/**
 * Spies on every read of the Prisma client, so a test sees what was read from
 * the database, whichever loader asked for it: every read of every model, raw
 * SQL ($queryRaw, $queryRawUnsafe), and both inside a transaction. The client
 * an interactive $transaction hands its callback is spied on the same way; a
 * batch $transaction runs queries made with the spied client, and its result
 * is recorded too.
 */
function spyOnDatabaseReads() {
  const spies: MockInstance[] = [];
  const spyOnClient = (client: Client) => {
    for (const model of Object.values(Prisma.ModelName)) {
      const delegate = client[model[0].toLowerCase() + model.slice(1)];
      for (const read of READS) spies.push(vi.spyOn(delegate, read));
    }
    const raw = client as unknown as Record<
      (typeof RAW_READS)[number],
      (...args: unknown[]) => unknown
    >;
    for (const read of RAW_READS) spies.push(vi.spyOn(raw, read));
  };
  spyOnClient(prisma as unknown as Client);
  const transaction = prisma.$transaction.bind(prisma) as (
    ...args: unknown[]
  ) => unknown;
  spies.push(
    vi.spyOn(prisma, "$transaction").mockImplementation(((
      first: unknown,
      ...rest: unknown[]
    ) =>
      transaction(
        typeof first === "function"
          ? (tx: Client) => {
              spyOnClient(tx);
              return (first as (tx: Client) => unknown)(tx);
            }
          : first,
        ...rest,
      )) as never),
  );
  return {
    /** What every spied read returned. */
    results: () =>
      Promise.all(
        spies.flatMap((spy) => spy.mock.results.map((call) => call.value)),
      ),
    restore: () => spies.forEach((spy) => spy.mockRestore()),
  };
}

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

  describe("ChildrenFacade.getAssignedChildrenForUser", () => {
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

      const result = await ChildrenFacade.getAssignedChildrenForUser(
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
      expect(result.limitedDays).toEqual(
        new Map([[otherChild.id, new Set(["2026-11-04", "2026-11-11"])]]),
      );
      expect(result.vertretungen).toHaveLength(4);
      expect(asText(result)).not.toMatch(/Bescheid|Bemerkung/);
    });

    it("leaves out a Vertretung that has nothing left to cover, and keeps one that has", async () => {
      // Lena has lessons on Mondays 08:00–10:00 only, so her Schulbegleiter
      // works 08:00–10:00 of their 08:00–12:00. The Vertretung on 2 Nov
      // covers 10:00–12:00: nothing of that time is left, for example after
      // the Stundenplan was shortened. The one on 9 Nov covers 08:00–10:00.
      await createSchedule(otherChild.id, {
        weekday: 0,
        startTime: "08:00",
        endTime: "10:00",
      });
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-02",
        replacedProfileId: otherProfileId,
        startTime: "10:00",
        endTime: "12:00",
      });
      const kept = await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-09",
        replacedProfileId: otherProfileId,
        startTime: "08:00",
        endTime: "10:00",
      });

      const result = await ChildrenFacade.getAssignedChildrenForUser(
        sb.id,
        dateOnly("2026-11-01"),
        dateOnly("2026-12-01"),
      );

      expect(ids(result.vertretungen)).toEqual([kept.id]);
      expect(result.vertretungen[0].spans).toEqual([
        { start: "08:00", end: "10:00" },
      ]);
      expect(result.limitedDays).toEqual(
        new Map([[otherChild.id, new Set(["2026-11-09"])]]),
      );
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

      const result = await ChildrenFacade.getAssignedChildrenForUser(
        sb.id,
        dateOnly("2026-11-02"),
        dateOnly("2026-11-09"),
      );

      expect(ids(result.children)).toEqual([child.id, otherChild.id]);
      expect(result.limitedDays).toEqual(
        new Map([[otherChild.id, new Set(["2026-11-02"])]]),
      );
      expect(result.vertretungen.map((v) => v.date)).toEqual([
        dateOnly("2026-11-02"),
      ]);
    });
  });

  describe("ChildrenFacade readers", () => {
    // Open question: this reader includes its end date ([from, to]), while
    // the entry and Vertretung readers exclude theirs ([from, to)). On the
    // home page that adds the sick days of the first day after the window.
    // Pinned as it is today.
    it("lists the sick days of the given children in [from, to], end date included, by date", async () => {
      const middle = await createAbsence(child.id, { date: "2026-11-20" });
      const onFrom = await createAbsence(child.id, { date: "2026-11-01" });
      const lastBeforeTo = await createAbsence(child.id, {
        date: "2026-11-30",
      });
      const onTo = await createAbsence(child.id, { date: "2026-12-01" });
      await createAbsence(child.id, { date: "2026-10-31" });
      await createAbsence(child.id, { date: "2026-12-02" });
      await createAbsence(otherChild.id, { date: "2026-11-03" });

      const absences = await ChildrenFacade.listAbsencesForChildrenInRange(
        [child.id],
        dateOnly("2026-11-01"),
        dateOnly("2026-12-01"),
      );

      expect(ids(absences)).toEqual([
        onFrom.id,
        middle.id,
        lastBeforeTo.id,
        onTo.id,
      ]);
      expect(
        await ChildrenFacade.listAbsencesForChildrenInRange(
          [],
          dateOnly("2026-11-01"),
          dateOnly("2026-12-01"),
        ),
      ).toEqual([]);
    });

    it("lists only the caller's own Vertretungen in [from, to), by date, with the child's name and ±15 flags", async () => {
      const middle = await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-10",
      });
      const onFrom = await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-01",
      });
      const lastBeforeTo = await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-11-30",
      });
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-10-31",
      });
      await createVertretung(otherChild.id, sbProfileId, {
        date: "2026-12-01",
      });
      await createVertretung(child.id, otherProfileId, { date: "2026-11-04" });

      const { vertretungen } = await ChildrenFacade.getAssignedChildrenForUser(
        sb.id,
        dateOnly("2026-11-01"),
        dateOnly("2026-12-01"),
      );

      expect(ids(vertretungen)).toEqual([
        onFrom.id,
        middle.id,
        lastBeforeTo.id,
      ]);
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
      const onStart = await createEntry({ userId: sb.id, date: "2026-11-01" });
      const lastBeforeEnd = await createEntry({
        userId: sb.id,
        date: "2026-11-30",
      });
      await createEntry({ userId: sb.id, date: "2026-11-03", deleted: true });
      await createEntry({ userId: sb.id, date: "2026-10-31" });
      await createEntry({ userId: sb.id, date: "2026-12-01" });
      await createEntry({ userId: other.id, date: "2026-11-02" });

      const events = await TimesheetFacade.getEventsInRange(
        sb.id,
        dateOnly("2026-11-01"),
        dateOnly("2026-12-01"),
      );

      expect(ids(events)).toEqual([
        onStart.id,
        first.id,
        second.id,
        lastBeforeEnd.id,
      ]);
      expect(events[1].child).toEqual({
        id: child.id,
        firstName: "Ben",
        lastName: "Beispiel",
      });
      expect(events[3].child).toBeNull();
    });

    it("lists the assigned children per date in [from, to), once per day", async () => {
      const sundayChild = await createChild({ firstName: "Sara" });
      await assign(child.id, sbProfileId, 0); // a second Monday block
      await assign(child.id, sbProfileId, 2);
      await assign(sundayChild.id, sbProfileId, 6);
      await assign(sundayChild.id, sbProfileId, 7); // no such weekday

      // Monday 2 to Monday 9 November 2026, the end left out.
      const { assignedChildIdsByDate } =
        await ChildrenFacade.getAssignedChildrenForUser(
          sb.id,
          dateOnly("2026-11-02"),
          dateOnly("2026-11-09"),
        );

      expect(assignedChildIdsByDate).toEqual({
        "2026-11-02": [child.id],
        "2026-11-04": [child.id],
        "2026-11-08": [sundayChild.id],
      });
    });

    it("follows the Zuweisung of each date: a version that ends, and a day changed on its own", async () => {
      // Ben's Zuweisung (Mondays) ends on 9 November; on Tuesday 3 November
      // the Schulbegleiter is there for that day only.
      await prisma.assignmentPlan.create({
        data: {
          childId: child.id,
          profileId: sbProfileId,
          weekday: 0,
          validFrom: dateOnly("2026-11-09"),
        },
      });
      await prisma.assignmentDay.create({
        data: {
          childId: child.id,
          profileId: sbProfileId,
          date: dateOnly("2026-11-03"),
          blocks: { create: { startTime: "08:00", endTime: "10:00" } },
        },
      });

      const before = await ChildrenFacade.getAssignedChildrenForUser(
        sb.id,
        dateOnly("2026-11-02"),
        dateOnly("2026-11-17"),
      );
      expect(before.assignedChildIdsByDate).toEqual({
        "2026-11-02": [child.id],
        "2026-11-03": [child.id],
      });

      // From 9 November on, Ben is no longer the Schulbegleiter's child.
      const after = await ChildrenFacade.getAssignedChildrenForUser(
        sb.id,
        dateOnly("2026-11-09"),
        dateOnly("2026-11-23"),
      );
      expect(after.children).toEqual([]);
      expect(after.assignedChildIdsByDate).toEqual({});
    });

    it("lists each assigned child once, by first name, without other people's children", async () => {
      const anna = await createChild({ firstName: "Anna" });
      await assign(child.id, sbProfileId, 1);
      await assign(child.id, sbProfileId, 2);
      await assign(anna.id, sbProfileId, 3);

      const { children } = await ChildrenFacade.getAssignedChildrenForUser(
        sb.id,
        dateOnly("2026-11-02"),
        dateOnly("2026-11-09"),
      );

      expect(ids(children)).toEqual([anna.id, child.id]);
    });

    it("returns the Stundenplan of the given children only, per date and by start time", async () => {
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

      // Monday 2 and Tuesday 3 Nov 2026.
      const monday = new Date("2026-11-02T00:00:00.000Z");
      const tuesdayDate = new Date("2026-11-03T00:00:00.000Z");
      const dated = await ChildrenFacade.getDatedSchedule(
        [child.id],
        monday,
        tuesdayDate,
      );
      expect(dated.map((b) => [b.id, b.date])).toEqual([
        [mondayEarly.id, "2026-11-02"],
        [mondayLate.id, "2026-11-02"],
        [tuesday.id, "2026-11-03"],
      ]);
      expect(
        await ChildrenFacade.getDatedSchedule([], monday, tuesdayDate),
      ).toEqual([]);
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

      // School holidays: the regular child's school is closed in autumn.
      // The substitute child's school is closed on exactly the Vertretung
      // date, and over winter, which does not touch the Vertretung date.
      const autumn = await createHolidayPlan({
        holidays: [
          {
            name: "Herbstferien",
            startDate: "2026-10-19",
            endDate: "2026-10-30",
          },
        ],
      });
      const otherPlan = await createHolidayPlan({
        holidays: [
          {
            name: "Beweglicher Ferientag",
            startDate: "2026-11-04",
            endDate: "2026-11-04",
          },
          {
            name: "Winterferien",
            startDate: "2026-12-21",
            endDate: "2027-01-01",
          },
        ],
      });
      const childSchool = await createSchool({ holidayPlanId: autumn.id });
      const otherSchool = await createSchool({ holidayPlanId: otherPlan.id });
      await prisma.child.update({
        where: { id: child.id },
        data: { schoolId: childSchool.id },
      });
      await prisma.child.update({
        where: { id: otherChild.id },
        data: { schoolId: otherSchool.id },
      });
    });

    it("shows a Vertretung the caller reported as their entry, with its child, times and undo", async () => {
      const request = await prisma.pendingVertretungRequest.create({
        data: {
          substituteUserId: sb.id,
          childNameText: "Tom Fremdling",
          date: dateOnly("2026-11-03"),
          startTime: "09:00",
          endTime: "11:00",
          signatureKey: "signatures/vertretung-requests/stored.png",
          status: "RESOLVED",
          matchedChildId: stranger.id,
        },
      });
      const entry = await signedEntry({
        userId: sb.id,
        childId: stranger.id,
        date: "2026-11-03",
        startTime: "09:00",
        endTime: "11:00",
      });
      await prisma.event.update({
        where: { id: entry.id },
        data: { requestId: request.id },
      });
      await createSchedule(stranger.id, { weekday: 1 });
      actAs(sb);

      const view = (await LandingPage()).props as View;

      expect(
        view.substituteOn?.filter((v) => v.childId === stranger.id),
      ).toEqual([
        {
          id: entry.id,
          date: "2026-11-03",
          childId: stranger.id,
          childName: "Tom Fremdling",
          startTime: "09:00",
          endTime: "11:00",
          vorviertelstunde: false,
          nachviertelstunde: false,
          sbRequestId: request.id,
        },
      ]);
      // The child's name is there for the entry, its Stundenplan is not.
      expect(ids(view.assignedChildren)).toContain(stranger.id);
      expect(view.schedules.map((s) => s.childId)).not.toContain(stranger.id);
      expect(asText(view)).not.toMatch(/Bescheid|Bemerkung/);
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
      // A substitute sees the holiday on the Vertretung date, no other.
      expect(view.childSchoolHolidays).toEqual([
        {
          childId: child.id,
          name: "Herbstferien",
          startDate: "2026-10-19",
          endDate: "2026-10-30",
        },
        {
          childId: otherChild.id,
          name: "Beweglicher Ferientag",
          startDate: "2026-11-04",
          endDate: "2026-11-04",
        },
      ]);
      // The Stundenplan comes per date: the own child's Monday block on
      // every Monday of the range, nothing of the child covered as substitute.
      expect([...new Set(ids(view.schedules))]).toEqual([ownPlan.id]);
      expect(view.schedules.every((b) => b.weekday === 0)).toBe(true);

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

    it("shows someone assigned for a single day only what that day needs", async () => {
      const single = await createChild({ firstName: "Nora" });
      const day = await prisma.assignmentDay.create({
        data: {
          childId: single.id,
          profileId: sbProfileId,
          date: dateOnly("2026-11-10"),
          blocks: { create: { startTime: null, endTime: null } },
        },
      });
      for (const weekday of [0, 1, 2]) {
        await createSchedule(single.id, { weekday });
      }
      await createAbsence(single.id, {
        date: day.date,
        note: "Grund nur für das Stammteam",
      });
      await createAbsence(single.id, { date: "2026-11-11" });
      actAs(sb);

      const view = (await LandingPage()).props as View;

      expect(ids(view.assignedChildren)).toContain(single.id);
      expect(
        view.schedules
          .filter((b) => b.childId === single.id)
          .map((b) => b.date),
      ).toEqual(["2026-11-10"]);
      expect(
        view.childAbsences
          .filter((a) => a.childId === single.id)
          .map((a) => [a.date, a.note]),
      ).toEqual([["2026-11-10", null]]);
      expect(asText(view)).not.toContain("Stammteam");
    });

    it("shows the time of someone who covers two people at once a single time", async () => {
      const covered = await createChild({ firstName: "Nora" });
      await createSchedule(covered.id, { weekday: 1 });
      const whole = { date: "2026-11-10", startTime: null, endTime: null };
      await createVertretung(covered.id, sbProfileId, whole);
      await createVertretung(covered.id, sbProfileId, whole);
      actAs(sb);

      const view = (await LandingPage()).props as View;

      expect(
        view.substituteOn
          ?.filter((v) => v.childId === covered.id)
          .map((v) => [v.startTime, v.endTime]),
      ).toEqual([["08:00", "12:00"]]);
    });

    it("loads entries and Vertretungen in [1 June, 1 February) for 14 December, and sick days through 1 February", async () => {
      // Six months back and two ahead, by month. The days around both ends:
      // 31 May and 1 June, 31 January and 1 February.
      const days = ["2026-05-31", "2026-06-01", "2027-01-31", "2027-02-01"];
      const entries = [];
      for (const date of days) {
        entries.push(await createEntry({ userId: sb.id, date }));
        await createAbsence(child.id, { date });
        await createVertretung(otherChild.id, sbProfileId, { date });
      }
      actAs(sb);

      const view = (await LandingPage()).props as View;

      expect(ids(view.events)).toEqual([entries[1].id, entries[2].id]);
      expect(view.substituteOn?.map((v) => v.date)).toEqual([
        "2026-06-01",
        "2026-11-04",
        "2027-01-31",
      ]);
      // Open question (see the sick-day reader above): sick days on the first
      // day after the window, 1 February, are shown too.
      expect(view.childAbsences.map((a) => a.date)).toEqual([
        "2026-06-01",
        "2027-01-31",
        "2027-02-01",
      ]);
    });

    it("sends anonymous callers to the login page and admins to /admin", async () => {
      /** The error Next.js throws for redirect(path). */
      const redirectTo = (path: string) => ({
        message: "NEXT_REDIRECT",
        digest: expect.stringMatching(
          new RegExp(`^NEXT_REDIRECT;\\w+;${path};\\d+;$`),
        ),
      });

      actAs(null);
      await expect(LandingPage()).rejects.toMatchObject(redirectTo("/login"));
      for (const role of [Role.ADMIN, Role.OWNER]) {
        actAs(await createUser(role));
        await expect(LandingPage()).rejects.toMatchObject(redirectTo("/admin"));
      }
    });

    it("sees reads through raw SQL and inside transactions too", async () => {
      const reads = spyOnDatabaseReads();
      try {
        const [first, second, third, fourth] = [
          child,
          otherChild,
          stranger,
          await createChild({ firstName: "Vierte" }),
        ];

        await prisma.$queryRaw`SELECT id FROM child WHERE id = ${first.id}`;
        await prisma.$queryRawUnsafe(
          "SELECT id FROM child WHERE id = ?",
          second.id,
        );
        // Returns nothing: only the spy on the transaction's client sees it.
        await prisma.$transaction(async (tx) => {
          await tx.child.findMany({ where: { id: third.id } });
        });
        await prisma.$transaction([
          prisma.$queryRaw`SELECT id FROM child WHERE id = ${fourth.id}`,
        ]);

        const text = asText(await reads.results());
        for (const { id } of [first, second, third, fourth]) {
          expect(text).toContain(id);
        }
      } finally {
        reads.restore();
      }
    });

    // The spies a test of what the page reads relies on (#95, which asks
    // that the page reads no record of a child outside the caller's care).
    it("sees what the page reads from the database", async () => {
      const reads = spyOnDatabaseReads();
      try {
        actAs(sb);

        await LandingPage();

        const text = asText(await reads.results());
        expect(text).toContain(child.id);
        expect(text).toContain(otherChild.id);
      } finally {
        reads.restore();
      }
    });
  });
});
