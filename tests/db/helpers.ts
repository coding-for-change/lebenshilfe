import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  EventType,
  Role,
  SchulbegleiterStatus,
  type Prisma,
  type PrismaClient,
} from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import { auditActor, entryAudit, entryChanges, recordAudit } from "@/lib/audit";
import { entryVersion } from "@/lib/entry-version";
import { TimesheetFacade } from "@/features/timesheet/facade";
import type { TestUser } from "../session";
import { isTestDatabaseName, requireTestDatabaseUrl } from "../test-database";

// One database per test run
// -------------------------
// resetDatabase() empties every table before each test. Two runs against the
// same database (two agents, two terminals, a watch run next to a coverage
// run) delete each other's rows halfway through a test, so every run that
// can overlap with another needs its own database.
//
// Without TEST_DATABASE_URL, a run that includes these tests starts its own:
// the "db" project in vitest.config.mts has a global setup
// (tests/db/global-setup.ts) that starts a throwaway MySQL 8 in Docker on a
// free port, applies the migrations, runs the tests against it and removes
// the container with its volume at the end. Without Docker the run fails and
// says so; the database tests never skip. A run without files below tests/db/
// starts nothing.
//
// With TEST_DATABASE_URL set (as in CI), nothing starts: the tests use that
// database's server, and the database must already have the migrations
// (DATABASE_URL=$TEST_DATABASE_URL npx prisma migrate deploy).
//
// The database name must end in "_test" or start with "test_"
// (tests/test-database.ts; tests/setup.ts and resetDatabase() refuse any
// other). Within one run the test files run in parallel, but each Vitest
// worker runs one file at a time against a database of its own on that
// server (lebenshilfe_w1_test, lebenshilfe_w2_test, …; workerDatabaseUrl()),
// which the global setup creates, so the files of a single run never
// collide.
//
// Factories
// ---------
// Every factory writes with the Prisma client, not through actions, so a test
// does not depend on the code it tests, and returns the created row. A factory
// takes the ids of the rows it belongs to as arguments (createSchedule(childId),
// createVertretung(childId, substituteProfileId), …), then one optional object
// with any other column under its Prisma field name. createEntry and
// signedEntry take userId inside that object. Date columns take "YYYY-MM-DD"
// or a Date at UTC midnight (see dateOnly). The defaults describe Monday
// 2 November 2026, 08:00-12:00, so an entry, an assignment, a Stundenplan
// block, a Vertretung and a sick day made with defaults fall on the same slot,
// in a month that has ended.
//
// Because they skip the app, factories can make rows the app never makes.
// Where one does, its doc comment says so:
// - createEntry: a WORK entry with neither a child nor a pool.
// - signedEntry: one signature key per row; the app shares one key between
//   the rows of a WORK entry for several children, and between the entries a
//   Schulbegleiter confirms at once.
// - createInvitation with role SCHOOL_ASSISTANT: an invitation without the
//   pending profile the app always creates first (use
//   createInvitedSchoolAssistant for the real thing).
// - legacyMoveToAnotherPerson: an entry an admin's edit gave to another
//   Schulbegleiter, which the app refuses since 2026-12-21 but old data
//   still has.
//
// Origin: describeDb and resetDatabase from tests/db/helpers.ts on
// feat/data-subject-export (#381). createUser, createSchoolAssistant,
// createChild, assign and createEntry come with the Schulbegleiter deletion
// tests (#378); SIGNATURE, auditRecords and ok()/asText() come with the audit
// log tests (#380). The other factories and dateOnly are new here; assign()
// now sets 08:00-12:00 instead of the schema's 08:00-14:00.

/**
 * describe() for tests against the test database (TEST_DATABASE_URL, see
 * tests/setup.ts). When TEST_DATABASE_URL is not set, the "db" project in
 * vitest.config.mts starts a throwaway MySQL before these tests run
 * (tests/db/global-setup.ts). Without a test database the file fails, with a
 * message that says how to get one: the database tests never skip.
 */
export function describeDb(name: string, tests: () => void): void {
  requireTestDatabaseUrl(process.env);
  describe(name, tests);
}

/**
 * Empties every table except Prisma's migration history. It asks the database
 * for the tables, so tables added by later migrations are emptied too. Only
 * tables with a row get a DELETE: one query looks into all of them at once,
 * and most tests write to a few tables only.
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
    if (tables.length === 0) return;
    const withRows = (
      await tx.$queryRawUnsafe<{ name: string }[]>(
        tables
          .map(
            ({ name }) => `(SELECT '${name}' AS name FROM \`${name}\` LIMIT 1)`,
          )
          .join(" UNION ALL "),
      )
    )
      .map(({ name }) => name)
      .sort();
    if (withRows.length === 0) return;
    await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
    // A failed DELETE rolls the transaction back, but not this session
    // setting: without the finally the pooled connection would keep foreign
    // key checks off for the tests that use it next.
    try {
      for (const table of withRows) {
        await tx.$executeRawUnsafe(`DELETE FROM \`${table}\``);
      }
    } finally {
      await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
    }
  });
}

/** A signature as the timesheet forms send it (≥ 100 base64 characters). */
export const SIGNATURE = "A".repeat(120);

/** The default day of every factory: a Monday in a finished month. */
const DEFAULT_DAY = "2026-11-02";
/** Valid-from of the first Stundenplan and Zuweisung versions. */
const FIRST_VERSION = new Date("2000-01-01T00:00:00.000Z");

/** A date column's value: "YYYY-MM-DD" or a Date at UTC midnight. */
export type DateInput = string | Date;

/**
 * "2026-11-02" → 2026-11-02T00:00:00.000Z, the way the app stores date
 * columns (UTC midnight). A Date at UTC midnight is returned as it is.
 *
 * It throws on anything else, so a test cannot land on another day than it
 * names:
 * - text that is not YYYY-MM-DD, or a day that does not exist: Date would
 *   turn "2026-02-29" into 1 March and "2026-04-31" into 1 May;
 * - a Date with a time of day: the DATE column keeps only its UTC day, so
 *   new Date() at 00:30 in Berlin would be stored as yesterday.
 */
export function dateOnly(value: DateInput): Date {
  if (value instanceof Date) {
    const iso = Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (!iso?.endsWith("T00:00:00.000Z")) {
      throw new Error(
        `dateOnly: expected a Date at UTC midnight, got ${iso ?? "an invalid Date"}`,
      );
    }
    return value;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`dateOnly: expected YYYY-MM-DD, got "${value}"`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`dateOnly: there is no day "${value}"`);
  }
  return date;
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
      // Admins have 2FA set up, with the backup codes confirmed as saved.
      twoFactorEnabled: role !== Role.SCHOOL_ASSISTANT,
      twoFactorBackupCodesConfirmedAt:
        role !== Role.SCHOOL_ASSISTANT ? new Date() : null,
    },
  });
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    twoFactorEnabled: user.twoFactorEnabled,
    twoFactorBackupCodesConfirmedAt: user.twoFactorBackupCodesConfirmedAt,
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

/** What a test can set about a block of a weekly plan. */
type PlanBlockData = {
  id?: string;
  startTime?: string;
  endTime?: string;
  createdAt?: Date;
};

/** Block columns of a Zuweisung; both times null = the whole Stundenplan. */
type WindowData = Omit<PlanBlockData, "startTime" | "endTime"> & {
  startTime?: string | null;
  endTime?: string | null;
};

/**
 * Assigns a Schulbegleiter to a child on a weekday (Mon = 0), in their first
 * Zuweisung version for it (valid from 2000-01-01, created if needed).
 * Defaults: 08:00-12:00, like the other factories. Returns the block with its
 * child, Schulbegleiter and weekday.
 */
export async function assign(
  childId: string,
  profileId: string,
  weekday = 0,
  overrides: WindowData = {},
) {
  const key = { childId, profileId, weekday, validFrom: FIRST_VERSION };
  const plan = await prisma.assignmentPlan.upsert({
    where: { childId_profileId_weekday_validFrom: key },
    create: key,
    update: {},
  });
  const block = await prisma.assignmentPlanBlock.create({
    data: {
      planId: plan.id,
      startTime: "08:00",
      endTime: "12:00",
      ...overrides,
    },
  });
  return { ...block, childId, profileId, weekday };
}

/** What createEntry and signedEntry take: any Event column, and the user. */
export type EntryData = Omit<
  Partial<Prisma.EventUncheckedCreateInput>,
  "date"
> & { userId: string; date?: DateInput };

/**
 * An entry (Event) of a user. Defaults: WORK on 2026-11-02, 08:00-12:00,
 * no child, no pool, unsigned (signatureKey null, as an admin creates it).
 *
 * Unlike the app: the app never stores a WORK entry without a child or a
 * pool. The default is kept for tests that look only at a user's days; pass
 * childId or poolId when the entry should be one the app could have made
 * (signedEntry requires it).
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
 * app names the signature of a single entry
 * (signatures/events/<userId>/<uuid>.png). Pass signatureKey to choose it.
 *
 * Like the app, a WORK entry needs a childId or a poolId, and an INDIRECT
 * entry a childId; it throws otherwise. A SICK entry needs neither.
 *
 * Unlike the app, each call gets its own key. The app shares one key
 * - between the rows of a WORK entry for several children (one row per
 *   child): pass the first row's signatureKey to the others;
 * - between the entries a Schulbegleiter confirms at once after an admin
 *   created or changed them: signatures/events/<userId>/confirm-<uuid>.png.
 */
export async function signedEntry(data: EntryData) {
  const type = data.type ?? EventType.WORK;
  if (
    (type === EventType.WORK && !data.childId && !data.poolId) ||
    (type === EventType.INDIRECT && !data.childId)
  ) {
    throw new Error(
      `signedEntry: the app signs no ${type} entry without ${type === EventType.WORK ? "a childId or a poolId" : "a childId"}`,
    );
  }
  return createEntry({
    signatureKey: `signatures/events/${data.userId}/${randomUUID()}.png`,
    ...data,
  });
}

/**
 * What an admin's edit stored when it gave the entry `entryId` to the user
 * `toUserId`, with its audit records, before such an edit was refused
 * (2026-12-21, ChildrenFacade.updateWorkEventAsAdmin): old data still has
 * it. A signed entry was soft-deleted and replaced by an unsigned correction
 * of the other person, linked to the same request; an unsigned one changed
 * hands in place. Returns the entry that is the other person's now.
 *
 * Unlike the app: the app no longer makes such entries.
 */
export async function legacyMoveToAnotherPerson(
  entryId: string,
  toUserId: string,
  admin: TestUser,
) {
  const actor = auditActor(admin);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.event.findUniqueOrThrow({
      where: { id: entryId },
    });
    if (existing.signatureKey) {
      await tx.event.update({
        where: { id: entryId },
        data: { deleted: true },
      });
      const replacement = await tx.event.create({
        data: {
          childId: existing.childId,
          userId: toUserId,
          type: existing.type,
          date: existing.date,
          startTime: existing.startTime,
          endTime: existing.endTime,
          note: existing.note,
          replacesEventId: existing.id,
          requestId: existing.requestId,
        },
      });
      await recordAudit(tx, [
        entryAudit("ENTRY_UPDATED", actor, existing, {
          mode: "replaced",
          replacementEventId: replacement.id,
          ...entryChanges(existing, replacement),
        }),
        entryAudit("ENTRY_CREATED", actor, replacement),
      ]);
      return replacement;
    }
    const moved = await tx.event.update({
      where: { id: entryId },
      data: { userId: toUserId },
    });
    await recordAudit(
      tx,
      entryAudit("ENTRY_UPDATED", actor, existing, {
        mode: "in-place",
        ...entryChanges(existing, moved),
      }),
    );
    return moved;
  });
}

/**
 * A handed-over month (MonthlyReport): it locks the user's entries in that
 * month. Defaults: November 2026, supervisor "Lehrkraft", a signature key in
 * the app's folder (signatures/monthly/<userId>/<yyyy>-<mm>.png, the key the
 * app used before each hand-over got a key of its own,
 * signatures/monthly/<userId>/<yyyy>-<mm>-<uuid>.png). One per user and month
 * (unique).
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
 * One block of a child's Stundenplan. Defaults: Monday (weekday 0, Mon = 0 …
 * Sun = 6), 08:00-12:00, in the weekday's version valid from 2000-01-01
 * (created on first use, like the migration does for existing data), so it
 * applies to every test date. Returns the block with its child and weekday.
 */
export async function createSchedule(
  childId: string,
  { weekday = 0, ...overrides }: PlanBlockData & { weekday?: number } = {},
) {
  const key = { childId, weekday, validFrom: FIRST_VERSION };
  const plan = await prisma.schedulePlan.upsert({
    where: { childId_weekday_validFrom: key },
    create: key,
    update: {},
  });
  const block = await prisma.schedulePlanBlock.create({
    data: {
      planId: plan.id,
      startTime: "08:00",
      endTime: "12:00",
      ...overrides,
    },
  });
  return { ...block, childId, weekday };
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
 * A planned Vertretung: substituteProfileId covers for replacedProfileId with
 * the child on one day. Defaults: 2026-11-02, 08:00-12:00 (pass startTime and
 * endTime null for all of the replaced person's time).
 *
 * Without replacedProfileId it replaces a new Schulbegleiter who has a
 * Zuweisung with the child on that date only, for the whole Stundenplan. With
 * one, their Zuweisung is up to the test (assign()): without it the
 * Vertretung covers nothing, as after a removed Zuweisung.
 */
export async function createVertretung(
  childId: string,
  substituteProfileId: string,
  {
    date,
    replacedProfileId,
    ...overrides
  }: Omit<
    Partial<Prisma.VertretungUncheckedCreateInput>,
    "childId" | "substituteProfileId" | "date"
  > & { date?: DateInput } = {},
) {
  const day = dateOnly(date ?? DEFAULT_DAY);
  if (!replacedProfileId) {
    const { profile } = await createSchoolAssistant();
    await prisma.assignmentDay.create({
      data: {
        childId,
        profileId: profile.id,
        date: day,
        blocks: { create: { startTime: null, endTime: null } },
      },
    });
    replacedProfileId = profile.id;
  }
  return prisma.vertretung.create({
    data: {
      childId,
      substituteProfileId,
      replacedProfileId,
      startTime: "08:00",
      endTime: "12:00",
      ...overrides,
      date: day,
    },
  });
}

/**
 * An open invitation, and nothing else. The role has no default; say which:
 * - ADMIN or OWNER: what the app sends to a new admin or Hauptadmin.
 * - SCHOOL_ASSISTANT: an invitation WITHOUT the pending profile that the app
 *   always creates first. Signing up with it gives a Schulbegleiter account
 *   that no profile is linked to (src/lib/auth.ts only logs that). Use it for
 *   that case only; createInvitedSchoolAssistant() makes a Schulbegleiter
 *   invitation the way the app does.
 *
 * Defaults: a new example.test address, a random 128-character token (as the
 * app makes them), valid for 7 days from now (Date.now(), so it follows fake
 * timers), unused. Expired: expiresAt in the past; revoked: expiresAt
 * new Date(0). Unlike the app, it leaves other open invitations for the same
 * email open, and records no audit entry.
 */
export async function createInvitation(
  overrides: Partial<Prisma.InvitationUncheckedCreateInput> & { role: Role },
) {
  if (!overrides?.role) {
    throw new Error(
      "createInvitation: pass the role. For a Schulbegleiter as the app invites them (pending profile, then the invitation), use createInvitedSchoolAssistant(); role SCHOOL_ASSISTANT here makes an invitation without a profile.",
    );
  }
  return prisma.invitation.create({
    data: {
      email: `${randomUUID()}@example.test`,
      token: randomBytes(64).toString("hex"),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      isUsed: false,
      ...overrides,
    },
  });
}

/**
 * A Schulbegleiter the way an admin invites one
 * (src/use-cases/create-school-assistant.ts): first the profile, status
 * INVITATION_PENDING and no account (userId null), then an open
 * SCHOOL_ASSISTANT invitation for the same email. Signing up with
 * invitation.token links the profile and marks it ACCEPTED.
 *
 * Defaults: a new example.test address and the name "Schulbegleiter <tag>".
 * Other profile columns go in the object, invitation columns in `invitation`
 * (createInvitation's defaults). Returns { profile, invitation }.
 */
export async function createInvitedSchoolAssistant({
  invitation = {},
  ...profile
}: Omit<
  Partial<Prisma.SchoolAssistantProfileUncheckedCreateInput>,
  "userId" | "status"
> & {
  invitation?: Omit<
    Partial<Prisma.InvitationUncheckedCreateInput>,
    "email" | "role"
  >;
} = {}) {
  const pending = await prisma.schoolAssistantProfile.create({
    data: {
      email: `${randomUUID()}@example.test`,
      name: `Schulbegleiter ${tag()}`,
      ...profile,
      userId: null,
      status: SchulbegleiterStatus.INVITATION_PENDING,
    },
  });
  const sent = await createInvitation({
    ...invitation,
    email: pending.email,
    role: Role.SCHOOL_ASSISTANT,
  });
  return { profile: pending, invitation: sent };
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

/**
 * How long holdLocks() and whileHeld() wait at most for a lock request to
 * wait for the held locks (or for the call to finish). Below Vitest's 5 s
 * test timeout, so a test that waits in vain fails with a message that says
 * so, and the held locks are released first.
 */
export const LOCK_WAIT_LIMIT_MS = 4_000;

/** How often holdLocks() asks MySQL whether a lock request waits. */
const LOCK_POLL_MS = 20;

/** Locks held open in a transaction by holdLocks(). */
export interface HeldLocks {
  /**
   * Resolves once `count` lock requests in this test's database wait, at
   * least one of them for the held locks (the others may wait for those
   * waiting ones, as a second call waits for a lock the first took before
   * it got stuck); `stop` (asked before every look) ends the wait early with
   * false. Throws after LOCK_WAIT_LIMIT_MS.
   */
  waitedForBy(
    count: number,
    stop?: { done: () => boolean; settled: Promise<unknown> },
  ): Promise<boolean>;
  /**
   * Runs `fn` in the held transaction, while it still holds the locks: the
   * next step of a writer whose first lock is held, for example the insert
   * that follows an admin's child lock.
   */
  run<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
  /** Commits the transaction, which releases the locks. */
  release(): Promise<void>;
}

/**
 * Runs `hold` in a transaction on a connection of its own and keeps the
 * transaction open, with its locks, until release().
 *
 * waitedForBy() tells when other connections wait for those locks. It asks
 * MySQL every LOCK_POLL_MS: performance_schema.data_lock_waits lists every
 * lock request that waits, with the thread that holds the lock it waits
 * for. Only requests on tables of this test's database count, and only once
 * one of them waits for this transaction's thread, so a wait in another
 * database on the same server (another test run, another worker) never does.
 * While the locks are held, nothing that waits can stop waiting, so the
 * count only grows. (INNODB_TRX would not do: InnoDB refreshes it at most
 * every 0.1 s, so it can still show a wait that has ended.)
 */
export async function holdLocks(
  hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<HeldLocks> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held!: (thread: bigint) => void;
  const holding = new Promise<bigint>((resolve) => (held = resolve));
  let heldTx!: Prisma.TransactionClient;
  const holder = prisma.$transaction(
    async (tx) => {
      heldTx = tx;
      await hold(tx);
      const [{ thread }] = await tx.$queryRaw<{ thread: bigint }[]>`
        SELECT PS_CURRENT_THREAD_ID() AS thread`;
      held(thread);
      await released;
    },
    { timeout: 30_000 },
  );
  // A failed `hold` ends the wait too, instead of hanging.
  const thread = await Promise.race([holding, holder.then(() => holding)]);

  const waiting = async () => {
    const [{ requests, onHeld }] = await prisma.$queryRaw<
      { requests: bigint; onHeld: bigint }[]
    >`
      SELECT COUNT(DISTINCT w.REQUESTING_ENGINE_LOCK_ID) AS requests,
        COUNT(DISTINCT CASE WHEN w.BLOCKING_THREAD_ID = ${thread}
          THEN w.REQUESTING_ENGINE_LOCK_ID END) AS onHeld
      FROM performance_schema.data_lock_waits w
      JOIN performance_schema.data_locks requested
        ON requested.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
      WHERE requested.OBJECT_SCHEMA = DATABASE()`;
    return onHeld > 0 ? Number(requests) : 0;
  };

  return {
    async waitedForBy(count, stop) {
      const deadline = Date.now() + LOCK_WAIT_LIMIT_MS;
      for (;;) {
        if (stop?.done()) return false;
        if ((await waiting()) >= count) return true;
        if (Date.now() >= deadline) {
          throw new Error(
            `Expected ${count} lock request(s) to wait, one for the held locks, within ${LOCK_WAIT_LIMIT_MS} ms, but saw ${await waiting()}.`,
          );
        }
        const pause = new Promise((resolve) =>
          setTimeout(resolve, LOCK_POLL_MS),
        );
        await (stop ? Promise.race([pause, stop.settled]) : pause);
      }
    },
    run(fn) {
      return fn(heldTx);
    },
    async release() {
      release();
      await holder;
    },
  };
}

/**
 * Runs `hold` in a transaction and keeps it open, with its locks, while
 * `act` runs on another connection (holdLocks()). Tells whether `act` waited
 * for those locks: "waiting" once MySQL shows one of its lock requests
 * waiting for them, "done" when it finished first. Then commits and returns
 * what `act` returned. Fails when `act` neither finishes nor waits within
 * LOCK_WAIT_LIMIT_MS.
 *
 * `whileWaiting` runs once `act` is seen waiting, before the locks are
 * released: the place to check that nothing has changed yet.
 *
 * `waiters`: for an `act` of several calls at once, how many of them must be
 * stuck before the locks are released (HeldLocks.waitedForBy()): each
 * waiting for the held locks, or for a lock another one took. So the race
 * the test is about plays out the same way every time, not by timing.
 */
export async function whileHeld<T>(
  hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
  act: () => Promise<T>,
  {
    whileWaiting,
    waiters = 1,
  }: { whileWaiting?: () => Promise<void>; waiters?: number } = {},
) {
  const held = await holdLocks(hold);
  const acting = act();
  let finished = false;
  const settled = acting.then(
    () => (finished = true),
    () => (finished = true),
  );

  let outcome: "done" | "waiting";
  try {
    const waited = await held.waitedForBy(waiters, {
      done: () => finished,
      settled,
    });
    outcome = waited ? "waiting" : "done";
    if (waited) await whileWaiting?.();
  } catch (error) {
    await held.release();
    await settled;
    throw error;
  }
  await held.release();
  return { outcome, result: await acting };
}

/**
 * The version of entry `id` as a screen shows it now (entryVersion), for a
 * save that sends it back: an admin's edit, the Schulbegleiter's
 * confirmation. Returns once the clock is past it: a person takes longer than
 * a millisecond between seeing an entry and the next change, a test may not,
 * and two writes in one millisecond would share a version. Under fake timers
 * the test's clock is not the one the database writes with, so it does not
 * wait; such a test reads the version right before it saves.
 */
export async function shownVersion(id: string): Promise<string> {
  const version = entryVersion(
    await prisma.event.findUniqueOrThrow({
      where: { id },
      select: { updatedAt: true },
    }),
  );
  while (!vi.isFakeTimers() && Date.now() <= Date.parse(version)) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return version;
}

/**
 * The entries `ids` as "Änderungen bestätigen" shows and sends them: each
 * with its version now (shownVersion).
 */
export async function shownEntries(ids: string[]) {
  const entries = [];
  for (const id of ids) entries.push({ id, version: await shownVersion(id) });
  return entries;
}

/**
 * Every entry awaiting the Schulbegleiter's confirmation, as "Änderungen
 * bestätigen" lists and sends them (shownEntries): the confirmation signs
 * only the whole list as it was shown.
 */
export async function shownAwaitingConfirmation(userId: string) {
  const listed = await TimesheetFacade.listEntriesAwaitingConfirmation(userId);
  return shownEntries(listed.map((entry) => entry.id));
}

/**
 * The user's live entries of the month as the hand-over dialog counts and
 * sends them (#524): each with its version now (shownVersion). Put it into
 * the hand-over's input right before the hand-over.
 */
export async function shownMonth(userId: string, year: number, month: number) {
  const entries = await prisma.event.findMany({
    where: {
      userId,
      deleted: false,
      date: {
        gte: new Date(Date.UTC(year, month - 1, 1)),
        lt: new Date(Date.UTC(year, month, 1)),
      },
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return shownEntries(entries.map((entry) => entry.id));
}

/**
 * The hand-over's input with the month's entries as the dialog shows and
 * sends them (shownMonth): a hand-over of the month as it is now.
 */
export async function asShown<T extends { year: number; month: number }>(
  userId: string,
  input: T,
) {
  return {
    ...input,
    entries: await shownMonth(userId, input.year, input.month),
  };
}

export async function auditRecords(where: Prisma.AuditLogWhereInput = {}) {
  return prisma.auditLog.findMany({ where, orderBy: { id: "asc" } });
}

/** Unwraps a Server Action result, failing the test on { ok: false }. */
export function ok<T>(result: ActionResult<T>): T {
  if (!result.ok) expect.fail(`action failed: ${result.error}`);
  return result.data;
}

/**
 * The Schulbegleiter's "Ja" to the entry form's question when the name typed
 * for a Vertretung or indirect service is that of a child they see
 * (src/lib/own-child-answer.ts, decided 2026-12-24), to spread into the
 * input: `{ ...vertretung, ...yesFor(childId) }`.
 */
export function yesFor(childId: string) {
  return { ownChildAnswer: { answer: "yes" as const, childId } };
}

/** "Nein, ein anderes Kind" to the same question (yesFor). */
export const NOT_MY_CHILD = { ownChildAnswer: { answer: "no" as const } };

/**
 * A "Gleicher Name" note on the entry, as the app wrote them from 2026-12-23
 * until the entry form began to ask the Schulbegleiter (2026-12-24). The app
 * no longer reads or writes them; old rows stay in the database until a
 * later migration drops the table.
 */
export async function createOldSharedNameNote(eventId: string) {
  return prisma.sharedNameCheck.create({ data: { eventId } });
}

/** All of a value as text, to check that something is not in it. */
export function asText(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    typeof v === "bigint" ? v.toString() : v,
  );
}
