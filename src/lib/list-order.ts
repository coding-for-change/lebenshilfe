import type { Prisma } from "@/generated/prisma";

// Orders that several features list their rows in. Each ends with the id, so
// rows that are equal in everything else still come in a fixed order. The id
// is random (DECISIONS.md, "New records get random ids"), so it never stands
// for when a row was made: the time it was made comes before it.

/**
 * Entries by day and start time, then in the order they were made, then by
 * id: also one entry for several children, which are made together, and two
 * entries that start at the same time.
 */
export const ENTRY_ORDER = [
  { date: "asc" },
  { startTime: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.EventOrderByWithRelationInput[];

/**
 * Children by last and first name, then the one made first, then by id: also
 * two children of the same name.
 */
export const CHILD_NAME_ORDER = [
  { lastName: "asc" },
  { firstName: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.ChildOrderByWithRelationInput[];

/**
 * The holidays of a plan by their first day, then their last day, then the
 * one made first, then by id.
 */
export const HOLIDAY_ORDER = [
  { startDate: "asc" },
  { endDate: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.HolidayPlanEntryOrderByWithRelationInput[];
