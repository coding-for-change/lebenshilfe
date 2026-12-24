import { z } from "zod";

/**
 * The version of an entry (an `Event` row) as a screen showed it: when the
 * row was last written (`updatedAt`, to the millisecond), as an ISO string.
 * Prisma sets `updatedAt` on every write it makes (`update`, `updateMany`),
 * and every change the app makes to an entry is one: an admin's edit, a
 * confirmation, a withdrawal, a delete, a restore, a take-back or a
 * rejection. So another version means the app changed the entry since it was
 * shown.
 *
 * The database itself changes an entry without a new version in one case:
 * deleting a child, a pool or a replaced entry clears the entry's `childId`,
 * `poolId` or `replacesEventId` (`ON DELETE SET NULL`). That is harmless. An
 * entry without its child or pool belongs to no child and no pool, so no
 * export bills it, whether it is signed or not. A replaced entry is deleted
 * for good only with its Schulbegleiter, and the entry that replaced it keeps
 * the day, times and child that were shown.
 *
 * A save that must apply only to what the person saw sends the version back,
 * and the server claims the row on it in the write itself: the
 * Schulbegleiter's confirmation (#491) and an admin's edit. Two writes in the
 * same millisecond would share a version, but a person takes longer than that
 * between being shown an entry and saving.
 *
 * A child's sick day (a `ChildAbsence` row) has a version the same way, for an
 * admin's "Notiz bearbeiten" (ChildrenFacade.updateAbsenceNote).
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

/**
 * Whether the stored entries (`stored`) are exactly the ones a dialog showed
 * (`shown`), each in the version it showed: none added, none gone, none
 * changed, in any order. The month's hand-over (#524) and "Änderungen
 * bestätigen" sign only a list as it was shown, so a signature never covers
 * an entry that came in or changed after it, for example while the page
 * loaded its data again with the signature pad open.
 */
export function isExactlyAsShown(
  stored: Array<{ id: string; updatedAt: Date }>,
  shown: Array<{ id: string; version: string }>,
): boolean {
  if (stored.length !== shown.length) return false;
  const shownVersions = new Map(
    shown.map((entry) => [entry.id, updatedAtOf(entry.version).getTime()]),
  );
  return stored.every(
    (entry) => shownVersions.get(entry.id) === entry.updatedAt.getTime(),
  );
}
