import { readFileSync } from "node:fs";
import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { formatIsoDateUtc } from "@/lib/utils";
import {
  createChild,
  createSchoolAssistant,
  describeDb,
  resetDatabase,
} from "./helpers";

// The migration plan_versions copies the Stundenplan and the Zuweisungen into
// tables with a version per weekday. The test database already has the tables
// (the migration ran while it was empty); this runs the migration's copy
// statements, read from the migration file, against sample rows.

const MIGRATION =
  "prisma/migrations/20261223100000_plan_versions/migration.sql";

/** The INSERT statements of the migration, without its comments. */
function copyStatements(): string[] {
  return readFileSync(MIGRATION, "utf8")
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => /^INSERT\b/i.test(statement));
}

async function runCopy() {
  for (const statement of copyStatements()) {
    await prisma.$executeRawUnsafe(statement);
  }
}

const times = (
  blocks: { startTime: string | null; endTime: string | null }[],
) => blocks.map((b) => `${b.startTime}-${b.endTime}`).sort();

describeDb("migration to plans with a version per weekday", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("reads the four copy statements from the migration", () => {
    expect(copyStatements()).toHaveLength(4);
  });

  it("copies the Stundenplan: a version per child and weekday, valid from 2000, with every block", async () => {
    const lena = await createChild();
    const ben = await createChild();
    const block = (
      childId: string,
      weekday: number,
      startTime: string,
      endTime: string,
    ) => ({ childId, weekday, startTime, endTime });
    await prisma.schedule.createMany({
      data: [
        block(lena.id, 0, "08:00", "10:00"),
        block(lena.id, 0, "10:15", "12:00"),
        block(lena.id, 3, "08:00", "13:00"),
        block(ben.id, 0, "09:00", "11:00"),
      ],
    });
    const before = await prisma.schedule.findMany({ orderBy: { id: "asc" } });

    await runCopy();

    const plansOf = async (childId: string) =>
      (
        await prisma.schedulePlan.findMany({
          where: { childId },
          include: { blocks: true },
          orderBy: { weekday: "asc" },
        })
      ).map((p) => [p.weekday, formatIsoDateUtc(p.validFrom), times(p.blocks)]);
    expect(await plansOf(lena.id)).toEqual([
      [0, "2000-01-01", ["08:00-10:00", "10:15-12:00"]],
      [3, "2000-01-01", ["08:00-13:00"]],
    ]);
    expect(await plansOf(ben.id)).toEqual([[0, "2000-01-01", ["09:00-11:00"]]]);
    // The old table stays as it was.
    expect(await prisma.schedule.findMany({ orderBy: { id: "asc" } })).toEqual(
      before,
    );
  });

  it("copies the Zuweisungen: a version per child, Schulbegleiter and weekday", async () => {
    const lena = await createChild();
    const anna = (await createSchoolAssistant()).profile;
    const sam = (await createSchoolAssistant()).profile;
    const window = (
      profileId: string,
      weekday: number,
      startTime: string,
      endTime: string,
    ) => ({ childId: lena.id, profileId, weekday, startTime, endTime });
    await prisma.childAssignment.createMany({
      data: [
        window(anna.id, 0, "08:00", "10:00"),
        window(anna.id, 0, "11:00", "12:00"),
        window(anna.id, 1, "00:00", "23:59"),
        window(sam.id, 0, "10:00", "12:00"),
      ],
    });
    const before = await prisma.childAssignment.count();

    await runCopy();

    const plansOf = async (profileId: string) =>
      (
        await prisma.assignmentPlan.findMany({
          where: { childId: lena.id, profileId },
          include: { blocks: true },
          orderBy: { weekday: "asc" },
        })
      ).map((p) => [p.weekday, formatIsoDateUtc(p.validFrom), times(p.blocks)]);
    expect(await plansOf(anna.id)).toEqual([
      [0, "2000-01-01", ["08:00-10:00", "11:00-12:00"]],
      // The old stand-in for "Ganzer Tag" becomes no times.
      [1, "2000-01-01", ["null-null"]],
    ]);
    expect(await plansOf(sam.id)).toEqual([[0, "2000-01-01", ["10:00-12:00"]]]);
    expect(await prisma.childAssignment.count()).toBe(before);
  });
});
