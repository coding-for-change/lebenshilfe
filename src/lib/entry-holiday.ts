import "server-only";

import type { Prisma } from "@/generated/prisma";
import { holidayRefusal } from "./school-holiday";
import { formatIsoDateUtc } from "./utils";

// No direct work on a day the child has no school (#424; the rule is in
// school-holiday.ts). Every way direct work for a child is made checks it:
// the Schulbegleiter's form, a Vertretung with a matched name, the admin's
// new entry, a correction that moves an entry to another day, and the
// admin's decision on a Vertretung request. Shared by the features that
// write entries (children, timesheet, vertretung-requests); each calls it
// from its services, and the rule (refuse) sits in its facade, as for the
// overlap check (entry-overlap.ts).

type Db = Prisma.TransactionClient;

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
  return db.holidayPlanEntry.findFirst({
    where: {
      startDate: { lte: date },
      endDate: { gte: date },
      plan: { schools: { some: { children: { some: { id: childId } } } } },
    },
    select: { name: true },
    orderBy: [{ startDate: "desc" }, { endDate: "asc" }, { id: "asc" }],
  });
}

/** The refusal for direct work on `date` (UTC midnight) on `holiday`. */
export function entryHolidayRefusal(
  date: Date,
  holiday: { name: string | null },
): string {
  return holidayRefusal(formatIsoDateUtc(date), holiday.name);
}
