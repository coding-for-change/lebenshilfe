import { afterAll, beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { describeDb, resetDatabase } from "./helpers";

// Checks the database test setup itself: migrations applied, and
// resetDatabase() empties tables linked by foreign keys.
describeDb("resetDatabase", () => {
  // Start empty like every other database test: an earlier run (sign-in or
  // sign-up tests) can leave sessions behind, which made the counts below
  // depend on what ran before.
  beforeEach(resetDatabase);
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("empties every table, keeping the migration history", async () => {
    // A session references its user, so deleting the user first would fail
    // with foreign key checks on.
    await prisma.user.create({
      data: {
        id: "reset-user",
        name: "Reset Test",
        email: "reset@example.test",
        sessions: {
          create: {
            id: "reset-session",
            token: "reset-token",
            expiresAt: new Date("2030-01-01T00:00:00.000Z"),
          },
        },
      },
    });
    expect(await prisma.session.count()).toBe(1);

    await resetDatabase();

    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.session.count()).toBe(0);
    const [{ migrations }] = await prisma.$queryRawUnsafe<
      { migrations: bigint }[]
    >("SELECT COUNT(*) AS migrations FROM _prisma_migrations");
    expect(Number(migrations)).toBeGreaterThan(0);
  });
});
