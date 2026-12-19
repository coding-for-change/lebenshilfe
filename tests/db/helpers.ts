import { randomUUID } from "node:crypto";
import { describe, expect } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  EventType,
  Role,
  type Prisma,
  type PrismaClient,
} from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import type { TestUser } from "../session";
import { isTestDatabaseName } from "../test-database";

// Origin: describeDb and resetDatabase from tests/db/helpers.ts on
// feat/data-subject-export (#381). createUser, createSchoolAssistant,
// createChild, assign and createEntry come with the Schulbegleiter deletion
// tests (#378); SIGNATURE, auditRecords and ok()/asText() come with the audit
// log tests (#380).

/** Runs only with a test database (TEST_DATABASE_URL, see tests/setup.ts). */
export const describeDb = describe.skipIf(!process.env.TEST_DATABASE_URL);

/**
 * Empties every table except Prisma's migration history. It asks the database
 * for the tables, so tables added by later migrations are emptied too.
 * It refuses to run on a database without a test name (tests/test-database.ts),
 * whoever calls it. `client` is for the tests of this function.
 */
export async function resetDatabase(client: PrismaClient = prisma) {
  // One connection for all statements, so the database checked is the one
  // emptied, and FOREIGN_KEY_CHECKS applies to the deletes.
  await client.$transaction(async (tx) => {
    const [{ name }] = await tx.$queryRawUnsafe<{ name: string | null }[]>(
      "SELECT DATABASE() AS name",
    );
    if (!name || !isTestDatabaseName(name)) {
      throw new Error(
        `resetDatabase() empties only a test database (its name must end in "_test" or start with "test_"), but is connected to "${name}".`,
      );
    }
    const tables = await tx.$queryRawUnsafe<{ name: string }[]>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> '_prisma_migrations' ORDER BY table_name",
    );
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
    // A failed DELETE rolls the transaction back, but not this session
    // setting: without the finally the pooled connection would keep foreign
    // key checks off for the tests that use it next.
    try {
      for (const { name } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM \`${name}\``);
      }
    } finally {
      await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
    }
  });
}

/** A signature as the timesheet forms send it (≥ 100 base64 characters). */
export const SIGNATURE = "A".repeat(120);

export async function createUser(
  role: Role,
  overrides: Partial<{ name: string; email: string }> = {},
): Promise<TestUser> {
  const id = randomUUID();
  const user = await prisma.user.create({
    data: {
      id,
      name: overrides.name ?? `${role} ${id.slice(0, 6)}`,
      email: overrides.email ?? `${id}@example.test`,
      role,
      twoFactorEnabled: role !== Role.SCHOOL_ASSISTANT,
    },
  });
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    twoFactorEnabled: user.twoFactorEnabled,
  };
}

/** A Schulbegleiter with an account and a profile. */
export async function createSchoolAssistant() {
  const user = await createUser(Role.SCHOOL_ASSISTANT);
  const profile = await prisma.schoolAssistantProfile.create({
    data: {
      email: user.email,
      name: user.name,
      userId: user.id,
      status: "ACCEPTED",
    },
  });
  return { user, profile };
}

export async function createChild(
  data: Partial<Prisma.ChildUncheckedCreateInput> = {},
) {
  return prisma.child.create({
    data: {
      firstName: "Mia",
      lastName: `Test${randomUUID().slice(0, 6)}`,
      ...data,
    },
  });
}

/** Assigns a Schulbegleiter to a child on a weekday (Mon = 0). */
export async function assign(childId: string, profileId: string, weekday = 0) {
  return prisma.childAssignment.create({
    data: { childId, profileId, weekday },
  });
}

export async function createEntry(
  data: Partial<Prisma.EventUncheckedCreateInput> & { userId: string },
) {
  return prisma.event.create({
    data: {
      type: EventType.WORK,
      date: new Date("2026-11-02T00:00:00.000Z"),
      startTime: "08:00",
      endTime: "12:00",
      ...data,
    },
  });
}

/**
 * Every row of every table (except Prisma's migration history), each table's
 * rows in a fixed order. Two snapshots are equal only if nothing was written in
 * between.
 */
export async function databaseSnapshot() {
  const tables = await prisma.$queryRawUnsafe<{ name: string }[]>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> '_prisma_migrations' ORDER BY table_name",
  );
  const snapshot: Record<string, unknown[]> = {};
  for (const { name } of tables) {
    const rows = await prisma.$queryRawUnsafe<unknown[]>(
      `SELECT * FROM \`${name}\``,
    );
    snapshot[name] = rows
      .map((row) => [asText(row), row] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, row]) => row);
  }
  return snapshot;
}

export async function auditRecords(where: Prisma.AuditLogWhereInput = {}) {
  return prisma.auditLog.findMany({ where, orderBy: { id: "asc" } });
}

/** Unwraps a Server Action result, failing the test on { ok: false }. */
export function ok<T>(result: ActionResult<T>): T {
  if (!result.ok) expect.fail(`action failed: ${result.error}`);
  return result.data;
}

/** All of a value as text, to check that something is not in it. */
export function asText(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    typeof v === "bigint" ? v.toString() : v,
  );
}
