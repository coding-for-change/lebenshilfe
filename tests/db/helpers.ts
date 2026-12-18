import { randomBytes, randomUUID } from "node:crypto";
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

// One database per test run
// -------------------------
// resetDatabase() empties every table before each test. Two runs against the
// same database (two agents, two terminals, a watch run next to a coverage
// run) delete each other's rows halfway through a test, so every run that
// can overlap with another needs its own database. Start a throwaway MySQL 8
// with a unique name on a free port (never a shared development database):
//
//   docker run -d --name lebenshilfe-test-<you> -e MYSQL_ROOT_PASSWORD=test \
//     -e MYSQL_DATABASE=lebenshilfe_test -p 127.0.0.1:<port>:3306 mysql:8
//   until docker exec lebenshilfe-test-<you> mysqladmin ping -uroot -ptest --silent; do sleep 1; done
//   export TEST_DATABASE_URL=mysql://root:test@127.0.0.1:<port>/lebenshilfe_test
//   DATABASE_URL=$TEST_DATABASE_URL npx prisma migrate deploy
//   npm test                      # or: npm run test:coverage
//   docker rm -f lebenshilfe-test-<you>
//
// The database name must contain "test" (tests/setup.ts refuses any other).
// Within one run the test files run one at a time (fileParallelism: false in
// vitest.config.mts), so the files of a single run never collide.
//
// Factories
// ---------
// Every factory writes with the Prisma client, not through actions, so a test
// does not depend on the code it tests, and returns the created row. A factory
// takes the ids of the rows it belongs to as arguments (createSchedule(childId),
// createVertretung(childId, substituteProfileId), …), then one optional object
// with any other column under its Prisma field name. createEntry and
// signedEntry take userId inside that object. Date columns take "YYYY-MM-DD"
// or a Date (see dateOnly). The defaults describe Monday 2 November 2026,
// 08:00-12:00, so an entry, a Stundenplan block, a Vertretung and a sick day
// made with defaults fall on the same slot, in a month that has ended.
//
// Origin: describeDb and resetDatabase from tests/db/helpers.ts on
// feat/data-subject-export (#381). createUser, createSchoolAssistant,
// createChild, assign and createEntry come with the Schulbegleiter deletion
// tests (#378); SIGNATURE, auditRecords and ok()/asText() come with the audit
// log tests (#380). The other factories and dateOnly are new here.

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
    for (const { name } of tables) {
      await tx.$executeRawUnsafe(`DELETE FROM \`${name}\``);
    }
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
  });
}

/** A signature as the timesheet forms send it (≥ 100 base64 characters). */
export const SIGNATURE = "A".repeat(120);

/** The default day of every factory: a Monday in a finished month. */
const DEFAULT_DAY = "2026-11-02";

/** A date column's value: "YYYY-MM-DD" or a Date. */
export type DateInput = string | Date;

/**
 * "2026-11-02" → 2026-11-02T00:00:00.000Z, the way the app stores date
 * columns (UTC midnight). A Date is returned as it is.
 */
export function dateOnly(value: DateInput): Date {
  if (value instanceof Date) return value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`dateOnly: expected YYYY-MM-DD, got "${value}"`);
  }
  return new Date(`${value}T00:00:00.000Z`);
}

/** A short random tag that keeps default names apart. */
function tag() {
  return randomUUID().slice(0, 6);
}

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

/** What createEntry and signedEntry take: any Event column, and the user. */
export type EntryData = Omit<
  Partial<Prisma.EventUncheckedCreateInput>,
  "date"
> & { userId: string; date?: DateInput };

/**
 * An entry (Event) of a user. Defaults: WORK on 2026-11-02, 08:00-12:00,
 * no child, no pool, unsigned (signatureKey null, as an admin creates it).
 */
export async function createEntry({ date, ...data }: EntryData) {
  return prisma.event.create({
    data: {
      type: EventType.WORK,
      startTime: "08:00",
      endTime: "12:00",
      ...data,
      date: dateOnly(date ?? DEFAULT_DAY),
    },
  });
}

/**
 * createEntry, signed by the Schulbegleiter: signatureKey is set the way the
 * app names it (signatures/events/<userId>/<uuid>.png). Pass signatureKey to
 * choose it.
 */
export async function signedEntry(data: EntryData) {
  return createEntry({
    signatureKey: `signatures/events/${data.userId}/${randomUUID()}.png`,
    ...data,
  });
}

/**
 * A handed-over month (MonthlyReport): it locks the user's entries in that
 * month. Defaults: November 2026, supervisor "Lehrkraft", the signature key
 * the app uses (signatures/monthly/<userId>/<yyyy>-<mm>.png). One per user and
 * month (unique).
 */
export async function createMonthlyReport(
  userId: string,
  overrides: Omit<
    Partial<Prisma.MonthlyReportUncheckedCreateInput>,
    "userId"
  > = {},
) {
  const year = overrides.year ?? 2026;
  const month = overrides.month ?? 11;
  return prisma.monthlyReport.create({
    data: {
      userId,
      year,
      month,
      supervisorName: "Lehrkraft",
      supervisorSignatureKey: `signatures/monthly/${userId}/${year}-${String(month).padStart(2, "0")}.png`,
      ...overrides,
    },
  });
}

/**
 * A school. Defaults: name "Schule <tag>", no address, no coordinates, no
 * holiday plan.
 */
export async function createSchool(
  overrides: Partial<Prisma.SchoolUncheckedCreateInput> = {},
) {
  return prisma.school.create({
    data: { name: `Schule ${tag()}`, ...overrides },
  });
}

/** A cost bearer (Kostentraeger). Defaults: name "Kostenträger <tag>". */
export async function createCostBearer(
  overrides: Partial<Prisma.KostentraegerUncheckedCreateInput> = {},
) {
  return prisma.kostentraeger.create({
    data: { name: `Kostenträger ${tag()}`, ...overrides },
  });
}

/**
 * A pool. Defaults: name "Pool <tag>", and a new school and a new cost bearer
 * unless schoolId / kostentraegerId are given. childIds and profileIds
 * (Schulbegleiter profile ids, not user ids) join the pool by setting their
 * poolId; an unknown id throws. Returns the pool row.
 */
export async function createPool({
  childIds = [],
  profileIds = [],
  ...overrides
}: Omit<
  Partial<Prisma.PoolUncheckedCreateInput>,
  "children" | "assistants" | "events"
> & { childIds?: string[]; profileIds?: string[] } = {}) {
  const pool = await prisma.pool.create({
    data: {
      name: `Pool ${tag()}`,
      ...overrides,
      schoolId: overrides.schoolId ?? (await createSchool()).id,
      kostentraegerId:
        overrides.kostentraegerId ?? (await createCostBearer()).id,
    },
  });
  const children = await prisma.child.updateMany({
    where: { id: { in: childIds } },
    data: { poolId: pool.id },
  });
  const profiles = await prisma.schoolAssistantProfile.updateMany({
    where: { id: { in: profileIds } },
    data: { poolId: pool.id },
  });
  if (
    children.count !== new Set(childIds).size ||
    profiles.count !== new Set(profileIds).size
  ) {
    throw new Error("createPool: a child or profile id does not exist");
  }
  return pool;
}

/** One holiday of a HolidayPlan. */
export type HolidayInput = {
  name?: string | null;
  startDate: DateInput;
  endDate: DateInput;
};

/**
 * A holiday plan with its holidays. Defaults: name "Ferienplan <tag>", no
 * holidays; a holiday's name defaults to null. Returns the plan with
 * `holidays` (sorted by start date). Link a school with
 * createSchool({ holidayPlanId }).
 */
export async function createHolidayPlan({
  name,
  holidays = [],
}: { name?: string; holidays?: HolidayInput[] } = {}) {
  return prisma.holidayPlan.create({
    data: {
      name: name ?? `Ferienplan ${tag()}`,
      holidays: {
        create: holidays.map((holiday) => ({
          name: holiday.name ?? null,
          startDate: dateOnly(holiday.startDate),
          endDate: dateOnly(holiday.endDate),
        })),
      },
    },
    include: { holidays: { orderBy: { startDate: "asc" } } },
  });
}

/** A workshop. Defaults: name "Workshop <tag>", no description. */
export async function createWorkshop(
  overrides: Partial<Prisma.WorkshopUncheckedCreateInput> = {},
) {
  return prisma.workshop.create({
    data: { name: `Workshop ${tag()}`, ...overrides },
  });
}

/**
 * One block of a child's Stundenplan (Schedule). Defaults: Monday
 * (weekday 0, Mon = 0 … Sun = 6), 08:00-12:00.
 */
export async function createSchedule(
  childId: string,
  overrides: Omit<Partial<Prisma.ScheduleUncheckedCreateInput>, "childId"> = {},
) {
  return prisma.schedule.create({
    data: {
      childId,
      weekday: 0,
      startTime: "08:00",
      endTime: "12:00",
      ...overrides,
    },
  });
}

/**
 * A child's sick day (ChildAbsence). Defaults: 2026-11-02, no note, entered by
 * an admin (createdByUserId null; a Schulbegleiter's report sets their user
 * id). One per child and day (unique).
 */
export async function createAbsence(
  childId: string,
  {
    date,
    ...overrides
  }: Omit<
    Partial<Prisma.ChildAbsenceUncheckedCreateInput>,
    "childId" | "date"
  > & { date?: DateInput } = {},
) {
  return prisma.childAbsence.create({
    data: { childId, ...overrides, date: dateOnly(date ?? DEFAULT_DAY) },
  });
}

/**
 * A planned Vertretung (ChildVertretung): the Schulbegleiter with
 * substituteProfileId covers the child on one day. Defaults: 2026-11-02,
 * 08:00-12:00.
 */
export async function createVertretung(
  childId: string,
  substituteProfileId: string,
  {
    date,
    ...overrides
  }: Omit<
    Partial<Prisma.ChildVertretungUncheckedCreateInput>,
    "childId" | "substituteProfileId" | "date"
  > & { date?: DateInput } = {},
) {
  return prisma.childVertretung.create({
    data: {
      childId,
      substituteProfileId,
      startTime: "08:00",
      endTime: "12:00",
      ...overrides,
      date: dateOnly(date ?? DEFAULT_DAY),
    },
  });
}

/**
 * An open invitation. Defaults: a new example.test address, role
 * SCHOOL_ASSISTANT, a random 128-character token (as the app makes them),
 * valid for 7 days from now (Date.now(), so it follows fake timers), unused.
 * Expired: expiresAt in the past; revoked: expiresAt new Date(0).
 */
export async function createInvitation(
  overrides: Partial<Prisma.InvitationUncheckedCreateInput> = {},
) {
  return prisma.invitation.create({
    data: {
      email: `${randomUUID()}@example.test`,
      token: randomBytes(64).toString("hex"),
      role: Role.SCHOOL_ASSISTANT,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      isUsed: false,
      ...overrides,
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
