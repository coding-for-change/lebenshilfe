import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { loadPlanBlocks } from "@/lib/block-plan-query";
import { planOn, type DayBlock } from "@/lib/block-plan";
import type { IsoDate } from "@/lib/dates";
import {
  planBackfillStatements,
  runPlanBackfill,
} from "../../scripts/plan-backfill";
import {
  createChild,
  createSchoolAssistant,
  databaseSnapshot,
  dateOnly,
  describeDb,
  resetDatabase,
} from "./helpers";

// The backfill of the migration that added Stundenplan blocks with validity
// periods (#516). The test database already has the tables (the migration
// ran while it was empty); this writes old rows directly, without the
// factories (which run the backfill themselves), then runs the migration's
// statements, read from the migration file, and reads the plan the app reads.

/** The old rows, written the way the app before #516 wrote them. */
async function schedule(
  childId: string,
  weekday: number,
  start: string,
  end: string,
) {
  return prisma.schedule.create({
    data: { childId, weekday, startTime: start, endTime: end },
  });
}

async function assignment(
  childId: string,
  profileId: string,
  weekday: number,
  start: string,
  end: string,
) {
  return prisma.childAssignment.create({
    data: { childId, profileId, weekday, startTime: start, endTime: end },
  });
}

async function vertretung(
  childId: string,
  profileId: string,
  date: string,
  start: string,
  end: string,
) {
  return prisma.childVertretung.create({
    data: {
      childId,
      substituteProfileId: profileId,
      date: dateOnly(date),
      startTime: start,
      endTime: end,
    },
  });
}

async function planOf(childId: string, date: IsoDate): Promise<DayBlock[]> {
  return planOn(await loadPlanBlocks(prisma, { childId }), date);
}

/** A day's blocks as "start–end people", people sorted by name. */
function show(day: DayBlock[], names: Record<string, string>) {
  return day.map(
    (b) =>
      `${b.startTime}–${b.endTime} ${
        b.profileIds
          .map((id) => names[id])
          .sort()
          .join("+") || "-"
      }${b.isVertretung ? " (Vertretung)" : ""}`,
  );
}

async function oldTables() {
  const tables = await databaseSnapshot();
  return {
    schedule: tables.schedule,
    child_assignment: tables.child_assignment,
    child_vertretung: tables.child_vertretung,
  };
}

async function newTables() {
  const tables = await databaseSnapshot();
  return {
    blocks: tables.schedule_block,
    versions: tables.schedule_block_version,
    // Generated ids (UUID()) differ from run to run; compare the content.
    covers: await prisma.scheduleBlockCover.findMany({
      select: {
        blockId: true,
        profileId: true,
        validFrom: true,
        validUntil: true,
      },
      orderBy: [{ blockId: "asc" }, { profileId: "asc" }],
    }),
    exceptions: await prisma.scheduleBlockException.findMany({
      select: {
        blockId: true,
        date: true,
        startTime: true,
        endTime: true,
        cancelled: true,
        coverOverride: true,
        covers: { select: { profileId: true }, orderBy: { profileId: "asc" } },
      },
      orderBy: [{ blockId: "asc" }, { date: "asc" }],
    }),
  };
}

describeDb("backfill of Stundenplan blocks (#516 migration)", () => {
  let names: Record<string, string>;
  let sam: string;
  let anna: string;
  let alex: string;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    sam = (await createSchoolAssistant()).profile.id;
    anna = (await createSchoolAssistant()).profile.id;
    alex = (await createSchoolAssistant()).profile.id;
    names = { [sam]: "Sam", [anna]: "Anna", [alex]: "Alex" };
    childId = (await createChild()).id;
  });

  it("reads the migration's INSERT statements, in order", () => {
    const statements = planBackfillStatements();
    expect(statements).toHaveLength(9);
    expect(statements[0]).toMatch(/^INSERT INTO `schedule_block`/);
    expect(statements.at(-1)).toMatch(
      /^INSERT INTO `schedule_block_exception_cover`/,
    );
  });

  it("does nothing on an empty database", async () => {
    await prisma.child.deleteMany();
    await runPlanBackfill(prisma);
    expect(await prisma.scheduleBlock.count()).toBe(0);
  });

  it("turns a week with a split Monday into blocks covered by the Zuweisung that overlaps them", async () => {
    await schedule(childId, 0, "08:00", "12:00");
    await schedule(childId, 0, "13:00", "15:00");
    await schedule(childId, 1, "08:00", "12:00");
    // A Zuweisung over the whole Monday covers both blocks.
    await assignment(childId, sam, 0, "08:00", "15:00");
    // One that overlaps only part of a block covers the whole block.
    await assignment(childId, anna, 1, "10:00", "11:00");

    await runPlanBackfill(prisma);

    // Monday 2 Nov 2026 and Tuesday 3 Nov; valid since the beginning.
    expect(show(await planOf(childId, "2026-11-02"), names)).toEqual([
      "08:00–12:00 Sam",
      "13:00–15:00 Sam",
    ]);
    expect(show(await planOf(childId, "2026-11-03"), names)).toEqual([
      "08:00–12:00 Anna",
    ]);
    expect(show(await planOf(childId, "2020-01-06"), names)).toEqual([
      "08:00–12:00 Sam",
      "13:00–15:00 Sam",
    ]);
    // Each Stundenplan block keeps its id as the block's id.
    const ids = (await prisma.schedule.findMany()).map((s) => s.id).sort();
    expect(
      (await prisma.scheduleBlock.findMany()).map((b) => b.id).sort(),
    ).toEqual(ids);
  });

  it("gives a Zuweisung on a weekday without Stundenplan a block of its own, shared by the same times", async () => {
    await assignment(childId, sam, 2, "08:00", "14:00");
    await assignment(childId, anna, 2, "08:00", "14:00");
    await assignment(childId, alex, 2, "15:00", "16:00");

    await runPlanBackfill(prisma);

    expect(show(await planOf(childId, "2026-11-04"), names)).toEqual([
      "08:00–14:00 Anna+Sam",
      "15:00–16:00 Alex",
    ]);
  });

  it("turns a Vertretung into an exception of its date on the blocks it overlaps", async () => {
    await schedule(childId, 0, "08:00", "12:00");
    await schedule(childId, 0, "13:00", "15:00");
    await assignment(childId, sam, 0, "08:00", "15:00");
    // The app copied every block of the weekday into the Vertretung.
    await vertretung(childId, anna, "2026-11-09", "08:00", "12:00");
    await vertretung(childId, anna, "2026-11-09", "13:00", "15:00");

    await runPlanBackfill(prisma);

    expect(show(await planOf(childId, "2026-11-09"), names)).toEqual([
      "08:00–12:00 Anna (Vertretung)",
      "13:00–15:00 Anna (Vertretung)",
    ]);
    // The weeks around it keep Sam.
    expect(show(await planOf(childId, "2026-11-02"), names)).toEqual([
      "08:00–12:00 Sam",
      "13:00–15:00 Sam",
    ]);
    const [day] = await planOf(childId, "2026-11-09");
    expect(day.regularProfileIds).toEqual([sam]);
  });

  it("keeps two substitutes of one date and block (stored before #516) both", async () => {
    await schedule(childId, 0, "08:00", "12:00");
    await vertretung(childId, anna, "2026-11-09", "08:00", "12:00");
    await vertretung(childId, alex, "2026-11-09", "08:00", "12:00");

    await runPlanBackfill(prisma);

    expect(show(await planOf(childId, "2026-11-09"), names)).toEqual([
      "08:00–12:00 Alex+Anna (Vertretung)",
    ]);
  });

  it("gives a Vertretung that overlaps no block a block of its date only", async () => {
    // The whole-day block a day without Stundenplan got (#484) ...
    await vertretung(childId, anna, "2026-11-05", "00:00", "23:59");
    // ... and old times after a later Stundenplan change.
    await schedule(childId, 0, "13:00", "15:00");
    await vertretung(childId, alex, "2026-11-09", "08:00", "12:00");

    await runPlanBackfill(prisma);

    expect(show(await planOf(childId, "2026-11-05"), names)).toEqual([
      "00:00–23:59 Anna (Vertretung)",
    ]);
    expect(show(await planOf(childId, "2026-11-12"), names)).toEqual([]);
    expect(show(await planOf(childId, "2026-11-09"), names)).toEqual([
      "08:00–12:00 Alex (Vertretung)",
      "13:00–15:00 -",
    ]);
    // The Monday block of the regular plan stays on other Mondays.
    expect(show(await planOf(childId, "2026-11-16"), names)).toEqual([
      "13:00–15:00 -",
    ]);
  });

  it("changes nothing when it runs again, and leaves the old tables as they were", async () => {
    await schedule(childId, 0, "08:00", "12:00");
    await assignment(childId, sam, 0, "08:00", "12:00");
    await assignment(childId, anna, 3, "09:00", "10:00");
    await vertretung(childId, alex, "2026-11-09", "08:00", "12:00");
    await vertretung(childId, alex, "2026-11-10", "00:00", "23:59");
    const before = await oldTables();

    await runPlanBackfill(prisma);
    const once = await newTables();
    await runPlanBackfill(prisma);

    expect(await newTables()).toEqual(once);
    expect(await oldTables()).toEqual(before);
    expect(once.blocks).toHaveLength(3);
  });

  it("maps the old rows of several children each to their own child", async () => {
    const other = (await createChild()).id;
    await schedule(childId, 0, "08:00", "12:00");
    await schedule(other, 0, "08:00", "12:00");
    await assignment(childId, sam, 0, "08:00", "12:00");
    await assignment(other, anna, 0, "08:00", "12:00");
    await vertretung(other, alex, "2026-11-09", "08:00", "12:00");

    await runPlanBackfill(prisma);

    expect(show(await planOf(childId, "2026-11-09"), names)).toEqual([
      "08:00–12:00 Sam",
    ]);
    expect(show(await planOf(other, "2026-11-09"), names)).toEqual([
      "08:00–12:00 Alex (Vertretung)",
    ]);
  });
});
