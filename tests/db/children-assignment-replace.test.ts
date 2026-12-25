import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@/generated/prisma";
import { prisma } from "@/lib/prisma";
import { resolveDay } from "@/lib/schedule";
import { formatIsoDateUtc } from "@/lib/utils";
import { changeAssignmentAction } from "@/features/children/actions";
import type { AssignmentChangeInput } from "@/features/children/schemas";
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
} from "./helpers";

// "Ersetzen" in the Schulbegleiter calendar: an admin gives one
// Schulbegleiter time with a child that another one had, and the other's
// Zuweisung is shortened in the same save (changeAssignmentAction with
// `replace`). Both are saved, or neither. The admin-only matrix for it is in
// children-planning.test.ts.

const MONDAY = "2026-11-23";
const MONDAY_BEFORE = "2026-11-16";
const MONDAY_AFTER = "2026-11-30";
const MONDAY_LATER = "2026-12-07";

/**
 * One Schulbegleiter's Zuweisung with a child on a date, as [start, end]:
 * the stored versions and one-day changes, resolved as every reader does.
 */
async function zuweisungOn(childId: string, profileId: string, date: string) {
  const [plans, days] = await Promise.all([
    prisma.assignmentPlan.findMany({
      where: { childId, profileId },
      include: { blocks: true },
    }),
    prisma.assignmentDay.findMany({
      where: { childId, profileId },
      include: { blocks: true },
    }),
  ]);
  const window = (b: {
    id: string;
    startTime: string | null;
    endTime: string | null;
  }) => ({ id: b.id, startTime: b.startTime, endTime: b.endTime });
  const day = resolveDay(
    plans.map((p) => ({
      id: p.id,
      weekday: p.weekday,
      validFrom: formatIsoDateUtc(p.validFrom),
      blocks: p.blocks.map(window),
    })),
    days.map((d) => ({
      date: formatIsoDateUtc(d.date),
      blocks: d.blocks.map(window),
    })),
    date,
  );
  return day.blocks.map((b) => [b.startTime, b.endTime]);
}

/**
 * A child at school on Mondays 08:00-12:00 with Lea, who is assigned all of
 * it. Jonas has no Zuweisung with the child yet; Mia stands in sometimes.
 */
async function fixture() {
  const child = await createChild();
  await createSchedule(child.id);
  const lea = await createSchoolAssistant();
  const jonas = await createSchoolAssistant();
  const mia = await createSchoolAssistant();
  await assign(child.id, lea.profile.id);
  return { child, lea, jonas, mia };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Jonas takes `jonas`, and Lea keeps `lea` ("Lea ersetzen"). */
const replaceLea = (
  f: Fixture,
  scope: "day" | "from",
  jonas: [string, string],
  lea: [string, string],
  extra: Partial<AssignmentChangeInput> = {},
) =>
  changeAssignmentAction({
    childId: f.child.id,
    profileId: f.jonas.profile.id,
    date: MONDAY,
    scope,
    blocks: [{ startTime: jonas[0], endTime: jonas[1] }],
    replace: {
      profileId: f.lea.profile.id,
      blocks: [{ startTime: lea[0], endTime: lea[1] }],
    },
    ...extra,
  });

describeDb("children: a Zuweisung that replaces another", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    actAs(await createUser(Role.ADMIN));
  });

  afterEach(() => {
    actAs(null);
  });

  it("saves both on that date only", async () => {
    const f = await fixture();

    expect(
      ok(await replaceLea(f, "day", ["08:00", "10:00"], ["10:00", "12:00"])),
    ).toEqual({ success: true, scheduleExtended: false });

    expect(await zuweisungOn(f.child.id, f.jonas.profile.id, MONDAY)).toEqual([
      ["08:00", "10:00"],
    ]);
    expect(await zuweisungOn(f.child.id, f.lea.profile.id, MONDAY)).toEqual([
      ["10:00", "12:00"],
    ]);
    // The other Mondays stay as they were.
    expect(
      await zuweisungOn(f.child.id, f.lea.profile.id, MONDAY_AFTER),
    ).toEqual([["08:00", "12:00"]]);
    expect(
      await zuweisungOn(f.child.id, f.jonas.profile.id, MONDAY_AFTER),
    ).toEqual([]);
  });

  it("saves both from the date on, and drops the date's own Zuweisung of both", async () => {
    const f = await fixture();
    for (const [profileId, startTime, endTime] of [
      [f.lea.profile.id, "09:00", "11:00"],
      [f.jonas.profile.id, "11:00", "12:00"],
    ]) {
      await prisma.assignmentDay.create({
        data: {
          childId: f.child.id,
          profileId,
          date: dateOnly(MONDAY),
          blocks: { create: { startTime, endTime } },
        },
      });
    }

    ok(await replaceLea(f, "from", ["08:00", "10:00"], ["10:00", "12:00"]));

    for (const date of [MONDAY, MONDAY_AFTER]) {
      expect(await zuweisungOn(f.child.id, f.jonas.profile.id, date)).toEqual([
        ["08:00", "10:00"],
      ]);
      expect(await zuweisungOn(f.child.id, f.lea.profile.id, date)).toEqual([
        ["10:00", "12:00"],
      ]);
    }
    expect(
      await prisma.assignmentDay.count({ where: { childId: f.child.id } }),
    ).toBe(0);
    expect(
      await prisma.assignmentPlan.findMany({
        where: { childId: f.child.id, validFrom: dateOnly(MONDAY) },
        select: { profileId: true, weekday: true },
        orderBy: { profileId: "asc" },
      }),
    ).toEqual(
      [f.jonas.profile.id, f.lea.profile.id]
        .sort()
        .map((profileId) => ({ profileId, weekday: 0 })),
    );
    // The week before stays as it was.
    expect(
      await zuweisungOn(f.child.id, f.lea.profile.id, MONDAY_BEFORE),
    ).toEqual([["08:00", "12:00"]]);
    expect(
      await zuweisungOn(f.child.id, f.jonas.profile.id, MONDAY_BEFORE),
    ).toEqual([]);
  });

  it("keeps the replaced person's later planned Zuweisung: theirs runs from the date until it", async () => {
    // Lea's Mondays change to 08:00–11:00 from 07.12., planned already.
    const f = await fixture();
    await prisma.assignmentPlan.create({
      data: {
        childId: f.child.id,
        profileId: f.lea.profile.id,
        weekday: 0,
        validFrom: dateOnly(MONDAY_LATER),
        blocks: { create: { startTime: "08:00", endTime: "11:00" } },
      },
    });

    ok(await replaceLea(f, "from", ["08:00", "10:00"], ["10:00", "12:00"]));

    expect(
      await prisma.assignmentPlan.findMany({
        where: { childId: f.child.id, profileId: f.lea.profile.id },
        select: { validFrom: true, blocks: { select: { startTime: true } } },
        orderBy: { validFrom: "asc" },
      }),
    ).toEqual(
      [
        ["2000-01-01", "08:00"],
        [MONDAY, "10:00"],
        [MONDAY_LATER, "08:00"],
      ].map(([date, startTime]) => ({
        validFrom: dateOnly(date),
        blocks: [{ startTime }],
      })),
    );
    expect(
      await zuweisungOn(f.child.id, f.lea.profile.id, MONDAY_AFTER),
    ).toEqual([["10:00", "12:00"]]);
    expect(
      await zuweisungOn(f.child.id, f.lea.profile.id, MONDAY_LATER),
    ).toEqual([["08:00", "11:00"]]);
    // Jonas's from the date on, also after Lea's planned change.
    expect(
      await zuweisungOn(f.child.id, f.jonas.profile.id, MONDAY_LATER),
    ).toEqual([["08:00", "10:00"]]);
  });

  describe("refuses, and saves neither", () => {
    it("when it changes the replaced person's handed-over month", async () => {
      const f = await fixture();
      await createMonthlyReport(f.lea.user.id, { month: 11 });
      const before = await databaseSnapshot();

      expect(
        await replaceLea(f, "day", ["08:00", "10:00"], ["10:00", "12:00"]),
      ).toEqual({
        ok: false,
        error: `Nicht gespeichert: Die Änderung betrifft einen Monat, der bereits an die Lehrkraft übergeben und gesperrt ist (${f.lea.profile.name}: November 2026).`,
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("when it would give the replaced person time in their handed-over month they no longer have", async () => {
      // A stale view: Lea's Zuweisung was removed meanwhile, but the card
      // still sends what she would keep. Only her own month lock sees it.
      const f = await fixture();
      await prisma.assignmentPlan.deleteMany({
        where: { profileId: f.lea.profile.id },
      });
      await createMonthlyReport(f.lea.user.id, { month: 11 });
      const before = await databaseSnapshot();

      expect(
        await replaceLea(f, "day", ["08:00", "10:00"], ["10:00", "12:00"]),
      ).toEqual({
        ok: false,
        error: `Nicht gespeichert: Die Änderung betrifft einen Monat, der bereits an die Lehrkraft übergeben und gesperrt ist (${f.lea.profile.name}: November 2026).`,
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it.each(["day", "from"] as const)(
      "when the replaced person's time lies outside the Stundenplan (%s)",
      async (scope) => {
        const f = await fixture();
        const before = await databaseSnapshot();

        const result = await replaceLea(
          f,
          scope,
          ["08:00", "10:00"],
          ["12:00", "13:00"],
        );

        expect(result).toMatchObject({
          ok: false,
          error: expect.stringMatching(
            /12:00–13:00 liegt außerhalb des Stundenplans/,
          ),
        });
        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("when the replaced person was deleted meanwhile", async () => {
      const f = await fixture();
      await prisma.schoolAssistantProfile.delete({
        where: { id: f.mia.profile.id },
      });
      const before = await databaseSnapshot();

      expect(
        await changeAssignmentAction({
          childId: f.child.id,
          profileId: f.jonas.profile.id,
          date: MONDAY,
          scope: "day",
          blocks: [{ startTime: "08:00", endTime: "10:00" }],
          replace: {
            profileId: f.mia.profile.id,
            blocks: [{ startTime: "10:00", endTime: "12:00" }],
          },
        }),
      ).toEqual({
        ok: false,
        error:
          "Der ausgewählte Schulbegleiter wurde nicht gefunden. Bitte die Ansicht neu laden.",
      });
      expect(await databaseSnapshot()).toEqual(before);
    });

    it("when someone would replace themselves", async () => {
      const f = await fixture();
      const before = await databaseSnapshot();

      expect(
        await changeAssignmentAction({
          childId: f.child.id,
          profileId: f.lea.profile.id,
          date: MONDAY,
          scope: "day",
          blocks: [{ startTime: "08:00", endTime: "10:00" }],
          replace: {
            profileId: f.lea.profile.id,
            blocks: [{ startTime: "10:00", endTime: "12:00" }],
          },
        }),
      ).toEqual({
        ok: false,
        error: "Eine Schulbegleitung kann sich nicht selbst ersetzen.",
      });
      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  it("asks before the replaced person's shorter time empties a Vertretung, and saves both once confirmed", async () => {
    // Mia stands in for Lea from 10:00; Jonas then takes that time over.
    const f = await fixture();
    await createVertretung(f.child.id, f.mia.profile.id, {
      date: MONDAY,
      replacedProfileId: f.lea.profile.id,
      startTime: "10:00",
      endTime: "12:00",
    });
    const before = await databaseSnapshot();

    expect(
      ok(await replaceLea(f, "day", ["10:00", "12:00"], ["08:00", "10:00"])),
    ).toEqual({
      success: false,
      emptied: [
        {
          date: MONDAY,
          replacedName: f.lea.profile.name,
          substituteName: f.mia.profile.name,
        },
      ],
    });
    expect(await databaseSnapshot()).toEqual(before);

    ok(
      await replaceLea(f, "day", ["10:00", "12:00"], ["08:00", "10:00"], {
        confirmed: true,
      }),
    );
    expect(await zuweisungOn(f.child.id, f.jonas.profile.id, MONDAY)).toEqual([
      ["10:00", "12:00"],
    ]);
    expect(await zuweisungOn(f.child.id, f.lea.profile.id, MONDAY)).toEqual([
      ["08:00", "10:00"],
    ]);
  });
});
