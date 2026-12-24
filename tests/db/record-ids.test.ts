import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { createVertretungRequestAction } from "@/features/vertretung-requests/actions";
import { createIndirectEventByNameAction } from "@/features/timesheet/actions";
import { actAs } from "../session";
import {
  SIGNATURE,
  assign,
  createAbsence,
  createChild,
  createHolidayPlan,
  createInvitation,
  createMonthlyReport,
  createOldSharedNameNote,
  createPool,
  createSchedule,
  createSchoolAssistant,
  createUser,
  createVertretung,
  createWorkshop,
  describeDb,
  ok,
  resetDatabase,
  yesFor,
} from "./helpers";

// A new record gets a purely random id, a version 4 UUID (decided
// 2026-12-23; tests/unit/record-ids.test.ts checks the schema).

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * The tables whose ids Prisma doesn't make: Better Auth writes those of its
 * own tables, and the audit log counts its records.
 */
const IDS_NOT_FROM_PRISMA = [
  "account",
  "audit_log",
  "session",
  "two_factor",
  "user",
  "verification",
];

/** Every table with an `id` column, but those above. */
async function tablesWithPrismaIds() {
  const tables = await prisma.$queryRawUnsafe<{ name: string }[]>(
    "SELECT table_name AS name FROM information_schema.columns WHERE table_schema = DATABASE() AND column_name = 'id' ORDER BY table_name",
  );
  return tables
    .map((t) => t.name)
    .filter((name) => !IDS_NOT_FROM_PRISMA.includes(name));
}

describeDb("the ids of new records", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T10:00:00.000Z"));
    await resetDatabase();
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  it("are version 4 UUIDs in every table whose ids Prisma makes", async () => {
    // A row in every such table: through the Schulbegleiter's own actions
    // where they write it, through the test factories otherwise.
    const { user: sb, profile } = await createSchoolAssistant();
    const own = await createChild({ firstName: "Kian", lastName: "Zweifach" });
    await createChild({ firstName: "Kian", lastName: "Zweifach" });
    const other = await createChild({
      firstName: "Lina",
      lastName: "Beispielkind",
    });
    await assign(own.id, profile.id);
    await createSchedule(own.id);
    await createSchedule(other.id);
    // A changed day of the plan, and of a Zuweisung (with the Vertretung).
    await prisma.scheduleDay.create({
      data: {
        childId: own.id,
        date: new Date("2026-11-05T00:00:00.000Z"),
        blocks: { create: { startTime: "08:00", endTime: "10:00" } },
      },
    });
    await createVertretung(other.id, profile.id, { date: "2026-11-06" });
    // The tables from before the plans had a history: the app only keeps
    // their rows.
    const old = { childId: own.id, startTime: "08:00", endTime: "12:00" };
    await prisma.schedule.create({ data: { ...old, weekday: 0 } });
    await prisma.childAssignment.create({
      data: { ...old, profileId: profile.id },
    });
    await prisma.childVertretung.create({
      data: {
        ...old,
        substituteProfileId: profile.id,
        date: new Date("2026-11-02T00:00:00.000Z"),
      },
    });
    await createAbsence(own.id, { date: "2026-11-03" });
    await createPool({ childIds: [], profileIds: [] });
    await createHolidayPlan({
      holidays: [{ startDate: "2026-12-24", endDate: "2026-12-31" }],
    });
    await createInvitation({ email: "neu@example.test", role: Role.ADMIN });
    const workshop = await createWorkshop();
    await prisma.workshopAttendance.create({
      data: {
        workshopId: workshop.id,
        profileId: profile.id,
        attendedOn: new Date("2026-11-04T00:00:00.000Z"),
      },
    });
    await prisma.consentEvent.create({
      data: { userId: sb.id, type: "privacy", granted: true },
    });
    await prisma.rateLimit.create({
      data: { key: "sign-in", count: 1, lastRequest: BigInt(0) },
    });
    await createMonthlyReport(sb.id, { year: 2026, month: 10 });
    actAs(sb);
    const day = {
      date: "2026-11-02",
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
    };
    // Matched on submission: the request and the entry (nothing is planned
    // for it). The own child confirmed: the entry.
    ok(
      await createVertretungRequestAction({
        ...day,
        childNameText: "Lina Beispielkind",
      }),
    );
    ok(
      await createIndirectEventByNameAction({
        ...day,
        startTime: "13:00",
        endTime: "14:00",
        childNameText: "Kian Zweifach",
        note: "Elterngespräch",
        ...yesFor(own.id),
      }),
    );
    // A "Gleicher Name" note, which the app no longer writes (2026-12-24),
    // but whose table is still there.
    await createOldSharedNameNote(
      (await prisma.event.findFirstOrThrow({ where: { childId: own.id } })).id,
    );
    await createUser(Role.ADMIN);

    const tables = await tablesWithPrismaIds();
    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables) {
      const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
        `SELECT id FROM \`${table}\``,
      );
      // Each table has a row, so none goes unchecked.
      expect(rows.length, table).toBeGreaterThan(0);
      for (const { id } of rows) expect(id, table).toMatch(UUID_V4);
    }
  });
});
