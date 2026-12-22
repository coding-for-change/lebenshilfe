import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { holidayRefusal } from "./school-holiday";
import { formatIsoDateUtc } from "./utils";

// No direct work on a day the school is off (#424; the rule is in
// school-holiday.ts). Every way direct work for a child is made checks it:
// the Schulbegleiter's form, a Vertretung with a matched name, the admin's
// new entry, a correction that moves an entry to another day, and the
// admin's decision on a Vertretung request. Pool work is checked the same way
// against the school of the pool (decided 2026-12-21): the Schulbegleiter's
// pool entry and a correction that moves it to another day. Shared by the
// features that write entries (children, timesheet, vertretung-requests);
// each calls it from its services, and the rule (refuse) sits in its facade,
// as for the overlap check (entry-overlap.ts).

type Db = Prisma.TransactionClient;

/**
 * The holiday of the plan of the school `school` picks that covers `date`
 * (UTC midnight), or null. Of several, the one holidayOn picks.
 */
function findHolidayOfSchool(
  db: Db,
  school: Prisma.SchoolWhereInput,
  date: Date,
): Promise<{ name: string | null } | null> {
  return db.holidayPlanEntry.findFirst({
    where: {
      startDate: { lte: date },
      endDate: { gte: date },
      plan: { schools: { some: school } },
    },
    select: { name: true },
    orderBy: [{ startDate: "desc" }, { endDate: "asc" }, { id: "asc" }],
  });
}

/**
 * The holiday of the plan of the child's school that covers `date` (UTC
 * midnight), or null: also for a child without a school, or a school without
 * a plan. Of several, the one holidayOn picks.
 */
export async function findHolidayOfChild(
  db: Db,
  childId: string,
  date: Date,
): Promise<{ name: string | null } | null> {
  return findHolidayOfSchool(db, { children: { some: { id: childId } } }, date);
}

/**
 * The holiday of the plan of the pool's school that covers `date` (UTC
 * midnight), or null: also for a school without a plan. Of several, the one
 * holidayOn picks.
 */
export async function findHolidayOfPool(
  db: Db,
  poolId: string,
  date: Date,
): Promise<{ name: string | null } | null> {
  return findHolidayOfSchool(db, { pools: { some: { id: poolId } } }, date);
}

/** The refusal for direct work on `date` (UTC midnight) on `holiday`. */
export function entryHolidayRefusal(
  date: Date,
  holiday: { name: string | null },
): string {
  return holidayRefusal(formatIsoDateUtc(date), holiday.name);
}
