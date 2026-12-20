import { z } from "zod";

/**
 * The version of an entry (an `Event` row) as a screen showed it: when the
 * row was last written (`updatedAt`, to the millisecond), as an ISO string.
 * Prisma sets `updatedAt` on every write of the row (`update`, `updateMany`),
 * and every change of an entry is one: an admin's edit, a confirmation, a
 * withdrawal, a delete, a restore, a take-back or a rejection. So another
 * version means the entry changed since it was shown.
 *
 * A save that must apply only to what the person saw sends the version back,
 * and the server claims the row on it in the write itself: the
 * Schulbegleiter's confirmation (#491) and an admin's edit. Two writes in the
 * same millisecond would share a version, but a person takes longer than that
 * between being shown an entry and saving.
 */
export function entryVersion(entry: { updatedAt: Date }): string {
  return entry.updatedAt.toISOString();
}

/** A version as a save sends it back (entryVersion). */
export const entryVersionSchema = z.iso.datetime({ precision: 3 });

/** The `updatedAt` a version stands for, to claim the row on. */
export function updatedAtOf(version: string): Date {
  return new Date(version);
}
