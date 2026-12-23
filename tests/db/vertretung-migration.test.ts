import { readFileSync } from "node:fs";
import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  createChild,
  createSchoolAssistant,
  dateOnly,
  describeDb,
  resetDatabase,
} from "./helpers";

// The migration vertretung fills the table of the same name from the old
// Vertretungen, which did not say whom they replace. The test database already
// has the table (the migration ran while it was empty); this runs the
// migration's copy statements, read from the migration file, against sample
// rows.

const MIGRATION = "prisma/migrations/20261223110000_vertretung/migration.sql";

/** From the temporary table to its removal: everything that copies. */
function copyStatements(): string[] {
  const statements = readFileSync(MIGRATION, "utf8")
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((statement) => statement.trim());
  return statements.slice(
    statements.findIndex((s) => s.startsWith("CREATE TABLE `_old_vertretung`")),
    statements.findIndex((s) => s.startsWith("DROP TABLE")) + 1,
  );
}

async function runCopy() {
  for (const statement of copyStatements()) {
    await prisma.$executeRawUnsafe(statement);
  }
}

/** A Monday. */
const MONDAY = "2026-11-16";

/** A child at school on Mondays 08:00-10:00 and 10:15-12:00. */
async function fixture() {
  const child = await createChild();
  await prisma.schedule.createMany({
    data: [
      { childId: child.id, weekday: 0, startTime: "08:00", endTime: "10:00" },
      { childId: child.id, weekday: 0, startTime: "10:15", endTime: "12:00" },
    ],
  });
  const anna = (await createSchoolAssistant()).profile;
  const sam = (await createSchoolAssistant()).profile;
  const carl = await createSchoolAssistant();
  const assignOld = (profileId: string, startTime = "08:00") =>
    prisma.childAssignment.create({
      data: {
        childId: child.id,
        profileId,
        weekday: 0,
        startTime,
        endTime: "12:00",
      },
    });
  /** An old Vertretung by Carl, one row per block. */
  const cover = (...blocks: [string, string][]) =>
    prisma.childVertretung.createMany({
      data: blocks.map(([startTime, endTime]) => ({
        childId: child.id,
        substituteProfileId: carl.profile.id,
        date: dateOnly(MONDAY),
        startTime,
        endTime,
      })),
    });
  /** The new rows, as "replaced start-end", all by Carl on that Monday. */
  const copied = async () =>
    (
      await prisma.vertretung.findMany({
        where: {
          childId: child.id,
          substituteProfileId: carl.profile.id,
          date: dateOnly(MONDAY),
        },
      })
    )
      .map((v) => `${v.replacedProfileId} ${v.startTime}-${v.endTime}`)
      .sort();
  const oneDay = () =>
    prisma.assignmentDay.findMany({
      select: {
        childId: true,
        profileId: true,
        date: true,
        blocks: { select: { startTime: true, endTime: true } },
      },
    });
  return { child, anna, sam, carl, assignOld, cover, copied, oneDay };
}

const STUNDENPLAN: [string, string][] = [
  ["08:00", "10:00"],
  ["10:15", "12:00"],
];

describeDb("migration to Vertretungen that name whom they replace", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("replaces the one assigned that weekday, without times where they were the Stundenplan's", async () => {
    const f = await fixture();
    await f.assignOld(f.anna.id);
    await f.cover(...STUNDENPLAN);
    const before = await prisma.childVertretung.findMany();

    await runCopy();

    expect(await f.copied()).toEqual([`${f.anna.id} null-null`]);
    expect(await f.oneDay()).toEqual([]);
    // The old table stays as it was.
    expect(await prisma.childVertretung.findMany()).toEqual(before);
  });

  it("takes 00:00-23:59 for the whole day, and keeps other times row by row", async () => {
    const whole = await fixture();
    await whole.assignOld(whole.anna.id);
    await whole.cover(["00:00", "23:59"]);
    const part = await fixture();
    await part.assignOld(part.anna.id);
    await part.cover(["08:00", "09:00"], ["11:00", "12:00"]);

    await runCopy();

    expect(await whole.copied()).toEqual([`${whole.anna.id} null-null`]);
    expect(await part.copied()).toEqual([
      `${part.anna.id} 08:00-09:00`,
      `${part.anna.id} 11:00-12:00`,
    ]);
  });

  it("writes one row for each person assigned that weekday, never the substitute themselves", async () => {
    const f = await fixture();
    await f.assignOld(f.anna.id);
    await f.assignOld(f.anna.id, "10:15");
    await f.assignOld(f.sam.id);
    await f.assignOld(f.carl.profile.id);
    await f.cover(...STUNDENPLAN);

    await runCopy();

    expect(await f.copied()).toEqual(
      [`${f.anna.id} null-null`, `${f.sam.id} null-null`].sort(),
    );
  });

  it("makes the substitute a one-day Zuweisung when nobody is assigned", async () => {
    const whole = await fixture();
    await whole.cover(...STUNDENPLAN);

    await runCopy();

    expect(await whole.copied()).toEqual([]);
    expect(await whole.oneDay()).toEqual([
      {
        childId: whole.child.id,
        profileId: whole.carl.profile.id,
        date: dateOnly(MONDAY),
        blocks: [{ startTime: null, endTime: null }],
      },
    ]);
  });

  it("keeps the times of that one-day Zuweisung where they differ from the Stundenplan", async () => {
    const f = await fixture();
    await f.cover(["08:00", "09:00"], ["11:00", "12:00"]);

    await runCopy();

    const [day] = await f.oneDay();
    expect(day.blocks.map((b) => `${b.startTime}-${b.endTime}`).sort()).toEqual(
      ["08:00-09:00", "11:00-12:00"],
    );
  });

  it("leaves out a Vertretung the Schulbegleiter reported: their entry is the record", async () => {
    const f = await fixture();
    await f.assignOld(f.anna.id);
    await f.cover(...STUNDENPLAN);
    await prisma.pendingVertretungRequest.create({
      data: {
        kind: "VERTRETUNG",
        status: "RESOLVED",
        substituteUserId: f.carl.user.id,
        date: dateOnly(MONDAY),
        startTime: "08:00",
        endTime: "10:00",
        childNameText: "Mia Beispiel",
        signatureKey: "signatures/vertretung-requests/x.png",
        matchedChildId: f.child.id,
      },
    });

    await runCopy();

    expect(await f.copied()).toEqual([]);
    expect(await f.oneDay()).toEqual([]);
  });
});
