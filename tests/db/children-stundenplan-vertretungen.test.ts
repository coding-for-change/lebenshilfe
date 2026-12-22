import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  resetDayScheduleAction,
  saveWeeklyPlanAction,
  setDayScheduleAction,
} from "@/features/children/actions";
import type { WeeklyPlanInput } from "@/features/children/schemas";
import { actAs, type TestUser } from "../session";
import {
  assign,
  createChild,
  createSchedule,
  createSchoolAssistant,
  createUser,
  createVertretung,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  whileHeld,
} from "./helpers";
import { NON_BERLIN_TIME_ZONES, runInTimeZone } from "../time-zone";

// A Stundenplan change is copied into the child's Vertretungen (#432, since
// #363 through ChildrenFacade.saveWeeklyPlan, setDaySchedule and
// resetDaySchedule, and the Zuweisung changes). A weekly plan applies from a
// date that is today or later (the Berlin date), so it rewrites only the
// Vertretungen from then on. It keeps every substitute of a date, gives a
// date without a block left the whole-day block a new Vertretung gets then,
// and commits together with the change or not at all.
//
// The rest is in children-planning.test.ts: a change reaches the Vertretungen
// of the dates it changes, and nothing else.

const PAST_MONDAY = "2026-11-02";
const NEXT_MONDAY = "2026-11-23";
const NEXT_TUESDAY = "2026-11-24";
const MONDAY_AFTER = "2026-11-30";

/** Wednesday 18 November 2026, noon in Berlin. */
const WEDNESDAY_NOON = new Date("2026-11-18T11:00:00.000Z");
const TODAY = "2026-11-18";

/** The child's weekly Stundenplan from `validFrom`, as [weekday, start, end]. */
function weeklyPlan(
  childId: string,
  blocks: [number, string, string][],
  validFrom = TODAY,
): WeeklyPlanInput {
  return {
    childId,
    validFrom,
    blocks: blocks.map(([weekday, startTime, endTime]) => ({
      weekday,
      startTime,
      endTime,
    })),
  };
}

/** The Vertretung blocks of a child on a date, as [substitute, start, end]. */
async function vertretungBlocks(childId: string, date: string) {
  const rows = await prisma.childVertretung.findMany({
    where: { childId, date: dateOnly(date) },
    orderBy: [{ startTime: "asc" }, { substituteProfileId: "asc" }],
  });
  return rows.map((r) => [r.substituteProfileId, r.startTime, r.endTime]);
}

/**
 * A child at school on Monday 08:00-12:00, with a Vertretung by
 * `substitute` on each of `dates` (the Monday block).
 */
async function mondayChild(dates: string[]) {
  const child = await createChild();
  await createSchedule(child.id);
  const { profile: substitute } = await createSchoolAssistant();
  for (const date of dates) {
    await createVertretung(child.id, substitute.id, { date });
  }
  return { child, substitute };
}

const CHANGES = [
  {
    change: "a block is added",
    call: (childId: string) =>
      saveWeeklyPlanAction(
        weeklyPlan(childId, [
          [0, "08:00", "12:00"],
          [0, "13:00", "15:00"],
        ]),
      ),
    blocks: [
      ["08:00", "12:00"],
      ["13:00", "15:00"],
    ],
  },
  {
    change: "a block is changed",
    call: (childId: string) =>
      saveWeeklyPlanAction(weeklyPlan(childId, [[0, "09:00", "12:00"]])),
    blocks: [["09:00", "12:00"]],
  },
  {
    change: "the last block is deleted",
    call: (childId: string) => saveWeeklyPlanAction(weeklyPlan(childId, [])),
    blocks: [["00:00", "23:59"]],
  },
  {
    change: "one date's Stundenplan is changed",
    call: (childId: string) =>
      setDayScheduleAction({
        childId,
        date: NEXT_MONDAY,
        blocks: [{ startTime: "09:00", endTime: "12:00" }],
      }),
    blocks: [["09:00", "12:00"]],
  },
] as const;

describeDb("children: a Stundenplan change and the Vertretungen", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(WEDNESDAY_NOON);
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  // A Vertretung that already happened keeps the times it had: the calendar
  // must not change after the fact.
  it("keeps the times of a past Vertretung when the Stundenplan of its weekday changes", async () => {
    const { child, substitute } = await mondayChild([PAST_MONDAY, NEXT_MONDAY]);
    actAs(admin);

    ok(
      await saveWeeklyPlanAction(weeklyPlan(child.id, [[0, "09:00", "13:00"]])),
    );

    expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
      [substitute.id, "09:00", "13:00"],
    ]);
    expect(await vertretungBlocks(child.id, PAST_MONDAY)).toEqual([
      [substitute.id, "08:00", "12:00"],
    ]);
  });

  // Two people can cover the same child on one date, for example the
  // substitute an admin planned and a Schulbegleiter who entered a
  // Vertretung for that day themselves (#423 flags it).
  it("keeps both substitutes of one date, each with the new blocks, when a block is added to that weekday", async () => {
    const child = await createChild();
    await createSchedule(child.id);
    const { profile: planned } = await createSchoolAssistant();
    const { profile: entered } = await createSchoolAssistant();
    await createVertretung(child.id, planned.id, { date: NEXT_MONDAY });
    await createVertretung(child.id, entered.id, { date: NEXT_MONDAY });
    actAs(admin);

    ok(
      await saveWeeklyPlanAction(
        weeklyPlan(child.id, [
          [0, "08:00", "12:00"],
          [0, "13:00", "15:00"],
        ]),
      ),
    );

    const [first, second] = [planned.id, entered.id].sort();
    expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
      [first, "08:00", "12:00"],
      [second, "08:00", "12:00"],
      [first, "13:00", "15:00"],
      [second, "13:00", "15:00"],
    ]);
  });

  // Without a block left, an upcoming Vertretung gets the whole-day block a
  // new Vertretung gets when the child has no Stundenplan that day, so the
  // substitute keeps access to the day. A past one keeps its times.
  it("gives an upcoming Vertretung the whole-day block when the last block of its weekday is deleted", async () => {
    const { child, substitute } = await mondayChild([
      PAST_MONDAY,
      NEXT_MONDAY,
      MONDAY_AFTER,
    ]);
    actAs(admin);

    ok(await saveWeeklyPlanAction(weeklyPlan(child.id, [])));

    for (const date of [NEXT_MONDAY, MONDAY_AFTER]) {
      expect(await vertretungBlocks(child.id, date)).toEqual([
        [substitute.id, "00:00", "23:59"],
      ]);
    }
    expect(await vertretungBlocks(child.id, PAST_MONDAY)).toEqual([
      [substitute.id, "08:00", "12:00"],
    ]);
  });

  // A block moved to another weekday leaves the old one: its upcoming
  // Vertretungen lose the block, like when it is deleted.
  it("updates the Vertretungen of both weekdays when a block moves to another weekday", async () => {
    const { child, substitute } = await mondayChild([NEXT_MONDAY]);
    await createVertretung(child.id, substitute.id, {
      date: NEXT_TUESDAY,
      startTime: "00:00",
      endTime: "23:59",
    });
    actAs(admin);

    ok(
      await saveWeeklyPlanAction(weeklyPlan(child.id, [[1, "09:00", "13:00"]])),
    );

    expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
      [substitute.id, "00:00", "23:59"],
    ]);
    expect(await vertretungBlocks(child.id, NEXT_TUESDAY)).toEqual([
      [substitute.id, "09:00", "13:00"],
    ]);
  });

  // A Vertretung for one Schulbegleiter covers their Zuweisung within the
  // Stundenplan. When the two no longer meet, it keeps its times; only a date
  // without any block left gets the whole day.
  it("keeps the times of a Vertretung whose Schulbegleiter's Zuweisung no longer meets the Stundenplan", async () => {
    const child = await createChild();
    await createSchedule(child.id);
    const { profile: regular } = await createSchoolAssistant();
    const { profile: substitute } = await createSchoolAssistant();
    await assign(child.id, regular.id, 0, {
      startTime: "08:00",
      endTime: "10:00",
    });
    await createVertretung(child.id, substitute.id, {
      date: NEXT_MONDAY,
      replacedProfileId: regular.id,
      endTime: "10:00",
    });
    actAs(admin);

    ok(
      await saveWeeklyPlanAction(weeklyPlan(child.id, [[0, "11:00", "13:00"]])),
    );

    expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
      [substitute.id, "08:00", "10:00"],
    ]);
  });

  it("gives a Vertretung the new blocks of a date whose own Stundenplan changes, and the weekly ones back on reset", async () => {
    const { child, substitute } = await mondayChild([NEXT_MONDAY]);
    actAs(admin);

    ok(
      await setDayScheduleAction({
        childId: child.id,
        date: NEXT_MONDAY,
        blocks: [{ startTime: "10:00", endTime: "11:00" }],
      }),
    );
    expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
      [substitute.id, "10:00", "11:00"],
    ]);

    ok(await resetDayScheduleAction(child.id, NEXT_MONDAY));
    expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
      [substitute.id, "08:00", "12:00"],
    ]);
  });

  // "Today" is the Berlin date, whatever time zone the server runs in.
  describe.each(NON_BERLIN_TIME_ZONES)(
    "with the process set to %s",
    (timeZone) => {
      runInTimeZone(timeZone);

      it("rewrites today's Vertretung just after midnight in Berlin, while the UTC date is still yesterday", async () => {
        // Monday 23 November, 00:30 in Berlin; still Sunday in UTC.
        vi.setSystemTime(new Date("2026-11-22T23:30:00.000Z"));
        const { child, substitute } = await mondayChild([NEXT_MONDAY]);
        actAs(admin);

        ok(
          await saveWeeklyPlanAction(
            weeklyPlan(child.id, [[0, "09:00", "12:00"]], NEXT_MONDAY),
          ),
        );

        expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
          [substitute.id, "09:00", "12:00"],
        ]);
      });

      it("keeps yesterday's Vertretung just after midnight in Berlin, while the UTC date is still that day", async () => {
        // Tuesday 24 November, 00:30 in Berlin; still Monday in UTC.
        vi.setSystemTime(new Date("2026-11-23T23:30:00.000Z"));
        const { child, substitute } = await mondayChild([
          NEXT_MONDAY,
          MONDAY_AFTER,
        ]);
        actAs(admin);
        // Monday is yesterday in Berlin: a weekly plan from then is refused.
        const fromYesterday = await saveWeeklyPlanAction(
          weeklyPlan(child.id, [[0, "09:00", "12:00"]], NEXT_MONDAY),
        );
        expect(fromYesterday.ok).toBe(false);

        ok(
          await saveWeeklyPlanAction(
            weeklyPlan(child.id, [[0, "09:00", "12:00"]], NEXT_TUESDAY),
          ),
        );

        expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
          [substitute.id, "08:00", "12:00"],
        ]);
        expect(await vertretungBlocks(child.id, MONDAY_AFTER)).toEqual([
          [substitute.id, "09:00", "12:00"],
        ]);
      });

      // Catches a "today" read from the process's own date in a zone ahead of
      // Berlin (Kiritimati is already on Tuesday); the cases above catch it
      // in a zone behind Berlin.
      it("rewrites today's Vertretung late in the evening in Berlin, while it is already tomorrow further east", async () => {
        // Monday 23 November, 23:30 in Berlin; Tuesday in Kiritimati.
        vi.setSystemTime(new Date("2026-11-23T22:30:00.000Z"));
        const { child, substitute } = await mondayChild([
          PAST_MONDAY,
          NEXT_MONDAY,
        ]);
        actAs(admin);

        ok(
          await saveWeeklyPlanAction(
            weeklyPlan(child.id, [[0, "09:00", "12:00"]], NEXT_MONDAY),
          ),
        );

        expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual([
          [substitute.id, "09:00", "12:00"],
        ]);
        expect(await vertretungBlocks(child.id, PAST_MONDAY)).toEqual([
          [substitute.id, "08:00", "12:00"],
        ]);
      });
    },
  );

  // The Stundenplan change and the copy commit together. Here the database
  // refuses the Vertretung rows the copy writes, after the copy has taken the
  // old ones out: the Stundenplan stays as it was, and so do the Vertretungen.
  describe("when the copy into the Vertretungen fails", () => {
    // Stands in for any failure of that write: a check that lets only the
    // rows of the fixture (08:00) into the table. Prisma sends raw SQL as a
    // prepared statement, in which MySQL takes no CREATE TRIGGER, and a check
    // may not read childId, which a foreign key deletes with the child.
    const CHECK = "test_refuse_child_vertretung";

    /**
     * Drops the check if it is there, also one a killed earlier run left in
     * a reused test database (MySQL has no DROP CHECK IF EXISTS).
     */
    async function dropRefusal() {
      const found = await prisma.$queryRawUnsafe<unknown[]>(
        `SELECT 1 FROM information_schema.CHECK_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = ?`,
        CHECK,
      );
      if (found.length > 0) {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE child_vertretung DROP CHECK ${CHECK}`,
        );
      }
    }

    async function refuseNewVertretungTimes() {
      await dropRefusal();
      await prisma.$executeRawUnsafe(
        `ALTER TABLE child_vertretung ADD CONSTRAINT ${CHECK} CHECK (startTime = '08:00')`,
      );
    }

    it.each(CHANGES.map((c) => [c.change, c.call] as const))(
      "keeps the Stundenplan and the Vertretungen as they were when %s",
      async (_change, call) => {
        const { child } = await mondayChild([
          PAST_MONDAY,
          NEXT_MONDAY,
          MONDAY_AFTER,
        ]);
        await refuseNewVertretungTimes();
        try {
          actAs(admin);
          const before = await databaseSnapshot();

          await expect(call(child.id)).rejects.toThrow(CHECK);

          expect(await databaseSnapshot()).toEqual(before);
        } finally {
          await dropRefusal();
        }
      },
    );
  });

  // The change locks the child first, as every write of the child's entries
  // does, and only then reads the Vertretungen it rewrites. So it waits for a
  // Vertretung being saved at that moment, and then rewrites that one too.
  // Without the lock, the copy would read past it and leave it with the old
  // times, and two changes at once would each write a full set of blocks.
  // Here the Vertretung is saved in a transaction held open. Like the
  // foreign-key check of any new Vertretung, it holds a shared lock on the
  // child's row (taken explicitly below, FOR SHARE). A new block's own
  // foreign-key check takes that shared lock too and doesn't wait; only the
  // change's own lock does.
  it.each(CHANGES)(
    "waits for the child's lock when $change, and rewrites a Vertretung saved meanwhile too",
    async ({ call, blocks }) => {
      const { child, substitute } = await mondayChild([NEXT_MONDAY]);
      const { profile: other } = await createSchoolAssistant();
      actAs(admin);

      const { outcome, result } = await whileHeld(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM child WHERE id = ${child.id} FOR SHARE`;
          await tx.childVertretung.create({
            data: {
              childId: child.id,
              substituteProfileId: other.id,
              date: dateOnly(NEXT_MONDAY),
              startTime: "08:00",
              endTime: "12:00",
            },
          });
        },
        () => call(child.id),
      );

      expect(outcome).toBe("waiting");
      ok(result);
      const [first, second] = [substitute.id, other.id].sort();
      expect(await vertretungBlocks(child.id, NEXT_MONDAY)).toEqual(
        blocks.flatMap(([start, end]) => [
          [first, start, end],
          [second, start, end],
        ]),
      );
    },
  );
});
