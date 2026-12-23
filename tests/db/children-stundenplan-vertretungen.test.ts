import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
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
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// A Vertretung stores whom it replaces, not the Stundenplan's times: what it
// covers is worked out from the plan of its date whenever it is read. So a
// Stundenplan change reaches every Vertretung from its "Gültig ab" on without
// touching its row, and a past Vertretung keeps its times, because the plan
// of a past date does not change.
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
  return { child, covers, rows };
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

  it("follows a block that moves to another weekday, and keeps the emptied Vertretung", async () => {
    const { child, covers } = await fixture([NEXT_MONDAY, NEXT_TUESDAY]);
    expect(await covers()).toEqual({
      [NEXT_MONDAY]: ["08:00-12:00"],
      [NEXT_TUESDAY]: [],
    });

    ok(
      await saveWeeklyPlanAction(weeklyPlan(child.id, [[1, "09:00", "13:00"]])),
    );

    expect(await covers()).toEqual({
      [NEXT_MONDAY]: [],
      [NEXT_TUESDAY]: ["09:00-13:00"],
    });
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
});
