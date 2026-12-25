import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import { lockHandOver } from "@/lib/month-handover";
import { prisma } from "@/lib/prisma";
import {
  changeAssignmentAction,
  createVertretungAction,
  deleteVertretungAction,
  resetAssignmentDayAction,
  resetDayScheduleAction,
  saveWeeklyPlanAction,
  setDayScheduleAction,
  updateVertretungAction,
} from "@/features/children/actions";
import { ChildrenFacade } from "@/features/children/facade";
import { actAs } from "../session";
import {
  assign,
  createChild,
  createMonthlyReport,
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

// A month a Schulbegleiter handed over to the teacher stays as it was: a
// change of the child's plan that would change what they were planned to do in
// it is refused, whichever way it is made. Other changes may start in the
// past.

/** Wednesday 2 December 2026, noon in Berlin: November is over. */
const NOW = new Date("2026-12-02T11:00:00.000Z");
const MONDAY = "2026-11-23";
/** A Monday with a Stundenplan, a Zuweisung and a Vertretung of its own. */
const OWN_MONDAY = "2026-11-16";
const TUESDAY = "2026-11-24";
const DECEMBER_MONDAY = "2026-12-07";

/**
 * A child at school on Mondays 08:00-12:00 with Anna, who is there all day.
 * Clara covers for Anna on OWN_MONDAY, a date whose Stundenplan and Zuweisung
 * were changed on their own.
 */
async function fixture() {
  const child = await createChild();
  await createSchedule(child.id);
  const anna = await createSchoolAssistant();
  const clara = await createSchoolAssistant();
  const dora = await createSchoolAssistant();
  await assign(child.id, anna.profile.id, 0, {
    startTime: null,
    endTime: null,
  });
  await prisma.scheduleDay.create({
    data: {
      childId: child.id,
      date: dateOnly(OWN_MONDAY),
      blocks: { create: { startTime: "08:00", endTime: "11:00" } },
    },
  });
  await prisma.assignmentDay.create({
    data: {
      childId: child.id,
      profileId: anna.profile.id,
      date: dateOnly(OWN_MONDAY),
      blocks: { create: { startTime: "08:00", endTime: "10:00" } },
    },
  });
  const vertretung = await createVertretung(child.id, clara.profile.id, {
    date: OWN_MONDAY,
    replacedProfileId: anna.profile.id,
    startTime: "08:00",
    endTime: "09:00",
  });
  return { child, anna, clara, dora, vertretung };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const monday = (startTime: string, endTime: string) => [
  { weekday: 0, startTime, endTime },
];

const weekly = (f: Fixture, validFrom: string) =>
  saveWeeklyPlanAction({
    childId: f.child.id,
    validFrom,
    blocks: monday("09:00", "12:00"),
  });

const zuweisung = (f: Fixture, date: string, scope: "day" | "from") =>
  changeAssignmentAction({
    childId: f.child.id,
    profileId: f.anna.profile.id,
    date,
    scope,
    blocks: [{ startTime: "08:00", endTime: "11:00" }],
  });

/** Dora from 12:00 to 13:00, past the end of the Stundenplan, extending it. */
const extendingZuweisung = (f: Fixture, scope: "day" | "from") =>
  changeAssignmentAction({
    childId: f.child.id,
    profileId: f.dora.profile.id,
    date: MONDAY,
    scope,
    blocks: [{ startTime: "12:00", endTime: "13:00" }],
    extendSchedule: true,
  });

/** Each way to change what Anna and Clara were planned to do in November. */
const CHANGES: {
  what: string;
  from?: true;
  call: (f: Fixture) => Promise<ActionResult<unknown>>;
}[] = [
  {
    what: "a weekly Stundenplan from a date in it",
    from: true,
    call: (f) => weekly(f, MONDAY),
  },
  {
    what: "a weekly Stundenplan from a date before it",
    from: true,
    call: (f) => weekly(f, "2026-10-01"),
  },
  {
    what: "the Stundenplan of a date",
    call: (f) =>
      setDayScheduleAction({
        childId: f.child.id,
        date: MONDAY,
        blocks: [{ startTime: "08:00", endTime: "09:00" }],
      }),
  },
  {
    // Without its own Zuweisung, Anna would be there for the whole day.
    what: "a date's own Zuweisung taken back",
    call: (f) =>
      resetAssignmentDayAction(f.child.id, f.anna.profile.id, OWN_MONDAY),
  },
  {
    what: "the Zuweisung of a date",
    call: (f) => zuweisung(f, MONDAY, "day"),
  },
  {
    what: "a Zuweisung from a date on",
    from: true,
    call: (f) => zuweisung(f, MONDAY, "from"),
  },
  {
    // Anna is there all day: a longer Stundenplan changes her time too.
    what: "the Stundenplan of a date, extended by another Schulbegleiter's Zuweisung",
    call: (f) => extendingZuweisung(f, "day"),
  },
  {
    what: "the weekly Stundenplan, extended by another Schulbegleiter's Zuweisung from a date on",
    from: true,
    call: (f) => extendingZuweisung(f, "from"),
  },
  {
    what: "a new Vertretung",
    call: (f) =>
      createVertretungAction({
        childId: f.child.id,
        date: MONDAY,
        replacedProfileId: f.anna.profile.id,
        substituteProfileId: f.dora.profile.id,
        startTime: null,
        endTime: null,
      }),
  },
  {
    what: "other times of a Vertretung",
    call: (f) =>
      updateVertretungAction(f.vertretung.id, {
        substituteProfileId: f.clara.profile.id,
        startTime: "08:00",
        endTime: "09:30",
      }),
  },
  {
    what: "a deleted Vertretung",
    call: (f) => deleteVertretungAction(f.vertretung.id),
  },
];

const refusal = (name: string, from?: true) => ({
  ok: false,
  error:
    `Nicht gespeichert: Die Änderung betrifft einen Monat, der bereits an die Lehrkraft übergeben und gesperrt ist (${name}: November 2026).` +
    (from ? " Bitte ein späteres Datum wählen." : ""),
});

describeDb("children: the plan of a handed-over month", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    actAs(await createUser(Role.ADMIN));
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  describe("handed over by the assigned Schulbegleiter", () => {
    it.each(CHANGES)(
      "refuses $what, names them and the month, and changes nothing",
      async ({ call, from }) => {
        const f = await fixture();
        await createMonthlyReport(f.anna.user.id, { month: 11 });
        const before = await databaseSnapshot();

        expect(await call(f)).toEqual(refusal(f.anna.profile.name, from));

        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("refuses it also once the admin confirmed that a Vertretung is emptied", async () => {
      const f = await fixture();
      await createMonthlyReport(f.anna.user.id, { month: 11 });

      expect(
        await setDayScheduleAction({
          childId: f.child.id,
          date: OWN_MONDAY,
          blocks: [],
          confirmed: true,
        }),
      ).toMatchObject({ ok: false });
    });
  });

  describe("not handed over", () => {
    it.each(CHANGES)("saves $what in the past", async ({ call }) => {
      const f = await fixture();
      // Another month of theirs, and November of someone not planned here.
      await createMonthlyReport(f.anna.user.id, { month: 9 });
      const { user: stranger } = await createSchoolAssistant();
      await createMonthlyReport(stranger.id, { month: 11 });

      // "Before October" reaches no September day.
      ok(await call(f));
    });
  });

  it("refuses to take a Vertretung from, or give one to, a substitute who handed over", async () => {
    const f = await fixture();
    const handTo = (id: string) =>
      updateVertretungAction(f.vertretung.id, {
        substituteProfileId: id,
        startTime: "08:00",
        endTime: "09:00",
      });
    const report = await createMonthlyReport(f.clara.user.id, { month: 11 });

    expect(await handTo(f.dora.profile.id)).toEqual(
      refusal(f.clara.profile.name),
    );

    await prisma.monthlyReport.delete({ where: { id: report.id } });
    await createMonthlyReport(f.dora.user.id, { month: 11 });
    expect(await handTo(f.dora.profile.id)).toEqual(
      refusal(f.dora.profile.name),
    );
  });

  it("deletes a Vertretung that covers nothing any more, also after the hand-over", async () => {
    const f = await fixture();
    // Anna is not there at all that day: Clara has nothing to cover.
    await prisma.assignmentDayBlock.deleteMany({
      where: { day: { childId: f.child.id, date: dateOnly(OWN_MONDAY) } },
    });
    await createMonthlyReport(f.anna.user.id, { month: 11 });
    await createMonthlyReport(f.clara.user.id, { month: 11 });

    ok(await deleteVertretungAction(f.vertretung.id));

    expect(await prisma.vertretung.count()).toBe(0);
  });

  it("saves what leaves the handed-over month as it was: another weekday, a later start", async () => {
    const f = await fixture();
    await createMonthlyReport(f.anna.user.id, { month: 11 });

    ok(
      await setDayScheduleAction({
        childId: f.child.id,
        date: TUESDAY,
        blocks: [{ startTime: "08:00", endTime: "12:00" }],
      }),
    );
    // Its own Stundenplan ends at 11, but Anna is there only until 10.
    ok(await resetDayScheduleAction(f.child.id, OWN_MONDAY));
    ok(await zuweisung(f, DECEMBER_MONDAY, "from"));
    ok(await weekly(f, "2026-12-01"));
  });

  it("applies a Stundenplan from a past date to the days since, and not to those before", async () => {
    const f = await fixture();

    ok(await weekly(f, MONDAY));

    const blocks = await ChildrenFacade.getDatedSchedule(
      [f.child.id],
      dateOnly("2026-11-09"),
      dateOnly(MONDAY),
    );
    expect(blocks.map((b) => [b.date, b.startTime, b.endTime])).toEqual([
      ["2026-11-09", "08:00", "12:00"],
      [OWN_MONDAY, "08:00", "11:00"],
      [MONDAY, "09:00", "12:00"],
    ]);
  });

  it("waits for a hand-over at the same moment, and is then refused", async () => {
    const f = await fixture();

    const { outcome, result } = await whileHeld(
      async (tx) => {
        await lockHandOver(tx, f.anna.user.id);
        await tx.monthlyReport.create({
          data: {
            userId: f.anna.user.id,
            year: 2026,
            month: 11,
            supervisorName: "Lehrkraft",
            supervisorSignatureKey: "signatures/monthly/test.png",
          },
        });
      },
      () => zuweisung(f, MONDAY, "day"),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual(refusal(f.anna.profile.name));
  });
});
