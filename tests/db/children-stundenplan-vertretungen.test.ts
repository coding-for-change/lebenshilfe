import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  changeAssignmentAction,
  resetAssignmentDayAction,
  resetDayScheduleAction,
  saveWeeklyPlanAction,
  setDayScheduleAction,
} from "@/features/children/actions";
import { ChildrenFacade } from "@/features/children/facade";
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
} from "./helpers";

// A Vertretung stores whom it replaces, not the Stundenplan's times: what it
// covers is worked out from the plan of its date whenever it is read. So a
// Stundenplan change reaches every Vertretung from its "Gültig ab" on without
// touching its row, and one before it keeps its times. A "Gültig ab" in the
// past: children-handed-over-month.test.ts.
//
// The rules per date are in src/lib/assignments.test.ts.

const PAST_MONDAY = "2026-11-02";
const NEXT_MONDAY = "2026-11-23";
const NEXT_TUESDAY = "2026-11-24";

/** Wednesday 18 November 2026, noon in Berlin. */
const WEDNESDAY_NOON = new Date("2026-11-18T11:00:00.000Z");
const TODAY = "2026-11-18";

/** The child's weekly Stundenplan from today, as [weekday, start, end]. */
function weeklyPlan(
  childId: string,
  blocks: [number, string, string][],
): WeeklyPlanInput {
  return {
    childId,
    validFrom: TODAY,
    blocks: blocks.map(([weekday, startTime, endTime]) => ({
      weekday,
      startTime,
      endTime,
    })),
  };
}

/**
 * A child at school on Monday 08:00-12:00 whose Schulbegleiter is there for
 * the whole Stundenplan on Mondays and Tuesdays, and a substitute with a
 * Vertretung without times on each of `dates`.
 */
async function fixture(dates: string[]) {
  const child = await createChild();
  await createSchedule(child.id);
  const { profile: regular } = await createSchoolAssistant();
  const { user, profile: substitute } = await createSchoolAssistant();
  for (const weekday of [0, 1]) {
    await assign(child.id, regular.id, weekday, {
      startTime: null,
      endTime: null,
    });
  }
  for (const date of dates) {
    await createVertretung(child.id, substitute.id, {
      date,
      replacedProfileId: regular.id,
      startTime: null,
      endTime: null,
    });
  }
  /** What the substitute's home page says they cover, per date. */
  const covers = async () => {
    const { vertretungen } = await ChildrenFacade.getAssignedChildrenForUser(
      user.id,
      dateOnly("2026-11-01"),
      dateOnly("2027-01-01"),
    );
    return Object.fromEntries(
      vertretungen.map((v) => [
        v.date.toISOString().slice(0, 10),
        v.spans.map((s) => `${s.start}-${s.end}`),
      ]),
    );
  };
  const rows = () => prisma.vertretung.findMany({ orderBy: { date: "asc" } });
  return { child, regular, substitute, covers, rows };
}

describeDb("children: a Stundenplan change and the Vertretungen", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(WEDNESDAY_NOON);
    admin = await createUser(Role.ADMIN);
    actAs(admin);
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  it("reaches an upcoming Vertretung and leaves a past one and every row alone", async () => {
    const { child, covers, rows } = await fixture([PAST_MONDAY, NEXT_MONDAY]);
    const before = await rows();

    ok(
      await saveWeeklyPlanAction(
        weeklyPlan(child.id, [
          [0, "09:00", "12:00"],
          [0, "13:00", "15:00"],
        ]),
      ),
    );

    expect(await covers()).toEqual({
      [PAST_MONDAY]: ["08:00-12:00"],
      [NEXT_MONDAY]: ["09:00-12:00", "13:00-15:00"],
    });
    expect(await rows()).toEqual(before);
  });

  // A Vertretung with nothing to cover stays stored (rows), but the
  // substitute's app leaves it out (decided 2026-12-24).
  it("follows a block that moves to another weekday, and leaves the emptied Vertretung out of the substitute's app", async () => {
    const { child, covers, rows } = await fixture([NEXT_MONDAY, NEXT_TUESDAY]);
    expect(await covers()).toEqual({
      [NEXT_MONDAY]: ["08:00-12:00"],
    });

    ok(
      await saveWeeklyPlanAction({
        ...weeklyPlan(child.id, [[1, "09:00", "13:00"]]),
        confirmed: true,
      }),
    );

    expect(await covers()).toEqual({
      [NEXT_TUESDAY]: ["09:00-13:00"],
    });
    expect(await rows()).toHaveLength(2);
  });

  it("follows a date's own Stundenplan, and goes back to the weekly one on reset", async () => {
    const { child, covers } = await fixture([NEXT_MONDAY]);

    ok(
      await setDayScheduleAction({
        childId: child.id,
        date: NEXT_MONDAY,
        blocks: [{ startTime: "10:00", endTime: "11:00" }],
      }),
    );
    expect(await covers()).toEqual({ [NEXT_MONDAY]: ["10:00-11:00"] });

    ok(await resetDayScheduleAction(child.id, NEXT_MONDAY));
    expect(await covers()).toEqual({ [NEXT_MONDAY]: ["08:00-12:00"] });
  });

  // A change that leaves a Vertretung with nothing to cover is saved only
  // once the admin confirmed it; the answer names the Vertretung.
  describe("a change that empties a Vertretung", () => {
    const weekly = (childId: string) =>
      weeklyPlan(childId, [[1, "09:00", "13:00"]]);
    const CASES: {
      what: string;
      arrange?: (f: Awaited<ReturnType<typeof fixture>>) => Promise<unknown>;
      call: (
        f: Awaited<ReturnType<typeof fixture>>,
        confirmed?: true,
      ) => Promise<ActionResult<{ success: boolean }>>;
    }[] = [
      {
        what: "a weekly Stundenplan without that weekday",
        call: (f, confirmed) =>
          saveWeeklyPlanAction({ ...weekly(f.child.id), confirmed }),
      },
      {
        what: "a date's own Stundenplan without school",
        call: (f, confirmed) =>
          setDayScheduleAction({
            childId: f.child.id,
            date: NEXT_MONDAY,
            blocks: [],
            confirmed,
          }),
      },
      {
        what: "a date's own Stundenplan taken back",
        arrange: async (f) => {
          await prisma.schedulePlanBlock.deleteMany();
          await prisma.scheduleDay.create({
            data: {
              childId: f.child.id,
              date: dateOnly(NEXT_MONDAY),
              blocks: { create: { startTime: "08:00", endTime: "12:00" } },
            },
          });
        },
        call: (f, confirmed) =>
          resetDayScheduleAction(f.child.id, NEXT_MONDAY, confirmed),
      },
      {
        what: "a Zuweisung that ends",
        call: (f, confirmed) =>
          changeAssignmentAction({
            childId: f.child.id,
            profileId: f.regular.id,
            date: NEXT_MONDAY,
            scope: "from",
            blocks: [],
            confirmed,
          }),
      },
      {
        what: "a date's own Zuweisung taken back",
        arrange: async (f) => {
          await prisma.assignmentPlanBlock.deleteMany();
          await prisma.assignmentDay.create({
            data: {
              childId: f.child.id,
              profileId: f.regular.id,
              date: dateOnly(NEXT_MONDAY),
              blocks: { create: { startTime: null, endTime: null } },
            },
          });
        },
        call: (f, confirmed) =>
          resetAssignmentDayAction(
            f.child.id,
            f.regular.id,
            NEXT_MONDAY,
            confirmed,
          ),
      },
    ];

    it.each(CASES)(
      "is not saved until confirmed: $what",
      async ({ arrange, call }) => {
        const f = await fixture([NEXT_MONDAY]);
        await arrange?.(f);
        expect(await f.covers()).toEqual({ [NEXT_MONDAY]: ["08:00-12:00"] });
        const before = await databaseSnapshot();
        vi.mocked(revalidatePath).mockClear();

        expect(ok(await call(f))).toEqual({
          success: false,
          emptied: [
            {
              date: NEXT_MONDAY,
              replacedName: f.regular.name,
              substituteName: f.substitute.name,
            },
          ],
        });
        expect(await databaseSnapshot()).toEqual(before);
        expect(revalidatePath).not.toHaveBeenCalled();

        expect(ok(await call(f, true))).toMatchObject({ success: true });
        // Kept, but no longer shown to the substitute.
        expect(await f.covers()).toEqual({});
        expect(await f.rows()).toHaveLength(1);
      },
    );

    it("is saved at once when the Vertretung covered nothing before", async () => {
      const f = await fixture([NEXT_MONDAY]);
      ok(
        await saveWeeklyPlanAction({ ...weekly(f.child.id), confirmed: true }),
      );

      expect(
        ok(
          await saveWeeklyPlanAction(
            weeklyPlan(f.child.id, [[2, "09:00", "13:00"]]),
          ),
        ),
      ).toEqual({ success: true });
    });
  });
});
