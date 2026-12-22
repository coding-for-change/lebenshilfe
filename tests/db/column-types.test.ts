import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import {
  createChild,
  createEntry,
  createSchool,
  createSchoolAssistant,
  describeDb,
  resetDatabase,
} from "./helpers";

// What the database client hands back for the column types that billing and
// dates depend on: decimals as Prisma's Decimal with their exact digits,
// date columns as a Date at UTC midnight, timestamps to the millisecond,
// BIGINT as a bigint. These held with Prisma 6, whose query engine read the
// columns itself, and must still hold with Prisma 7, where the MariaDB driver
// adapter reads them (docs-internal/DECISIONS.md, "Prisma 7").

/** The digits of a Decimal, as MySQL stores them. */
const digits = (value: Prisma.Decimal | null) => value?.toFixed() ?? null;

describeDb("column types after a round trip through the database", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("returns the approved hours and weekly hours as exact Decimals", async () => {
    const child = await createChild({
      approvedDirectHours: 80.5,
      approvedIndirectHours: "3.34",
    });
    const { profile } = await createSchoolAssistant();
    await prisma.schoolAssistantProfile.update({
      where: { id: profile.id },
      data: { weeklyHours: new Prisma.Decimal("39.75") },
    });

    const stored = await prisma.child.findUniqueOrThrow({
      where: { id: child.id },
    });
    expect(stored.approvedDirectHours).toBeInstanceOf(Prisma.Decimal);
    expect(digits(stored.approvedDirectHours)).toBe("80.5");
    expect(digits(stored.approvedIndirectHours)).toBe("3.34");
    expect(Number(stored.approvedIndirectHours)).toBe(3.34);
    const { weeklyHours } =
      await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { id: profile.id },
      });
    expect(digits(weeklyHours)).toBe("39.75");
  });

  it("keeps all seven decimals of a school's coordinates", async () => {
    const school = await createSchool({ lat: 53.5511234, lng: "9.9937001" });
    const stored = await prisma.school.findUniqueOrThrow({
      where: { id: school.id },
    });
    expect(digits(stored.lat)).toBe("53.5511234");
    expect(digits(stored.lng)).toBe("9.9937001");
  });

  it("returns a date column as a Date at UTC midnight, and a timestamp to the millisecond", async () => {
    const { user } = await createSchoolAssistant();
    const entry = await createEntry({ userId: user.id, date: "2026-11-02" });
    const at = new Date("2026-11-02T07:15:30.123Z");
    await prisma.event.update({
      where: { id: entry.id },
      data: { createdAt: at },
    });

    const stored = await prisma.event.findUniqueOrThrow({
      where: { id: entry.id },
    });
    expect(stored.date.toISOString()).toBe("2026-11-02T00:00:00.000Z");
    expect(stored.createdAt.toISOString()).toBe("2026-11-02T07:15:30.123Z");
  });

  it("returns BIGINT columns as bigint", async () => {
    const lastRequest = BigInt("1798000000123");
    const limit = await prisma.rateLimit.create({
      data: { key: "column-types", count: 1, lastRequest },
    });
    const stored = await prisma.rateLimit.findUniqueOrThrow({
      where: { id: limit.id },
    });
    expect(stored.lastRequest).toBe(lastRequest);
  });

  it("returns the same types from raw queries", async () => {
    await createChild({ approvedDirectHours: 80.5 });
    await createChild({ approvedDirectHours: "3.34" });
    const { user } = await createSchoolAssistant();
    await createEntry({ userId: user.id, date: "2026-11-02" });

    const [row] = await prisma.$queryRawUnsafe<
      { total: Prisma.Decimal; children: bigint; day: Date }[]
    >(
      "SELECT (SELECT SUM(approvedDirectHours) FROM child) AS total, (SELECT COUNT(*) FROM child) AS children, (SELECT MIN(date) FROM event) AS day",
    );
    expect(row.total).toBeInstanceOf(Prisma.Decimal);
    expect(digits(row.total)).toBe("83.84");
    expect(row.children).toBe(BigInt(2));
    expect(row.day).toBeInstanceOf(Date);
    expect(row.day.toISOString()).toBe("2026-11-02T00:00:00.000Z");
  });
});
